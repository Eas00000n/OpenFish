import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Activity } from '../../src/types.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { createHub, type CoreHub, type HubOptions, type PetFactory } from '../../src/core/hub.ts'
import { startServer } from '../../src/core/server.ts'
import { startMock, type MockServer } from '../mock-llm.ts'
import { echoTool, stubLife, stubMemory, stubRegistry, tmpHome } from './helpers.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A pet with stub life/memory and the real agent; `broken` ids throw like a corrupt database would. */
function factory(o: { broken?: Set<string>; started?: string[]; stopped?: string[]; activity?: boolean } = {}): PetFactory {
  return ({ dir, petId, config }) => {
    if (o.broken?.has(petId)) throw new Error('database disk image is malformed')
    const app = createBaseApp(dir, { quiet: true, config, petId })
    app.tools = stubRegistry()
    app.memory = stubMemory(app)
    const life = stubLife()
    const name = `鱼${petId}`
    life.profile = () => ({ name, species: '鱼', avatar: '', tagline: '', userName: '小明', bornAt: 0 })
    life.persona = () => `你是${name}。`
    app.life = life
    if (o.activity) {
      let cur: Activity | null = null
      app.activity = {
        current: () => cur,
        start: async (a) => (cur = { id: 'a-' + petId, kind: a.kind, title: '刷抖音', goal: a.goal, state: 'running', note: '', remarks: 0, startedAt: Date.now() }),
        stop: async () => void (cur = cur && { ...cur, state: 'stopped' }),
        resume: async () => {},
        onUserMessage: () => {},
      }
    }
    const agent = createAgent(app)
    app.agent = agent
    app.tools.register(echoTool)
    agent.start()
    o.started?.push(petId)
    return {
      app,
      async stop() {
        await agent.shutdown()
        app.db.close()
        o.stopped?.push(petId)
      },
    }
  }
}

function hubWith(home: string, mock: MockServer | null, opts: Partial<HubOptions> & { f?: Parameters<typeof factory>[0] } = {}): CoreHub {
  const hub = createHub(home, { makePet: factory(opts.f), ...opts })
  hub.config.patch({ human: { debounceMs: 30 }, ...(mock ? { provider: { baseUrl: mock.url, apiKey: 'test' } } : {}) })
  hub.start()
  return hub
}

test('pets: create, settings split, order, mute, unread, remove to the trash, restart restores all', async () => {
  const mock = await startMock({ quiet: true })
  const home = tmpHome('of-hub-')
  const started: string[] = [], stopped: string[] = []
  let hub = hubWith(home, mock, { f: { started, stopped } })
  try {
    assert.deepEqual(hub.pets.ids(), ['main'])
    const a = await hub.pets.create()
    const b = await hub.pets.create()
    assert.equal(a.onboarded, false)
    assert.deepEqual(hub.pets.ids(), ['main', a.id, b.id])
    assert.ok(existsSync(join(home, 'pets', a.id, 'openfish.db')))
    // each pet has its own human/context settings, the shared ones are shared
    hub.pet(a.id).config.patch({ human: { typingSpeed: 42 }, context: { maxTokens: 64_000 }, ui: { fontScale: 1.3 } })
    assert.equal(hub.pet(a.id).config.get().human.typingSpeed, 42)
    assert.notEqual(hub.pet('main').config.get().human.typingSpeed, 42)
    assert.equal(hub.pet('main').config.get().ui.fontScale, 1.3)
    assert.equal(hub.pet(b.id).config.get().context.maxTokens, 256_000)
    assert.equal(JSON.parse(readFileSync(join(home, 'pets', a.id, 'config.json'), 'utf8')).human.typingSpeed, 42)
    assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).ui.fontScale, 1.3)
    assert.equal(JSON.parse(readFileSync(join(home, 'pets', a.id, 'config.json'), 'utf8')).provider, null, 'no key in a pet file')
    assert.ok(!readFileSync(join(home, 'pets', a.id, 'config.json'), 'utf8').includes('test'))
    // her own model: the shared key of that provider, nothing written to the shared config
    hub.pets.patch(b.id, { provider: { id: 'deepseek', model: 'deepseek-v4-pro', thinking: 'high' } })
    assert.equal(hub.pet(b.id).config.get().provider.model, 'deepseek-v4-pro')
    assert.equal(hub.pet(b.id).config.get().human.thinking, 'high')
    assert.equal(hub.pet('main').config.get().provider.model, 'deepseek-flash')
    assert.equal(hub.pet(b.id).config.get().provider.apiKey, 'test')
    // order and mute
    hub.pets.patch(b.id, { order: 0, muted: true })
    assert.deepEqual(hub.pets.ids(), [b.id, 'main', a.id])
    assert.equal(hub.pets.summary(b.id)!.muted, true)
    // unread: her replies count until the chat is read; ?pet= reaches the right pet
    hub.pet(a.id).agent.send({ text: '你好', images: [] })
    await sleep(100)
    await (hub.pet(a.id).agent as any).idle()
    await sleep(50)
    assert.ok(hub.pets.summary(a.id)!.unread > 0)
    assert.equal(hub.pets.summary(a.id)!.lastMessage!.role, 'pet')
    assert.equal(hub.pets.summary('main')!.unread, 0)
    assert.equal(hub.pets.read(a.id).unread, 0)
    // remove: stopped first, out of rooms, folder in the trash
    await hub.pets.remove(a.id)
    assert.ok(stopped.includes(a.id))
    assert.ok(!existsSync(join(home, 'pets', a.id, 'openfish.db')))
    const trash = readdirSync(join(home, 'trash'))
    assert.equal(trash.length, 1)
    assert.ok(existsSync(join(home, 'trash', trash[0], 'openfish.db')))
    assert.throws(() => hub.pet(a.id), /没有这条鱼/)
    // restart: the same pets in the same order, mute and her own model kept
    await hub.shutdown()
    hub = hubWith(home, mock)
    assert.deepEqual(hub.pets.ids(), [b.id, 'main'])
    assert.equal(hub.pets.summary(b.id)!.muted, true)
    assert.equal(hub.pet(b.id).config.get().provider.model, 'deepseek-v4-pro')
    assert.equal(hub.pet(b.id).config.get().human.typingSpeed, 9)
    // main can go when another pet exists; its files move, the shared config stays; the last pet stays
    await hub.pets.remove('main')
    assert.ok(!existsSync(join(home, 'openfish.db')))
    assert.ok(existsSync(join(home, 'config.json')))
    assert.equal(hub.defaultPet(), b.id)
    await assert.rejects(hub.pets.remove(b.id), /最后一条/)
  } finally {
    await hub.shutdown()
    await mock.close()
  }
})

