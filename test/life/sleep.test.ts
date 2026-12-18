// Her sleep times (SPEC4 §3 with the round-4 overrides): free to the minute, a night of 3 to 16 hours, exact once set,
// tonight-only changes that end with the next wake, plans that always join up, and the persona saying the new times.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keyAfter, planDay } from '../../src/life/day.ts'
import { buildSheet, renderPersona } from '../../src/life/persona.ts'
import { createSleep, fmtClock, parseClock } from '../../src/life/sleep.ts'
import { DAY, HOUR, MIN, dayKey, hhmm, prevKey } from '../../src/life/util.ts'
import type { App, SleepPatch } from '../../src/types.ts'
import { fakeApp } from './fake-app.ts'

const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime()

/** createSleep on a plain map, with its own clock; planAt like life's where(). */
function rig(o: { sleep?: string; seed?: number; start?: number; lang?: 'zh-CN' | 'zh-TW' | 'en' } = {}) {
  const sheet = buildSheet({ sleep: o.sleep ?? 'normal' }, o.seed ?? 42, o.lang)
  const m = new Map<string, unknown>()
  const kv = { get: <T>(k: string, d: T) => (m.has(k) ? (m.get(k) as T) : d), set: (k: string, v: unknown) => void m.set(k, v) }
  const clock = { t: o.start ?? at(2026, 12, 14, 10) }
  let changed = 0
  const registered: string[] = []
  const app = { log() {}, tools: { register: (t: { name: string }) => registered.push(t.name) } } as unknown as App
  const sl = createSleep(app, kv, { sheet: () => sheet, now: () => clock.t, changed: () => void changed++ })
  const plan = (key: string) => planDay(sheet, key, sl.override(key))
  const planAt = (t: number) => {
    let p = plan(dayKey(t))
    if (t < p.wake) p = plan(prevKey(p.key))
    else if (t >= p.nextWake) p = plan(keyAfter(p.key))
    return p
  }
  const asleepAt = (t: number) => { const p = planAt(t); return !!p.blocks.find(b => t >= b.start && t < b.end && b.end - b.start >= 3 * HOUR)?.asleep }
  return { sheet, kv: m, clock, sl, plan, planAt, asleepAt, changes: () => changed, registered }
}
const clockOf = (ts: number) => hhmm(ts)

/** plan(K).nextWake === plan(K+1).wake, every block joins the next, bed is inside the plan. */
function assertJoined(plan: (k: string) => ReturnType<typeof planDay>, from: string, days: number, what = '') {
  let key = from
  for (let i = 0; i < days; i++, key = keyAfter(key)) {
    const p = plan(key), n = plan(keyAfter(key))
    assert.equal(p.nextWake, n.wake, `${what} ${key}: nextWake ${new Date(p.nextWake)} vs next wake ${new Date(n.wake)}`)
    assert.ok(p.wake < p.sleep && p.sleep < p.nextWake, `${what} ${key}: wake < bed < next wake`)
    assert.equal(p.blocks[0].start, p.wake)
    assert.equal(p.blocks.at(-1)!.end, p.nextWake)
    for (let j = 1; j < p.blocks.length; j++) assert.equal(p.blocks[j].start, p.blocks[j - 1].end, `${what} ${key} gap at ${j}`)
    for (const b of p.blocks) assert.ok(b.end > b.start, `${what} ${key} empty block`)
  }
}

