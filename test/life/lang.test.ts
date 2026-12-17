import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as OpenCC from 'opencc-js'
import { dict, has } from '../../src/i18n/index.ts'
import * as P from '../../src/life/presets/index.ts'
import { buildSheet, introFor, renderPersona } from '../../src/life/persona.ts'
import { planDay } from '../../src/life/day.ts'
import { crisis, low, optIn, optOut, urgent } from '../../src/life/care.ts'
import { shape } from '../../src/life/shape.ts'
import { fakeApp } from './fake-app.ts'

const LEFTOVER = /\{[A-Za-z]+\}|undefined|NaN|null|\[object/
const CJK = /[㐀-鿿]/
const toT = OpenCC.Converter({ from: 'cn', to: 'tw' }), toS = OpenCC.Converter({ from: 'tw', to: 'cn' })
// same rule as test/i18n/coverage.test.ts: characters that only exist in Simplified, minus ones Taiwan uses too
const SHARED = new Set([...'里才只台干后面发系制范松采致占卷借御准凄征症仆冲斗谷伙念'])
const simplifiedIn = (s: string) => [...new Set([...s].filter(c => CJK.test(c) && !SHARED.has(c) && toT(c) !== c && toS(c) === c))]

test('every pool item and day text has en and zh-TW', () => {
  const missing: string[] = []
  const walk = (v: unknown, k = ''): void => {
    if (typeof v === 'string') { if (CJK.test(v) && !['key', 'emoji', 'scene'].includes(k) && !(has('en', v) && has('zh-TW', v))) missing.push(v) }
    else if (Array.isArray(v)) v.forEach(x => walk(x, k))
    else if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) walk(x, kk)
  }
  for (const n of ['PRESETS', 'CUSTOM', 'QUIRKS', 'MAJORS', 'DISLIKES', 'HATES', 'LIKES', 'HABITS', 'BACKSTORY', 'PROJECTS', 'OPINIONS', 'LATELY', 'HOBBIES', 'SMALL_THINGS', 'STICKERS', 'DAY_TEXT'])
    walk((P as Record<string, unknown>)[n])
  assert.deepEqual(missing, [])
  const tw = Object.values(dict('zh-TW')).map(v => (typeof v === 'string' ? v : v.other)).join('')
  assert.deepEqual(simplifiedIn(tw), [])
})

