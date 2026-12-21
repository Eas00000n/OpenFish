import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { startServer } from '../../src/core/server.ts'
import { startMock } from '../mock-llm.ts'
import { bootCore, PNG, tmpHome } from './helpers.ts'

function call(port: number, method: string, path: string, o: { host?: string; origin?: string; cookie?: string; body?: unknown; raw?: Buffer; type?: string } = {}) {
  return new Promise<{ status: number; json: any; headers: Record<string, any>; text: string }>((ok, fail) => {
    const data = o.raw ?? (o.body !== undefined ? Buffer.from(JSON.stringify(o.body)) : undefined)
    const headers: Record<string, string> = { host: o.host ?? `localhost:${port}` }
    if (o.origin) headers.origin = o.origin
    if (o.cookie) headers.cookie = o.cookie
    if (data) headers['content-type'] = o.type ?? 'application/json'
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString()
        let json: any
        try {
          json = JSON.parse(text)
        } catch {}
        ok({ status: res.statusCode!, json, headers: res.headers, text })
      })
    })
    req.on('error', fail)
    req.end(data)
  })
}

test('server: default server.lan=false rejects non-loopback and cross-origin requests with 403', async () => {
  const mock = await startMock({ quiet: true })
  const { app, agent } = bootCore(tmpHome(), mock.url, { provider: { apiKey: 'sk-secret-123456789' } })
  const srv = await startServer(app, { port: 0, host: '127.0.0.1' })
  const p = srv.port
  try {
    assert.equal(app.config.get().server.lan, false)
    const boot = await call(p, 'GET', '/api/boot')
    assert.equal(boot.status, 200)
    assert.equal(boot.json.hasKey, true)
    assert.ok(!JSON.stringify(boot.json).includes('secret'))

    // Default local-only mode: DNS rebinding, cross-origin, and LAN hosts are all refused with 403
    assert.equal((await call(p, 'GET', '/api/boot', { host: `evil.example:${p}` })).status, 403)
    assert.equal((await call(p, 'POST', '/api/stop', { origin: 'http://evil.example', body: {} })).status, 403)
    const lan = `192.168.1.5:${p}`
    assert.equal((await call(p, 'GET', '/api/messages', { host: lan })).status, 403)
    assert.equal((await call(p, 'GET', '/api/pair', { host: lan })).status, 403)
    assert.equal((await call(p, 'GET', '/files/x', { host: lan })).status, 403)
  } finally {
    await agent.shutdown()
    await srv.close()
    await mock.close()
  }
})

