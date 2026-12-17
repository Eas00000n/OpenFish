import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppEvent, ChatMessage } from '../../src/types.ts'
import { createConfig, maskedConfig } from '../../src/core/config.ts'
import { startServer } from '../../src/core/server.ts'
import { startMock } from '../mock-llm.ts'
import { bootCore, messagesRaw, tmpHome } from './helpers.ts'

type Boot = ReturnType<typeof bootCore>
const say = async (b: Boot, text: string) => {
  b.agent.send({ text, images: [] })
  await b.agent.idle()
}
const errorsOf = (b: Boot) => {
  const errors: string[] = []
  b.app.bus.on((e: AppEvent) => e.type === 'error' && errors.push(e.message))
  return errors
}

const FLAVOURS = [
  { id: 'deepseek', model: 'deepseek-flash', shows: true },
  { id: 'openai', model: 'gpt-6.1-terra', shows: false },
  { id: 'moonshot', model: 'kimi-k3', shows: true },
  { id: 'openrouter', model: 'mock/router-model', shows: true },
  { id: 'gemini', model: 'gemini-4-hydrogen', shows: false },
  { id: 'anthropic', model: 'claude-sonnet-5-5', shows: false },
  { id: 'anthropic', model: 'claude-opus-5-5', shows: false },
]

test('each provider flavour: tool turns, reasoning sent back the way it wants, thinking shown only when raw', async () => {
  const mock = await startMock({ quiet: true })
  try {
    for (const f of FLAVOURS) {
      for (const thinking of ['off', 'low'] as const) {
        const b = bootCore(tmpHome(), mock.url, { provider: { id: f.id, model: f.model }, human: { thinking } })
        const errors = errorsOf(b)
        await say(b, '你好')
        await say(b, '[mock:tool:echo] 测试一下')
        await say(b, '[mock:tool:echo] 再来')
        await say(b, '好的')
        assert.deepEqual(errors, [], `${f.id}/${f.model}/${thinking}`)
        const pets = b.agent.history(undefined, 200).filter((m) => m.role === 'pet')
        assert.ok(pets.length >= 4, `${f.id}: replies`)
        const withThinking = pets.filter((m) => m.thinking)
        if (f.shows && thinking !== 'off' && f.id !== 'deepseek') assert.ok(withThinking.length >= 3, `${f.id}: thinking shown`)
        if (!f.shows) assert.equal(withThinking.length, 0, `${f.id}: no thinking shown`)
        if (thinking === 'off' && f.id === 'deepseek') assert.equal(withThinking.length, 0)
        // only on the first bubble of a turn
        const turns = new Map<string, ChatMessage[]>()
        for (const p of pets) turns.set(p.turnId, [...(turns.get(p.turnId) ?? []), p])
        for (const list of turns.values()) assert.ok(list.slice(1).every((m) => !m.thinking))
        await b.agent.shutdown()
        b.app.db.close()
      }
    }
    // Anthropic: a cache breakpoint is sent and the second turn reads from the cache
    const anth = mock.requests.filter((r) => r.body.model === 'claude-sonnet-5-5' && r.body.tools)
    assert.ok(anth.some((r) => r.hit > 0), 'anthropic cache hit')
    assert.ok(anth.every((r) => r.raw.includes('"cache_control"')))
  } finally {
    await mock.close()
  }
})