test('times are free to the minute; only the length of a night is bounded (3 to 16 h); errors in the UI or her language', () => {
  const r = rig()
  for (const [bed, wake] of [['23:07', '06:53'], ['01:00', '09:30'], ['09:00', '17:00'], ['04:10', '12:25'], ['19:45', '04:15'], ['12:00', '15:00'], ['20:00', '12:00']]) {
    const s = r.sl.set({ bed, wake })
    assert.equal(s.bed, bed); assert.equal(s.wake, wake)
    assert.equal(s.exact, true); assert.equal(s.source, 'user')
  }
  assert.throws(() => r.sl.set({ bed: '23:00', wake: '01:30' }), /至少要睡 3 小时/)
  assert.throws(() => r.sl.set({ bed: '18:00', wake: '10:30' }), /最多 16 小时/)
  assert.throws(() => r.sl.set({ bed: '25:00' }), /23:30 这样/)
  assert.throws(() => r.sl.set({ bed: 'soon' }), /23:30 这样/)
  assert.throws(() => r.sl.set({ bed: '23:00', wake: '01:00' }, 'en'), /at least 3 hours/)
  assert.throws(() => r.sl.set({ bed: '23:00', wake: '01:00' }, 'zh-TW'), /至少要睡 3 小時/)
  assert.equal(r.sl.settings().bed, '20:00', 'a refused change changes nothing')
  // formats people and models write
  assert.equal(parseClock('7:05'), 425); assert.equal(parseClock('07：05'), 425); assert.equal(parseClock('2330'), 1410); assert.equal(parseClock('24:00'), 0)
  assert.equal(parseClock('7:5'), null); assert.equal(parseClock(''), null); assert.equal(fmtClock(1455), '00:15')
  assert.ok(r.changes() > 0, 'every change tells life (plans cleared, status emitted)')
  assert.deepEqual(r.registered, ['set_bedtime'])
})

test('an existing pet with no sleep settings plans exactly as before (hatch answer, random minutes, weekend lie-in)', () => {
  for (const sleep of ['early', 'normal', 'owl', 'sleepy']) {
    const r = rig({ sleep, seed: 99 })
    let key = '2026-12-01'
    for (let i = 0; i < 21; i++, key = keyAfter(key)) {
      assert.equal(r.sl.override(key), null)
      assert.equal(JSON.stringify(r.plan(key)), JSON.stringify(planDay(r.sheet, key)))
    }
    const s = r.sl.settings()
    assert.equal(s.source, 'hatch'); assert.equal(s.exact, false)
    assert.equal(s.bed, fmtClock(r.sheet.sleepMin)); assert.equal(s.wake, fmtClock(r.sheet.wakeMin))
  }
})

test('bed 01:00 / wake 09:30: asleep and awake at exactly those times, across midnight, for two weeks incl. weekends', () => {
  const r = rig({ sleep: 'early', start: at(2026, 12, 14, 12) })
  r.sl.set({ bed: '01:00', wake: '09:30' })
  assertJoined(r.plan, '2026-12-15', 14, '01:00/09:30')
  let key = '2026-12-15'
  for (let i = 0; i < 14; i++, key = keyAfter(key)) {
    const p = r.plan(key)
    assert.equal(clockOf(p.wake), '09:30', `${key} wake`)
    assert.equal(clockOf(p.sleep), '01:00', `${key} bed`)
    assert.equal(p.sleep - p.wake, 15.5 * HOUR)
    const [y, mo, d] = key.split('-').map(Number)
    // the minute before and after, on the clock
    assert.equal(r.asleepAt(at(y, mo, d, 9, 29)), true, `${key} 09:29 asleep`)
    assert.equal(r.asleepAt(at(y, mo, d, 9, 30)), false, `${key} 09:30 up`)
    assert.equal(r.asleepAt(at(y, mo, d + 1, 0, 59)), false, `${key} 00:59 still up`)
    assert.equal(r.asleepAt(at(y, mo, d + 1, 1, 0)), true, `${key} 01:00 asleep`)
    assert.equal(p.window[0], p.wake + 45 * MIN)
    assert.ok(p.window[1] <= p.sleep - 45 * MIN)
  }
})

test('a day-sleeper, bed 09:00 / wake 17:00: asleep by day, up all night, meals in her waking hours, messages only while she is up', () => {
  const r = rig({ start: at(2026, 12, 14, 12) })
  r.sl.set({ bed: '09:00', wake: '17:00' })
  assertJoined(r.plan, '2026-12-14', 10, 'day-sleeper')
  let key = '2026-12-15'
  for (let i = 0; i < 7; i++, key = keyAfter(key)) {
    const p = r.plan(key)
    const [y, mo, d] = key.split('-').map(Number)
    assert.equal(p.wake, at(y, mo, d, 17)); assert.equal(p.sleep, at(y, mo, d + 1, 9)); assert.equal(p.nextWake, at(y, mo, d + 1, 17))
    assert.equal(r.asleepAt(at(y, mo, d + 1, 12)), true, 'noon: asleep')
    assert.equal(r.asleepAt(at(y, mo, d, 23)), false, '23:00: up')
    assert.equal(r.asleepAt(at(y, mo, d + 1, 4)), false, '04:00: up')
    const meals = p.blocks.filter(b => b.meal)
    assert.ok(meals.length >= 2, `${key} meals`)
    for (const b of meals) assert.ok(b.start >= p.wake && b.end <= p.sleep)
    assert.ok(p.window[0] >= p.wake + 45 * MIN && p.window[1] <= p.sleep - 45 * MIN && p.window[1] - p.window[0] > 8 * HOUR, `${key} window`)
  }
})

