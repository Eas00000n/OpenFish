// Hatch question 7 「她最喜欢吃什么？」: 16 common foods + 自己写 in three languages; picked by id, typed in foodCustom,
// old free-text answers still work, nothing picked = the creature's default; pets that exist keep their food.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { has, setLang, tFor } from '../../src/i18n/index.ts'
import { buildSheet } from '../../src/life/persona.ts'
import { FOOD_CHOICES, foodChoice, foodEmoji } from '../../src/life/presets/foods.ts'
import { localName } from '../../src/life/lang/index.ts'
import { fakeApp } from './fake-app.ts'

test('question 7 is a single choice of 16 common foods plus 自己写, in every language', () => {
  const want: Record<string, string[]> = {
    'zh-CN': ['大白饭', '火锅', '饺子', '拉面', '炸鸡', '烤红薯', '寿司', '麻辣烫', '小龙虾', '番茄炒蛋', '汉堡', '草莓蛋糕', '奶茶', '西瓜', '巧克力', '煎饼果子', '自己写'],
    'zh-TW': ['大白飯', '火鍋', '餃子', '拉麵', '炸雞', '烤地瓜', '壽司', '麻辣燙', '小龍蝦', '番茄炒蛋', '漢堡', '草莓蛋糕', '奶茶', '西瓜', '巧克力', '煎餅果子', '自己寫'],
    en: ['Plain white rice', 'Hot pot', 'Dumplings', 'Ramen', 'Fried chicken', 'Baked sweet potatoes', 'Sushi', 'Spicy hot pot skewers', 'Crayfish',
      'Tomato and egg stir-fry', 'Burgers', 'Strawberry cake', 'Bubble tea', 'Watermelon', 'Chocolate', 'Jianbing (Chinese crepes)', 'Write my own'],
  }
  try {
    for (const [l, labels] of Object.entries(want)) {
      setLang(l as 'en')
      const q = fakeApp().life.questions().find(x => x.id === 'food')!
      assert.equal(q.type, 'single')
      assert.equal(q.optional, true)
      assert.equal(q.default, '')
      assert.deepEqual(q.options!.map(o => o.label), labels, l)
      assert.deepEqual(q.options!.map(o => o.value), [...FOOD_CHOICES.map(f => f.id), 'custom'])
      for (const o of q.options!) assert.ok(o.emoji, `${l} ${o.value} emoji`)
      assert.ok(q.hint, 'says what skipping means')
      if (l === 'en') assert.doesNotMatch(JSON.stringify(q), /[㐀-鿿]/)
      if (l === 'zh-TW') assert.doesNotMatch(JSON.stringify(q), /饭|鸡|面|龙|写|选/)
    }
  } finally { setLang('zh-CN') }
  assert.equal(FOOD_CHOICES.length, 16)
  assert.equal(new Set(FOOD_CHOICES.map(f => f.emoji)).size, 16)
})

test('every food choice has its name in her languages (persona, tagline, menu)', () => {
  for (const f of FOOD_CHOICES) {
    for (const l of ['en', 'zh-TW'] as const) assert.ok(has(l, f.zh), `${l} ${f.zh}`)
    assert.doesNotMatch(tFor('en', f.zh), /[㐀-鿿]/)
  }
  assert.equal(foodChoice('rice')?.zh, '大白饭')
  assert.equal(foodChoice('火锅')?.id, 'hotpot')
  assert.equal(foodChoice('螺蛳粉'), undefined)
  assert.equal(foodEmoji('小龙虾'), '🦞')
})

test('the answer becomes her favourite: a picked id, 自己写 with its text, an old free-text answer, or the default', async () => {
  const fav = (answers: Record<string, unknown>) => buildSheet(answers, 11).food
  assert.equal(fav({ food: 'crayfish' }), '小龙虾')
  assert.equal(fav({ food: 'jianbing' }), '煎饼果子')
  assert.equal(fav({ food: 'custom', foodCustom: '  螺蛳粉  ' }), '螺蛳粉')
  assert.equal(fav({ food: 'custom', foodCustom: '妈妈做的红烧肉和外婆包的荠菜馄饨还有一大碗汤' }).length, 20, '≤ 20 characters')
  assert.equal(fav({ food: 'custom', foodCustom: '' }), '大白饭', 'empty custom: the default')
  assert.equal(fav({ food: '妈妈做的红烧肉' }), '妈妈做的红烧肉', 'an old client sending free text')
  assert.equal(fav({ food: '火锅' }), '火锅')
  assert.equal(fav({}), '大白饭')
  assert.equal(fav({ food: '' }), '大白饭')

  // she speaks it in her language, the tagline too
  for (const [lang, name] of [['zh-CN', '寿司'], ['zh-TW', '壽司'], ['en', 'sushi']] as const) {
    const f = fakeApp()
    const { profile } = await f.life.hatch({ food: 'sushi', lang })
    assert.ok(f.life.persona().includes(name), `${lang} persona`)
    assert.ok(profile.tagline.includes(name), `${lang} tagline: ${profile.tagline}`)
    assert.equal(localName(lang, '寿司'), name)
  }
  const f = fakeApp()
  await f.life.hatch({ food: 'custom', foodCustom: '芒果糯米饭', lang: 'en' })
  assert.ok(f.life.persona().includes('芒果糯米饭'), 'typed food stays as typed')
})

test('a pet hatched before keeps her favourite food (sheet untouched, persona untouched)', async () => {
  const f = fakeApp()
  await f.life.hatch({ food: '妈妈做的红烧肉' })
  const before = f.life.persona()
  const sheet = JSON.parse((f.app.db.prepare("select v from life_kv where k='sheet'").get() as { v: string }).v)
  assert.equal(sheet.food, '妈妈做的红烧肉')
  // the app restarts with this version: a new life on the same db
  const { createLife } = await import('../../src/life/index.ts')
  const again = createLife(f.app, { now: () => f.clock.t })
  assert.equal(again.persona(), before)
  assert.ok(again.persona().includes('最喜欢妈妈做的红烧肉'))
})
