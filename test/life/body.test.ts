// Her body (SPEC4 §1–2): one source for the panel and the note, boosts, bands, menu, every care outcome, gifts, pokes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CareEvent, ChatMessage, MemoryItem } from '../../src/types.ts'
import { fakeApp } from './fake-app.ts'
import { band, bandsOf } from '../../src/life/bands.ts'
import { bodyNote } from '../../src/life/lang/body.ts'
import { MENU, petMenu } from '../../src/life/feed.ts'
import { DAY, HOUR, MIN } from '../../src/life/util.ts'

/** A fake app with a hatched pet, a chat that records what is sent, and a small memory. */
async function pet(o: { seed?: number; answers?: Record<string, unknown> } = {}) {
  const f = fakeApp({ seed: o.seed ?? 7 })
  await f.life.hatch({ species: 'dafeifish', name: '小鱼', userName: '阿明', ...(o.answers ?? {}) })
  const sent: { text: string; care?: unknown; clientId?: string }[] = []
  ;(f.app.agent as any).send = (m: any): ChatMessage => {
    sent.push(m)
    return { id: 'b' + sent.length, role: 'user', text: m.text, images: [], ts: f.clock.t, turnId: '', ...(m.care ? { care: m.care } : {}) }
  }
  const mems: MemoryItem[] = []
  ;(f.app as any).memory = {
    list: () => mems,
    add: (m: any) => { const it = { id: 'm' + (mems.length + 1), confidence: 1, createdAt: f.clock.t, updatedAt: f.clock.t, pinned: false, source: [], ...m }; mems.push(it); return it },
    update: (id: string, p: any) => { const it = mems.find(x => x.id === id)!; Object.assign(it, p); return it },
  }
  const cares = () => f.events.filter(e => e.type === 'care').map(e => (e as { care: CareEvent }).care)
  return { ...f, sent, mems, cares }
}
type Pet = Awaited<ReturnType<typeof pet>>

/** First time (10-minute steps) from the clock on where `ok` holds. */
function findTime(f: Pet, ok: () => boolean, days = 30): number {
  const start = f.clock.t
  for (let t = start; t < start + days * DAY; t += 10 * MIN) {
    f.clock.t = t
    if (ok()) return t
  }
  throw new Error('no such time')
}
const nearMeal = (f: Pet, t: number) => f.life.plan(t).blocks.some(b => b.meal && t >= b.start - 40 * MIN && t < b.end)
/** A lazy early riser skips breakfast: hungry late in the morning, well before lunch. */
const LAZY = { personality: { lazy: 95 }, sleep: 'early' }
const awake = (f: Pet) => !f.life.status().asleep
const setBoosts = (f: Pet, v: unknown) => f.app.db.prepare('insert or replace into life_kv(k, v) values(?, ?)').run('boosts', JSON.stringify(v))

test('bands: edges as in the spec', () => {
  assert.deepEqual([15, 16, 30, 31, 69, 70, 91, 92].map(v => band('fullness', v)), ['very_low', 'low', 'low', 'mid', 'mid', 'high', 'high', 'very_high'])
  assert.deepEqual([12, 13, 25, 26, 59, 60, 84, 85].map(v => band('energy', v)), ['very_low', 'low', 'low', 'mid', 'mid', 'high', 'high', 'very_high'])
  assert.deepEqual([24, 25, 44, 45, 64, 65, 84, 85].map(v => band('closeness', v)), ['very_low', 'low', 'low', 'mid', 'mid', 'high', 'high', 'very_high'])
})

