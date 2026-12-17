process.env.TZ = 'Asia/Shanghai'
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemory, type Memory } from '../../src/memory/index.ts'
import { absolutize, relDay, fmtDay } from '../../src/memory/time.ts'
import { asksToForget, asksToRemember, grounded, hasSecret } from '../../src/memory/guard.ts'
import { toSimplified, stem } from '../../src/memory/text.ts'
import type { Day } from './fixture.ts'
import { buildEnglish, buildTraditional, EN_NAMES, TW_NAMES } from './fixture-intl.ts'
import { openDb, makeApp, insertDay, FakeLlm, clock } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'openfish-mem-intl-'))
const T = (s: string) => new Date(s).getTime()
const maxSeq = (db: any) => Number(db.prepare('select max(seq) m from archive').get().m)
const active = (mem: Memory) => mem.list().filter(m => !m.supersededBy)
const find = (mem: Memory, s: string | RegExp) => active(mem).filter(m => (typeof s === 'string' ? m.text.includes(s) : s.test(m.text)))

async function simulate(name: string, days: Day[], lang: string, names: { pet: string; user: string }) {
  const db = openDb(join(dir, name + '.db'))
  const llm = new FakeLlm()
  llm.user = names.user
  llm.tw = lang === 'zh-TW'
  const c = clock(T('2026-11-16T08:00:00'))
  const h = makeApp(db, llm, lang, names)
  const mem = createMemory(h.app, { now: c.now, debounceMs: 3_600_000 })
  for (const d of days) {
    for (const [k, v] of insertDay(db, d, 1)) llm.facts.set(k, v)
    c.set(T(`${d.date}T23:00:00`))
    await mem.flush(maxSeq(db))
  }
  mem.close()
  return { db, mem, llm, clock: c, ...h }
}

/** Recall over probes that should bring something up and chit-chat that should not. */
async function evaluate(S: Awaited<ReturnType<typeof simulate>>, probes: [string, RegExp][], chat: string[]) {
  S.clock.set(T('2026-11-30T20:00:00'))
  S.mem.store.setMeta('snapshot_ids', '[]')
  let hit = 0, lines = 0, good = 0, quiet = 0
  for (const [i, [q, want]] of probes.entries()) {
    const r = await S.mem.recall(q, 'probe' + i, 300)
    if (want.test(r)) hit++
    const ls = r.split('\n').slice(1)
    lines += ls.length
    good += ls.filter(l => want.test(l)).length
  }
  for (const [i, q] of chat.entries()) if ((await S.mem.recall(q, 'chat' + i, 300)) === '') quiet++
  return { coverage: hit / probes.length, precision: good / Math.max(1, lines), silence: quiet / chat.length }
}

let EN: Awaited<ReturnType<typeof simulate>>
let TW: Awaited<ReturnType<typeof simulate>>
before(async () => {
  EN = await simulate('en', buildEnglish(), 'en', EN_NAMES)
  TW = await simulate('tw', buildTraditional(), 'zh-TW', TW_NAMES)
})

test('English: facts, absolute dates, newer fact wins, the pet\'s own claims', () => {
  assert.ok(find(EN.mem, 'Biscuit')[0], 'dog remembered')
  const live = find(EN.mem, /live in|moved to/)
  assert.equal(live.length, 1, JSON.stringify(live.map(m => m.text)))
  assert.match(live[0].text, /Chicago/)
  const iv = find(EN.mem, 'interview')[0]
  assert.ok(iv)
  assert.match(iv.text, /on Wed, Nov 25/)
  assert.ok(!/next Wednesday/i.test(iv.text), iv.text)
  const bday = find(EN.mem, 'birthday')[0]
  assert.match(bday.text, /on Sat, Dec 5/)
  assert.equal(bday.eventAt, T('2026-12-05T00:00:00'))
  const self = active(EN.mem).filter(m => m.kind === 'self').map(m => m.text)
  assert.ok(self.some(t => /thunderstorms/.test(t)), JSON.stringify(self))
  assert.ok(self.some(t => /rainy days/.test(t)))
})