test('the same through her life: status, the woken-by-a-message rule and her note follow the day-sleeper schedule', () => {
  const f = fakeApp({ start: at(2026, 12, 14, 12) })
  f.life.setSleep!({ bed: '09:00', wake: '17:00' })
  f.clock.t = at(2026, 12, 16, 12)
  assert.equal(f.life.status().asleep, true, 'noon: asleep')
  assert.equal(f.life.status().activity, 'sleep')
  f.life.onUserMessage('醒醒')
  assert.equal(f.life.status().asleep, false, 'a message still wakes her')
  assert.match(f.life.nowNote(), /被消息吵醒/)
  f.clock.t += 3 * HOUR
  assert.equal(f.life.status().asleep, true, 'and she goes back to sleep')
  f.clock.t = at(2026, 12, 16, 23)
  assert.equal(f.life.status().asleep, false, '23:00: up')
  f.clock.t = at(2026, 12, 17, 8, 0)
  assert.match(f.life.nowNote(), /你一般 9:00 睡/, 'within 90 min of bed she is reminded of her hour')
  f.clock.t = at(2026, 12, 17, 9, 1)
  assert.equal(f.life.status().asleep, true)
})

test('exact: no random minutes and no weekend lie-in, whatever the sheet says', () => {
  const r = rig({ sleep: 'sleepy', seed: 7 })
  r.sheet.traits.lazy = 90 // the lie-in kind
  r.sl.set({ wake: '07:15' })
  const s = r.sl.settings()
  assert.equal(s.exact, true)
  assert.equal(s.bed, fmtClock(r.sheet.sleepMin), 'the bed stays what it was')
  let key = '2026-12-15'
  for (let i = 0; i < 14; i++, key = keyAfter(key)) {
    assert.equal(clockOf(r.plan(key).wake), '07:15', `${key} (${new Date(r.plan(key).wake).getDay()})`)
    assert.equal(clockOf(r.plan(key).sleep), s.bed.replace(/^0/, '0'))
  }
})

test('tonight only: one night changes, the next night is the usual one again; it shows in settings until she wakes', () => {
  const r = rig({ start: at(2026, 12, 14, 21) })
  r.sl.set({ bed: '23:00', wake: '07:00' })
  r.sl.set({ bed: '01:00', scope: 'tonight', by: 'chat' })
  let s = r.sl.settings()
  assert.deepEqual(s.tonight, { day: '2026-12-14', bed: '01:00', by: 'chat' })
  assert.equal(s.bed, '23:00', 'the usual time is untouched')
  assert.equal(clockOf(r.plan('2026-12-14').sleep), '01:00')
  assert.equal(r.plan('2026-12-14').sleep, at(2026, 12, 15, 1))
  assert.equal(clockOf(r.plan('2026-12-14').nextWake), '07:00')
  assert.equal(clockOf(r.plan('2026-12-15').sleep), '23:00', 'the next night is the usual one')
  assertJoined(r.plan, '2026-12-12', 6, 'tonight')
  assert.equal(r.asleepAt(at(2026, 12, 14, 23, 30)), false, 'still up at 23:30')
  assert.equal(r.asleepAt(at(2026, 12, 15, 1, 0)), true)
  r.clock.t = at(2026, 12, 15, 6, 59)
  assert.ok(r.sl.settings().tonight, 'still there before she wakes')
  r.clock.t = at(2026, 12, 15, 7, 0)
  assert.equal(r.sl.settings().tonight, undefined, 'gone after that wake')
  assert.equal(clockOf(r.plan('2026-12-14').sleep), '01:00', 'the night already lived keeps its times')

  // tonight with a wake: tomorrow morning moves, the day after is normal again
  r.clock.t = at(2026, 12, 15, 22)
  r.sl.set({ bed: '00:30', wake: '10:00', scope: 'tonight', by: 'chat' })
  assert.equal(r.plan('2026-12-15').sleep, at(2026, 12, 16, 0, 30))
  assert.equal(r.plan('2026-12-16').wake, at(2026, 12, 16, 10))
  assert.equal(r.plan('2026-12-17').wake, at(2026, 12, 17, 7))
  assertJoined(r.plan, '2026-12-13', 6, 'tonight + wake')
  // a tonight-only change on a hatch schedule keeps the random minutes on other days
  const h = rig({ start: at(2026, 12, 14, 21) })
  h.sl.set({ bed: '22:10', scope: 'tonight' })
  assert.equal(h.plan('2026-12-14').sleep, at(2026, 12, 14, 22, 10))
  assert.equal(h.sl.settings().exact, false)
  assert.equal(JSON.stringify(h.plan('2026-12-16')), JSON.stringify(planDay(h.sheet, '2026-12-16')))
  assertJoined(h.plan, '2026-12-12', 6, 'hatch tonight')
})

