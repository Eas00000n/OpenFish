// What the model reads around the persona: the chat rules in her language (an English pet gets no Chinese rules), no
// duplicate of the persona's style lines, numbers of her body felt rather than quoted; 【现在】 reads like Chinese.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { houseRules, NOTE_OPEN } from '../../src/core/context.ts'
import { zhDoing } from '../../src/life/lang/index.ts'

test('chat rules: one per language, the harness mechanics only, her body felt not quoted', () => {
  const han = /[一-鿿]/g
  const en = houseRules('Sam', 'en')
  assert.equal((en.replace(NOTE_OPEN, '').replace('</备注>', '').match(han) ?? []).length, 0, en)
  for (const l of ['zh-CN', 'zh-TW', 'en'] as const) {
    const r = houseRules('阿明', l)
    for (const k of ['//', 'SKIP', 'recall_history', NOTE_OPEN]) assert.ok(r.includes(k), `${l}: ${k}`)
    assert.match(r, /1~3|one to three/, `${l}: the same number of bubbles as the persona`)
    assert.doesNotMatch(r, /AI|客服/, `${l}: style lines live in the persona only`)
  }
  assert.match(houseRules('阿明'), /别报里面的数字/)
  assert.match(houseRules('Sam', 'en'), /don't quote its numbers/)
})

test('the persona never lets her call herself 人家', () => {
  for (const f of ['persona.ts', 'persona-tw.ts']) assert.match(readFileSync(new URL(`../../src/life/${f}`, import.meta.url), 'utf8'), /不用「人家」自稱|不用「人家」自称/)
})

test('【现在】 what she is doing reads like Chinese', () => {
  assert.equal(zhDoing('窝在被子里玩手机'), '你窝在被子里玩手机')
  assert.equal(zhDoing('躺着刷手机'), '你躺着刷手机')
  assert.equal(zhDoing('画了一张不太满意的小画'), '你刚画了一张不太满意的小画')
  assert.equal(zhDoing('把衣柜重新整理了一遍'), '你刚把衣柜重新整理了一遍')
  assert.equal(zhDoing('喝了碗粥', true), '你剛喝了碗粥')
  assert.equal(zhDoing('给阳台的植物浇水'), '你在给阳台的植物浇水')
  assert.equal(zhDoing('刷短视频，刷得停不下来'), '你在刷短视频，刷得停不下来')
})
