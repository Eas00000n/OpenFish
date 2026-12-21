// Every setting on the settings page, changed over HTTP like the web UI does, and checked by what she then does:
// the whole app (core, life, memory, tools, activity with a fake screen) against the mock LLM.
process.env.OPENFISH_RETRY_SCALE = '0.001' // an unreachable host fails in milliseconds, not 26 s

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { App, AppEvent, Config, LlmRequest, ScreenDriver } from '../../src/types.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { createConfig, defaultConfig } from '../../src/core/config.ts'
import { recallHistoryTool } from '../../src/core/context.ts'
import { contextShape } from '../../src/core/llm.ts'
import { lanAddresses, startServer } from '../../src/core/server.ts'
import { createTools } from '../../src/tools/index.ts'
import { createGuard } from '../../src/tools/guard.ts'
import { keyedSource, sourceList } from '../../src/tools/search.ts'
import { createMemory } from '../../src/memory/index.ts'
import { createLife } from '../../src/life/index.ts'
import { createActivity, type ActivityModule } from '../../src/activity/index.ts'
import { startMock, type MockServer } from '../mock-llm.ts'
import { fakeDriver, J } from '../activity/helpers.ts'
import { messagesRaw } from './helpers.ts'

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(fn: () => boolean | Promise<boolean>, ms = 8000, what = '条件') {
  const end = Date.now() + ms
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`等不到：${what}`)
    await sleep(10)
  }
}
const CJK = /[一-鿿]/
const day = (h: number, m = 0) => new Date(2027, 2, 10, h, m).getTime() // a day well after the bubbles' real timestamps

interface Opts { clock?: { t: number }; desktop?: ScreenDriver; lanHost?: boolean; first?: boolean; activityReply?: (r: LlmRequest) => string }

/** The whole app like main.ts builds it, but with a clock for her life and a fake browser window. */
async function boot(home: string, mock: MockServer, o: Opts = {}) {
  const app = createBaseApp(home, { quiet: true }) as App & ReturnType<typeof createBaseApp>
  if (o.first !== false)
    app.config.patch({ provider: { baseUrl: mock.url, apiKey: 'test', vision: true }, human: { debounceMs: 30, typingSpeed: 100 }, tools: { workspace: tmp('of-ws-') }, ui: { language: 'zh-CN' } }) // Chinese pet whatever the OS language
  const clock = o.clock ?? { t: day(15) }
  app.tools = createTools(app)
  app.memory = createMemory(app)
  const life = createLife(app, { ...(clock ? { now: () => clock.t } : {}), random: () => 0.7 })
  app.life = life
  const agent = createAgent(app)
  app.agent = agent
  if (!app.tools.get('recall_history')) app.tools.register(recallHistoryTool())
  const drv = fakeDriver()
  app.screens = { browser: drv }
  const activity = createActivity(app, { timeScale: 0.002, desktop: o.desktop ?? null, random: () => 0, ...(clock ? { now: () => clock.t } : {}) }) as ActivityModule
  app.activity = activity
  const llm = app.llm as any
  const real = llm.chat.bind(llm)
  const activityCalls: LlmRequest[] = []
  llm.chat = async (r: LlmRequest) => {
    if (!r.purpose.startsWith('activity')) return real(r)
    activityCalls.push(r)
    const content = r.purpose === 'activity.summary' ? JSON.stringify({ summary: '看了几个猫的视频', say: [] }) : o.activityReply?.(r) ?? J({ seen: '一只橘猫', actions: [{ type: 'watch', seconds: 5 }] })
    return { message: { role: 'assistant', content }, usage: { prompt: 10, completion: 5, cacheHit: 0, cacheMiss: 10 }, finish: 'stop' }
  }
  agent.start()
  app.tools.start?.()
  const srv = await startServer(app, { port: 0, ...(o.lanHost ? {} : { host: '127.0.0.1' }) })
  const base = `http://127.0.0.1:${srv.port}`
  const events: AppEvent[] = []
  app.bus.on((e) => void events.push(e))
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
    const text = await r.text()
    let j: any = text
    try {
      j = JSON.parse(text)
    } catch {}
    return { status: r.status, j, text }
  }
  const patch = (p: unknown) => api('PATCH', '/api/settings', p)
  const say = async (text: string) => {
    await api('POST', '/api/messages', { text, images: [] })
    await sleep(60)
    await agent.idle()
  }
  const errors = () => events.filter((e): e is Extract<AppEvent, { type: 'error' }> => e.type === 'error').map((e) => e.message)
  const stop = async () => {
    await activity.shutdown()
    app.tools.stop?.()
    await agent.shutdown()
    ;(app.memory as { close?: () => void }).close?.()
    await srv.close()
    app.db.close()
  }
  return { app, agent, life, activity, drv, srv, api, patch, say, events, errors, stop, activityCalls }
}
type Booted = Awaited<ReturnType<typeof boot>>

/** Chat requests only (not memory, compaction or life side calls). */
const chats = (mock: MockServer) => mock.requests.filter((r) => r.body.tools && !r.body.tool_choice)
const lastChat = (mock: MockServer) => chats(mock).at(-1)!
const unanswered = (b: Booted) => (b.app.db.prepare("SELECT count(*) AS n FROM bubbles WHERE role = 'user' AND consumed = 0").get() as { n: number }).n