test('"tonight" late at night means the night she is in, early in the morning the coming one', () => {
  const r = rig({ start: at(2026, 12, 14, 23, 30) })
  r.sl.set({ bed: '23:00', wake: '07:00' })
  r.sl.set({ bed: '01:00', scope: 'tonight' }) // 23:30, past her bed: this night
  assert.equal(r.sl.settings().tonight?.day, '2026-12-14')
  r.clock.t = at(2026, 12, 15, 5, 30) // early morning: the coming night
  r.sl.set({ bed: '00:00', scope: 'tonight' })
  assert.equal(r.sl.settings().tonight?.day, '2026-12-15')
})

test('nextWake === the next wake over 14 days with every kind of change, incl. wakes before 05:00 and switching to a day schedule', () => {
  const r = rig({ sleep: 'owl', seed: 5, start: at(2026, 12, 1, 15) })
  const steps: [number, SleepPatch][] = [
    [at(2026, 12, 1, 15), { bed: '02:15', scope: 'tonight' }],
    [at(2026, 12, 2, 20), { bed: '22:40', wake: '04:20' }],
    [at(2026, 12, 3, 21), { bed: '01:30', wake: '13:05', scope: 'tonight' }],
    [at(2026, 12, 5, 11), { bed: '09:00', wake: '17:00' }],
    [at(2026, 12, 6, 18), { wake: '15:30', scope: 'tonight' }],
    [at(2026, 12, 8, 2), { nap: false }],
    [at(2026, 12, 9, 12), { clearTonight: true }],
    [at(2026, 12, 9, 21), { bed: '07:15', scope: 'tonight' }],
    [at(2026, 12, 10, 22), { reset: true }],
    [at(2026, 12, 12, 10), { bed: '00:45', wake: '08:45' }],
  ]
  for (const [t, p] of steps) {
    r.clock.t = t
    const before = r.planAt(t)
    r.sl.set(p)
    assertJoined(r.plan, '2026-11-29', 18, JSON.stringify(p))
    // a change never moves a wake she already had: today's plan keeps its start
    if (!p.reset) assert.equal(r.planAt(t).wake <= t || before.wake > t, true)
  }
})

test('changing the usual times after she woke does not send her back to bed: nights already begun keep their times', () => {
  const r = rig({ start: at(2026, 12, 14, 8) })
  r.sl.set({ bed: '23:00', wake: '07:00' })
  r.clock.t = at(2026, 12, 15, 8) // up since 07:00
  assert.equal(r.asleepAt(r.clock.t), false)
  r.sl.set({ bed: '01:00', wake: '09:30' })
  assert.equal(r.asleepAt(r.clock.t), false, 'still up at 08:00')
  assert.equal(r.planAt(r.clock.t).wake, at(2026, 12, 15, 7))
  assert.equal(r.plan('2026-12-15').sleep, at(2026, 12, 16, 1), 'tonight already the new bed')
  assert.equal(r.plan('2026-12-16').wake, at(2026, 12, 16, 9, 30))
})