test('thinking: joined over tool steps on the first bubble, persisted, in /api/messages', async () => {
  const mock = await startMock({ quiet: true })
  const b = bootCore(tmpHome(), mock.url, { provider: { id: 'moonshot', model: 'kimi-k3' } })
  const srv = await startServer(b.app, { port: 0, host: '127.0.0.1' })
  try {
    const updates: ChatMessage[] = []
    b.app.bus.on((e) => e.type === 'message' && e.message.role === 'pet' && updates.push(e.message))
    await say(b, '[mock:tool:echo] 想一想')
    const first = b.agent.history().filter((m) => m.role === 'pet')[0]
    assert.ok(first.thinking)
    assert.equal(first.thinking!.split('让我想想').length - 1, 2, 'both steps of the turn')
    // the bubble shown before the tool ran was updated with the same id
    assert.ok(updates.filter((u) => u.id === first.id).length >= 1)
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/messages`, { headers: { host: `localhost:${srv.port}` } })
    const list = (await res.json()) as ChatMessage[]
    assert.equal(list.find((m) => m.id === first.id)?.thinking, first.thinking)
  } finally {
    await srv.close()
    await b.agent.shutdown()
    await mock.close()
  }
})

test('switching provider and model mid-conversation keeps a valid history and loses nothing', async () => {
  const mock = await startMock({ quiet: true })
  const b = bootCore(tmpHome(), mock.url, { provider: { id: 'deepseek', model: 'deepseek-flash' } })
  const errors = errorsOf(b)
  const sw = (id: string, model: string) => b.app.config.patch({ provider: { id, model, baseUrl: mock.url, apiKey: 'k-' + id } })
  try {
    await say(b, '[mock:tool:echo] 第一家')
    sw('openrouter', 'mock/router-model')
    await say(b, '[mock:tool:echo] 第二家')
    sw('gemini', 'gemini-4-hydrogen')
    await say(b, '[mock:tool:echo] 第三家')
    sw('anthropic', 'claude-opus-5-5')
    await say(b, '[mock:tool:echo] 第四家')
    sw('openai', 'gpt-6.1-terra')
    await say(b, '[mock:tool:echo] 第五家')
    sw('openrouter', 'mock/router-model')
    await say(b, '回到第二家')
    sw('moonshot', 'kimi-k3')
    await say(b, '[mock:tool:echo] 第六家')
    sw('deepseek', 'deepseek-flash')
    await say(b, '[mock:tool:echo] 回到第一家')
    assert.deepEqual(errors, [])
    const last = mock.requests[mock.requests.length - 1].raw
    for (const w of ['第一家', '第二家', '第三家', '第四家', '第五家', '第六家']) assert.ok(last.includes(w), `history keeps ${w}`)
  } finally {
    await b.agent.shutdown()
    await mock.close()
  }
})

test('keys stay with their provider and host, are never returned, and never go to another host', async () => {
  const a = await startMock({ quiet: true })
  const other = await startMock({ quiet: true })
  const home = tmpHome()
  const b = bootCore(home, a.url, { provider: { id: 'deepseek', apiKey: 'sk-deepseek-secret-1' } })
  const srv = await startServer(b.app, { port: 0, host: '127.0.0.1' })
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${path}`, { method, headers: { host: `localhost:${srv.port}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, text: await r.text() }
  }
  try {
    await say(b, '你好')
    // switch to OpenAI at another address: no key there yet
    let r = await api('PATCH', '/api/settings', { provider: { id: 'openai', baseUrl: other.url } })
    assert.equal(b.app.config.get().provider.apiKey, '')
    assert.equal(b.app.config.get().provider.model, 'gpt-6.1-terra')
    r = await api('PATCH', '/api/settings', { provider: { apiKey: 'sk-openai-secret-22' } })
    assert.ok(!r.text.includes('secret'), 'keys masked')
    await say(b, '换了一家')
    // the models list and the key test for the other host use only its own key
    await api('POST', '/api/models', { providerId: 'openai', baseUrl: other.url })
    await api('POST', '/api/settings/test-key', { providerId: 'openai', baseUrl: other.url, model: 'gpt-6.1-terra' })
    // asking with a stored provider id but a foreign address sends no stored key
    await api('POST', '/api/models', { providerId: 'deepseek', baseUrl: other.url })
    await api('POST', '/api/settings/test-key', { providerId: 'deepseek', baseUrl: other.url, model: 'deepseek-flash' })
    // back to DeepSeek on the first address: its key comes back
    await api('PATCH', '/api/settings', { provider: { id: 'deepseek', baseUrl: a.url } })
    assert.equal(b.app.config.get().provider.apiKey, 'sk-deepseek-secret-1')
    await say(b, '回来了')
    assert.ok(!other.keys.includes('sk-deepseek-secret-1'), 'deepseek key never reached the other host')
    assert.ok(other.keys.includes('sk-openai-secret-22'))
    assert.ok(!a.keys.includes('sk-openai-secret-22'))
    const all = (await api('GET', '/api/settings')).text + (await api('GET', '/api/boot')).text
    assert.ok(!/secret/.test(all))
    let log = ''
    try {
      log = readFileSync(join(home, 'logs', 'openfish.log'), 'utf8')
    } catch {}
    assert.ok(!log.includes('secret'))
    // live model list from the provider, with what it says about context and vision
    const models = JSON.parse((await api('POST', '/api/models', { providerId: 'openrouter', baseUrl: a.url, apiKey: 'sk-or-x' })).text)
    assert.equal(models.source, 'live')
    assert.ok(!models.models.some((m: any) => /embedding/.test(m.id)))
    assert.deepEqual(models.models.find((m: any) => m.id === 'mock/vision-128k'), { id: 'mock/vision-128k', name: 'Mock Vision', contextTokens: 128_000, vision: true })
    const fallback = JSON.parse((await api('POST', '/api/models', { providerId: 'openai', baseUrl: 'http://127.0.0.1:9' })).text)
    assert.equal(fallback.source, 'preset')
    const anth = JSON.parse((await api('POST', '/api/models', { providerId: 'anthropic', baseUrl: a.url, apiKey: 'sk-ant-x' })).text)
    assert.equal(anth.models[0].id, 'claude-sonnet-5-5')
    const bad = JSON.parse((await api('POST', '/api/settings/test-key', { providerId: 'anthropic', baseUrl: a.url, apiKey: 'bad', model: 'claude-sonnet-5-5' })).text)
    assert.equal(bad.ok, false)
    assert.match(bad.message, /key/)
    const good = JSON.parse((await api('POST', '/api/settings/test-key', { providerId: 'anthropic', baseUrl: a.url, apiKey: 'sk-ant-x', model: 'claude-opus-5-5', thinking: 'off' })).text)
    assert.equal(good.ok, true, good.message)
  } finally {
    await srv.close()
    await b.agent.shutdown()
    await a.close()
    await other.close()
  }
})

test('old config.json is migrated', () => {
  const home = tmpHome()
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    provider: { baseUrl: 'https://api.deepseek.com', apiKey: 'sk-old-key-123', model: 'deepseek-flash', utilityModel: 'deepseek-flash', vision: true },
    ui: { fontScale: 1.15, sound: false, notifications: true }, human: { thinking: 'low' }, onboarded: true,
  }))
  const c = createConfig(home).get()
  assert.equal(c.provider.id, 'deepseek')
  assert.deepEqual(c.provider.keys, { deepseek: 'sk-old-key-123' })
  assert.equal(c.provider.apiKey, 'sk-old-key-123')
  assert.equal(c.ui.fontScale, 1)
  assert.equal(c.ui.sound, false)
  assert.equal(c.ui.theme, 'system')
  assert.equal(c.computer.desktop, false)
  assert.equal(c.onboarded, true)
  assert.equal(maskedConfig(c).provider.keys.deepseek, 'sk-••••-123')
  const home2 = tmpHome()
  writeFileSync(join(home2, 'config.json'), JSON.stringify({ provider: { baseUrl: 'http://my-proxy.lan:8080/v1', apiKey: 'k1', model: 'x' }, ui: { fontScale: 1.3 } }))
  const c2 = createConfig(home2)
  assert.equal(c2.get().provider.id, 'custom')
  assert.deepEqual(c2.get().provider.keys, { 'custom@my-proxy.lan:8080': 'k1' })
  assert.equal(c2.get().ui.fontScale, 1.3, 'a size the owner chose stays')
  // changing only the address of a custom provider: the old key does not follow
  c2.patch({ provider: { baseUrl: 'http://elsewhere.example:1/v1' } })
  assert.equal(c2.get().provider.apiKey, '')
  c2.patch({ provider: { baseUrl: 'http://my-proxy.lan:8080/v1' } })
  assert.equal(c2.get().provider.apiKey, 'k1')
})

test('context length: free range, scaled reserve, lowering compacts in the background, prefix unchanged by a plain change', async () => {
  const mock = await startMock({ quiet: true })
  const b = bootCore(tmpHome(), mock.url)
  const srv = await startServer(b.app, { port: 0, host: '127.0.0.1' })
  const patch = async (body: unknown) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}/api/settings`, { method: 'PATCH', headers: { host: `localhost:${srv.port}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return r.json() as Promise<any>
  }
  const events: AppEvent[] = []
  b.app.bus.on((e) => events.push(e))
  try {
    assert.equal((await patch({ context: { maxTokens: 1000 } })).context.maxTokens, 16_000)
    assert.equal((await patch({ context: { maxTokens: 5_000_000 } })).context.maxTokens, 1_000_000, 'deepseek-flash limit')
    let c = (await patch({ context: { maxTokens: 300_000 } })).context
    assert.deepEqual(c, { maxTokens: 300_000, reserveTokens: 24_000, keepRecentTokens: 32_000 })
    c = (await patch({ context: { maxTokens: 20_000 } })).context
    assert.ok(c.reserveTokens < 5000 && c.keepRecentTokens < 5000, JSON.stringify(c))
    await patch({ context: { maxTokens: 256_000 } })
    for (let i = 0; i < 8; i++) await say(b, `第 ${i} 句：` + '今天天气不错我们出去走走吧'.repeat(500))
    const before = mock.requests.length
    await patch({ context: { maxTokens: 200_000 } }) // plain change, still fits
    await say(b, '继续')
    const r1 = mock.requests[before - 1].raw
    const r2 = mock.requests[mock.requests.length - 1].raw
    assert.ok(messagesRaw(r2).startsWith(messagesRaw(r1).slice(0, -1)), 'prefix byte-identical across a limit change')
    // lower than what is in use: compaction runs by itself, no error
    const used = b.agent.context().used
    await patch({ context: { maxTokens: Math.max(16_000, Math.floor(used * 0.6)) } })
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'compaction' && e.phase !== 'start'); i++) await new Promise((r) => setTimeout(r, 20))
    await b.agent.idle()
    assert.ok(events.some((e) => e.type === 'compaction' && e.phase === 'done'), JSON.stringify(events.filter((e) => e.type === 'compaction' || e.type === 'error')))
    assert.ok(!events.some((e) => e.type === 'error'))
    assert.ok(b.agent.context().used < b.agent.context().max)
    await say(b, '还在吗')
    assert.ok(!events.some((e) => e.type === 'error'))
  } finally {
    await srv.close()
    await b.agent.shutdown()
    await mock.close()
  }
})

test('a window too small for persona + tools gives a clear message', async () => {
  const mock = await startMock({ quiet: true })
  const b = bootCore(tmpHome(), mock.url)
  const errors = errorsOf(b)
  try {
    b.life.persona = () => '你是一条鱼。'.repeat(4000)
    b.app.config.patch({ context: { maxTokens: 16_000, reserveTokens: 3000, keepRecentTokens: 2500 } })
    b.agent.personaChanged()
    await say(b, '你好')
    assert.ok(errors.some((e) => /上下文长度设得太小/.test(e)), errors.join('\n'))
  } finally {
    await b.agent.shutdown()
    await mock.close()
  }
})
