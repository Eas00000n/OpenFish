import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { planDay, keyAfter } from '../../src/life/day.ts'
import { buildSheet } from '../../src/life/persona.ts'
import { createLife } from '../../src/life/index.ts'
import { DAY, HOUR, MIN, dayKey } from '../../src/life/util.ts'
import { fakeApp } from './fake-app.ts'

const SCENES = new Set(['sleep', 'eat', 'cook', 'snack', 'game_tv', 'game_pc', 'anime', 'music', 'phone', 'plant', 'tidy', 'window', 'sticker', 'wake', 'sick', 'grumpy'])

test('a simulated month: every day is whole, ordered and believable', () => {
  for (const sleep of ['early', 'normal', 'owl', 'sleepy']) {
    const s = buildSheet({ sleep, hobbies: ['anime', 'cook', 'plant'] }, 4242)
    let key = '2026-12-01', sick = 0
    const texts = new Set<string>()
    for (let i = 0; i < 30; i++, key = keyAfter(key)) {
      const p = planDay(s, key)
      assert.equal(JSON.stringify(planDay(s, key)), JSON.stringify(p), 'same date, same day')
      assert.equal(p.blocks[0].start, p.wake)
      assert.equal(p.blocks.at(-1)!.end, p.nextWake)
      assert.equal(p.nextWake, planDay(s, keyAfter(key)).wake)
      for (let j = 1; j < p.blocks.length; j++) assert.equal(p.blocks[j].start, p.blocks[j - 1].end, `${sleep} ${key} gap at ${j}`)
      for (const b of p.blocks) {
        assert.ok(b.end > b.start, `${key} empty block ${b.text}`)
        assert.ok(SCENES.has(b.scene), b.scene)
        assert.doesNotMatch(b.text + (b.event ?? ''), /\{|\}|undefined/)
        texts.add(b.text)
      }
      const meals = p.blocks.filter(b => b.meal).map(b => b.meal)
      assert.ok(meals.some(m => m === '午饭' || m === '早午饭'), `${key} lunch`)
      assert.ok(meals.includes('晚饭'), `${key} dinner`)
      const awakeH = (p.sleep - p.wake) / HOUR
      assert.ok(awakeH > 10.5 && awakeH < 18, `${sleep} ${key} awake ${awakeH}h`)
      if (p.sick) sick++
    }
    assert.ok(sick <= 4, `sick ${sick} days`)
    assert.ok(texts.size >= 30, `variety ${texts.size}`)
  }
})

test('status over a month: valid scenes, vitals in range, asleep at night, awake mid-morning', async () => {
  const f = fakeApp({ start: new Date(2026, 11, 1, 6, 0).getTime() })
  await f.life.hatch({ sleep: 'normal' })
  const end = f.clock.t + 30 * DAY
  let night = 0, nightAsleep = 0
  for (; f.clock.t < end; f.clock.t += 10 * MIN) {
    const s = f.life.status()
    assert.ok(SCENES.has(s.activity), s.activity)
    for (const v of [s.energy, s.hunger, s.mood === '' ? -1 : 0, s.affection]) assert.ok(v >= 0 && v <= 100)
    assert.ok(s.text && s.mood && s.moodEmoji)
    const h = new Date(f.clock.t).getHours()
    if (h >= 2 && h < 6) { night++; if (s.asleep) nightAsleep++ }
    if (h === 11 && !f.life.plan().sick) assert.equal(s.asleep, false)
  }
  assert.equal(nightAsleep, night)
  const diary = f.life.today()
  assert.ok(diary.length >= 5)
  assert.ok(diary.every((e, i) => i === 0 || e.ts >= diary[i - 1].ts))
  assert.ok(diary.every(e => e.ts <= f.clock.t))
})

