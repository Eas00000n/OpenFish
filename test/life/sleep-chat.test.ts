// Sleep times end to end: told in chat, she calls set_bedtime (mock model), no approval card, and the change is in the
// settings API at once and holds on her clock; the settings page reads and writes the same over HTTP.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { App, AppEvent } from '../../src/types.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { recallHistoryTool } from '../../src/core/context.ts'
import { startServer } from '../../src/core/server.ts'
import { createTools } from '../../src/tools/index.ts'
import { createMemory } from '../../src/memory/index.ts'
import { createLife } from '../../src/life/index.ts'
import { startMock, type MockServer } from '../mock-llm.ts'

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p))
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime()
const hm = (ts: number) => new Date(ts).toTimeString().slice(0, 5)

async function boot(mock: MockServer, clock: { t: number }) {
  const app = createBaseApp(tmp('of-sleep-'), { quiet: true }) as App & ReturnType<typeof createBaseApp>
  app.config.patch({ provider: { baseUrl: mock.url, apiKey: 'test', vision: true }, human: { debounceMs: 30, typingSpeed: 100 }, tools: { workspace: tmp('of-ws-') }, ui: { language: 'zh-CN' } })
  app.tools = createTools(app)
  app.memory = createMemory(app)
  const life = createLife(app, { now: () => clock.t, random: () => 0.7 })
  app.life = life
  const agent = createAgent(app)
  app.agent = agent
  if (!app.tools.get('recall_history')) app.tools.register(recallHistoryTool())
  agent.start()
  const srv = await startServer(app, { port: 0, host: '127.0.0.1' })
  const base = `http://127.0.0.1:${srv.port}`
  const events: AppEvent[] = []
  app.bus.on((e) => void events.push(e))
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await r.text()
    let j: any = text
    try { j = JSON.parse(text) } catch {}
    return { status: r.status, j }
  }
  const say = async (text: string) => {
    await api('POST', '/api/messages', { text, images: [] })
    await wait(60)
    await agent.idle()
  }
  const stop = async () => {
    await agent.shutdown()
    ;(app.memory as { close?: () => void }).close?.()
    await srv.close()
    app.db.close()
  }
  return { app, life, api, say, events, stop }
}
const args = (a: object) => `[mock:tool:set_bedtime][mock:args:${JSON.stringify(a)}]`

test('in chat: 「以后 11 点半睡，7 点起」 and 「今晚 1 点睡」 go through set_bedtime without a card, show in settings at once and hold; 「现在去睡吧」 puts her to sleep, a message wakes her', async () => {
  const mock = await startMock({ quiet: true })
  const clock = { t: at(2027, 3, 10, 20) }
  const b = await boot(mock, clock)
  try {
    assert.ok(b.app.tools.defs().some((d) => d.function.name === 'set_bedtime'), 'she has the tool')
    const before = await b.api('GET', '/api/life/sleep')
    assert.equal(before.status, 200)
    assert.equal(before.j.source, 'hatch')

    await b.say('以后 11 点半睡，7 点起吧 ' + args({ bed: '23:30', wake: '07:00', scope: 'always' }))
    assert.equal(b.events.filter((e) => e.type === 'approval').length, 0, 'no approval card')
    const run = b.events.filter((e): e is Extract<AppEvent, { type: 'tool' }> => e.type === 'tool' && e.run.name === 'set_bedtime').at(-1)!
    assert.equal(run.run.state, 'ok')
    const s = (await b.api('GET', '/api/life/sleep')).j
    assert.deepEqual([s.bed, s.wake, s.exact, s.source], ['23:30', '07:00', true, 'chat'])
    const toolMsg = mock.requests.at(-1)!.body.messages.filter((m: any) => m.role === 'tool').at(-1)
    assert.match(toolMsg.content, /以后每天 23:30 睡，7:00 起/)
    assert.ok(b.events.some((e) => e.type === 'status'), 'the panel hears of it')
    // she can read it back, with the weather place
    const own = await b.app.tools.get('openfish_settings')!.run({}, { app: b.app, turnId: 't', signal: new AbortController().signal })
    assert.match(own.text, /作息：每天 23:30 睡，07:00 起/)
    assert.match(own.text, /天气看的地方：还没设/)
    // it holds: tonight at 23:30, tomorrow at 07:00, the night after too
    assert.equal(hm(b.life.plan().sleep), '23:30')
    assert.equal(hm(b.life.plan().nextWake), '07:00')
    clock.t = at(2027, 3, 10, 23, 31)
    assert.equal(b.life.status().asleep, true)
    clock.t = at(2027, 3, 11, 7, 1)
    assert.equal(b.life.status().asleep, false)
    assert.equal(hm(b.life.plan().sleep), '23:30')

    // tonight only
    clock.t = at(2027, 3, 11, 21)
    await b.say('今晚 1 点睡 ' + args({ bed: '01:00', scope: 'tonight' }))
    const t = (await b.api('GET', '/api/life/sleep')).j
    assert.deepEqual(t.tonight, { day: '2027-03-11', bed: '01:00', by: 'chat' })
    assert.equal(t.bed, '23:30')
    clock.t = at(2027, 3, 11, 23, 45)
    assert.equal(b.life.status().asleep, false, 'still up: she promised 1:00')
    clock.t = at(2027, 3, 12, 1, 1)
    assert.equal(b.life.status().asleep, true)
    clock.t = at(2027, 3, 12, 8)
    assert.equal((await b.api('GET', '/api/life/sleep')).j.tonight, undefined, 'gone after she woke')
    assert.equal(hm(b.life.plan().sleep), '23:30', 'back to the usual night')

    // 现在去睡吧
    clock.t = at(2027, 3, 12, 22)
    await b.say('现在去睡吧 ' + args({ bed: 'now', scope: 'tonight' }))
    assert.equal(b.life.status().asleep, false)
    clock.t += 6 * 60_000
    assert.equal(b.life.status().asleep, true, 'asleep five minutes later')
    await b.say('睡着了吗')
    assert.equal(b.life.status().asleep, false, 'a message still wakes her')
    const note = JSON.stringify(mock.requests.at(-1)!.body.messages.filter((m: any) => m.role === 'user').at(-1))
    assert.match(note, /吵醒/)
    assert.match(note, /今晚你答应了 22:05 睡/)

    // the settings page: read and write the same, errors in plain words
    const put = await b.api('PUT', '/api/life/sleep', { bed: '09:00', wake: '17:00' })
    assert.equal(put.status, 200)
    assert.deepEqual([put.j.bed, put.j.wake, put.j.source, put.j.exact], ['09:00', '17:00', 'user', true])
    assert.equal((await b.api('GET', '/api/life/sleep')).j.bed, '09:00')
    const bad = await b.api('PUT', '/api/life/sleep', { bed: '23:00', wake: '01:00' })
    assert.equal(bad.status, 400)
    assert.match(bad.j.error, /一晚至少要睡 3 小时/)
    const tn = await b.api('PUT', '/api/life/sleep', { bed: '11:00', scope: 'tonight' })
    assert.equal(tn.j.tonight.bed, '11:00')
    assert.equal(tn.j.tonight.by, 'user')
    assert.equal((await b.api('PUT', '/api/life/sleep', { clearTonight: true })).j.tonight, undefined)
    const reset = await b.api('PUT', '/api/life/sleep', { reset: true })
    assert.deepEqual([reset.j.source, reset.j.exact], ['hatch', false])
  } finally {
    await b.stop()
    await mock.close()
  }
})
