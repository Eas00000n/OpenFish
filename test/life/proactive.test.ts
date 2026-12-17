import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MemoryItem } from '../../src/types.ts'
import { DAY, HOUR, MIN, dayKey, rng } from '../../src/life/util.ts'
import { chooseReason, unanswered } from '../../src/life/proactive.ts'
import { fakeApp } from './fake-app.ts'

const CAP = { low: 1, normal: 2, high: 4 } as const

/** Runs the scheduler minute by minute for two weeks. answer(t) decides whether the user answers each proactive message. */
async function fortnight(level: 'off' | 'low' | 'normal' | 'high', answer: (i: number) => boolean, memories: MemoryItem[] = []) {
  const f = fakeApp({ start: new Date(2026, 11, 1, 8, 0).getTime(), memories })
  await f.life.hatch({ sleep: 'normal', hobbies: ['anime', 'game'] })
  f.config.human.proactive = level
  f.life.onUserMessage('你好')
  const end = f.clock.t + 14 * DAY
  let sent = 0
  for (; f.clock.t < end; f.clock.t += 2 * MIN) {
    const before = f.proactiveCalls.length
    await f.life.tick()
    if (f.proactiveCalls.length > before) {
      const s = f.life.status()
      const h = new Date(f.clock.t).getHours()
      assert.ok(h >= 9 && (h < 22 || (h === 22 && new Date(f.clock.t).getMinutes() <= 30)), `quiet hours ${h}`)
      assert.equal(f.life.plan().blocks.find(b => f.clock.t >= b.start && f.clock.t < b.end)?.asleep ?? false, false, 'not while asleep')
      void s
      if (answer(sent++)) { f.clock.t += 20 * MIN; f.life.onUserMessage('哈哈 刚看到') }
    }
  }
  const log = f.life.proactiveLog(1000).filter(r => r.status === 'sent')
  return { f, log }
}

test('pacing per level over a fortnight with answers', async () => {
  for (const level of ['low', 'normal', 'high'] as const) {
    const { log, f } = await fortnight(level, () => true)
    const perDay = new Map<string, number>()
    for (const r of log) perDay.set(dayKey(r.ts), (perDay.get(dayKey(r.ts)) ?? 0) + 1)
    for (const [d, n] of perDay) assert.ok(n <= CAP[level], `${level} ${d}: ${n}`)
    const min = { low: 5, normal: 10, high: 18 }[level]
    assert.ok(log.length >= min, `${level}: only ${log.length} in 14 days`)
    for (let i = 1; i < log.length; i++) assert.ok(log[i].ts - log[i - 1].ts >= 90 * MIN)
    const kinds = new Set(f.life.proactiveLog(1000).map(r => r.reason))
    assert.ok(kinds.size >= 2, `${level} reasons ${[...kinds]}`)
  }
})

test('off sends nothing', async () => {
  const { log } = await fortnight('off', () => true)
  assert.equal(log.length, 0)
})

test('backs off when nobody answers, and stops after four', async () => {
  const { log } = await fortnight('high', () => false)
  assert.ok(log.length <= 4, `${log.length} unanswered messages`)
  for (let i = 2; i < log.length; i++) assert.ok(log[i].ts - log[i - 1].ts > log[1].ts - log[0].ts, 'gaps grow')
})

test('instructions never guilt-trip and allow SKIP; SKIP is logged, not counted', async () => {
  const f = fakeApp({ start: new Date(2026, 11, 1, 8, 0).getTime() })
  await f.life.hatch({})
  f.life.onUserMessage('hi')
  f.setReply(() => 'SKIP')
  for (const end = f.clock.t + 3 * DAY; f.clock.t < end; f.clock.t += 2 * MIN) await f.life.tick()
  const log = f.life.proactiveLog()
  assert.ok(log.length > 0)
  assert.ok(log.every(r => r.status === 'skip'))
  for (const ins of f.proactiveCalls) {
    assert.match(ins, /SKIP/)
    assert.doesNotMatch(ins, /为什么不回|怎么不理/)
  }
})

test('opt-out is respected until they ask again', async () => {
  const f = fakeApp({ start: new Date(2026, 11, 1, 8, 0).getTime() })
  await f.life.hatch({})
  f.config.human.proactive = 'high'
  f.life.onUserMessage('以后别主动找我了')
  for (const end = f.clock.t + 3 * DAY; f.clock.t < end; f.clock.t += 5 * MIN) await f.life.tick()
  assert.equal(f.proactiveCalls.length, 0)
  f.life.onUserMessage('算了，可以主动找我')
  for (const end = f.clock.t + 2 * DAY; f.clock.t < end; f.clock.t += 5 * MIN) await f.life.tick()
  assert.ok(f.proactiveCalls.length > 0)
})

test('reasons: follow-ups and upcoming dates first, care after a crisis, no repeats of the same memory', () => {
  const now = new Date(2026, 11, 10, 15, 0).getTime()
  const mem = (id: string, kind: MemoryItem['kind'], text: string, eventAt?: number): MemoryItem =>
    ({ id, kind, text, importance: 7, confidence: 1, createdAt: now - 3 * DAY, updatedAt: now, pinned: false, source: [], eventAt })
  const memories = [mem('a', 'event', '小雨周三下午考数学', now - 20 * HOUR), mem('b', 'event', '小雨明天要面试', now + 20 * HOUR)]
  const base = { now, U: '小雨', lastTalk: now - 6 * HOUR, crisisAt: 0, history: [], memories, todayEvents: ['换了新的手机壁纸'], doing: '在看番' }
  const counts = new Map<string, number>()
  for (let i = 0; i < 300; i++) {
    const r = chooseReason({ ...base, rand: rng(i) })
    counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1)
    assert.match(r.instruction, /SKIP/)
    assert.doesNotMatch(r.instruction, /\{U\}/)
  }
  assert.ok((counts.get('followup') ?? 0) + (counts.get('upcoming') ?? 0) > 150, JSON.stringify([...counts]))
  assert.ok((counts.get('share') ?? 0) > 0)
  const used = chooseReason({ ...base, rand: () => 0, history: [{ ts: now - DAY, status: 'sent', reason: 'followup', ref: 'a' }] })
  assert.notEqual(used.ref, 'a')
  const care = chooseReason({ ...base, crisisAt: now - 5 * HOUR, rand: () => 0.5 })
  assert.equal(care.kind, 'care')
  assert.equal(unanswered([{ ts: 1, status: 'sent', reason: 'x' }, { ts: 5, status: 'sent', reason: 'x' }, { ts: 6, status: 'skip', reason: 'x' }], 3), 1)
})

test('a crisis brings one gentle check-in a few hours later', async () => {
  const f = fakeApp({ start: new Date(2026, 11, 3, 10, 0).getTime() })
  await f.life.hatch({})
  f.config.human.proactive = 'low'
  f.life.onUserMessage('我不想活了')
  for (const end = f.clock.t + 12 * HOUR; f.clock.t < end; f.clock.t += 2 * MIN) await f.life.tick()
  const sent = f.life.proactiveLog().filter(r => r.status === 'sent')
  assert.equal(sent[0]?.reason, 'care')
  assert.ok(sent[0].ts - new Date(2026, 11, 3, 10, 0).getTime() >= 2 * HOUR)
})
