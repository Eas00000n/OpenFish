// Round 4, her body at the level of what the model receives and over HTTP: a real agent, a real life on a fake clock,
// the mock model. With 饱食 low the note sent to the model says she is hungry; fed, it doesn't; chat care is one turn.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { openDb } from '../../src/core/db.ts'
import { startServer } from '../../src/core/server.ts'
import { createLife } from '../../src/life/index.ts'
import { DAY, MIN, rng } from '../../src/life/util.ts'
import { startMock } from '../mock-llm.ts'
import { stubMemory, stubRegistry, tmpHome } from './helpers.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor<T>(fn: () => T | undefined | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await sleep(30)
  }
}
const textOf = (c: any): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => p.text ?? '').join('') : '')

test('the model is told her body every turn; hungry at low 饱食, not after feeding; chat care is one card bubble and one turn; eat_or_drink within bounds; HTTP routes', async () => {
  const mock = await startMock({ quiet: true })
  const home = tmpHome('of-body-')
  const app = createBaseApp(home, { quiet: true })
  app.config.patch({ human: { debounceMs: 30, typingSpeed: 100, proactive: 'off' }, provider: { baseUrl: mock.url, apiKey: 'test' }, ui: { language: 'zh-CN' } })
  app.tools = stubRegistry()
  app.memory = stubMemory(app)
  const clock = { t: new Date(2026, 11, 14, 10, 0).getTime() }
  const life = createLife(app, { now: () => clock.t, random: rng(11) })
  app.life = life
  const agent = createAgent(app)
  app.agent = agent
  agent.start()
  const srv = await startServer(app, { port: 0, host: '127.0.0.1' })
  const base = `http://127.0.0.1:${srv.port}`
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: await r.json().catch(() => null) }
  }
  const events: any[] = []
  app.bus.on((e) => events.push(e))
  /** The chat request whose newest user message contains `s`. */
  const requestWith = (s: string) => waitFor(() => mock.requests.find((r) => r.body.messages?.at(-1)?.role === 'user' && textOf(r.body.messages.at(-1).content).includes(s)))
  try {
    // a lazy early riser, hatched over HTTP: she skips breakfast and gets hungry before lunch
    assert.equal((await api('POST', '/api/onboarding', { answers: { species: 'dafeifish', name: '小鱼', userName: '阿明', personality: { lazy: 95 }, sleep: 'early' } })).status, 200)
    assert.ok(app.tools.get('eat_or_drink'), 'the tool is there for 1:1 chats')
    clock.t += DAY
    for (; clock.t < new Date(2026, 11, 16).getTime() + 20 * DAY; clock.t += 10 * MIN) {
      const b = life.body!()
      if (b.fullness <= 22 && b.fullness >= 16 && !life.status().asleep) break
    }
    const hungry = life.body!()
    assert.ok(hungry.fullness <= 22, 'found a hungry moment in her day')

    // the panel (GET /api/status, /api/life/body) and the model get the same numbers
    const st = (await api('GET', '/api/status')).json
    assert.deepEqual([st.fullness, st.energy, st.affection, st.hunger], [hungry.fullness, hungry.energy, hungry.closeness, 100 - hungry.fullness])
    assert.deepEqual((await api('GET', '/api/life/body')).json, hungry)
    await agent.idle() // her hello after hatching
    await api('POST', '/api/messages', { text: '在干嘛呢' })
    const r1 = await requestWith('在干嘛呢')
    const m1 = textOf(r1.body.messages.at(-1).content)
    assert.ok(m1.includes(`身体：精力 ${hungry.energy}（`) && m1.includes(`饱食 ${hungry.fullness}（饿了）`) && m1.includes(`亲近 ${hungry.closeness}（`), m1)
    assert.match(m1, /你饿了：找机会自然地提一句想吃东西，别每条都说/)
    await waitFor(() => agent.history().some((m) => m.role === 'pet'))

    // fed from her room: no model call, a care event; the next note has the new number and no hunger
    const n0 = mock.requests.length
    const fed = await api('POST', '/api/life/care', { kind: 'food', item: 'rice', from: 'room' })
    assert.equal(fed.status, 200)
    assert.deepEqual([fed.json.outcome, fed.json.delta.fullness, fed.json.body.fullness], ['ate', 35, hungry.fullness + 35])
    assert.ok(events.some((e) => e.type === 'care' && e.care.id === fed.json.id))
    assert.ok(events.some((e) => e.type === 'status' && e.status.fullness === hungry.fullness + 35))
    await sleep(200)
    assert.equal(mock.requests.length, n0, 'room food makes no model call')
    await api('POST', '/api/messages', { text: '吃饱了没' })
    const m2 = textOf((await requestWith('吃饱了没')).body.messages.at(-1).content)
    assert.ok(m2.includes(`饱食 ${hungry.fullness + 35}（`), m2)
    assert.doesNotMatch(m2, /饿了|你饿/)
    assert.match(m2, new RegExp(`刚才阿明在房间里喂了你大白饭：饱食 ${hungry.fullness}→${hungry.fullness + 35}`))
    await waitFor(() => agent.history().filter((m) => m.role === 'pet').length >= 2)

    // handed over in the chat: a card bubble (stored with its care), exactly one turn, the result in that turn's note
    const before = life.body!()
    const n1 = mock.requests.length
    const drink = await api('POST', '/api/life/care', { kind: 'drink', item: 'monster', from: 'chat', clientId: 'c-1' })
    assert.equal(drink.json.outcome, 'drank')
    const r3 = await requestWith('（阿明递给你：魔爪🥫）')
    const m3 = textOf(r3.body.messages.at(-1).content)
    assert.match(m3, new RegExp(`喝了：精力 ${before.energy}→${Math.min(100, before.energy + 40)}`))
    await waitFor(() => agent.history().filter((m) => m.role === 'pet').length >= 3)
    await sleep(200)
    assert.equal(mock.requests.filter((r, i) => i >= n1 && r.body.messages?.at(-1)?.role === 'user').length, 1, 'one turn')
    const card = (await api('GET', '/api/messages')).json.find((m: any) => m.clientId === 'c-1')
    // the result is kept with the bubble, so the card still says what it did after a reload
    assert.deepEqual(card.care, { kind: 'drink', item: 'monster', name: '魔爪', emoji: '🥫', icon: '/art/care/monster.svg', outcome: 'drank', delta: drink.json.delta })
    assert.ok(drink.json.delta.energy > 0)
    assert.equal(drink.json.messageId, card.id)
    const row = app.db.prepare('SELECT care FROM bubbles WHERE id = ?').get(card.id) as { care: string }
    assert.equal(JSON.parse(row.care).item, 'monster')
    assert.equal(JSON.parse(row.care).outcome, 'drank')

    // she is offered something in plain words and decides to drink it: the model's amount, clamped, under the hour cap
    // (later that day, when the can of 魔爪 has worn off)
    clock.t += 6 * 60 * MIN + MIN
    const e0 = life.body!().energy
    assert.ok(e0 < 90 && !life.status().asleep, String(e0))
    await api('POST', '/api/messages', { text: '请你喝杯咖啡[mock:tool:eat_or_drink][mock:args:{"what":"咖啡","kind":"drink","fullness":0,"energy":80}]' })
    const toolMsg = await waitFor(() => mock.requests.map((r) => r.body.messages?.at(-1)).find((m: any) => m?.role === 'tool' && /咖啡/.test(textOf(m.content))))
    assert.match(textOf(toolMsg.content), new RegExp(`^吃了咖啡：精力 ${e0}→${Math.min(100, e0 + 50)}`)) // asked 80, at most 50
    assert.equal(life.body!().energy, Math.min(100, e0 + 50))
    assert.ok(events.some((e) => e.type === 'care' && e.care.from === 'model' && e.care.item === 'other' && e.care.name === '咖啡'))

    // a gift from the room while she is awake: a turn of its own, closeness up
    const g = await api('POST', '/api/life/care', { kind: 'gift', item: 'flower', from: 'room' })
    assert.deepEqual([g.json.outcome, g.json.delta.closeness], ['kept', 3])
    const m4 = textOf((await requestWith('（阿明送了你：一束花💐）')).body.messages.at(-1).content)
    assert.match(m4, /收下了：亲近 \d+→\d+，今天第一次收到这个/)
    assert.equal((await api('GET', '/api/life/care')).json.find((x: any) => x.id === 'flower').count, 1)

    // pokes, sleep times, weather and wardrobe answer; unknown things are 404/400
    assert.deepEqual((await api('POST', '/api/life/poke', { pokes: [{ part: 'head', ts: Date.now() }, { part: 'nose', ts: 1 }] })).json, { ok: true })
    const sl = (await api('GET', '/api/life/sleep')).json
    assert.ok(typeof sl.bed === 'string' && typeof sl.wake === 'string' && sl.source === 'hatch', JSON.stringify(sl))
    const bad = await api('PUT', '/api/life/sleep', { bed: '23:00', wake: '23:30' })
    assert.equal(bad.status, 400); assert.ok(bad.json.error)
    const ok = await api('PUT', '/api/life/sleep', { bed: '23:30', wake: '07:45' })
    assert.deepEqual([ok.status, ok.json.bed, ok.json.wake, ok.json.exact], [200, '23:30', '07:45', true])
    assert.equal((await api('GET', '/api/life/nope')).status, 404)
    assert.equal((await api('POST', '/api/life/care', { kind: 'food', item: 'unicorn', from: 'room' })).status, 400)
    assert.equal((await api('POST', '/api/life/care', { kind: 'cake' })).status, 400)
    assert.notEqual((await api('GET', '/api/weather')).status, 404)
    assert.notEqual((await api('GET', '/api/wardrobe')).status, 404)
  } finally {
    await srv.close?.()
    agent.stop()
    await mock.close()
  }
})