test('invalid values are refused in plain Chinese and change nothing; out-of-range numbers are clamped; a broken config file is repaired at start', async () => {
  const mock = await startMock({ quiet: true })
  const b = await boot(tmp('of-set-'), mock)
  try {
    const before = JSON.stringify(b.app.config.get())
    const bad: unknown[] = [
      'null', '[1,2]', { human: null }, { human: { typingSpeed: 'fast' } }, { human: { typingSpeed: null } }, { human: { proactive: 'banana' } },
      { human: { respectSleep: 'no' } }, { human: { thinking: 'ultra' } }, { tools: { approval: 'yes' } }, { tools: { workspace: '' } }, { tools: { workspace: 'relative/dir' } },
      { tools: { workspace: '/' } }, { tools: { workspace: homedir() } }, { tools: { workspace: join(b.app.home, '..') } }, { tools: { searchProvider: 'google' } },
      { context: { maxTokens: null } }, { context: { maxTokens: '128000' } }, { computer: { maxMinutes: 'long' } }, { computer: { enabled: 1 } },
      { server: { port: 'x' } }, { server: { port: 80 } }, { server: { port: 99999 } }, { server: { lan: 'yes' } }, { ui: { theme: 'pink' } },
      { provider: null }, { provider: { id: '__proto__' } }, { provider: { id: 'nope' } }, { provider: { model: '' } }, { provider: { baseUrl: 'ftp://x' } },
      { provider: { id: 'custom', baseUrl: '' } }, { provider: { vision: 'yes' } },
      { human: { typingSpeed: 5 }, tools: { approval: 'never' } }, // one bad value: the good one is not applied either
    ]
    for (const body of bad) {
      const r = await b.patch(body)
      assert.equal(r.status, 400, `${JSON.stringify(body)} -> ${r.status} ${r.text}`)
      assert.match(r.j.error, CJK)
      assert.doesNotMatch(r.j.error, /off|normal|ask|auto|undefined|null|NaN|Error/, r.j.error)
    }
    assert.equal(JSON.stringify(b.app.config.get()), before)
    assert.equal((await b.api('PATCH', '/api/settings', '{oops')).status, 400)

    const clamp = async (body: any, get: (c: Config) => unknown, want: unknown) => assert.equal(get((await b.patch(body)).j), want, JSON.stringify(body))
    await clamp({ human: { typingSpeed: -5 } }, (c) => c.human.typingSpeed, 1)
    await clamp({ human: { typingSpeed: 1e12 } }, (c) => c.human.typingSpeed, 100)
    await clamp({ computer: { maxMinutes: -5 } }, (c) => c.computer.maxMinutes, 0)
    await clamp({ computer: { maxMinutes: 0 } }, (c) => c.computer.maxMinutes, 0)
    await clamp({ computer: { maxMinutes: 2.6 } }, (c) => c.computer.maxMinutes, 3)
    await clamp({ computer: { maxMinutes: 1e9 } }, (c) => c.computer.maxMinutes, 1440)
    await clamp({ context: { maxTokens: -1 } }, (c) => c.context.maxTokens, 16_000)
    await clamp({ ui: { fontScale: 99 } }, (c) => c.ui.fontScale, 1.6)
    // derived sizes and the onboarding flag are not settings
    const r = await b.patch({ context: { reserveTokens: 999_999, keepRecentTokens: -5 }, onboarded: true, provider: { keys: { x: 'y' } } })
    assert.equal(r.status, 200)
    assert.equal(r.j.context.reserveTokens, contextShape(16_000).reserveTokens)
    assert.equal(r.j.onboarded, false)
    assert.ok(!('x' in r.j.provider.keys))
    assert.deepEqual(b.errors(), [])
  } finally {
    await b.stop()
    await mock.close()
  }

  // a config.json full of nonsense (old version, hand edits): the app starts, the key stays, every value is usable
  const home = tmp('of-set-broken-')
  const good = defaultConfig(home)
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    provider: { id: '__proto__', baseUrl: '', apiKey: 'sk-keep-me-123', model: '', keys: 'x' },
    context: { maxTokens: 'big', reserveTokens: 999_999, keepRecentTokens: -5 },
    human: { typingSpeed: -5, debounceMs: 1e12, proactive: 'banana', respectSleep: 'yes', thinking: 7 },
    tools: { workspace: '', approval: 'maybe', disabled: 'all', searchProvider: 'zzz', searchKey: null },
    ui: { fontScale: 40, theme: 'pink', sound: 'loud' }, computer: { enabled: 'on', maxMinutes: -3 }, server: { port: 'x', lan: null },
  }))
  const c = createConfig(home).get()
  assert.equal(c.provider.apiKey, 'sk-keep-me-123')
  assert.equal(c.provider.id, 'custom')
  assert.equal(c.context.maxTokens, good.context.maxTokens)
  assert.ok(c.context.reserveTokens > 0 && c.context.reserveTokens < c.context.maxTokens / 2)
  assert.ok(c.context.keepRecentTokens > 0)
  assert.equal(c.human.typingSpeed, 1)
  assert.equal(c.human.debounceMs, 20_000)
  assert.equal(c.human.proactive, 'normal')
  assert.equal(c.human.respectSleep, true)
  assert.equal(c.human.thinking, 'low')
  assert.equal(c.tools.workspace, good.tools.workspace)
  assert.equal(c.tools.approval, 'ask')
  assert.deepEqual(c.tools.disabled, [])
  assert.equal(c.tools.searchProvider, 'auto')
  assert.equal(c.ui.fontScale, 1.6)
  assert.equal(c.ui.theme, 'system')
  assert.equal(c.computer.maxMinutes, 0)
  assert.equal(c.computer.enabled, true)
  assert.equal(c.server.port, good.server.port)
  assert.equal(c.server.lan, false)
})