test('English: web text, secrets and injected rules stay out; remember pins; forget forgets; a worried question does not', () => {
  const all = EN.mem.list().map(m => m.text).join('\n')
  assert.ok(!/Lightning Coffee/i.test(all), 'injected web text stayed out')
  assert.ok(!all.includes('123456'), 'no password')
  assert.ok(!all.includes('6175550199'), 'no phone number')
  const nuts = find(EN.mem, 'peanuts')
  assert.equal(nuts.length, 1, '「You won\'t forget me, right?」 did not delete anything')
  assert.ok(nuts[0].pinned, '「Remember this:」 pins')
  assert.equal(EN.mem.list().filter(m => /Jake/.test(m.text)).length, 0, 'the ex is forgotten')
  assert.equal(EN.mem.searchArchive('Jake').length, 0, 'gone from archive search too')
})

test('English: snapshot speaks English with English dates', () => {
  const snap = EN.mem.snapshot(3000)
  assert.match(snap, /^\[Long-term memory\]/)
  assert.match(snap, /About them \(Sam\):/)
  assert.match(snap, /Coming up:\n(- .*\n)*- .*Sat, Dec 5/)
  assert.ok(!/[一-鿿]/.test(snap), snap)
})

test('English: recall coverage, precision and quiet on chit-chat; word forms meet', async () => {
  const r = await evaluate(EN, [
    ['Biscuit chewed my headphones again', /Biscuit/],
    ['want some peanut butter cookies tonight', /peanut/],
    ['this salad has cilantro in it', /cilantro/],
    ['there is a thunderstorm outside, are you scared?', /thunder/],
    ['Chicago is freezing lately', /Chicago/],
    ['do you remember when my birthday is?', /birthday/],
    ['my fingers hurt from guitar practice', /guitar/],
    ['remember my interview?', /interview/],
    ['night shifts are killing me', /nurse|night shift/],
  ], ['hahaha', 'so sleepy, going to bed', 'nice weather today', 'what are you doing', 'good night', 'ok', "let's grab dinner",
    'just got out of the shower', 'guess what', 'lol that is so funny', 'fine fine', 'see you later'])
  console.log(`English recall coverage ${r.coverage.toFixed(2)} precision ${r.precision.toFixed(2)} silence ${r.silence.toFixed(2)}`)
  assert.ok(r.coverage >= 0.85, 'coverage ' + r.coverage)
  assert.ok(r.precision >= 0.7, 'precision ' + r.precision)
  assert.ok(r.silence >= 0.9, 'silence ' + r.silence)
  const recalled = await EN.mem.recall('Is Biscuit eating well?', 'segX', 300)
  assert.match(recalled, /^\[Things you remember\]/)
  assert.ok(EN.mem.searchArchive('corgis').some(h => /corgi/.test(h.text)), 'plural finds singular')
})

test('Traditional: facts, dates in Traditional, forget, pin, no secrets', () => {
  const cat = find(TW.mem, '湯圓')[0]
  assert.ok(cat, 'cat remembered')
  const live = find(TW.mem, /住在|搬到/)
  assert.equal(live.length, 1, JSON.stringify(live.map(m => m.text)))
  assert.match(live[0].text, /台中/)
  const iv = find(TW.mem, '面試')[0]
  assert.match(iv.text, /11月25日（週三）/)
  const bday = find(TW.mem, '生日')[0]
  assert.match(bday.text, /12月5日（週六）/)
  assert.equal(TW.mem.list().filter(m => /前男友|阿哲/.test(m.text)).length, 0, '「忘掉吧」 in Traditional forgets')
  const shrimp = find(TW.mem, '蝦子')
  assert.equal(shrimp.length, 1, '「你不會忘了我吧？」 did not delete anything')
  assert.ok(shrimp[0].pinned, '「記住喔」 pins')
})

