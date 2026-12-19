import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type Cand, asksToStop, cleanBubble, growRelation, named, nearDuplicate, nicknames, planAnswer, planReaction } from '../../src/rooms/choose.ts'
import { rng } from '../../src/life/util.ts'

const cand = (id: string, name: string, o: Partial<Cand> = {}): Cand => ({ id, names: nicknames(name), talk: 0.5, interests: [], asleep: false, energy: 70, lastSpokeAt: 0, kid: false, ...o })
const four = () => [cand('a', '大肥鱼', { interests: ['火锅', '睡觉'] }), cand('b', '团子', { interests: ['游戏', '猫'], talk: 0.8 }), cand('c', '小咪', { talk: 0.3 }), cand('d', 'Mochi', { interests: ['books'] })]
const inc = (text: string, o: object = {}) => ({ text, mentions: [], images: 0, ...o })

test('names and nicknames', () => {
  assert.deepEqual(nicknames('大肥鱼'), ['大肥鱼', '肥鱼', '鱼鱼'])
  assert.ok(named('鱼鱼你在吗', nicknames('大肥鱼')))
  assert.ok(!named('今天吃鱼了', nicknames('大肥鱼')), 'one character is not a name')
  assert.ok(named('hey mochi!', ['Mochi']) && !named('mochiko', ['Mochi']))
})

test('a mention, a reply or a name decides who answers', () => {
  const r = rng(1)
  assert.deepEqual(planAnswer(inc('@团子 你玩完了没', { mentions: ['b'] }), four(), r, 0).speakers.map((s) => s.id).slice(0, 1), ['b'])
  assert.equal(planAnswer(inc('好吧', { replyToFrom: 'c' }), four(), r, 0).speakers[0].id, 'c')
  assert.equal(planAnswer(inc('小咪今天怎么不说话'), four(), r, 0).speakers[0].id, 'c')
})

test('usually one or two answer, sometimes nobody, rarely everybody', () => {
  const r = rng(42)
  const counts = [0, 0, 0, 0, 0]
  let stickers = 0
  const texts = ['今天好冷啊', '我刚吃完火锅', '你们晚上吃啥', '哈哈', '有人在吗', '这个游戏好难', '明天要早起', '嗯', '看了个电影还不错', '好困']
  for (let i = 0; i < 1000; i++) {
    const p = planAnswer(inc(texts[i % texts.length]), four(), r, 0)
    counts[p.speakers.length]++
    if (p.sticker) stickers++
  }
  const share = counts.map((c) => c / 1000)
  assert.ok(share[1] > 0.45, `one speaker most of the time: ${share}`)
  assert.ok(share[2] > 0.1 && share[2] < 0.4, `two sometimes: ${share}`)
  assert.ok(share[0] > 0.02 && share[0] < 0.2, `none for low-content messages only: ${share}`)
  assert.ok(share[4] < 0.06, `all four rarely: ${share}`)
  assert.ok(stickers > 20, 'a sticker instead of words now and then')
})

test('sleeping pets rarely answer unless called; a called one answers later', () => {
  const cs = four().map((c) => (c.id === 'a' ? c : { ...c, asleep: true }))
  const r = rng(3)
  let woken = 0
  for (let i = 0; i < 200; i++) if (planAnswer(inc('在吗在吗'), cs, r, 0).speakers.some((s) => s.id !== 'a')) woken++
  assert.ok(woken < 20)
  const p = planAnswer(inc('@团子 起床了', { mentions: ['b'] }), cs, r, 0)
  assert.equal(p.speakers[0].id, 'b')
  assert.ok(p.speakers[0].why.includes('woken') && p.speakers[0].delay >= 30_000)
})

test('a kid pet is never picked for romantic talk', () => {
  const cs = [cand('k', '豆豆', { kid: true, talk: 0.95 }), cand('b', '团子')]
  const r = rng(5)
  for (let i = 0; i < 200; i++) {
    const p = planAnswer(inc(i % 2 ? '豆豆你有男朋友吗' : '我好想谈恋爱啊'), cs, r, 0)
    assert.ok(!p.speakers.some((s) => s.id === 'k'))
    assert.ok(!planReaction({ from: 'b', text: '你想谈恋爱吗 @豆豆', mentions: ['k'] }, cs, () => ({ a: 'b', b: 'k', warmth: 0, banter: 0.3, n: 0, jokes: [], updatedAt: 0 }), 1, r, true))
  }
})