test('provider, model and thinking: back and forth, wrong key, no key, unreachable host — nothing lost, errors in Chinese', async () => {
  const mock = await startMock({ quiet: true })
  const b = await boot(tmp('of-set-prov-'), mock)
  try {
    await b.say('你好')
    assert.equal(lastChat(mock).body.model, 'deepseek-flash')
    assert.deepEqual(lastChat(mock).body.thinking, { type: 'enabled' })
    assert.equal(lastChat(mock).body.reasoning_effort, 'low')
    for (const [level, check] of [['off', (x: any) => assert.deepEqual(x.thinking, { type: 'disabled' })], ['high', (x: any) => assert.equal(x.reasoning_effort, 'high')]] as const) {
      assert.equal((await b.patch({ human: { thinking: level } })).status, 200)
      await b.say(`思考：${level}`)
      check(lastChat(mock).body)
    }

    // to OpenAI (own key) and back: the model follows the provider, each key only goes to its own slot
    let r = await b.patch({ provider: { id: 'openai', baseUrl: mock.url, apiKey: 'k-openai-1234567' } })
    assert.equal(r.j.provider.model, 'gpt-6.1-terra')
    await b.say('换成 OpenAI 了')
    assert.equal(lastChat(mock).body.model, 'gpt-6.1-terra')
    assert.ok('max_completion_tokens' in lastChat(mock).body)
    assert.equal(mock.keys.at(-1), 'k-openai-1234567')
    r = await b.patch({ provider: { id: 'deepseek', baseUrl: mock.url } })
    assert.equal(r.j.provider.model, 'deepseek-flash')
    await b.say('换回来了')
    assert.equal(mock.keys.at(-1), 'test')
    assert.equal(lastChat(mock).body.model, 'deepseek-flash')
    assert.ok(!(await b.api('GET', '/api/settings')).text.includes('k-openai-1234567'))

    // wrong key: a plain Chinese error, the message waits; the right key answers it
    await b.patch({ provider: { apiKey: 'bad' } })
    const n = b.errors().length
    await b.say('在吗')
    assert.match(b.errors().slice(n).join('|'), /API key 不对/)
    assert.equal(unanswered(b), 1)
    assert.equal((await b.api('POST', '/api/settings/test-key', { model: 'deepseek-flash' })).j.ok, false)
    await b.patch({ provider: { apiKey: 'test' } })
    await until(() => unanswered(b) === 0, 8000, '换对 key 以后回复')
    await b.agent.idle()

    // no key at all for the new provider
    r = await b.patch({ provider: { id: 'moonshot', baseUrl: mock.url } })
    assert.equal(r.j.provider.apiKey, '')
    assert.equal((await b.api('GET', '/api/boot')).j.hasKey, false)
    const m = b.errors().length
    await b.say('你还在吗')
    assert.match(b.errors().slice(m).join('|'), /还没有填 API key/)
    assert.equal(unanswered(b), 1)
    await b.patch({ provider: { apiKey: 'k-moon-1234567' } })
    await until(() => unanswered(b) === 0, 8000, '填了 key 以后回复')
    await b.agent.idle()
    assert.equal(lastChat(mock).body.model, 'kimi-k3.1-pro')

    // an address nobody answers
    r = await b.patch({ provider: { id: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k-x-1234567', model: 'my-model' } })
    assert.equal(r.status, 200)
    const t = await b.api('POST', '/api/settings/test-key', { providerId: 'custom', baseUrl: 'http://127.0.0.1:9/v1', model: 'my-model' })
    assert.equal(t.j.ok, false)
    assert.match(t.j.message, /连不上/)
    const k = b.errors().length
    await b.say('喂')
    assert.match(b.errors().slice(k).join('|'), /连不上模型服务器/)
    assert.equal(unanswered(b), 1)
    await b.patch({ provider: { id: 'deepseek', baseUrl: mock.url } })
    await until(() => unanswered(b) === 0, 8000, '换回能用的服务商以后回复')
    await b.agent.idle()
    // a saved key can be deleted (null), an empty or masked one changes nothing
    assert.equal((await b.patch({ provider: { apiKey: '' } })).j.provider.apiKey !== '', true)
    r = await b.patch({ provider: { apiKey: null } })
    assert.equal(r.j.provider.apiKey, '')
    assert.equal((await b.api('GET', '/api/boot')).j.hasKey, false)
    assert.ok(!Object.keys(b.app.config.get().provider.keys).some((k) => k.startsWith('deepseek')))
    assert.equal((await b.patch({ tools: { searchKey: 'tvly-delete-me' } })).j.tools.searchKey !== '', true)
    assert.equal((await b.patch({ tools: { searchKey: null } })).j.tools.searchKey, '')
    assert.equal(b.app.config.get().tools.searchKey, '')
    await b.patch({ provider: { apiKey: 'test' } })
    assert.ok(b.errors().every((e) => CJK.test(e)))
    // everything the owner said is in the chat, in order, and each got an answer
    const said = b.agent.history(undefined, 200).filter((x) => x.role === 'user').map((x) => x.text)
    assert.deepEqual(said, ['你好', '思考：off', '思考：high', '换成 OpenAI 了', '换回来了', '在吗', '你还在吗', '喂'])
  } finally {
    await b.stop()
    await mock.close()
  }
})

test('context length: 128k/256k/512k/max/small, remembered across a smaller model; lowering below use compacts, raising keeps the cached prefix', async () => {
  const mock = await startMock({ quiet: true })
  const b = await boot(tmp('of-set-ctx-'), mock)
  const size = async (v: number) => (await b.patch({ context: { maxTokens: v } })).j.context
  try {
    for (const v of [128_000, 256_000, 512_000]) assert.deepEqual(await size(v), { maxTokens: v, ...contextShape(v) })
    assert.equal((await size(5_000_000)).maxTokens, 1_000_000, '最大 = deepseek-flash 的上限')
    assert.equal((await size(3000)).maxTokens, 16_000)
    assert.equal((await size(512_000)).maxTokens, 512_000)
    // a model with a 200k window, then back: the chosen 512k comes back
    assert.equal((await b.patch({ provider: { id: 'zhipu', baseUrl: mock.url, apiKey: 'k-z-1234567', model: 'glm-5.1' } })).j.context.maxTokens, 200_000)
    assert.equal((await b.patch({ provider: { id: 'deepseek', baseUrl: mock.url } })).j.context.maxTokens, 512_000)

    await size(256_000)
    for (let i = 0; i < 8; i++) await b.say(`第 ${i} 句：` + '今天天气不错我们出去走走吧'.repeat(500))
    const raw = () => messagesRaw(lastChat(mock).raw)
    let prev = raw()
    await size(512_000) // bigger: nothing to do, prefix untouched
    await b.say('变大了')
    assert.ok(raw().startsWith(prev.slice(0, -1)), 'raising keeps the prefix byte-identical')
    const compactions = () => b.events.filter((e) => e.type === 'compaction' && e.phase === 'done').length
    assert.equal(compactions(), 0)
    // smaller than what is in use: compacts by itself, no error
    const used = b.agent.context().used
    await size(Math.floor(used * 0.6))
    await until(() => compactions() === 1, 8000, '整理')
    await b.agent.idle()
    assert.ok(b.agent.context().used < b.agent.context().max)
    await b.say('变小了')
    prev = raw()
    await size(512_000) // and up again: no second compaction, same prefix
    await b.say('又变大了')
    assert.ok(raw().startsWith(prev.slice(0, -1)))
    await sleep(200)
    assert.equal(compactions(), 1)
    assert.deepEqual(b.errors(), [])
  } finally {
    await b.stop()
    await mock.close()
  }
})

test('typing speed, proactive level and 「到点就睡觉」 change what she does (no message ever waits for the morning)', async () => {
  const mock = await startMock({ quiet: true })
  const clock = { t: day(3) }
  const b = await boot(tmp('of-set-human-'), mock, { clock })
  try {
    // typing speed: the pause before a bubble
    await b.patch({ human: { typingSpeed: 2 } })
    const slow = b.life.shapeReply('今天天气真好我们出去玩吧').bubbles[0].delayMs
    await b.patch({ human: { typingSpeed: 30 } })
    const fast = b.life.shapeReply('今天天气真好我们出去玩吧').bubbles[0].delayMs
    assert.ok(slow > fast * 3, `${slow} vs ${fast}`)
    await b.patch({ human: { typingSpeed: 100 } })

    // 到点就睡觉 on: a message at 3:00 wakes her, she answers drowsily; an urgent one gets a clear head. Nothing waits.
    const note = () => JSON.stringify(lastChat(mock).body.messages.filter((m: any) => m.role === 'user').at(-1))
    assert.equal(b.life.status().asleep, true)
    await b.say('睡了吗')
    assert.equal(unanswered(b), 0)
    assert.match(note(), /吵醒/)
    assert.match(note(), /迷迷糊糊/)
    clock.t += 2 * 3600_000
    assert.equal(b.life.status().asleep, true, 'back asleep')
    await b.say('快醒醒，有急事')
    assert.equal(unanswered(b), 0)
    assert.doesNotMatch(note(), /迷迷糊糊/)
    // off: no sleeping hours at all
    await b.patch({ human: { respectSleep: false } })
    clock.t += 2 * 3600_000
    assert.equal(b.life.status().asleep, false)
    await b.say('还没睡吗')
    assert.equal(unanswered(b), 0)
    assert.doesNotMatch(note(), /睡觉|吵醒|迷迷糊糊/)
    await b.patch({ human: { respectSleep: true } })

    // proactive: 'off' never speaks first, 'high' does
    // an afternoon with a few awake hours ahead (her own day plan decides naps)
    const awakeFrom = (dayStart: number) => {
      for (let t = dayStart + 10 * 3600_000; t < dayStart + 18 * 3600_000; t += 30 * 60_000) {
        clock.t = t
        let ok = true
        for (let k = 0; k <= 8 && ok; k++, clock.t += 30 * 60_000) ok = !b.life.status().asleep
        if (ok) return t
      }
      throw new Error('找不到她醒着的下午')
    }
    const next = (n: number) => new Date(new Date(clock.t).setHours(0, 0, 0, 0) + n * 86_400_000).setHours(0, 0, 0, 0)
    clock.t = awakeFrom(next(1))
    await b.patch({ human: { proactive: 'off' } })
    const n0 = chats(mock).length
    for (let i = 0; i < 4; i++) {
      clock.t += 3600_000
      await b.life.tick()
    }
    assert.equal(chats(mock).length, n0, "'off': she never writes first")
    clock.t = awakeFrom(next(1))
    await b.patch({ human: { proactive: 'high' } })
    for (let i = 0; i < 4 && chats(mock).length === n0; i++) {
      await b.life.tick()
      clock.t += 60 * 60_000
    }
    await b.agent.idle()
    assert.ok(chats(mock).length > n0, "'high': she writes first")
    assert.ok(b.agent.history().some((m) => m.proactive))
    assert.ok(b.errors().every((e) => CJK.test(e)), b.errors().join('|'))
  } finally {
    await b.stop()
    await mock.close()
  }
})

test('knowledge level and persona text: the next request carries them; bad input refused in Chinese', async () => {
  const mock = await startMock({ quiet: true })
  const b = await boot(tmp('of-set-persona-'), mock)
  const system = () => lastChat(mock).body.messages[0].content
  try {
    await b.say('你好')
    const original = system()
    assert.equal(original, (await b.api('GET', '/api/persona')).j.text)
    const seen = new Set([original])
    for (const level of ['kid', 'ai', 'normal']) {
      const r = await b.api('PUT', '/api/knowledge', { level })
      assert.equal(r.j.knowledge, level)
      await b.say(`档位 ${level}`)
      assert.equal(system(), (await b.api('GET', '/api/persona')).j.text)
      seen.add(system())
    }
    assert.equal(seen.size, 3, 'kid and ai each change her persona, normal brings back the original')
    assert.equal(system(), original)
    const bad = await b.api('PUT', '/api/knowledge', { level: 'genius' })
    assert.equal(bad.status, 400)
    assert.match(bad.j.error, CJK)

    assert.equal((await b.api('PUT', '/api/persona', { text: '你是一只叫小蓝的猫，说话很冷淡。' })).status, 200)
    await b.say('你是谁')
    assert.equal(system(), '你是一只叫小蓝的猫，说话很冷淡。')
    const prev = messagesRaw(lastChat(mock).raw)
    await b.say('再说一句')
    assert.ok(messagesRaw(lastChat(mock).raw).startsWith(prev.slice(0, -1)), 'the new persona stays cached')
    await b.api('PUT', '/api/persona', { text: '   ' }) // empty: back to her own
    await b.say('变回来')
    assert.equal(system(), original)
    const r = await b.api('PUT', '/api/persona', { text: 5 })
    assert.equal(r.status, 400)
    assert.match(r.j.error, CJK)
    assert.deepEqual(b.errors(), [])
  } finally {
    await b.stop()
    await mock.close()
  }
})

test('workspace, approvals and search key', async () => {
  const mock = await startMock({ quiet: true })
  const b = await boot(tmp('of-set-tools-'), mock)
  const approvals = () => b.events.filter((e) => e.type === 'approval')
  const answer = (d: 'allow' | 'deny') => b.app.bus.on((e) => e.type === 'approval' && void setTimeout(() => void b.api('POST', `/api/approvals/${e.approval.id}`, { decision: d }), 5))
  try {
    const ws1 = tmp('of-ws1-')
    const ws2 = tmp('of-ws2-')
    const file = (ws: string) => join(ws, 'notes', '鱼的笔记.txt')
    assert.equal((await b.patch({ tools: { workspace: ws1 } })).status, 200)
    await b.say('写个文件 第一次')
    assert.ok(existsSync(file(ws1)), 'written into the chosen folder')
    assert.equal(approvals().length, 0, 'a new file inside the workspace needs no question')
    // 先问我: overwriting asks
    const off = answer('allow')
    await b.say('写个文件 第二次')
    off()
    assert.equal(approvals().length, 1)
    assert.match(readFileSync(file(ws1), 'utf8'), /第二次/)
    // 不用问: no question
    await b.patch({ tools: { approval: 'auto' } })
    await b.say('写个文件 第三次')
    assert.equal(approvals().length, 1)
    assert.match(readFileSync(file(ws1), 'utf8'), /第三次/)
    // ... except for what other people can see
    b.app.tools.register({
      name: 'post_public', description: '发到网上', parameters: { type: 'object', properties: { text: { type: 'string' } } }, label: () => '发到网上',
      approval: () => ({ title: '想发到网上', detail: '别人看得到', risk: 'public' }), run: async () => ({ text: '发了' }),
    })
    const off2 = answer('deny')
    await b.say('[mock:tool:post_public] 发吧')
    off2()
    assert.equal(approvals().length, 2, "'auto' still asks before a public action")
    await b.patch({ tools: { approval: 'ask' } })
    // another folder
    await b.patch({ tools: { workspace: ws2 } })
    await b.say('写个文件 换地方')
    assert.ok(existsSync(file(ws2)))
    // a workspace that would swallow secrets is refused, and an old config that has one does not unlock them
    for (const w of ['/', homedir(), '~']) assert.equal((await b.patch({ tools: { workspace: w } })).status, 400, w)
    b.app.config.patch({ tools: { workspace: homedir() } })
    assert.ok(createGuard(b.app).blocked(join(homedir(), '.ssh', 'id_rsa')), '~/.ssh stays blocked')
    b.app.config.patch({ tools: { workspace: ws2 } })

    // search: a key alone is used (service told by the key), a chosen service wins
    assert.equal(keyedSource('auto', '')?.name, undefined)
    assert.equal(keyedSource('auto', 'tvly-abc')?.name, 'Tavily')
    assert.equal(keyedSource('auto', 'BSAxyz')?.name, 'Brave')
    // (no real search here: only where it would go)
    assert.equal(sourceList(b.app)[0].name, '必应')
    await b.patch({ tools: { searchKey: 'tvly-abc' } })
    assert.equal(sourceList(b.app)[0].name, 'Tavily')
    await b.patch({ tools: { searchProvider: 'brave' } })
    assert.equal(sourceList(b.app)[0].name, 'Brave')
    assert.ok(!(await b.api('GET', '/api/settings')).text.includes('tvly-abc'))
  } finally {
    await b.stop()
    await mock.close()
  }
})

test('computer use: the switches, the desktop, the time limit and 「闲着的时候可以自己去刷」', async () => {
  const mock = await startMock({ quiet: true })
  const clock = { t: day(15) }
  const desk = { ...fakeDriver(), kind: 'desktop' as const }
  const b = await boot(tmp('of-set-pc-'), mock, { clock, desktop: desk, activityReply: () => J({ seen: '一只橘猫', say: ['这猫好胖'], actions: [{ type: 'watch', seconds: 5 }] }) })
  const cur = () => b.activity.current()
  try {
    await b.patch({ computer: { enabled: false } })
    let r = await b.api('POST', '/api/activity', { kind: 'douyin', goal: '' })
    assert.equal(r.status, 400)
    assert.match(r.j.error, /电脑操作没打开/)
    assert.equal((await b.api('GET', '/api/computer')).j.browser.ok, false)

    await b.patch({ computer: { enabled: true } })
    assert.equal((await b.api('GET', '/api/computer')).j.browser.ok, true)
    // 在后台刷，不弹出她的浏览器窗口：off by default, a boolean switch, bad input refused
    assert.equal(b.app.config.get().computer.browserHidden, false)
    assert.equal((await b.patch({ computer: { browserHidden: true } })).status, 200)
    assert.equal(b.app.config.get().computer.browserHidden, true)
    assert.equal((await b.patch({ computer: { browserHidden: 'yes' } })).status, 400)
    assert.equal(b.app.config.get().computer.browserHidden, true)
    await b.patch({ computer: { browserHidden: false } })
    r = await b.api('POST', '/api/activity', { kind: 'douyin', goal: '' })
    assert.equal(r.status, 200)
    await until(() => cur()?.state === 'running', 8000, '开始刷')
    await b.patch({ computer: { enabled: false } }) // switching it off stops her at once
    await until(() => cur()?.state === 'stopped', 3000, '关掉以后停下')
    await b.patch({ computer: { enabled: true } })

    // the real screen: off by default, asks once, stops when switched off
    r = await b.api('POST', '/api/activity', { kind: 'desktop', goal: '帮我看看' })
    assert.equal(r.status, 400)
    assert.match(r.j.error, CJK)
    await b.patch({ computer: { desktop: true } })
    const asked = b.events.length
    const starting = b.api('POST', '/api/activity', { kind: 'desktop', goal: '帮我看看' })
    await until(() => b.events.slice(asked).some((e) => e.type === 'approval'), 3000, '问能不能用屏幕')
    const ap = b.events.slice(asked).find((e) => e.type === 'approval') as Extract<AppEvent, { type: 'approval' }>
    await b.api('POST', `/api/approvals/${ap.approval.id}`, { decision: 'allow' })
    assert.equal((await starting).status, 200)
    await until(() => cur()?.kind === 'desktop' && cur()?.state === 'running', 8000, '用屏幕')
    await b.patch({ computer: { desktop: false } })
    await until(() => cur()?.state === 'stopped', 3000, '关掉屏幕以后停下')

    // 每次最多用多久: lowering it ends the running session
    await b.patch({ computer: { maxMinutes: 30 } })
    const calls = b.activityCalls.length
    await b.api('POST', '/api/activity', { kind: 'douyin', goal: '' })
    await until(() => b.activityCalls.slice(calls).some((c) => /最多 30 分钟/.test(JSON.stringify(c.messages))), 8000, '30 分钟')
    await b.patch({ computer: { maxMinutes: 1 } })
    await until(() => b.activityCalls.slice(calls).some((c) => /最多 1 分钟/.test(JSON.stringify(c.messages))), 8000, '改成 1 分钟')
    await until(() => cur()?.state === 'done', 15000, '到点自己停')

    // free time: only when switched on, and not in the middle of a chat
    assert.equal(await b.activity.idleTick(), false, 'off by default')
    await b.patch({ computer: { selfStart: true } })
    b.app.db.prepare("INSERT INTO bubbles(id, role, text, images, ts, turn_id, consumed) VALUES('chat-now', 'user', '在吗', '[]', ?, '', 1)").run(clock.t - 5 * 60_000)
    assert.equal(await b.activity.idleTick(), false, 'chatting right now')
    clock.t += 60 * 60_000
    await b.patch({ human: { proactive: 'off' } }) // 从不: she still goes, but keeps quiet
    assert.equal(await b.activity.idleTick(), true)
    await until(() => cur()?.state === 'running' && /闲着/.test(cur()!.goal), 8000, '自己去刷')
    const self = cur()!.id
    const steps = b.activityCalls.length
    await until(() => b.activityCalls.length > steps + 4, 8000, '刷了几步')
    await b.api('POST', `/api/activity/${self}/stop`)
    await until(() => b.app.memory.list().some((m) => /看了几个猫的视频/.test(m.text)), 8000, '总结进了记忆')
    await sleep(100)
    assert.ok(!b.agent.history(undefined, 200).some((m) => m.activityId === self), 'no unprompted remark in the chat')
    assert.ok(b.agent.history(undefined, 200).some((m) => m.activityId && m.activityId !== self), 'sessions she was asked for do talk')
    await b.patch({ human: { proactive: 'normal' } })
    await b.patch({ computer: { selfStart: false } })
    clock.t += 4 * 3600_000
    assert.equal(await b.activity.idleTick(), false)
  } finally {
    await b.stop()
    await mock.close()
  }
})

test('LAN access and pairing: switching it off shuts phones out at once, on lets them back', async (t) => {
  const ip = lanAddresses()[0]
  if (!ip) return t.skip('这台机器没有局域网地址')
  const mock = await startMock({ quiet: true })
  const b = await boot(tmp('of-set-lan-'), mock, { lanHost: true })
  const lan = (path: string, o: { method?: string; cookie?: string; body?: unknown } = {}) =>
    fetch(`http://${ip}:${b.srv.port}${path}`, {
      method: o.method ?? 'GET',
      headers: { 'content-type': 'application/json', ...(o.cookie ? { cookie: o.cookie } : {}) },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    })
  try {
    // default server.lan is false: not listening on the LAN until switched on
    assert.equal(b.app.config.get().server.lan, false)
    await assert.rejects(lan('/api/messages'), 'not listening on the LAN by default')
    assert.equal((await b.api('GET', '/api/pair')).j.url, null)

    assert.equal((await b.patch({ server: { lan: true } })).status, 200)
    assert.equal((await lan('/api/messages')).status, 401)
    const pin = (await b.api('GET', '/api/pair')).j.pin
    const paired = await lan('/api/pair', { method: 'POST', body: { pin } })
    assert.equal(paired.status, 200)
    const cookie = String(paired.headers.get('set-cookie')).split(';')[0]
    assert.equal((await lan('/api/messages', { cookie })).status, 200)

    assert.equal((await b.patch({ server: { lan: false } })).status, 200)
    await assert.rejects(lan('/api/messages', { cookie }), 'not listening on the LAN any more')
    assert.equal((await b.api('GET', '/api/boot')).status, 200, 'this computer still works')
    assert.equal((await b.api('GET', '/api/pair')).j.url, null)

    assert.equal((await b.patch({ server: { lan: true } })).status, 200)
    assert.equal((await lan('/api/messages', { cookie })).status, 200, 'the paired phone is back')
    assert.equal((await lan('/api/messages')).status, 401)
    assert.match((await b.api('GET', '/api/pair')).j.url, new RegExp(ip.replace(/\./g, '\\.')))
  } finally {
    await b.stop()
    await mock.close()
  }
})

test('chaos: many random setting changes while she replies and while she scrolls; then a restart — nothing lost, no crash', async () => {
  const mock = await startMock({ quiet: true })
  const home = tmp('of-set-chaos-')
  const clock = { t: day(15) }
  let b = await boot(home, mock, { clock, activityReply: (r) => J({ seen: '一只猫', say: r.messages.length % 3 ? [] : ['这猫好胖'], actions: [{ type: 'watch', seconds: 5 }] }) })
  let seed = 7
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)]
  try {
    await b.patch({ ui: { sound: false, notifications: false, showThinking: false, theme: 'dark', fontScale: 0.9 } })
    await b.api('POST', '/api/activity', { kind: 'douyin', goal: '' })
    const ops: (() => Promise<{ status: number }>)[] = [
      () => b.patch({ provider: pick([{ id: 'deepseek', baseUrl: mock.url }, { id: 'openai', baseUrl: mock.url, apiKey: 'k-o-1234567' }, { id: 'moonshot', baseUrl: mock.url, apiKey: 'k-m-1234567' }]) }),
      () => b.patch({ human: { thinking: pick(['off', 'low', 'medium', 'high']) } }),
      () => b.patch({ context: { maxTokens: pick([64_000, 128_000, 256_000, 512_000, 1_000_000]) } }),
      () => b.patch({ human: { typingSpeed: pick([2, 9, 30, -4, 1e9]), proactive: pick(['off', 'low', 'normal', 'high']) } }),
      () => b.patch({ human: { respectSleep: rnd() < 0.5 } }),
      () => b.patch({ tools: { approval: pick(['ask', 'auto']) } }),
      () => b.patch({ computer: { maxMinutes: pick([10, 30, 120]), selfStart: rnd() < 0.5 } }),
      () => b.patch({ computer: { enabled: rnd() < 0.8 } }),
      () => b.patch({ ui: { theme: pick(['light', 'dark', 'navy', 'system']) } }),
      () => b.patch(pick<unknown>([{ human: { typingSpeed: 'x' } }, { human: null }, { provider: { id: 'nope' } }, { tools: { workspace: '/' } }, { context: { maxTokens: null } }, '[]', { computer: { maxMinutes: {} } }])),
      () => b.api('PUT', '/api/knowledge', { level: pick(['kid', 'normal', 'ai', 'x']) }),
      () => b.api('PUT', '/api/persona', { text: pick(['', '你是一条懒洋洋的鱼。', '你是一只话多的鹦鹉。']) }),
      () => b.api('POST', '/api/activity', { kind: 'douyin', goal: '' }),
      () => b.api('POST', '/api/stop'),
    ]
    const statuses: number[] = []
    const chaos = (async () => {
      for (let i = 0; i < 160; i++) {
        const batch = Array.from({ length: 3 }, () => pick(ops)())
        for (const r of await Promise.all(batch)) statuses.push(r.status)
        await sleep(rnd() * 15)
      }
    })()
    for (let i = 0; i < 12; i++) {
      await b.api('POST', '/api/messages', { text: `第 ${i} 条消息`, images: [] })
      await sleep(40 + rnd() * 120)
    }
    await chaos
    assert.ok(statuses.every((s) => s === 200 || s === 400), `statuses: ${[...new Set(statuses)].join(',')}`)
    // settle on something sane and let her catch up
    await b.patch({ provider: { id: 'deepseek', baseUrl: mock.url }, context: { maxTokens: 256_000 } })
    await b.api('POST', '/api/messages', { text: '最后一条', images: [] })
    await until(() => unanswered(b) === 0, 20000, '都回完')
    await b.agent.idle()
    const errs = b.errors()
    assert.ok(errs.every((e) => CJK.test(e)), errs.join('|'))
    assert.ok(!errs.some((e) => /出了点问题|服务器出了点问题|请求被模型服务器拒绝/.test(e)), errs.join('|'))
    const history = b.agent.history(undefined, 200)
    const said = history.filter((m) => m.role === 'user').map((m) => m.text)
    assert.deepEqual(said, [...Array.from({ length: 12 }, (_, i) => `第 ${i} 条消息`), '最后一条'])
    const archived = (b.app.db.prepare('SELECT count(*) AS n FROM archive').get() as { n: number }).n
    const ui = (await b.api('GET', '/api/boot')).j.config.ui
    assert.deepEqual([ui.sound, ui.notifications, ui.showThinking, ui.fontScale], [false, false, false, 0.9])
    await b.stop()

    // a hand-broken value in the file on top, then start again on the same data
    const file = join(home, 'config.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    raw.human.typingSpeed = 'fast'
    raw.context.reserveTokens = -3
    writeFileSync(file, JSON.stringify(raw))
    b = await boot(home, mock, { clock, first: false })
    assert.equal(b.agent.ctx.repair(), 0, 'history valid after the restart')
    // nothing lost (her goodbye line from the activity that the shutdown stopped may come on top)
    const after = b.agent.history(undefined, 200).map((m) => m.id)
    assert.deepEqual(after.slice(0, history.length), history.map((m) => m.id))
    assert.equal(new Set(after).size, after.length)
    assert.ok((b.app.db.prepare('SELECT count(*) AS n FROM archive').get() as { n: number }).n >= archived)
    const c = b.app.config.get()
    assert.equal(c.human.typingSpeed, defaultConfig(home).human.typingSpeed)
    assert.ok(c.context.reserveTokens > 0)
    assert.equal(c.provider.apiKey, 'test')
    assert.deepEqual([c.ui.sound, c.ui.theme === 'dark' || c.ui.theme === 'light' || c.ui.theme === 'navy' || c.ui.theme === 'system'], [false, true])
    await b.say('重启以后还认得我吗')
    assert.equal(unanswered(b), 0)
    assert.deepEqual(b.errors(), [])
  } finally {
    await b.stop().catch(() => {})
    await mock.close()
  }
})
