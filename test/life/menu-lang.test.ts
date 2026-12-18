// Every item of the feed/gift menu has a name in all three languages, also her favourite when it is one of the
// hatch's food choices (an English page never shows 黄油曲奇 or 火锅).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MENU, petMenu, toCareItem } from '../../src/life/feed.ts'
import { FOOD_CHOICES, foodEmoji } from '../../src/life/presets/foods.ts'

const han = /[一-鿿]/

test('menu names: zh-CN, zh-TW and English all filled, English has no Chinese, zh-TW differs where Taiwan says it differently', () => {
  for (const d of MENU) {
    for (const l of ['zh-CN', 'zh-TW', 'en'] as const) assert.ok(d.name[l]?.trim(), `${d.id} ${l}`)
    assert.ok(!han.test(d.name.en), `${d.id}: ${d.name.en}`)
    if (d.gift) for (const l of ['zh-CN', 'zh-TW', 'en'] as const) assert.ok(d.gift.one[l] && d.gift.many[l].includes('{n}'), `${d.id} gift ${l}`)
  }
  assert.equal(MENU.find(d => d.id === 'cola')!.name['zh-TW'], '可樂')
})

test('her favourite from the hatch choices is named in every language', () => {
  for (const f of FOOD_CHOICES) {
    const m = petMenu({ food: f.zh, foods: [], dislikes: [] }, foodEmoji)
    const fav = m.find(x => x.fav)!
    assert.ok(fav, f.zh)
    const en = toCareItem(fav, 'en').name
    assert.ok(!han.test(en), `${f.zh} -> ${en}`)
    assert.ok(toCareItem(fav, 'zh-TW').name, f.zh)
  }
  // typed by hand: kept as written
  const own = petMenu({ food: '妈妈做的红烧肉', foods: [], dislikes: [] }).find(x => x.fav)!
  assert.equal(toCareItem(own, 'en').name, '妈妈做的红烧肉')
})

test('the hatch questions in the language asked for (the page language at first run), whatever the server runs in', async () => {
  const { questions } = await import('../../src/life/questions.ts')
  const title = (l: 'zh-CN' | 'zh-TW' | 'en') => questions(l).find((q) => q.id === 'userName')!.title
  assert.equal(title('zh-CN'), '她该怎么叫你？')
  assert.equal(title('en'), 'What should she call you?')
  assert.match(title('zh-TW'), /她該怎麼叫你/)
  const food = (l: 'zh-CN' | 'zh-TW' | 'en') => questions(l).find((q) => q.id === 'food')!.options!.map((o) => o.label)
  assert.ok(food('en').includes('Hot pot') && food('zh-TW').some((x) => x.includes('飯')) && food('zh-CN').includes('火锅'))
})
