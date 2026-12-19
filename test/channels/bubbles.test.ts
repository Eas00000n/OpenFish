// Unit tests for bubble splitting (src/life/shape.ts) and defensive channel splitting (src/channels/manager.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shape } from '../../src/life/shape.ts'
import { rng } from '../../src/life/util.ts'
import { splitBubbles } from '../../src/channels/manager.ts'

const o = (x: Partial<Parameters<typeof shape>[1]> = {}) => ({ typingSpeed: 9, rand: rng(1), serious: false, drowsy: false, ...x })
const texts = (raw: string, x = {}) => shape(raw, o(x)).bubbles.map((b) => b.text)

test('shape(): splits newline + // + text on same line, full-width ／／, start //, trailing //', () => {
  assert.deepEqual(texts('先这样吧\n// 再说我也有自己的事\n// 别老盯着我'), ['先这样吧', '再说我也有自己的事', '别老盯着我'])
  assert.deepEqual(texts('先这样吧\n//再说没空格'), ['先这样吧', '再说没空格'])
  assert.deepEqual(texts('// 开头直接来\n// 第二句'), ['开头直接来', '第二句'])
  assert.deepEqual(texts('一\n／／ 二\n／／ 三'), ['一', '二', '三'])
  assert.deepEqual(texts('一 ／／ 二'), ['一', '二'])
  assert.deepEqual(texts('先这样吧 //\n睡了'), ['先这样吧', '睡了'])
  assert.deepEqual(texts('哈\n//\n//\n睡吧'), ['哈', '睡吧'])
})

test('shape(): preserves URLs, file paths, inline code and fenced code blocks', () => {
  assert.deepEqual(texts('看看这个 https://example.com/a/b\n// 还有 https://foo.bar/x?y=1'), ['看看这个 https://example.com/a/b', '还有 https://foo.bar/x?y=1'])
  const code = '给你代码\n```ts\n// comment 1\nconst u = "https://a.b" // inline\n```'
  assert.deepEqual(texts(code), [code])
  assert.deepEqual(texts('运行 `a // b` 就行\n// 真的'), ['运行 `a // b` 就行', '真的'])
})

test('shape(): supports Japanese sticker tag スタンプ', () => {
  const r = shape('やった [スタンプ:cheer]\n// いくよ', o({ lang: 'ja' }))
  assert.deepEqual(r.bubbles.map((b) => [b.text, b.sticker]), [['やった', 'cheer'], ['いくよ', undefined]])
})

test('splitBubbles(): defensive channel splitting preserves URLs/code and caps at 4 bubbles', () => {
  assert.deepEqual(splitBubbles('普通一句话'), ['普通一句话'])
  assert.deepEqual(splitBubbles('先这样吧\n// 再说我也有自己的事\n// 别老盯着我'), ['先这样吧', '再说我也有自己的事', '别老盯着我'])
  assert.deepEqual(splitBubbles('一 // 二 // 三 // 四 // 五'), ['一', '二', '三', '四\n五'])
  assert.deepEqual(splitBubbles('链接 https://example.com/a/b 不拆'), ['链接 https://example.com/a/b 不拆'])
  assert.deepEqual(splitBubbles('看 https://a.com // 看 https://b.com'), ['看 https://a.com', '看 https://b.com'])
  const code = '```js\n// keep me\nconst x = 1 // keep\n```'
  assert.deepEqual(splitBubbles(code), [code])
})