test('the note: numbers and words always, a behaviour hint only at 30, 15, 92 and low energy/closeness (3 languages)', () => {
  const at = (fullness: number, energy = 62, closeness = 71) => bodyNote('zh-CN', { energy, fullness, closeness, bands: bandsOf({ energy, fullness, closeness }) }, '阿明')
  assert.equal(at(50), '身体：精力 62（精神不错），饱食 50（不饿），亲近 71（很亲近）。')
  assert.equal(at(50, 50), '身体：精力 50（还行），饱食 50（不饿），亲近 71（很亲近）。')
  assert.match(at(30), /饱食 30（饿了）[\s\S]*你饿了：找机会自然地提一句想吃东西/)
  assert.match(at(20), /饱食 20（饿了），亲近 71（很亲近）。\n你饿了/)
  assert.match(at(15), /饱食 15（饿得没力气）[^\n]*\n饿得没力气，有点烦，话少，会直说想吃东西/)
  assert.match(at(92), /饱食 92（撑了）[^\n]*\n吃撑了，不想再吃，给吃的会推掉/)
  assert.doesNotMatch(at(31), /\n/)
  assert.doesNotMatch(at(91), /\n/)
  assert.match(at(50, 20), /有点累，回得懒一点/)
  assert.match(at(50, 10), /困得不行/)
  assert.match(at(50, 62, 20), /跟阿明有点生分/)
  assert.ok(at(20).split('\n').length <= 2)
  const en = bodyNote('en', { energy: 62, fullness: 20, closeness: 71, bands: bandsOf({ energy: 62, fullness: 20, closeness: 71 }) }, 'Sam')
  assert.match(en, /fullness 20 \(hungry\)[\s\S]*You're hungry/)
  const tw = bodyNote('zh-TW', { energy: 62, fullness: 20, closeness: 71, bands: bandsOf({ energy: 62, fullness: 20, closeness: 71 }) }, '阿明')
  assert.match(tw, /身體：精力 62（精神不錯），飽食 20（餓了）[\s\S]*你餓了/)
})

test('status, body and the note show the same numbers', async () => {
  const f = await pet()
  for (const h of [9, 13, 17, 21]) {
    f.clock.t = new Date(2026, 11, 15, h, 7).getTime()
    const b = f.life.body!(), s = f.life.status(), note = f.life.nowNote()
    assert.equal(s.energy, b.energy); assert.equal(s.fullness, b.fullness); assert.equal(s.hunger, 100 - b.fullness); assert.equal(s.affection, b.closeness)
    assert.ok(note.includes(`精力 ${b.energy}（`) && note.includes(`饱食 ${b.fullness}（`) && note.includes(`亲近 ${b.closeness}（`), note)
  }
  // no 「有点饿」「有点困」 extras any more: the body line says it
  assert.doesNotMatch(f.life.nowNote(), /有点饿|有点困/)
})

test('hungry by her own day: at 饱食 ≤ 30 the note says she is hungry in words and numbers; after feeding it does not', async () => {
  const f = await pet({ seed: 11, answers: LAZY })
  const t = findTime(f, () => { const b = f.life.body!(); return b.fullness <= 25 && b.fullness >= 16 && awake(f) })
  const before = f.life.body!()
  const n1 = f.life.nowNote()
  assert.ok(n1.includes(`饱食 ${before.fullness}（饿了）`), n1)
  assert.match(n1, /你饿了：找机会自然地提一句想吃东西/)
  const ev = await f.life.care!({ kind: 'food', item: 'rice', from: 'room' })
  assert.equal(ev.outcome, 'ate')
  assert.equal(ev.delta.fullness, 35) // her favourite: 25 × 1.4
  assert.equal(f.clock.t, t)
  const n2 = f.life.nowNote()
  assert.ok(n2.includes(`饱食 ${before.fullness + 35}（`), n2)
  assert.doesNotMatch(n2, /饿了|你饿/)
  assert.match(n2, new RegExp(`刚才阿明在房间里喂了你大白饭：饱食 ${before.fullness}→${before.fullness + 35}`))
  assert.equal(f.sent.length, 0) // room food: no chat turn
  assert.doesNotMatch(f.life.nowNote(), /喂了你/) // said once
})

test('boosts: a fullness boost lasts until the end of her next meal, energy fades over 6 hours, dropped after 24 h', async () => {
  const f = await pet()
  const t0 = findTime(f, () => { const t = f.clock.t, bl = f.life.plan(t).blocks
    return awake(f) && f.life.body!().fullness < 60 && f.life.body!().energy < 70 && !bl.some(b => b.meal && t >= b.start && t < b.end) && bl.some(b => b.meal && b.start > t + HOUR) })
  const planned = (t: number) => { const keep = f.clock.t; f.clock.t = t; setBoosts(f, []); const b = f.life.body!(); f.clock.t = keep; return b }
  const meal = f.life.plan(t0).blocks.find(b => b.meal && b.end > t0)!
  const p0 = planned(t0)
  setBoosts(f, [{ at: t0, fullness: 20, energy: 30 }])
  f.clock.t = t0
  assert.equal(f.life.body!().fullness, p0.fullness + 20)
  assert.equal(f.life.body!().energy, p0.energy + 30)
  // half way through the fade: half the energy
  const mid = t0 + 3 * HOUR
  const pm = planned(mid); setBoosts(f, [{ at: t0, fullness: 20, energy: 30 }]); f.clock.t = mid
  assert.equal(f.life.body!().energy, Math.min(100, pm.energy + 15))
  // just before the meal ends the food still counts; right after it, only the planned day
  for (const [t, extra] of [[meal.end - MIN, 20], [meal.end + MIN, 0]] as const) {
    const p = planned(t); setBoosts(f, [{ at: t0, fullness: 20, energy: 30 }]); f.clock.t = t
    assert.equal(f.life.body!().fullness, Math.min(100, p.fullness + extra), `at ${new Date(t)}`)
  }
  const late = t0 + 6 * HOUR + MIN
  const pl = planned(late); setBoosts(f, [{ at: t0, fullness: 20, energy: 30 }]); f.clock.t = late
  assert.equal(f.life.body!().energy, pl.energy)
  // a care call drops old boosts from storage
  f.clock.t = t0 + 25 * HOUR
  await f.life.care!({ kind: 'drink', item: 'milk', from: 'room' })
  const stored = JSON.parse((f.app.db.prepare("select v from life_kv where k='boosts'").get() as { v: string }).v)
  assert.ok(stored.every((b: { at: number }) => b.at > t0))
})

test('menu: love from her sheet, her favourite first when it is not on the menu, names in the page language', async () => {
  const fish = await pet()
  const m = fish.life.careMenu!()
  assert.equal(m.length, MENU.length) // 大白饭 is on the menu: no extra item
  const rice = m.find(x => x.id === 'rice')!
  assert.deepEqual([rice.love, rice.fullness, rice.icon], [2, 35, '/art/care/rice.svg'])
  assert.equal(m.find(x => x.id === 'coriander')!.love, -1)
  assert.equal(m.find(x => x.id === 'chestnut')!.fullness, 8) // love 0: ×0.8
  assert.deepEqual(m.find(x => x.id === 'monster')!, { id: 'monster', kind: 'drink', name: '魔爪', emoji: '🥫', icon: '/art/care/monster.svg', love: 0, fullness: 2, energy: 40 })
  assert.equal(m.find(x => x.id === 'flower')!.count, 0)
  // a favourite that is not on the menu comes first, with its emoji from the hatch choices
  const hot = petMenu({ food: '火锅', foods: ['糖炒栗子'], dislikes: ['苦瓜'] }, () => '🍲')
  assert.deepEqual([hot[0].id, hot[0].emoji, hot[0].petLove, hot[0].name['zh-CN']], ['fav', '🍲', 2, '火锅'])
  assert.equal(hot.find(x => x.id === 'chestnut')!.petLove, 1) // something she likes: at least 1
  assert.equal(hot.find(x => x.id === 'rice')!.petLove, 1)
  const typed = petMenu({ food: '妈妈做的红烧肉', foods: [], dislikes: ['香菜', '烤红薯'] })
  assert.deepEqual([typed[0].id, typed[0].emoji], ['fav', '🍱'])
  assert.equal(typed.find(x => x.id === 'yam')!.petLove, -1) // she won't eat it
  // a pet from a hatch with a picked food
  const hp = await pet({ answers: { food: '火锅' } })
  const hm = hp.life.careMenu!()
  assert.deepEqual([hm[0].id, hm[0].name, hm[0].love, hm[0].fullness, hm[0].icon], ['fav', '火锅', 2, 35, undefined])
})

test('outcomes: dislike, full, a drink when wide awake, asleep, hourly caps', async () => {
  const f = await pet({ seed: 11, answers: LAZY })
  findTime(f, () => awake(f) && f.life.body!().fullness <= 21)
  const t = f.clock.t
  const p = f.life.body!()
  const dis = await f.life.care!({ kind: 'food', item: 'coriander', from: 'room' })
  assert.equal(dis.outcome, 'dislike'); assert.deepEqual(dis.delta, {}); assert.equal(dis.love, -1)
  // two bowls of her favourite: +70, the hour's fullness cap
  assert.equal((await f.life.care!({ kind: 'food', item: 'rice', from: 'room' })).delta.fullness, 35)
  assert.equal((await f.life.care!({ kind: 'food', item: 'rice', from: 'room' })).delta.fullness, 35)
  assert.equal(f.life.body!().fullness, p.fullness + 70)
  assert.ok(f.life.body!().fullness < 92)
  const cookie = await f.life.care!({ kind: 'food', item: 'cookie', from: 'room' })
  assert.equal(cookie.outcome, 'declined'); assert.deepEqual(cookie.delta, {})
  assert.match(f.life.nowNote(), /这一会儿吃得太多了，你没吃/)
  // an hour later she can eat again; once she is at 92 or more: full
  f.clock.t = t + HOUR + MIN
  setBoosts(f, [{ at: t, fullness: 100, energy: 0 }])
  assert.ok(f.life.body!().fullness >= 92)
  assert.equal((await f.life.care!({ kind: 'food', item: 'yam', from: 'room' })).outcome, 'full')
  assert.match(f.life.nowNote(), /想喂你烤红薯，你吃不下了/)
  // a sip of something small still goes down when full (fullness ≤ 3): a drink is judged by energy
  assert.equal((await f.life.care!({ kind: 'drink', item: 'coffee', from: 'room' })).outcome, 'drank')
  // energy: +60 an hour from drinks, and a drink when energy ≥ 95 is 'full'
  f.clock.t = t + 3 * HOUR
  setBoosts(f, [])
  findTime(f, () => awake(f) && f.life.body!().energy <= 40)
  const e0 = f.life.body!().energy
  const m1 = await f.life.care!({ kind: 'drink', item: 'monster', from: 'room' })
  assert.equal(m1.outcome, 'drank'); assert.equal(m1.delta.energy, 40)
  const m2 = await f.life.care!({ kind: 'drink', item: 'monster', from: 'room' })
  assert.equal(m2.delta.energy, 20) // only 20 left under the cap
  assert.equal(f.life.body!().energy, e0 + 60)
  const m3 = await f.life.care!({ kind: 'drink', item: 'cola', from: 'room' })
  assert.ok(m3.outcome === 'declined' || m3.outcome === 'full', m3.outcome)
  setBoosts(f, [{ at: f.clock.t - 2 * HOUR, fullness: 0, energy: 100 }])
  assert.ok(f.life.body!().energy >= 95)
  assert.equal((await f.life.care!({ kind: 'drink', item: 'milk', from: 'room' })).outcome, 'full')
  // asleep: food is left beside her, nothing changes; the next note says so
  setBoosts(f, [])
  findTime(f, () => f.life.status().asleep)
  const before = f.life.body!()
  const s = await f.life.care!({ kind: 'food', item: 'rice', from: 'room' })
  assert.equal(s.outcome, 'asleep'); assert.deepEqual(s.delta, {}); assert.deepEqual(f.life.body!(), before)
  assert.match(f.life.nowNote(), /你睡着的时候阿明在你旁边放了大白饭/)
  assert.equal(f.sent.length, 0) // nothing from the room's food made a chat turn
  // every care made a 'care' event for the room stage
  assert.equal(f.cares().length, 11)
})

test('gifts: closeness +3 for the first of a kind a day, +1 for repeats, at most +8 a day; the clock is refused; 6 in 30 s is many', async () => {
  const f = await pet()
  findTime(f, () => awake(f))
  const c0 = f.life.body!().closeness
  const g1 = await f.life.care!({ kind: 'gift', item: 'flower', from: 'room' })
  assert.equal(g1.outcome, 'kept'); assert.equal(g1.delta.closeness, 3)
  const g2 = await f.life.care!({ kind: 'gift', item: 'flower', from: 'room' })
  assert.equal(g2.delta.closeness, 1)
  const clock = await f.life.care!({ kind: 'gift', item: 'clock', from: 'room' })
  assert.equal(clock.outcome, 'declined'); assert.deepEqual(clock.delta, {})
  for (const id of ['pen', 'tape', 'cat', 'game']) await f.life.care!({ kind: 'gift', item: id, from: 'room' })
  assert.equal(f.life.body!().closeness, c0 + 8) // 3 + 1 + 3 + 1 (cap 8)
  const all = f.cares().filter(c => c.kind === 'gift' && c.outcome !== 'declined')
  assert.equal(all.findIndex(c => c.many), 5) // the 6th within 30 s
  assert.equal(f.life.careMenu!().find(x => x.id === 'flower')!.count, 2)
  // an awake gift from the room is a chat turn too: a card bubble the model reads
  assert.equal(f.sent[0].text, '（阿明送了你：一束花💐）')
  assert.deepEqual(f.sent[0].care, { kind: 'gift', item: 'flower', name: '一束花', emoji: '💐', icon: '/art/care/flower.svg', outcome: 'kept', delta: { closeness: 3 } })
  assert.equal(g1.messageId, 'b1')
  // the next day the counters start again
  f.clock.t += DAY
  findTime(f, () => awake(f), 2)
  assert.equal((await f.life.care!({ kind: 'gift', item: 'flower', from: 'room' })).delta.closeness, 3)
})

test('gift memory: one per gift and day, the count goes up; asleep gifts still count and wait for the next note', async () => {
  const f = await pet()
  findTime(f, () => awake(f))
  await f.life.care!({ kind: 'gift', item: 'flower', from: 'chat' })
  assert.equal(f.mems.length, 1)
  assert.equal(f.mems[0].kind, 'event'); assert.equal(f.mems[0].importance, 5)
  assert.match(f.mems[0].text, /^\d+月\d+日阿明送了我一束花$/)
  await f.life.care!({ kind: 'gift', item: 'flower', from: 'room' })
  await f.life.care!({ kind: 'gift', item: 'flower', from: 'room' })
  assert.equal(f.mems.length, 1)
  assert.match(f.mems[0].text, /阿明送了我 3 束花$/)
  await f.life.care!({ kind: 'gift', item: 'cat', from: 'room' })
  assert.equal(f.mems.length, 2)
  assert.match(f.mems[1].text, /送了我一只猫咪玩偶$/)
  findTime(f, () => f.life.status().asleep)
  const sentBefore = f.sent.length
  const c0 = f.life.body!().closeness
  const g = await f.life.care!({ kind: 'gift', item: 'pen', from: 'room' })
  assert.equal(g.outcome, 'asleep'); assert.ok((g.delta.closeness ?? 0) > 0 || f.life.body!().closeness === c0)
  assert.equal(f.sent.length, sentBefore) // no chat turn while she sleeps
  assert.match(f.life.nowNote(), /你睡着的时候阿明送了你钢笔🖋️，放在枕头边了/)
})

test('chat care: a card bubble she reads in her language, the result rides on that turn\'s note', async () => {
  const f = await pet()
  findTime(f, () => awake(f) && f.life.body!().fullness < 60)
  const b = f.life.body!()
  const ev = await f.life.care!({ kind: 'food', item: 'rice', from: 'chat', clientId: 'c1' })
  assert.equal(f.sent.length, 1)
  assert.deepEqual(f.sent[0], { text: '（阿明递给你：大白饭🍚）', images: [], clientId: 'c1', care: { kind: 'food', item: 'rice', name: '大白饭', emoji: '🍚', icon: '/art/care/rice.svg', outcome: 'ate', delta: { fullness: 35, closeness: 1 } } })
  assert.equal(ev.messageId, 'b1')
  assert.match(f.life.nowNote(), new RegExp(`吃了：饱食 ${b.fullness}→${b.fullness + 35}，你最爱吃的`))
  await f.life.care!({ kind: 'food', item: 'melon', from: 'chat' })
  assert.match(f.life.nowNote(), /没吃：你不吃这个/)
  // an English pet reads English
  const e = await pet({ answers: { lang: 'en' } })
  findTime(e, () => awake(e))
  await e.life.care!({ kind: 'drink', item: 'monster', from: 'chat' })
  assert.match(e.sent[0].text, /^\(阿明 hands you: Monster Energy🥫\)$/)
  assert.match(e.life.nowNote(), /You drank it: energy \d+→\d+/)
})

test('eat_or_drink: the model picks the amount within bounds; caps and full apply; a care event from the model', async () => {
  const f = await pet()
  findTime(f, () => awake(f) && f.life.body!().energy < 40)
  const before = f.life.body!()
  // the fake app has no tool registry: a second life on the same data registers into one
  const regs: any[] = []
  ;(f.app as any).tools = { register: (t: any) => regs.push(t) }
  const { createLife } = await import('../../src/life/index.ts')
  const life3 = createLife(f.app as any, { now: () => f.clock.t })
  const eat = regs.find(t => t.name === 'eat_or_drink')
  assert.ok(eat, 'registered')
  assert.match(eat.description, /魔爪这种能量饮料 30~50/)
  assert.deepEqual(eat.parameters.required, ['what', 'kind', 'fullness', 'energy'])
  const run = (a: unknown) => eat.run(a, {} as any)
  const r1 = await run({ what: '魔爪', kind: 'drink', fullness: 2, energy: 999 })
  assert.match(r1.text, new RegExp(`^吃了魔爪：精力 ${before.energy}→${Math.min(100, before.energy + 50)}`))
  assert.equal(life3.body!().energy, Math.min(100, before.energy + 50))
  const ev = f.cares().at(-1)!
  assert.deepEqual([ev.from, ev.item, ev.name, ev.outcome], ['model', 'other', '魔爪', 'drank'])
  // another 50 within the hour: only 10 more fit under the +60 cap
  const e1 = life3.body!().energy
  if (e1 < 95) {
    await run({ what: '红牛', kind: 'drink', fullness: 0, energy: 50 })
    assert.equal(life3.body!().energy, Math.min(100, before.energy + 60))
  }
  const r3 = await run({ what: '咖啡', kind: 'drink', fullness: 0, energy: 20 })
  assert.match(r3.text, /没喝成|没吃成/)
  // food: clamped to 40
  const f0 = life3.body!().fullness
  const r4 = await run({ what: '一锅饭', kind: 'food', fullness: 400, energy: 0 })
  if (f0 < 92) assert.equal(life3.body!().fullness, Math.min(100, f0 + 40), r4.text)
})

test('pokes: one line in the next note, then forgotten; waking her costs a little closeness (at most 3 a night); old ones dropped', async () => {
  const f = await pet()
  findTime(f, () => awake(f))
  f.life.poke!({ pokes: [{ part: 'head', ts: 1 }, { part: 'head', ts: 2 }, { part: 'feet', ts: 3 }, { part: 'body', ts: 4 }, { part: 'off', ts: 5 }] })
  f.life.poke!({ pokes: [{ part: 'any', ts: 6 }], annoyed: true })
  const n = f.life.nowNote()
  assert.match(n, /刚才阿明在房间里戳了你 6 下（摸头 2 下、戳肚子 1 下、挠脚 1 下），戳得你有点烦。/)
  assert.doesNotMatch(f.life.nowNote(), /戳/)
  // asleep: woken a few times in one night
  findTime(f, () => f.life.status().asleep)
  const c0 = f.life.body!().closeness
  for (let i = 0; i < 5; i++) f.life.poke!({ pokes: [{ part: 'head', ts: i }], woke: true })
  assert.equal(f.life.body!().closeness, c0 - 3)
  assert.match(f.life.nowNote(), /把你戳醒了一下，你又睡回去了/)
  // unseen for more than 2 hours: dropped
  f.life.poke!({ pokes: [{ part: 'feet', ts: 1 }] })
  f.clock.t += 2 * HOUR + MIN
  assert.doesNotMatch(f.life.nowNote(), /戳/)
})

test('hungry proactive: when 饱食 ≤ 25, awake and not near a meal; not twice a day; not just before a meal', async () => {
  const hungryNow = (f: Pet) => { const b = f.life.body!(); return b.fullness <= 25 && awake(f) }
  /** Ticks every 2 minutes from the clock on while `ok` holds, until she writes first; her instruction or ''. */
  async function firstWords(f: Pet, ok: () => boolean): Promise<string> {
    while (ok()) {
      await f.life.tick()
      if (f.proactiveCalls.length) return f.proactiveCalls[0]
      f.clock.t += 2 * MIN
    }
    return ''
  }
  const fresh = async () => { const f = await pet({ seed: 11, answers: LAZY }); f.config.human.proactive = 'high'; f.clock.t += DAY; return f }
  // hungry, well before lunch: she asks for food, with the number
  const a = await fresh()
  const t1 = findTime(a, () => hungryNow(a) && !nearMeal(a, a.clock.t))
  const ins = await firstWords(a, () => hungryNow(a) && !nearMeal(a, a.clock.t))
  assert.ok(ins, 'she wrote first')
  const full = a.life.body!().fullness
  assert.match(ins, new RegExp(`你饿了（饱食 ${full}），可以跟阿明撒个娇要点吃的`))
  assert.match(ins, /SKIP/) // the usual tail
  assert.equal(a.life.proactiveLog().at(-1)!.reason, 'hungry')
  // the same day, already asked once: another reason
  const b = await fresh()
  b.clock.t = t1
  b.app.db.prepare('insert into life_proactive(ts, status, reason) values(?, ?, ?)').run(b.life.plan(t1).wake + MIN, 'skip', 'hungry')
  const ins2 = await firstWords(b, () => hungryNow(b) && !nearMeal(b, b.clock.t))
  assert.ok(ins2, 'she wrote first')
  assert.doesNotMatch(ins2, /你饿了/)
  // hungry but lunch is less than 40 minutes away: not about food
  const c = await fresh()
  findTime(c, () => hungryNow(c) && nearMeal(c, c.clock.t) && c.life.plan(c.clock.t).blocks.some(x => x.meal && c.clock.t < x.start))
  const ins3 = await firstWords(c, () => hungryNow(c) && nearMeal(c, c.clock.t))
  if (ins3) assert.doesNotMatch(ins3, /你饿了/)
})

test('an old pet (no boosts, gifts, pokes, sleep keys): body = planned day, menu and care work', async () => {
  const f = await pet()
  for (const k of ['boosts', 'gifts', 'pokes', 'careNotes', 'sleep']) f.app.db.prepare('delete from life_kv where k=?').run(k)
  const { createLife } = await import('../../src/life/index.ts')
  const life = createLife(f.app, { now: () => f.clock.t })
  findTime(f, () => !life.status().asleep)
  const b = life.body!()
  assert.equal(life.status().fullness, b.fullness)
  assert.ok(life.careMenu!().length >= MENU.length)
  assert.equal((await life.care!({ kind: 'gift', item: 'token', from: 'room' })).outcome, 'kept')
})

test('group chats: the 【现在】 line carries the same body hints in a few words', async () => {
  const { nowLine } = await import('../../src/rooms/prompt.ts')
  const ts = new Date(2026, 11, 15, 11, 0).getTime()
  const st = (o: object) => ({ text: '在画画', mood: '还行', asleep: false, energy: 60, fullness: 50, affection: 60, ...o })
  assert.doesNotMatch(nowLine('zh-CN', ts, st({})), /饿|累|撑|生分/)
  assert.match(nowLine('zh-CN', ts, st({ fullness: 20 })), /心情：还行，有点饿。$/)
  assert.match(nowLine('zh-CN', ts, st({ fullness: 10, energy: 20 })), /饿得没力气、有点累/)
  assert.match(nowLine('zh-CN', ts, st({ fullness: 95 })), /吃撑了/)
  assert.match(nowLine('en', ts, st({ fullness: 20, energy: 8 })), /a bit hungry, exhausted\.$/)
  assert.doesNotMatch(nowLine('zh-CN', ts, st({ asleep: true, energy: 5 })), /困得不行/) // asleep: no "tired"
  // an old status without fullness: from hunger
  assert.match(nowLine('zh-CN', ts, { text: '在画画', mood: '还行', asleep: false, energy: 60, hunger: 85 } as any), /饿得没力气/)
})