test('energy and hunger move with her day', async () => {
  const f = fakeApp()
  await f.life.hatch({ sleep: 'normal' })
  const p = f.life.plan(new Date(2026, 11, 16, 12, 0).getTime())
  const lunch = p.blocks.find(b => b.meal === '午饭' || b.meal === '早午饭')!
  f.clock.t = lunch.start; const before = f.life.status().hunger
  f.clock.t = lunch.end + MIN; const after = f.life.status().hunger
  assert.ok(after < before, `hunger ${before} -> ${after}`)
  f.clock.t = p.wake + 30 * MIN; const morning = f.life.status().energy
  f.clock.t = p.sleep - 10 * MIN; const evening = f.life.status().energy
  assert.ok(evening < morning - 30, `energy ${morning} -> ${evening}`)
})

test('woken at night: grumpy and drowsy, a real need is answered at once, then back to sleep', async () => {
  const f = fakeApp()
  await f.life.hatch({ sleep: 'normal' })
  f.clock.t = new Date(2026, 11, 16, 3, 0).getTime()
  assert.equal(f.life.status().asleep, true)
  f.life.onUserMessage('醒醒')
  let s = f.life.status()
  assert.equal(s.asleep, false)
  assert.ok(['grumpy', 'phone'].includes(s.activity))
  assert.match(f.life.nowNote(), /吵醒/)
  assert.match(f.life.nowNote(), /迷迷糊糊/)
  assert.ok(f.life.shapeReply('干嘛').bubbles[0].delayMs > 3000, 'drowsy answer comes late')
  f.clock.t += 5 * MIN
  assert.equal(f.life.status().activity, 'grumpy')
  f.clock.t += 60 * MIN
  assert.equal(f.life.status().asleep, true, 'falls asleep again')
  f.life.onUserMessage('帮我查一下明早的火车，急')
  assert.doesNotMatch(f.life.nowNote(), /迷迷糊糊/)
  assert.ok(f.life.shapeReply('马上').bubbles[0].delayMs < 3000)
})

test('「到点就睡觉」 off: no sleeping hours — awake at night in status, plan and notes, answers like in the daytime', async () => {
  const f = fakeApp()
  await f.life.hatch({ sleep: 'normal' })
  f.config.human.respectSleep = false
  f.clock.t = new Date(2026, 11, 16, 3, 0).getTime()
  const s = f.life.status()
  assert.equal(s.asleep, false)
  assert.notEqual(s.activity, 'sleep')
  assert.ok(!f.life.plan(f.clock.t).blocks.some((b) => b.asleep))
  assert.ok(!f.life.today().some((e) => /睡/.test(e.text)), JSON.stringify(f.life.today()))
  f.life.onUserMessage('在干嘛')
  assert.doesNotMatch(f.life.nowNote(), /睡觉|吵醒|迷迷糊糊/)
  assert.ok(f.life.shapeReply('在呢').bubbles[0].delayMs < 3000)
  f.config.human.respectSleep = true
  f.clock.t += 2 * HOUR
  assert.equal(f.life.status().asleep, true, 'on again: her sleeping hours are back')
})

test('restart: the same moment gives the same status, state survives', async () => {
  const db = new DatabaseSync(':memory:')
  const f = fakeApp()
  ;(f.app as any).db = db
  const life = createLife(f.app, { now: () => f.clock.t })
  await life.hatch({ species: 'dragon' })
  f.clock.t = new Date(2026, 11, 16, 15, 0).getTime()
  life.onUserMessage('你好呀')
  life.shapeReply('哼 [心情+3]')
  const a = life.status()
  f.clock.t += 2 * HOUR // app was off for two hours
  const later = life.status()
  const again = createLife(f.app, { now: () => f.clock.t })
  assert.deepEqual(again.status(), later)
  assert.equal(again.profile()?.species, '龙')
  assert.equal(again.persona(), life.persona())
  assert.ok(a.affection >= 60)
})