test('clearTonight and reset', () => {
  const r = rig({ start: at(2026, 12, 14, 20) })
  r.sl.set({ bed: '23:00', wake: '07:00' })
  r.sl.set({ bed: '02:00', scope: 'tonight' })
  assert.ok(r.sl.settings().tonight)
  r.sl.set({ clearTonight: true })
  assert.equal(r.sl.settings().tonight, undefined)
  assert.equal(clockOf(r.plan('2026-12-14').sleep), '23:00')
  r.sl.set({ bed: '02:00', scope: 'tonight' })
  r.sl.set({ reset: true })
  const s = r.sl.settings()
  assert.equal(s.source, 'hatch'); assert.equal(s.exact, false); assert.equal(s.tonight, undefined)
  assert.equal(s.bed, fmtClock(r.sheet.sleepMin))
  assert.equal(JSON.stringify(r.plan('2026-12-20')), JSON.stringify(planDay(r.sheet, '2026-12-20')))
  // a new "from now on" replaces tonight's promise
  r.sl.set({ bed: '02:00', scope: 'tonight' })
  r.sl.set({ bed: '22:30', wake: '06:30' })
  assert.equal(r.sl.settings().tonight, undefined)
  assert.equal(clockOf(r.plan('2026-12-14').sleep), '22:30')
  // nap alone keeps the times as they are
  r.sl.set({ nap: false })
  assert.equal(r.sl.settings().nap, false)
  assert.equal(r.sl.settings().bed, '22:30')
})

