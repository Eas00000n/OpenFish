import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSheet, characterBlock, renderPersona } from '../../src/life/persona.ts'
import { validPolish } from '../../src/life/index.ts'
import { planDay } from '../../src/life/day.ts'
import { setLang } from '../../src/i18n/index.ts'
import { fakeApp } from './fake-app.ts'

const LEFTOVER = /\{[A-Za-z]+\}|undefined|NaN|null|\[object/

test('questions: 8-10, all skippable with a default', () => {
  const { life } = fakeApp()
  const qs = life.questions()
  assert.ok(qs.length >= 8 && qs.length <= 10, `${qs.length} questions`)
  for (const q of qs) {
    assert.equal(q.optional, true, q.id)
    assert.ok('default' in q, q.id)
    if (q.type === 'single' || q.type === 'multi') assert.ok(q.options?.length, q.id)
  }
  assert.equal(new Set(qs.map(q => q.id)).size, qs.length)
})

test('「她是什么样的角色？」offers 大肥鱼, 哈基米 and 自己写, in every language', () => {
  const want = {
    'zh-CN': ['大肥鱼', '哈基米', '自己写'],
    'zh-TW': ['大肥魚', '哈基米', '自己寫'],
    en: ['Big Fat Fish', 'Hakimi', 'Write my own'],
    ja: ['ビッグファットフィッシュ', 'ハキミ', '自分で書く'],
  } as const
  try {
    for (const [l, labels] of Object.entries(want)) {
      setLang(l as keyof typeof want)
      const q = fakeApp().life.questions().find(x => x.id === 'species')!
      assert.deepEqual(q.options!.map(o => o.value), ['dafeifish', 'hakimi', 'custom'], l)
      assert.deepEqual(q.options!.map(o => o.label), labels, l)
      assert.equal(q.default, 'dafeifish')
      for (const o of q.options!) assert.ok(o.emoji && o.desc, `${l} ${o.value} has an emoji and a line under it`)
      if (l === 'en') assert.doesNotMatch(JSON.stringify(q), /[㐀-鿿]/, l)
      if (l === 'zh-TW') assert.doesNotMatch(JSON.stringify(q), /养|鱼|写/, l)
    }
  } finally { setLang('zh-CN') }
})

test('hakimi hatches cleanly with her own avatar and soft catgirl persona', async () => {
  const { life } = fakeApp()
  const { profile, intro } = await life.hatch({ species: 'hakimi' })
  assert.equal(profile.name, '哈基米')
  assert.equal(profile.species, '哈基米')
  assert.equal(profile.avatar, '/art/hakimi/avatar.webp')
  assert.ok(intro.length > 0)
  const persona = life.persona()!
  assert.doesNotMatch(persona, LEFTOVER)
  assert.match(persona, /猫娘/)
  assert.match(persona, /喵/)
})

test('removed creatures still hatch whole when an old client sends their key', async () => {
  for (const [key, label] of [['cat', '猫'], ['fox', '狐狸'], ['dragon', '龙'], ['rabbit', '兔子']]) {
    const { life } = fakeApp()
    const { profile } = await life.hatch({ species: key })
    assert.equal(profile.species, label)
    assert.notEqual(profile.avatar, '🥚', 'its own emoji, not the custom egg')
    assert.doesNotMatch(life.persona()!, LEFTOVER)
  }
})

test('200 hatches with the same answers all differ', () => {
  const answers = { species: 'dafeifish', userName: '小明', knowledge: 'teen', food: '大白饭' }
  const personas = new Set<string>(), days = new Set<string>()
  const quirkSets = new Set<string>()
  for (let seed = 1; seed <= 200; seed++) {
    const s = buildSheet(answers, seed * 7919)
    const p = renderPersona(s)
    assert.doesNotMatch(p, LEFTOVER, `seed ${seed}`)
    assert.match(p, /小明/)
    assert.match(p, /大白饭/)
    personas.add(p)
    quirkSets.add(s.quirks.join('|') + s.backstory.join('|'))
    days.add(planDay(s, '2026-12-15').blocks.map(b => b.text).join('|'))
  }
  assert.equal(personas.size, 200)
  assert.ok(quirkSets.size >= 195, `quirks+backstory differ: ${quirkSets.size}`)
  assert.ok(days.size >= 195, `days differ: ${days.size}`)
})

test('every species, skipped answers and odd input still give a whole persona', () => {
  const inputs: Record<string, unknown>[] = [{}, { species: 'cat' }, { species: 'fox', name: '阿狸' }, { species: 'dragon', knowledge: 'kid' },
    { species: 'rabbit', relation: 'lover', sleep: 'owl' }, { species: 'custom', speciesCustom: '企鹅' }, { species: '小蘑菇精' },
    { species: 'custom' }, { personality: 80 }, { personality: { lazy: 100, chatty: 0 } }, { hobbies: ['nope', 'cook'] },
    { userName: 42, name: null, food: ['x'], extra: '怕黑'.repeat(200) }, { relation: 'pet' }]
  for (const a of inputs) {
    const s = buildSheet(a, 12345)
    const p = renderPersona(s)
    assert.doesNotMatch(p, LEFTOVER, JSON.stringify(a))
    assert.ok(p.length > 1500 && p.length < 6000, `length ${p.length}`)
    for (const must of ['//', '[表情包:', 'SKIP', '[心情+1]', '【现在】', '12356', 'AI']) assert.ok(p.includes(must), must)
  }
  assert.match(renderPersona(buildSheet({ species: 'custom', speciesCustom: '企鹅' }, 1)), /小企鹅/)
  assert.match(renderPersona(buildSheet({ relation: 'pet' }, 1)), /主人/)
  assert.match(renderPersona(buildSheet({ personality: { lazy: 100 } }, 1)), /能躺着绝不坐着/)
  assert.match(renderPersona(buildSheet({ knowledge: 'kid' }, 1)), /像个小孩子/)
})

test('hatch stores the pet; persona is byte-stable; editPersona overrides and resets', async () => {
  const { life, config, events } = fakeApp()
  assert.equal(life.profile(), null)
  const before = life.persona()
  assert.equal(before, life.persona())
  const { profile, intro } = await life.hatch({ species: 'fox', userName: '阿杰' })
  assert.equal(profile.species, '狐狸')
  assert.equal(profile.userName, '阿杰')
  assert.ok(intro.length > 4 && !intro.includes('{'))
  assert.equal(config.onboarded, true)
  assert.ok(events.some(e => e.type === 'status'))
  const p = life.persona()
  assert.notEqual(p, before)
  assert.equal(p, life.persona())
  life.editPersona('我自己写的人设')
  assert.equal(life.persona(), '我自己写的人设')
  life.editPersona('')
  assert.equal(life.persona(), p)
})

test('LLM polish is used only when it keeps every fact', async () => {
  const s = buildSheet({ species: 'cat', food: '猫条' }, 99)
  const orig = characterBlock(s)
  const good = orig.replace('平时喜欢：', '没事的时候最喜欢：').replace('不熬夜，', '她不熬夜，')
  assert.equal(validPolish(orig, good, s), good)
  assert.equal(validPolish(orig, good.replace('猫条', '小鱼干'), s), null, 'dropped a fact')
  assert.equal(validPolish(orig, good + '\n- 她常说「{name}来啦」', s), null, 'placeholder')
  assert.equal(validPolish(orig, orig.slice(0, 200), s), null, 'too short')
  assert.equal(validPolish(orig, '好的，下面是改写：\n' + good, s), null, 'chatter')

  const polished = fakeApp({ llm: async () => ({ message: { role: 'assistant', content: '关于你自己\n- 只剩一行' }, usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 }, finish: 'stop' }) })
  await polished.life.hatch({ species: 'cat' })
  assert.match(polished.life.persona(), /吃的：最喜欢/, 'bad polish falls back to the template')
  const ok = fakeApp({ llm: async r => {
    const text = String(r.messages[1].content).split('\n\n').slice(1).join('\n\n')
    return { message: { role: 'assistant', content: text.replace('平时喜欢：', '没事最爱：') }, usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 }, finish: 'stop' }
  } })
  await ok.life.hatch({ species: 'cat' })
  assert.match(ok.life.persona(), /没事最爱：/)
})