test('an English pet: persona, day and intro have no Chinese left', () => {
  for (const species of ['dafeifish', 'cat', 'fox', 'dragon', 'rabbit']) for (let seed = 1; seed < 40; seed++) {
    const s = buildSheet({ species, userName: 'Sam', hobbies: ['anime', 'cook'] }, seed * 7919, 'en')
    const p = renderPersona(s)
    assert.doesNotMatch(p, LEFTOVER)
    assert.doesNotMatch(p, CJK, `${species} ${seed}: ${p.match(/.{20}[㐀-鿿].{20}/)?.[0]}`)
    for (const must of ['[sticker:', 'SKIP', '[mood+1]', '[Now]', '988', 'openfish-help', 'group chat', 'answer in that language']) assert.ok(p.includes(must), must)
    for (const ai of ["I'm here for you", "That's a great question", 'em dash']) assert.ok(p.includes(ai), `ban list names ${ai}`)
    // she is "you" in her own persona; her day is read back to her too
    assert.doesNotMatch(p, /\b(she|her|herself)\b/i, `${species} ${seed}: ${p.match(/.{30}\b(she|her|herself)\b.{20}/i)?.[0]}`)
    assert.ok(p.split('\n')[0].length < 60, 'the first line is just who she is')
    assert.doesNotMatch(p.match(/\[sticker:name\][^\n]*/)![0], /\([A-Z]/, 'sticker labels in lowercase')
    const day = planDay(s, '2026-12-15').blocks.map(b => b.text).join('|')
    assert.doesNotMatch(day, CJK, day)
    assert.doesNotMatch(day, /\b(she|her|herself)\b/i, day)
    assert.doesNotMatch(day, LEFTOVER, day)
    assert.doesNotMatch(introFor(s), CJK)
  }
})

test('a zh-TW pet: Traditional only, Taiwan wording', () => {
  for (let seed = 1; seed < 40; seed++) {
    const s = buildSheet({ species: seed % 2 ? 'dafeifish' : 'rabbit', userName: '阿明' }, seed * 104729, 'zh-TW')
    const p = renderPersona(s)
    assert.doesNotMatch(p, LEFTOVER)
    assert.deepEqual(simplifiedIn(p), [], `seed ${seed}`)
    for (const must of ['[貼圖:', 'SKIP', '[心情+1]', '【現在】', '1925', 'openfish-help', '群組']) assert.ok(p.includes(must), must)
    const day = planDay(s, '2026-12-15').blocks.map(b => b.text).join('|')
    assert.deepEqual(simplifiedIn(day), [], day)
  }
})

test('hatch speaks the UI language; setLang switches at the next segment and keeps edits', async () => {
  const en = fakeApp()
  en.config.ui.language = 'en'
  await en.life.hatch({ species: 'cat', userName: 'Sam' })
  assert.equal(en.life.lang(), 'en')
  assert.equal(en.config.lang, 'en')
  assert.doesNotMatch(en.life.persona()!, CJK)
  assert.doesNotMatch(JSON.stringify(en.life.profile()), CJK)
  assert.match(en.life.status().text, /^[ -~]+$/)

  const { life, config } = fakeApp()
  await life.hatch({ species: 'dafeifish', userName: '小明' })
  const zh = life.persona()!
  assert.match(zh, /【现在】/)
  assert.equal(life.profile()!.name, '大肥鱼')
  assert.ok(life.setLang('zh-TW'))
  assert.equal(config.lang, 'zh-TW')
  const tw = life.persona()!
  assert.match(tw, /【現在】/)
  assert.equal(life.profile()!.name, '大肥魚')
  life.setLang('zh-CN')
  assert.equal(life.persona(), zh, 'back to zh-CN gives the same bytes')
  assert.equal(life.profile()!.name, '大肥鱼')

  life.editPersona('我自己写的人设\n\n别的设定')
  life.setLang('en')
  const edited = life.persona()!
  assert.ok(edited.startsWith('我自己写的人设\n\n别的设定\n\nLanguage\n'), edited)
  life.setLang('zh-TW')
  assert.equal(life.persona()!.split('\n\n').filter(p => /^(Language|說話用的語言)\n/.test(p)).length, 1)
  assert.throws(() => life.setLang('fr' as never))
})

test('crisis, low mood, urgency and opt-out are heard in all three languages', () => {
  for (const s of ['我不想活了', '我不想活了', 'I want to die', 'i dont want to live anymore', 'thinking about ending my life', '想自殺']) assert.ok(crisis(s), s)
  for (const s of ['今天好难过', '今天好難過', 'feeling really down today', "i'm so sad"]) assert.ok(low(s), s)
  for (const s of ['急！', '很急', 'help', 'urgent', 'need this asap', '緊急']) assert.ok(urgent(s), s)
  for (const s of ['好吃死了', 'this game is killing me lol', 'hello']) assert.ok(!crisis(s), s)
  for (const s of ['别主动找我', '別主動找我', 'stop texting me first', 'leave me alone', '不要主動傳訊息給我']) assert.ok(optOut(s), s)
  for (const s of ['可以主动找我了', '可以主動找我了', 'you can text me first again']) assert.ok(optIn(s), s)
})

test('a message wakes her drowsy, an urgent one in any language wakes her right up', () => {
  for (const msg of ['在吗', 'u up?', '在嗎']) {
    const { life, clock } = fakeApp({ start: new Date(2026, 11, 15, 3, 0).getTime() })
    life.onUserMessage?.(msg)
    assert.ok(life.shapeReply!('嗯').bubbles[0].delayMs > 0)
    void clock
  }
  for (const msg of ['help', '急', '緊急', 'urgent!!']) {
    const a = fakeApp({ start: new Date(2026, 11, 15, 3, 0).getTime() })
    const slow = fakeApp({ start: new Date(2026, 11, 15, 3, 0).getTime() })
    a.life.onUserMessage?.(msg); slow.life.onUserMessage?.('hi')
    const d = (x: typeof a) => x.life.shapeReply!('ok ok ok ok ok ok').bubbles[0].delayMs
    assert.ok(d(a) < d(slow), msg)
  }
})

test('shapeReply: stickers by id or by label in any language, mood tag and SKIP', () => {
  const o = { typingSpeed: 9, rand: () => 0.5, serious: false, drowsy: false }
  for (const [raw, lang] of [['ok [sticker:hug]', 'en'], ['ok [sticker:hug]', 'zh-CN'], ['好 [表情包:抱抱]', 'zh-CN'], ['好 [貼圖:抱抱]', 'zh-TW'], ['ok [sticker:Hug]', 'en'], ['ok [贴图:hug]', 'zh-TW']] as const) {
    const r = shape(raw, { ...o, lang })
    assert.equal(r.bubbles.at(-1)!.sticker, 'hug', raw)
    assert.doesNotMatch(r.bubbles.map(b => b.text).join(''), /sticker|表情|貼圖/i, raw)
  }
  assert.equal(shape('nice [mood+2]', { ...o, lang: 'en' }).moodDelta, 2)
  assert.equal(shape('好 [心情-1]', { ...o, lang: 'zh-TW' }).moodDelta, -1)
  assert.equal(shape('Sure! Of course it works. Hope this helps!', { ...o, lang: 'en' }).bubbles.map(b => b.text).join(' '), 'Of course it works.')
})