test('"be quiet" stops the round', () => {
  for (const s of ['你们别吵了', '都闭嘴', '安静点！', 'stop', '你们都好吵']) assert.ok(asksToStop(s), s)
  for (const s of ['别吵了我在睡觉的时候你们在干嘛呀', '我不想停']) assert.ok(!asksToStop(s), s)
  assert.ok(planAnswer(inc('你们别吵了'), four(), rng(1), 0).stop)
})

test('pet-to-pet chains die out by themselves', () => {
  const r = rng(9)
  const rel = () => ({ a: 'x', b: 'y', warmth: 0.5, banter: 0.8, n: 20, jokes: [], updatedAt: 0 })
  let longest = 0
  for (let round = 0; round < 500; round++) {
    let budget = 1, steps = 0, from = 'a'
    for (;;) {
      const x = planReaction({ from, text: '你们觉得呢？', mentions: [] }, four(), rel, budget, r, false)
      if (!x) break
      steps++
      budget *= 0.5
      from = x.id
      if (steps > 20) break
    }
    longest = Math.max(longest, steps)
  }
  assert.ok(longest <= 6, `longest chain ${longest}`)
  assert.equal(planReaction({ from: 'a', text: '@团子 你说呢', mentions: ['b'] }, four(), rel, 0.01, r, false), null, 'an empty budget ends it even for a mention')
})

test('near-duplicates and "as X said" are caught', () => {
  assert.ok(nearDuplicate('火锅真的好吃啊我也觉得', ['我也觉得火锅真的好吃']))
  assert.ok(nearDuplicate('冬天就该吃火锅！', ['冬天就该吃火锅']))
  assert.ok(!nearDuplicate('哈哈哈', ['哈哈哈']), 'laughing together is fine')
  assert.ok(!nearDuplicate('我更想吃烤肉', ['冬天就该吃火锅']))
  const names = ['小咪', '团子', '阿星']
  assert.equal(cleanBubble('同意小咪说的，火锅yyds', names), '火锅yyds')
  assert.equal(cleanBubble('+1', names), '')
  assert.equal(cleanBubble('就像团子说的那样，冬天就该吃火锅', names), '冬天就该吃火锅')
  assert.equal(cleanBubble('总结一下：大家都想吃火锅', names), '')
  assert.equal(cleanBubble('[小咪] 我才不去', names), '我才不去')
  assert.equal(cleanBubble('As Mochi said, books rule', ['Mochi']), 'books rule')
  assert.equal(cleanBubble('[表情包:haha]', names), '[表情包:haha]')
})

test('relations grow: banter from teasing, inside jokes from words that keep coming back', () => {
  let r = { a: 'a', b: 'b', warmth: 0, banter: 0.3, n: 0, jokes: [] as { w: string; c: number }[], updatedAt: 0 }
  r = growRelation(r, '你才是海苔大盗吧', '谁偷吃了我的海苔大盗', 1)
  r = growRelation(r, '哼，海苔大盗又来了', '我不是海苔大盗', 2)
  assert.ok(r.jokes.some((j) => j.w.includes('海苔') && j.c >= 2), JSON.stringify(r.jokes))
  assert.ok(r.banter > 0.3 && r.n === 2)
})

test('lively mode boosts pet-to-pet reactions with snappier delays while respecting kids and empty budget', () => {
  const r = rng(17)
  const rel = () => ({ a: 'a', b: 'b', warmth: 0.2, banter: 0.4, n: 5, jokes: [], updatedAt: 0 })
  let hits = 0
  let maxDelay = 0
  for (let i = 0; i < 100; i++) {
    const x = planReaction({ from: 'a', text: '我觉得火锅比烧烤好吃', mentions: [] }, four(), rel, 1.5, r, false, { lively: true })
    if (x) {
      hits++
      maxDelay = Math.max(maxDelay, x.delay)
    }
  }
  assert.ok(hits >= 80, `lively reactions should trigger frequently (${hits}/100)`)
  assert.ok(maxDelay <= 4000, `lively delay stays snappy (${maxDelay}ms)`)
  assert.equal(planReaction({ from: 'a', text: 'hello', mentions: [] }, four(), rel, 0.02, r, false, { lively: true }), null)
  const kidCands = [cand('k', '豆豆', { kid: true, talk: 0.95 })]
  assert.equal(planReaction({ from: 'a', text: '我想谈恋爱', mentions: [] }, kidCands, rel, 1.8, r, true, { lively: true }), null)
})