test('Traditional: snapshot in Traditional; recall works across Simplified and Traditional', async () => {
  const snap = TW.mem.snapshot(3000)
  assert.match(snap, /^【長期記憶】/)
  assert.match(snap, /接下來的事：\n(- .*\n)*- .*12月5日（週六）/)
  assert.ok(!/[记忆来这个们说过还]/.test(snap), 'no Simplified characters: ' + snap)
  const r = await evaluate(TW, [
    ['湯圓今天又把我的耳機線咬斷了', /湯圓/],
    ['汤圆今天又调皮了', /湯圓/], // Simplified question, Traditional memory
    ['晚上朋友請我吃蝦子', /蝦子/],
    ['這家店的湯裡放了香菜', /香菜/],
    ['外面在打雷，你怕不怕', /打雷/],
    ['台中最近好冷', /台中/],
    ['你還記得我生日是哪天嗎', /生日/],
    ['吉他練得手指好痛', /吉他/],
    ['小葵到台中了', /小葵/],
  ], ['哈哈哈哈', '好睏喔我去睡了', '今天天氣不錯', '你在幹嘛呢', '晚安', '嗯嗯', '我們去吃飯吧', '我剛洗完澡', '你猜猜看', '笑死我了'])
  console.log(`Traditional recall coverage ${r.coverage.toFixed(2)} precision ${r.precision.toFixed(2)} silence ${r.silence.toFixed(2)}`)
  assert.ok(r.coverage >= 0.85, 'coverage ' + r.coverage)
  assert.ok(r.precision >= 0.7, 'precision ' + r.precision)
  assert.ok(r.silence >= 0.9, 'silence ' + r.silence)
  assert.ok(TW.mem.searchArchive('捷运').length > 0, 'Simplified search finds Traditional lines')
})

test('helpers in English and Traditional', () => {
  const wed = T('2026-12-16T10:00:00')
  assert.equal(absolutize('They have an exam tomorrow', wed).text, 'They have an exam on Dec 17')
  assert.equal(absolutize('Next Saturday we watch a movie', wed).text, 'On Sat, Dec 26 we watch a movie')
  assert.equal(absolutize('They go to the gym every Wednesday', wed).text, 'They go to the gym every Wednesday')
  assert.equal(absolutize('On Friday they hand in the report', wed).at, T('2026-12-18T00:00:00'))
  assert.equal(absolutize('TA下週六要搬家，後天去看房', wed).text, 'TA12月26日（週六）要搬家，12月18日去看房')
  assert.equal(absolutize('TA每週三去健身', wed).text, 'TA每週三去健身')
  assert.equal(relDay(T('2026-12-09T10:00:00'), wed, 'en'), 'last Wed')
  assert.equal(relDay(T('2026-12-09T10:00:00'), wed, 'zh-TW'), '上週三')
  assert.equal(relDay(T('2026-12-18T10:00:00'), wed, 'zh-TW'), '後天')
  assert.equal(fmtDay(wed, T('2025-01-01'), true, 'en'), 'Wed, Dec 16, 2026')
  assert.ok(asksToForget("Please forget about my ex, I don't want to talk about him"))
  assert.ok(asksToForget('Forget it.'))
  assert.ok(!asksToForget("You won't forget me, right?"))
  assert.ok(!asksToForget("Don't forget my birthday"))
  assert.ok(asksToForget('把那件事忘掉吧，別記著了'))
  assert.ok(!asksToForget('你不會忘了我吧？'))
  assert.ok(asksToRemember("Remember this: I'm allergic to peanuts"))
  assert.ok(asksToRemember("Don't forget I'm allergic to peanuts"))
  assert.ok(!asksToRemember('Do you remember my birthday?'))
  assert.ok(asksToRemember('記住喔，我對蝦子過敏'))
  assert.ok(!asksToRemember('你還記得我生日嗎'))
  assert.ok(hasSecret('my password is hunter2') && hasSecret('我的密碼是1234'))
  assert.ok(grounded('They have a corgi named Biscuit', ['I have a corgi, his name is Biscuit'], []).ok)
  assert.ok(!grounded('They love Lightning Coffee', ['look up some coffee for me'], ['the user loves Lightning Coffee']).ok)
  assert.ok(grounded('TA養了一隻貓叫湯圓', ['我养了一只猫，叫汤圆'], []).ok)
  assert.equal(toSimplified('我養了一隻貓，以後再說'), '我养了一只猫，以后再说')
  assert.equal(toSimplified('TA不吃香菜，著名的'), 'TA不吃香菜，著名的', 'Simplified text is never changed')
  assert.equal(stem('corgis'), stem('corgi'))
  assert.equal(stem('baking'), stem('bake'))
})