test('an old database without the care column opens, keeps its bubbles, gets the column; old builds still read it', () => {
  const home = tmpHome('of-oldbubbles-')
  const old = new DatabaseSync(join(home, 'openfish.db'))
  old.exec(`CREATE TABLE bubbles (id TEXT PRIMARY KEY, role TEXT, text TEXT, images TEXT, sticker TEXT, ts INTEGER, turn_id TEXT,
    proactive INTEGER DEFAULT 0, client_id TEXT, consumed INTEGER DEFAULT 1, thinking TEXT, activity_id TEXT);`)
  old.prepare('INSERT INTO bubbles(id, role, text, images, ts, turn_id) VALUES(?,?,?,?,?,?)').run('b1', 'user', '你好', '[]', 1, 't')
  old.close()
  const db = openDb(home)
  const cols = (db.prepare('PRAGMA table_info(bubbles)').all() as { name: string }[]).map((c) => c.name)
  assert.ok(cols.includes('care'))
  assert.equal((db.prepare('SELECT text FROM bubbles WHERE id = ?').get('b1') as { text: string }).text, '你好')
  // what an older build does: an INSERT with its own column list and SELECT *
  db.prepare('INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id, proactive, client_id, consumed, thinking, activity_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('b2', 'pet', '嗯', '[]', null, 2, 't', 0, null, 1, null, null)
  assert.equal((db.prepare('SELECT * FROM bubbles ORDER BY ts').all() as any[]).length, 2)
  db.close()
  // opening again does not add it twice
  openDb(home).close()
})