test('the persona says the new times: untouched personas in three languages, an edited one gets its two clock times swapped', async () => {
  for (const lang of ['zh-CN', 'zh-TW', 'en'] as const) {
    const f = fakeApp()
    f.config.lang = lang
    await f.life.hatch({ sleep: 'normal', lang })
    const before = f.life.persona()
    assert.equal(f.life.setSleep!({ bed: '01:00', wake: '09:30' }).exact, true)
    const after = f.life.persona()
    const [bed, wake] = lang === 'en' ? ['1am', '9:30am'] : ['1:00', '9:30']
    assert.ok(after.includes(bed) && after.includes(wake), `${lang}: ${after.split('\n').find(l => /作息|Sleep/.test(l))}`)
    assert.ok(!after.includes(lang === 'en' ? '12:15am' : '0:15 睡'), `${lang}: old bed gone`)
    assert.equal(after.replace(/\n[^\n]*(作息|Sleep:)[^\n]*/, ''), before.replace(/\n[^\n]*(作息|Sleep:)[^\n]*/, ''), `${lang}: nothing else changed`)
    // a day schedule: no 「不熬夜」 sentence any more
    f.life.setSleep!({ bed: '09:00', wake: '17:00' })
    assert.doesNotMatch(f.life.persona(), /不熬夜|don't stay up late/)
  }
  // edited by the user: only the times
  const f = fakeApp()
  await f.life.hatch({ sleep: 'early' })
  const mine = '你是小鱼。我自己写的：她一般 22:30 睡觉，6:30 起床，起床气很大；12:30 吃午饭。'
  f.life.editPersona(mine)
  f.life.setSleep!({ bed: '23:45', wake: '07:10' })
  assert.equal(f.life.persona(), '你是小鱼。我自己写的：她一般 23:45 睡觉，7:10 起床，起床气很大；12:30 吃午饭。')
  // the same function on a rendered sheet, for each language: 1:30 never matches inside 11:30
  const r = rig({ sleep: 'owl' })
  r.sl.set({ bed: '02:00', wake: '10:00' })
  assert.equal(r.sl.patchPersona('11:30 和 1:30 和 9:30。', r.sheet), '11:30 和 2:00 和 10:00。')
  assert.ok(r.sl.patchPersona(renderPersona(r.sheet), r.sheet).includes('- 作息：每天 2:00 睡，10:00 起'))
})

test('set_bedtime never asks for approval; tonight and always from her tool; "now" puts her to sleep and a message still wakes her', async () => {
  const f = fakeApp({ start: at(2026, 12, 14, 21) })
  const tools: Record<string, any> = {}
  ;(f.app as any).tools = { register: (t: any) => { tools[t.name] = t } }
  // a fresh life so the tool registers on this app
  const { createLife } = await import('../../src/life/index.ts')
  const life = createLife(f.app, { now: () => f.clock.t })
  ;(f.app as any).life = life
  const tool = tools.set_bedtime
  assert.ok(tool, 'registered')
  for (const scope of ['tonight', 'always']) assert.equal(tool.approval?.({ bed: '23:00', scope }, f.app) ?? null, null, scope)
  const ctx = { app: f.app, turnId: 't', signal: new AbortController().signal }

  let r = await tool.run({ bed: '01:00', scope: 'tonight' }, ctx)
  assert.equal(r.isError, undefined, r.text)
  assert.match(r.text, /今晚 1:00 睡/)
  assert.equal(life.sleep!().tonight?.by, 'chat')
  assert.equal(life.sleep!().bed, '00:15', 'usual time untouched')

  r = await tool.run({ bed: '23:30', wake: '07:00', scope: 'always' }, ctx)
  assert.match(r.text, /以后每天 23:30 睡，7:00 起/)
  const s = life.sleep!()
  assert.deepEqual([s.bed, s.wake, s.exact, s.source, s.tonight], ['23:30', '07:00', true, 'chat', undefined])

  r = await tool.run({ bed: '20:00', wake: '21:00', scope: 'always' }, ctx)
  assert.equal(r.isError, true)
  assert.match(r.text, /没改成/)

  // 现在去睡吧 at 21:00 -> asleep from 21:05
  r = await tool.run({ bed: 'now', scope: 'tonight' }, ctx)
  assert.match(r.text, /今晚 21:05 睡/, r.text)
  assert.equal(life.status().asleep, false)
  f.clock.t += 6 * MIN
  assert.equal(life.status().asleep, true, 'asleep five minutes later')
  life.onUserMessage('睡了吗')
  assert.equal(life.status().asleep, false, 'a message wakes her')
  assert.match(life.nowNote(), /今晚你答应了 21:05 睡/)
  assert.match(life.nowNote(), /被消息吵醒/)
  r = await tool.run({ bed: 'now', scope: 'always' }, ctx)
  assert.equal(r.isError, true)

  // her language
  ;(f.config as any).lang = 'en'; (f.config as any).langChosen = true
  r = await tool.run({ bed: '22:00', wake: '22:30', scope: 'always' }, ctx)
  assert.match(r.text, /Didn't change it: .*at least 3 hours/)
  void DAY
})

test('through her life: a 04:30 riser is up at 04:30 (before 05:00), a woken day-sleeper is grumpy at noon, and she only writes first in her own waking hours', async () => {
  const f = fakeApp({ start: at(2026, 12, 14, 12) })
  await f.life.hatch({})
  f.life.setSleep!({ bed: '20:30', wake: '04:30' })
  f.clock.t = at(2026, 12, 16, 4, 29)
  assert.equal(f.life.status().asleep, true)
  f.clock.t = at(2026, 12, 16, 4, 31)
  assert.equal(f.life.status().asleep, false, 'up at 04:30 although dayKey still says yesterday')
  assert.equal(f.life.plan().wake, at(2026, 12, 16, 4, 30))
  f.clock.t = at(2026, 12, 16, 20, 31)
  assert.equal(f.life.status().asleep, true)

  f.life.setSleep!({ bed: '09:00', wake: '17:00' })
  f.clock.t = at(2026, 12, 18, 12)
  assert.equal(f.life.status().asleep, true)
  f.life.onUserMessage('醒醒')
  assert.equal(f.life.status().activity, 'grumpy', 'woken in the middle of her night, whatever the clock says')

  // proactive messages: only while a day-sleeper is up (17:45 to 08:15), never in her daytime night
  f.config.human.proactive = 'high'
  f.clock.t = at(2026, 12, 19, 18)
  f.life.onUserMessage('hi')
  for (const end = f.clock.t + 4 * DAY; f.clock.t < end; f.clock.t += 5 * MIN) await f.life.tick()
  const sent = f.life.proactiveLog().filter(r => r.status === 'sent')
  assert.ok(sent.length > 0, 'she does write first')
  for (const r of sent) {
    const h = new Date(r.ts).getHours() + new Date(r.ts).getMinutes() / 60
    assert.ok(h >= 17.75 || h <= 8.25, `wrote at ${new Date(r.ts).toString().slice(16, 21)}`)
  }
})