test('pets: at most 12; a broken pet does not take the others down', async () => {
  const home = tmpHome('of-hub-')
  let hub = hubWith(home, null)
  const ids: string[] = []
  for (let i = 0; i < 11; i++) ids.push((await hub.pets.create()).id)
  await assert.rejects(hub.pets.create(), /最多同时养 12 条/)
  await hub.shutdown()
  // corrupt data of one pet: listed with the reason, the others work
  hub = hubWith(home, null, { f: { broken: new Set([ids[3]]) } })
  try {
    const list = hub.pets.list()
    assert.equal(list.length, 12)
    assert.match(list.find((p) => p.id === ids[3])!.broken!, /打不开/)
    assert.throws(() => hub.pet(ids[3]), /打不开/)
    assert.ok(hub.pet(ids[4]))
    // a bad pet config file falls back to defaults
    writeFileSync(join(home, 'pets', ids[5], 'config.json'), '{not json')
    await hub.shutdown()
    hub = hubWith(home, null)
    assert.equal(hub.pet(ids[5]).config.get().human.typingSpeed, 9)
  } finally {
    await hub.shutdown()
  }
})

test('sleeping pets: dormant ones are not loaded, wake when needed, go back to sleep', async () => {
  const home = tmpHome('of-hub-')
  let t = Date.now()
  const started: string[] = [], stopped: string[] = []
  let hub = hubWith(home, null, { now: () => t })
  const ids: string[] = []
  for (let i = 0; i < 10; i++) ids.push((await hub.pets.create()).id)
  await hub.shutdown()
  t += 4 * 24 * 3600_000 // four days later, nobody talked to them
  hub = hubWith(home, null, { now: () => t, f: { started, stopped }, random: () => 0.99 })
  try {
    assert.deepEqual(started, ['main'], 'only main is loaded')
    assert.equal(hub.pets.list().filter((p) => p.awake).length, 1)
    assert.equal(hub.pets.list().length, 11)
    hub.pet(ids[0]) // opened by the user
    assert.deepEqual(started, ['main', ids[0]])
    t += 31 * 60_000
    await hub.sweep()
    assert.deepEqual(stopped, [ids[0]], 'unused again: asleep')
    // a reminder that is due wakes her
    const db = new (await import('node:sqlite')).DatabaseSync(join(home, 'pets', ids[1], 'openfish.db'))
    db.exec("CREATE TABLE IF NOT EXISTS reminders(id text primary key, due integer not null, text text not null, repeat text not null default 'none', created integer not null, state text not null default 'pending', tries integer not null default 0, fired integer)")
    db.prepare('INSERT INTO reminders(id, due, text, created) VALUES(?,?,?,?)').run('r1', t + 60_000, '喝水', t)
    db.close()
    await hub.sweep()
    assert.ok(hub.pets.awake(ids[1]))
  } finally {
    await hub.shutdown()
  }
})