test('server: lan=true local trust, pairing, rate limit, settings masking, uploads, messages', async () => {
  const mock = await startMock({ quiet: true })
  const { app, agent } = bootCore(tmpHome(), mock.url, { provider: { apiKey: 'sk-secret-123456789' }, server: { lan: true } })
  const srv = await startServer(app, { port: 0, host: '127.0.0.1' })
  const p = srv.port
  try {
    const boot = await call(p, 'GET', '/api/boot')
    assert.equal(boot.status, 200)
    assert.equal(boot.json.hasKey, true)
    assert.ok(!JSON.stringify(boot.json).includes('secret'))

    // DNS rebinding / another site
    assert.equal((await call(p, 'GET', '/api/boot', { host: `evil.example:${p}` })).status, 401)
    assert.equal((await call(p, 'POST', '/api/stop', { origin: 'http://evil.example', body: {} })).status, 401)
    // a "LAN" device without pairing
    const lan = `192.168.1.5:${p}`
    const no = await call(p, 'GET', '/api/messages', { host: lan })
    assert.equal(no.status, 401)
    assert.equal(no.json.needPair, true)
    assert.equal((await call(p, 'GET', '/api/pair', { host: lan })).status, 401)
    assert.equal((await call(p, 'GET', '/files/x', { host: lan })).status, 401)

    const pair = await call(p, 'GET', '/api/pair')
    assert.match(pair.json.pin, /^\d{6}$/)
    const good = await call(p, 'POST', '/api/pair', { host: lan, body: { pin: pair.json.pin } })
    assert.equal(good.status, 200)
    const cookie = String(good.headers['set-cookie'][0]).split(';')[0]
    assert.equal((await call(p, 'GET', '/api/messages', { host: lan, cookie })).status, 200)
    assert.equal((await call(p, 'POST', '/api/stop', { host: lan, cookie, origin: 'http://evil.example', body: {} })).status, 401)
    assert.equal((await call(p, 'POST', '/api/stop', { host: lan, cookie, origin: `http://${lan}`, body: {} })).status, 200)
    for (let i = 0; i < 5; i++) assert.equal((await call(p, 'POST', '/api/pair', { host: lan, body: { pin: '000000x' } })).status, 403)
    assert.equal((await call(p, 'POST', '/api/pair', { host: lan, body: { pin: pair.json.pin } })).status, 429)

    // settings: masked/empty key = unchanged, unknown keys dropped, a wrong type refused as a whole in plain Chinese
    const bad = await call(p, 'PATCH', '/api/settings', { body: { human: { typingSpeed: 3 }, context: { maxTokens: 'x' } } })
    assert.equal(bad.status, 400)
    assert.match(bad.json.error, /最多记住多少/)
    assert.equal(app.config.get().human.typingSpeed, 9)
    const s1 = await call(p, 'PATCH', '/api/settings', { body: { provider: { apiKey: 'sk-••••6789', model: 'deepseek-flash' }, bogus: 1 } })
    assert.equal(s1.status, 200)
    assert.equal(app.config.get().provider.apiKey, 'sk-secret-123456789')
    assert.equal(app.config.get().context.maxTokens, 256_000)
    assert.ok(!s1.text.includes('secret'))
    assert.equal((await call(p, 'POST', '/api/settings/test-key', { body: { apiKey: 'bad', baseUrl: mock.url, model: 'deepseek-flash' } })).json.ok, false)

    // uploads and messages
    assert.equal((await call(p, 'POST', '/api/uploads', { raw: Buffer.from('hello'), type: 'image/png' })).status, 400)
    const up = await call(p, 'POST', '/api/uploads', { raw: PNG, type: 'image/png' })
    assert.equal(up.status, 200)
    const f = await call(p, 'GET', up.json.url)
    assert.equal(f.headers['content-type'], 'image/png')
    const sent = await call(p, 'POST', '/api/messages', { body: { text: '你好', images: [up.json.id], clientId: 'c1' } })
    assert.equal(sent.json.clientId, 'c1')
    await agent.idle()
    const msgs = await call(p, 'GET', '/api/messages')
    assert.ok(msgs.json.some((m: any) => m.role === 'pet'))
    assert.equal((await call(p, 'GET', '/api/context')).json.segment, 1)
    assert.equal((await call(p, 'GET', '/api/nope')).status, 404)
    assert.equal((await call(p, 'GET', '/some/page')).status, 200) // SPA / placeholder page
    assert.equal((await call(p, 'GET', '/../../etc/passwd')).status !== 200 || !(await call(p, 'GET', '/../../etc/passwd')).text.includes('root:'), true)
  } finally {
    await agent.shutdown()
    await srv.close()
    await mock.close()
  }
})

test('the owner writes while she is still sending bubbles: she finishes the bubble and answers both', async () => {
  const mock = await startMock({ quiet: true })
  const { app, agent } = bootCore(tmpHome(), mock.url)
  app.life.shapeReply = (raw: string) => ({ bubbles: raw.split(/\n\s*\/\/\s*\n/).map((text) => ({ text, delayMs: 300 })), moodDelta: 0 })
  try {
    let interrupted = false
    const off = app.bus.on((e) => {
      if (!interrupted && e.type === 'message' && e.message.role === 'pet') {
        interrupted = true
        agent.send({ text: '等等，我还没说完', images: [] })
      }
    })
    agent.send({ text: '在干嘛', images: [] }) // mock answers with 2-3 bubbles
    await new Promise((r) => setTimeout(r, 200))
    await agent.idle()
    off()
    const rows = app.db.prepare("SELECT role, text FROM archive ORDER BY seq").all() as { role: string; text: string }[]
    assert.deepEqual(rows.map((r) => r.role), ['user', 'assistant', 'user', 'assistant'])
    const firstReply = rows[1].text
    assert.ok(!firstReply.includes('//') || firstReply.split('//').length < 3, 'only what was actually sent is kept')
    await agent.shutdown()
  } finally {
    await mock.close()
  }
})
