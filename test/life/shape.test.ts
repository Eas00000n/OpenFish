import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shape } from '../../src/life/shape.ts'
import { rng } from '../../src/life/util.ts'

const o = (x: Partial<Parameters<typeof shape>[1]> = {}) => ({ typingSpeed: 1, rand: rng(1), serious: false, drowsy: false, ...x })
const texts = (raw: string, x = {}) => shape(raw, o(x)).bubbles.map(b => b.text)

test('bubbles split on // lines and tolerate sloppy separators', () => {
  assert.deepEqual(texts('哈\n//\n你又熬夜了\n//\n睡吧'), ['哈', '你又熬夜了', '睡吧'])
  assert.deepEqual(texts('一 // 二'), ['一', '二'])
  assert.deepEqual(texts('一\n  //  \n二\n／／\n三'), ['一', '二', '三'])
  assert.deepEqual(texts('//\n开头就分\n//'), ['开头就分'])
  assert.deepEqual(texts('嗯'), ['嗯'])
})

test('at most 4 bubbles, nothing lost', () => {
  const b = texts('1\n//\n2\n//\n3\n//\n4\n//\n5\n//\n6')
  assert.equal(b.length, 4)
  assert.equal(b.join('\n'), '1\n2\n3\n4\n5\n6')
})

test('stickers, mood tags, SKIP', () => {
  let r = shape('好耶 [表情包:cheer]\n//\n冲 [心情+2]', o())
  assert.deepEqual(r.bubbles.map(b => [b.text, b.sticker]), [['好耶', 'cheer'], ['冲', undefined]])
  assert.equal(r.moodDelta, 2)
  r = shape('哼【表情包：生气】【心情：-1】', o())
  assert.equal(r.bubbles[0].sticker, 'angry')
  assert.equal(r.moodDelta, -1)
  assert.equal(shape('[心情+3][心情+3]', o()).moodDelta, 3)
  assert.equal(shape('嗯 [表情包:notreal]', o()).bubbles[0].sticker, undefined)
  assert.deepEqual(shape('[表情包:hug]', o()).bubbles.map(b => [b.text, b.sticker]), [['', 'hug']])
  assert.deepEqual(shape('SKIP', o()).bubbles, [])
  assert.deepEqual(shape('SKIP: 没什么想说的', o()).bubbles, [])
  assert.equal(shape('抱抱你 [表情包:hug]', o({ serious: true })).bubbles[0].sticker, undefined, 'no stickers when serious')
})

test('markdown goes, code blocks, links and paths stay', () => {
  assert.deepEqual(texts('## 结果\n**做完了**，放在 /Users/a/my_file__x.txt 里'), ['结果\n做完了，放在 /Users/a/my_file__x.txt 里'])
  assert.deepEqual(texts('- 苹果\n- 香蕉'), ['苹果\n香蕉'])
  const code = '改好了\n```js\nconst a = b ** 2 // 注释\n// 单独一行\n```'
  assert.deepEqual(texts(code), [code])
  assert.deepEqual(texts('看这个 https://example.com/a__b/*x*/c?q=1 // 还有 `rm -rf **/tmp`'), ['看这个 https://example.com/a__b/*x*/c?q=1', '还有 `rm -rf **/tmp`'])
  assert.deepEqual(texts('[文档](https://example.com/doc_1)'), ['[文档](https://example.com/doc_1)'])
  assert.deepEqual(texts('C:\\Users\\me\\a_b.txt 好了'), ['C:\\Users\\me\\a_b.txt 好了'])
})

test('AI-isms are trimmed, but never everything', () => {
  assert.deepEqual(texts('好的！我查到了，明天下雨'), ['我查到了，明天下雨'])
  assert.deepEqual(texts('说真的，我不想去'), ['我不想去'])
  assert.deepEqual(texts('明天下雨，记得带伞。希望对你有帮助！'), ['明天下雨，记得带伞。'])
  assert.deepEqual(texts('就这些啦，有什么需要随时告诉我～'), ['就这些啦'])
  assert.deepEqual(texts('好的'), ['好的'])
  assert.deepEqual(texts('<think>想一想</think>行'), ['行'])
})

test('long text is broken at sentence ends, never mid-sentence', () => {
  const s = '今天去超市买了好多东西，结果到家发现忘了买最想吃的那个。'.repeat(6)
  const b = texts(s)
  assert.ok(b.length >= 2 && b.length <= 3)
  assert.equal(b.join(''), s)
  for (const x of b) assert.match(x, /。$/)
  const paras = '第一段说点事情。'.repeat(10) + '\n\n' + '第二段。'.repeat(20)
  assert.equal(texts(paras).length, 2)
  const lines = Array.from({ length: 12 }, (_, i) => `${i + 1}. 第${i}行结果`).join('\n')
  assert.deepEqual(texts(lines), [lines], 'result lines stay together')
})

test('typing delays grow with length, follow typingSpeed, get sleepy', () => {
  const d = (raw: string, x = {}) => shape(raw, o(x)).bubbles.map(b => b.delayMs)
  const [short] = d('嗯'), [long] = d('今天下午我去楼下转了一圈，回来的时候发现钥匙忘在屋里了')
  assert.ok(short < long, `${short} < ${long}`)
  assert.ok(short >= 400 && long <= 6000)
  const [slow] = d('今天下午我去楼下转了一圈', { typingSpeed: 0.5 }), [fast] = d('今天下午我去楼下转了一圈', { typingSpeed: 2 })
  assert.ok(fast < slow)
  const [drowsy] = d('嗯', { drowsy: true })
  assert.ok(drowsy > 3000)
  const many = d('一\n//\n二二二二二二二二二二二二\n//\n三')
  assert.ok(many.every(x => x >= 400 && x <= 6000))
})