test('proactive messages: spread over all pets, reminders always go out, dormant pets rarely', async () => {
  const mock = await startMock({ quiet: true })
  const home = tmpHome('of-hub-')
  let t = Date.now()
  const hub = hubWith(home, mock, { now: () => t })
  try {
    const a = (await hub.pets.create()).id
    const first = await hub.pet('main').agent.proactive('你想找小明聊聊天')
    assert.ok(first.length > 0)
    assert.deepEqual(await hub.pet(a).agent.proactive('你想找小明聊聊天'), [], 'too soon after another pet')
    assert.ok((await hub.pet(a).agent.proactive('【提醒到点】你答应过提醒ta喝水。这条一定要说，不要 SKIP。')).length > 0)
    // reminders in every language get through (the marker is translated)
    for (const ins of ['[Reminder due] You promised to remind them to drink water.', '【提醒到點】你答應過提醒ta喝水。']) assert.equal(hub.mayProactive(a, ins), true, ins)
    t += 21 * 60_000
    assert.equal(hub.mayProactive(a, 'x'), true)
    t += 4 * 24 * 3600_000 // a is dormant now
    hub.db.prepare('INSERT INTO proactive(ts, pet_id) VALUES(?,?)').run(t - 24 * 3600_000, a)
    assert.equal(hub.mayProactive(a, 'x'), false, 'a dormant pet spoke yesterday')
    let n = 0
    for (let i = 0; i < 8; i++) hub.db.prepare('INSERT INTO proactive(ts, pet_id) VALUES(?,?)').run(t - 3600_000 - i, 'main'), n++
    t += 30 * 60_000
    assert.equal(hub.mayProactive('main', 'x'), false, 'daily cap over all pets')
  } finally {
    await hub.shutdown()
    await mock.close()
  }
})

test('one browser window: a second pet hears who is using it', async () => {
  const home = tmpHome('of-hub-')
  const hub = hubWith(home, null, { f: { activity: true } })
  try {
    const a = (await hub.pets.create()).id
    await hub.pet('main').activity!.start({ kind: 'douyin', goal: '' })
    assert.equal(hub.windowOwner()!.petId, 'main')
    await assert.rejects(hub.pet(a).activity!.start({ kind: 'douyin', goal: '' }), /鱼main正在用浏览器窗口/)
    await hub.pet('main').activity!.stop()
    await hub.pet(a).activity!.start({ kind: 'douyin', goal: '' })
    assert.equal(hub.windowOwner()!.petId, a)
  } finally {
    await hub.shutdown()
  }
})

test('HTTP: ?pet= on pet endpoints, pets endpoints, events carry the pet id', async () => {
  const mock = await startMock({ quiet: true })
  const home = tmpHome('of-hub-')
  const hub = hubWith(home, mock)
  const srv = await startServer(hub, { port: 0, host: '127.0.0.1' })
  const base = `http://localhost:${srv.port}`
  const api = async (m: string, p: string, b?: unknown) => {
    const r = await fetch(base + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined })
    return { status: r.status, json: await r.json().catch(() => null) }
  }
  const events: any[] = []
  const ac = new AbortController()
  void (async () => {
    try {
      const r = await fetch(base + '/api/events', { signal: ac.signal })
      const dec = new TextDecoder()
      for await (const chunk of r.body as any) for (const line of dec.decode(chunk).split('\n')) if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
    } catch {}
  })()
  try {
    const egg = (await api('POST', '/api/pets')).json
    assert.equal((await api('GET', '/api/pets')).json.length, 2)
    const boot = (await api('GET', `/api/boot?pet=${egg.id}`)).json
    assert.equal(boot.pet, egg.id)
    assert.equal(boot.version, 3)
    assert.equal(boot.pets.length, 2)
    assert.ok(['zh-CN', 'zh-TW', 'en'].includes(boot.language))
    assert.equal((await api('GET', '/api/boot?pet=nope')).status, 404)
    await api('POST', `/api/messages?pet=${egg.id}`, { text: '你好' })
    await sleep(300)
    await (hub.pet(egg.id).agent as any).idle()
    await sleep(400)
    assert.equal((await api('GET', `/api/messages?pet=${egg.id}`)).json.length >= 2, true)
    assert.equal((await api('GET', '/api/messages')).json.length, 0, 'main saw nothing')
    assert.ok(events.some((e) => e.type === 'message' && e.petId === egg.id && e.message.role === 'pet'))
    assert.ok(events.some((e) => e.type === 'pets'))
    assert.equal((await api('PATCH', `/api/pets/${egg.id}`, { muted: true })).json.muted, true)
    assert.equal((await api('POST', `/api/pets/${egg.id}/read`)).json.unread, 0)
    assert.equal((await api('PATCH', `/api/settings?pet=${egg.id}`, { human: { typingSpeed: 30 } })).json.human.typingSpeed, 30)
    assert.notEqual((await api('GET', '/api/settings')).json.human.typingSpeed, 30)
    assert.equal((await api('PATCH', '/api/settings', { ui: { language: 'en' } })).json.ui.language, 'en')
    assert.equal((await api('PATCH', '/api/settings', { ui: { language: 'xx' } })).status, 400)
    assert.equal((await api('GET', '/api/rooms')).status, 503)
    assert.equal((await api('DELETE', `/api/pets/${egg.id}`)).status, 200)
    assert.equal((await api('GET', `/api/messages?pet=${egg.id}`)).status, 404)
    assert.equal((await api('DELETE', '/api/pets/main')).status, 400)
  } finally {
    ac.abort()
    await srv.close()
    await hub.shutdown()
    await mock.close()
  }
})