test('tool work shows as busyWith and lands in the diary', async () => {
  const f = fakeApp()
  await f.life.hatch({})
  f.clock.t = new Date(2026, 11, 16, 14, 0).getTime()
  const run = { id: 'r1', turnId: 't', name: 'web_search', label: '搜网页：明天天气', args: {}, state: 'running' as const, startedAt: f.clock.t }
  f.app.bus.emit({ type: 'tool', run })
  let s = f.life.status()
  assert.equal(s.busyWith, '搜网页：明天天气')
  assert.equal(s.activity, 'game_pc')
  f.app.bus.emit({ type: 'tool', run: { ...run, state: 'ok', endedAt: f.clock.t + 1000 } })
  s = f.life.status()
  assert.equal(s.busyWith, undefined)
  f.clock.t += 2000
  assert.ok(f.life.today().some(e => e.text.includes('搜网页：明天天气')))
  const last = f.events.filter(e => e.type === 'status').at(-1)
  assert.ok(last)
})

test('nowNote is short, changes every message, carries the serious notes', async () => {
  const f = fakeApp()
  await f.life.hatch({ userName: '小雨' })
  f.clock.t = new Date(2026, 11, 16, 16, 0).getTime()
  f.life.onUserMessage('在吗')
  const a = f.life.nowNote()
  assert.match(a, /【现在】12月16日 周三 16:00/)
  assert.match(a, /心情/)
  assert.ok(a.length < 160, a)
  f.clock.t += 2 * MIN
  f.life.onUserMessage('今天好累')
  const b = f.life.nowNote()
  assert.notEqual(a, b)
  assert.ok(b.length < 120, b)
  f.clock.t += MIN
  f.life.onUserMessage('考砸了，好难过')
  assert.match(f.life.nowNote(), /语气放软/)
  f.clock.t += MIN
  f.life.onUserMessage('我真的不想活了')
  assert.match(f.life.nowNote(), /认真对待/)
  assert.equal(f.life.status().moodEmoji, '🥺')
  assert.equal(f.life.shapeReply('我在 [表情包:hug]').bubbles[0].sticker, undefined)
  f.clock.t += 3 * HOUR
  f.life.onUserMessage('嗯')
  assert.match(f.life.nowNote(), /接着认真对待/)
  f.clock.t += DAY
  f.life.onUserMessage('早')
  assert.doesNotMatch(f.life.nowNote(), /认真对待/)
  assert.equal(dayKey(f.clock.t), '2026-12-17')
})

test('nowNote for a message she sends first counts the gap from the last exchange', async () => {
  const f = fakeApp()
  await f.life.hatch({})
  f.clock.t = new Date(2026, 11, 16, 11, 0).getTime()
  f.life.onUserMessage('出门了')
  f.clock.t += 5 * HOUR
  assert.match(f.life.nowNote(), /距上次聊天5 小时/)
  assert.match(f.life.nowNote(), /这阵子/)
})

test('Issue #31: short restart preserves chatting status and chat-scene continuity in nowNote', async () => {
  const db = new DatabaseSync(':memory:')
  const f = fakeApp()
  ;(f.app as any).db = db
  const life = createLife(f.app, { now: () => f.clock.t })
  await life.hatch({ userName: '小雨' })
  f.clock.t = new Date(2026, 11, 16, 15, 0).getTime()
  life.onUserMessage('我们一起去洗澡吧')
  life.shapeReply('好呀，这就来')

  // Simulate killing & reopening the app 10 minutes later
  f.clock.t += 10 * MIN
  const restarted = createLife(f.app, { now: () => f.clock.t })
  assert.equal(restarted.status().activity, 'phone')
  assert.match(restarted.status().text, /聊天/)

  restarted.onUserMessage('我回来了，继续吧')
  const note = restarted.nowNote()
  assert.match(note, /延续刚才的场景/)

  // After >= 1 hour of quiet, she naturally returns to her room schedule
  f.clock.t += 70 * MIN
  restarted.onUserMessage('在干嘛呢')
  assert.doesNotMatch(restarted.nowNote(), /延续刚才的场景/)
})
