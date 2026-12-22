import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../../src/memory/store.ts'
import { Extractor, DEDUP_PREFILTER_THRESHOLD } from '../../src/memory/extract.ts'
import { detectPolarityConflict, hasPolarityConflict } from '../../src/memory/polarity.ts'
import { openDb, makeApp, FakeLlm } from './helpers.ts'

function makeExtractor() {
  const db = openDb(':memory:')
  const store = new Store(db)
  const { app } = makeApp(db, new FakeLlm())
  let now = Date.parse('2026-12-01T10:00:00Z')
  const extractor = new Extractor(app, store, {
    now: () => now,
    debounceMs: 1000,
    names: () => ({ pet: '大肥鱼', user: '阿星' }),
  })
  const tick = (ms = 60_000) => (now += ms)
  return { db, store, extractor, tick }
}

test('hasPolarityConflict: detects ZH state flips, polarity reversals, transitions, and Traditional Chinese', () => {
  const coffee = detectPolarityConflict('每天早上爱喝美式咖啡', '戒掉咖啡改喝绿茶了')
  assert.equal(coffee.isConflict, true)
  assert.ok(coffee.reasons.includes('zh_state_flip'))
  assert.ok(coffee.reasons.includes('zh_polarity_flip'))

  assert.equal(hasPolarityConflict('每周五晚上去健身', '取消了周五的健身计划'), true)
  assert.equal(hasPolarityConflict('TA住在上海', 'TA搬到杭州了'), true)
  assert.equal(hasPolarityConflict('TA住在上海', 'TA搬离上海了'), true)
  assert.equal(hasPolarityConflict('每天早上跑步', '暂停了晨跑习惯'), true)
  assert.equal(hasPolarityConflict('我喜欢喝咖啡', '我不喜欢喝咖啡'), true)
  assert.equal(hasPolarityConflict('TA爱吃香菜', 'TA讨厌香菜'), true)

  const trans = detectPolarityConflict('平时喝冰美式', '以前一直喝美式，现在改成乌龙茶了')
  assert.equal(trans.isConflict, true)
  assert.ok(trans.reasons.includes('zh_transition'))

  // Traditional Chinese folds to Simplified before detection
  assert.equal(hasPolarityConflict('TA喜歡喝咖啡', 'TA討厭喝咖啡'), true)
  assert.equal(hasPolarityConflict('TA住在台北', 'TA搬離台北了'), true)
})

test('hasPolarityConflict: detects EN state flips, polarity reversals, and transitions', () => {
  const coffee = detectPolarityConflict('loves iced coffee every morning', 'quit coffee and switched to green tea')
  assert.equal(coffee.isConflict, true)
  assert.ok(coffee.reasons.includes('en_state_flip'))
  assert.ok(coffee.reasons.includes('en_polarity_flip'))

  assert.equal(hasPolarityConflict('I love spicy food', 'I hate spicy food'), true)
  assert.equal(hasPolarityConflict('I like jazz music', "I don't like jazz music"), true)
  assert.equal(hasPolarityConflict('plans to travel next month', 'cancelled the travel plan'), true)
  assert.equal(hasPolarityConflict('drinks coffee every morning', 'used to drink coffee, now drinks tea'), true)
})

test('hasPolarityConflict: does not flag paraphrases or safe negative phrases', () => {
  assert.equal(hasPolarityConflict('我每天早上都喝冰美式', '每天早上喜欢喝一杯冰美式'), false)
  assert.equal(hasPolarityConflict('喜欢喝冰美式', '每天都喜欢喝冰美式'), false)
  assert.equal(hasPolarityConflict('最近戒了咖啡', '最近戒掉咖啡'), false)
  assert.equal(hasPolarityConflict('quit coffee', 'stopped drinking coffee'), false)
  assert.equal(hasPolarityConflict('I love drinking iced coffee every morning', 'I enjoy drinking iced coffee in the morning'), false)
  assert.equal(hasPolarityConflict('喜欢喝咖啡，不用担心失眠', '每天都喜欢喝咖啡'), false)
  assert.equal(hasPolarityConflict('睡不着的时候喜欢听音乐', '喜欢听音乐'), false)
  assert.equal(hasPolarityConflict('我喜欢绿茶，不喝咖啡', '我最爱绿茶，不喝咖啡'), false)
  assert.equal(hasPolarityConflict('I love tea and never drink coffee', "I enjoy tea and don't drink coffee"), false)
})

test('Extractor.add: ZH coffee -> tea state flip supersedes old memory', () => {
  const { store, extractor, tick } = makeExtractor()
  const oldRow = extractor.add({
    kind: 'preference', text: '每天早上喜欢喝美式咖啡', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['a1'], ts: tick(),
  })!
  const newRow = extractor.add({
    kind: 'preference', text: '最近戒掉咖啡改喝绿茶了', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['a2'], ts: tick(),
  })!

  const active = store.active()
  assert.equal(active.length, 1)
  assert.equal(active[0].id, newRow.id)
  assert.equal(store.get(oldRow.id)?.supersededBy, newRow.id)
})

test('Extractor.add: EN coffee -> tea state flip supersedes old memory', () => {
  const { store, extractor, tick } = makeExtractor()
  const oldRow = extractor.add({
    kind: 'preference', text: 'I love drinking iced coffee every morning', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['e1'], ts: tick(),
  })!
  const newRow = extractor.add({
    kind: 'preference', text: 'I quit coffee and switched to tea', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['e2'], ts: tick(),
  })!

  const active = store.active()
  assert.equal(active.length, 1)
  assert.equal(active[0].id, newRow.id)
  assert.equal(store.get(oldRow.id)?.supersededBy, newRow.id)
})

test('Extractor.add: ZH cancelled plan supersedes old plan; unrelated flip keeps both active', () => {
  const { store, extractor, tick } = makeExtractor()
  const gym = extractor.add({
    kind: 'event', text: '每周五晚上去健身', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['g1'], ts: tick(),
  })!
  const cancel = extractor.add({
    kind: 'event', text: '取消了周五的健身计划', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['g2'], ts: tick(),
  })!
  assert.equal(store.get(gym.id)?.supersededBy, cancel.id)

  const coffee = extractor.add({
    kind: 'preference', text: '每天早上喜欢喝美式咖啡', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['u1'], ts: tick(),
  })!
  const sleep = extractor.add({
    kind: 'preference', text: '最近戒掉熬夜了', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['u2'], ts: tick(),
  })!
  assert.equal(store.get(coffee.id)?.supersededBy, undefined)
  assert.equal(store.get(sleep.id)?.supersededBy, undefined)
  assert.equal(store.active().length, 3)
})

test('Extractor.add: paraphrases refine or dedup instead of superseding', () => {
  const { store, extractor, tick } = makeExtractor()
  const first = extractor.add({
    kind: 'preference', text: '喜欢喝冰美式', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['p1'], ts: tick(),
  })!
  const dup = extractor.add({
    kind: 'preference', text: '每天都喜欢喝冰美式', slot: '', importance: 6, confidence: 0.9,
    pinned: false, source: ['p2'], ts: tick(),
  })!

  assert.equal(dup.id, first.id)
  assert.equal(dup.importance, 6)
  assert.deepEqual(dup.source, ['p1', 'p2'])
  assert.equal(store.active().length, 1)
  assert.equal(store.all().length, 1)
  assert.equal(store.get(first.id)?.supersededBy, undefined)

  // More detailed non-conflicting phrasing refines in place rather than superseding
  const refined = extractor.add({
    kind: 'preference', text: '上班前很喜欢喝冰美式还要双份浓缩', slot: '', importance: 6, confidence: 0.9,
    pinned: false, source: ['p3'], ts: tick(),
  })!
  assert.equal(refined.id, first.id)
  assert.equal(refined.text, '上班前很喜欢喝冰美式还要双份浓缩')
  assert.equal(store.active().length, 1)
  assert.equal(store.all().length, 1)
  assert.equal(store.get(first.id)?.supersededBy, undefined)
})

test('Extractor.add: switches to FTS5 prefilter at DEDUP_PREFILTER_THRESHOLD', () => {
  assert.equal(DEDUP_PREFILTER_THRESHOLD, 2000)
  const { store, extractor, tick } = makeExtractor()

  let coffeeRowId = ''
  let dupRowId = ''
  store.tx(() => {
    coffeeRowId = store.insert({
      kind: 'preference', text: '每天早上喜欢喝美式咖啡', ts: tick(1), source: ['seed-coffee'],
    }).id
    dupRowId = store.insert({
      kind: 'preference', text: '喜欢打羽毛球', ts: tick(1), source: ['seed-dup'],
    }).id
    for (let i = 0; i < DEDUP_PREFILTER_THRESHOLD; i++) {
      store.insert({ kind: 'event', text: `记录编号项${i}参观博物馆`, ts: tick(1) })
    }
  })
  assert.ok(store.activeCount() >= DEDUP_PREFILTER_THRESHOLD)

  let activeCalls = 0
  let candidateCalls = 0
  const origActive = store.active.bind(store)
  const origCandidates = store.items.candidates.bind(store.items)
  store.active = () => { activeCalls++; return origActive() }
  store.items.candidates = (...args) => { candidateCalls++; return origCandidates(...args) }

  // Conflict supersedes via FTS5 prefilter without scanning store.active()
  const flipped = extractor.add({
    kind: 'preference', text: '最近戒掉咖啡改喝绿茶了', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['hi-1'], ts: tick(),
  })!
  assert.equal(activeCalls, 0)
  assert.equal(candidateCalls, 1)
  assert.equal(store.get(coffeeRowId)?.supersededBy, flipped.id)

  // Duplicate merges via FTS5 prefilter without scanning store.active()
  const dup = extractor.add({
    kind: 'preference', text: '喜欢打羽毛球', slot: '', importance: 6, confidence: 0.9,
    pinned: false, source: ['hi-2'], ts: tick(),
  })!
  assert.equal(activeCalls, 0)
  assert.equal(candidateCalls, 2)
  assert.equal(dup.id, dupRowId)
  assert.ok(dup.source.includes('hi-2'))

  // Novel memory with zero FTS5 candidates inserts cleanly without scanning store.active()
  const novel = extractor.add({
    kind: 'preference', text: '买了新望远镜看土星环', slot: '', importance: 5, confidence: 0.9,
    pinned: false, source: ['hi-3'], ts: tick(),
  })!
  assert.equal(activeCalls, 0)
  assert.equal(candidateCalls, 3)
  assert.equal(store.get(novel.id)?.text, '买了新望远镜看土星环')
})

test('Extractor.add: non-conflicting preferences with distinct qualifiers or activities coexist', () => {
  const coexistPairs: Array<[string, string, string]> = [
    ['temperature qualifier (ZH)', 'TA喜欢喝热咖啡', 'TA不喜欢喝冰咖啡'],
    ['shared time, different activity (ZH)', 'TA喜欢周末去爬山', 'TA不喜欢周末去加班'],
    ['time qualifier differs (ZH)', 'TA喜欢早上喝咖啡', 'TA不喜欢晚上喝咖啡'],
    ['flavor/style qualifier differs (ZH)', 'TA喜欢吃辣火锅', 'TA不喜欢吃清汤火锅'],
    ['different objects (ZH)', 'TA喜欢养猫', 'TA不喜欢养狗'],
    ['temperature qualifier (EN)', 'User likes hot tea', 'User dislikes iced tea'],
    ['shared time, different activity (EN)', 'User likes hiking on weekends', 'User dislikes working overtime on weekends'],
  ]

  for (const [label, firstText, secondText] of coexistPairs) {
    const { store, extractor, tick } = makeExtractor()
    const first = extractor.add({
      kind: 'preference', text: firstText, slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['src-1'], ts: tick(),
    })!
    const second = extractor.add({
      kind: 'preference', text: secondText, slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['src-2'], ts: tick(),
    })!

    const active = store.active()
    assert.equal(active.length, 2, `${label}: expected both active, got ${active.map(r => r.text).join(' | ')}`)
    assert.equal(store.get(first.id)?.supersededBy, undefined, `${label}: first should not be superseded`)
    assert.equal(store.get(second.id)?.supersededBy, undefined, `${label}: second should not be superseded`)
  }
})

test('Extractor.add: genuine same-target polarity flips supersede old memory', () => {
  const supersedePairs: Array<[string, string, string]> = [
    ['exact object flip (ZH)', 'TA喜欢喝咖啡', 'TA不喜欢喝咖啡'],
    ['exact qualified object flip (ZH)', 'TA喜欢喝冰咖啡', 'TA不喜欢喝冰咖啡'],
    ['Traditional Chinese flip', 'TA喜歡喝咖啡', 'TA討厭喝咖啡'],
    ['exact object flip (EN)', 'User likes jazz music', "User doesn't like jazz music"],
  ]

  for (const [label, firstText, secondText] of supersedePairs) {
    const { store, extractor, tick } = makeExtractor()
    const first = extractor.add({
      kind: 'preference', text: firstText, slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['src-1'], ts: tick(),
    })!
    const second = extractor.add({
      kind: 'preference', text: secondText, slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['src-2'], ts: tick(),
    })!

    const active = store.active()
    assert.equal(active.length, 1, `${label}: expected only second active, got ${active.map(r => r.text).join(' | ')}`)
    assert.equal(active[0].id, second.id, `${label}: active item should be second`)
    assert.equal(store.get(first.id)?.supersededBy, second.id, `${label}: first should be superseded by second`)
  }
})

test('Issue #33 regression: shared experiences, inside jokes, and distinct preferences coexist', () => {
  const cases: Array<{ label: string; kind: 'relationship' | 'event' | 'preference'; first: string; second: string }> = [
    {
      label: '@yjw4399 whale tail vs whale sticker inside joke (relationship)',
      kind: 'relationship',
      first: '小鲸鱼的尾巴不能乱摸，后来我借你当过被子。',
      second: '你们之间的梗：TA送我鲸鱼贴纸，我说收着，尾巴都翘起来了',
    },
    {
      label: '@yjw4399 whale tail vs whale sticker inside joke (event)',
      kind: 'event',
      first: '小鲸鱼的尾巴不能乱摸，后来我借你当过被子。',
      second: '你们之间的梗：TA送我鲸鱼贴纸，我说收着，尾巴都翘起来了',
    },
    {
      label: 'first vs second movie together (event)',
      kind: 'event',
      first: '第一次一起看电影',
      second: '第二次一起看电影',
    },
    {
      label: 'drew whale vs gifted whale sticker (relationship)',
      kind: 'relationship',
      first: '之前画过鲸鱼送给TA',
      second: 'TA送了我鲸鱼贴纸',
    },
    {
      label: 'hot latte vs iced americano (preference)',
      kind: 'preference',
      first: 'TA喜欢喝热拿铁',
      second: 'TA不太喝冰美式',
    },
  ]

  for (const c of cases) {
    const { store, extractor, tick } = makeExtractor()
    const first = extractor.add({
      kind: c.kind, text: c.first, slot: '', importance: 6, confidence: 0.9,
      pinned: false, source: ['i33-1'], ts: tick(),
    })!
    const second = extractor.add({
      kind: c.kind, text: c.second, slot: '', importance: 6, confidence: 0.9,
      pinned: false, source: ['i33-2'], ts: tick(),
    })!

    const active = store.active()
    assert.equal(active.length, 2, `${c.label}: expected both active, got ${active.map(r => r.text).join(' | ')}`)
    assert.equal(store.get(first.id)?.supersededBy, undefined, `${c.label}: first must not be superseded`)
    assert.equal(store.get(second.id)?.supersededBy, undefined, `${c.label}: second must not be superseded`)
  }
})

test('Issue #33 regression: real state updates still supersede cleanly', () => {
  const cases: Array<{ label: string; kind: 'profile' | 'preference' | 'event'; first: string; second: string }> = [
    { label: 'residence move (profile)', kind: 'profile', first: 'TA住在上海', second: 'TA搬到杭州了' },
    { label: 'coffee preference flip (preference)', kind: 'preference', first: 'TA喜欢喝咖啡', second: 'TA不喜欢喝咖啡' },
    { label: 'cancelled gym plan (event)', kind: 'event', first: '每周五晚上去健身', second: '取消了周五的健身计划' },
  ]

  for (const c of cases) {
    const { store, extractor, tick } = makeExtractor()
    const first = extractor.add({
      kind: c.kind, text: c.first, slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['ru-1'], ts: tick(),
    })!
    const second = extractor.add({
      kind: c.kind, text: c.second, slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['ru-2'], ts: tick(),
    })!

    assert.equal(store.active().length, 1, `${c.label}: expected only newer item active`)
    assert.equal(store.get(first.id)?.supersededBy, second.id, `${c.label}: old item should be superseded by new`)
  }
})

test('Extractor.add: A4 required pairs behave identically on FTS5 prefilter path (>= 2000 active rows)', () => {
  const cases: Array<{ label: string; first: string; second: string; shouldSupersede: boolean }> = [
    { label: 'hot vs iced coffee (FTS)', first: 'TA喜欢喝热咖啡', second: 'TA不喜欢喝冰咖啡', shouldSupersede: false },
    { label: 'weekend hiking vs overtime (FTS)', first: 'TA喜欢周末去爬山', second: 'TA不喜欢周末去加班', shouldSupersede: false },
    { label: 'like vs dislike coffee (FTS)', first: 'TA喜欢喝咖啡', second: 'TA不喜欢喝咖啡', shouldSupersede: true },
  ]

  for (const c of cases) {
    const { store, extractor, tick } = makeExtractor()
    let firstId = ''
    store.tx(() => {
      firstId = store.insert({
        kind: 'preference', text: c.first, ts: tick(1), source: ['seed-first'],
      }).id
      for (let i = 0; i < DEDUP_PREFILTER_THRESHOLD; i++) {
        store.insert({ kind: 'event', text: `记录编号项${i}参观博物馆`, ts: tick(1) })
      }
    })
    assert.ok(store.activeCount() >= DEDUP_PREFILTER_THRESHOLD)

    let activeCalls = 0
    let candidateCalls = 0
    const origActive = store.active.bind(store)
    const origCandidates = store.items.candidates.bind(store.items)
    store.active = () => { activeCalls++; return origActive() }
    store.items.candidates = (...args) => { candidateCalls++; return origCandidates(...args) }

    const second = extractor.add({
      kind: 'preference', text: c.second, slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['fts-second'], ts: tick(),
    })!

    assert.equal(activeCalls, 0, `${c.label}: should not scan store.active()`)
    assert.equal(candidateCalls, 1, `${c.label}: should query FTS5 candidates`)
    if (c.shouldSupersede) {
      assert.equal(store.get(firstId)?.supersededBy, second.id, `${c.label}: first should be superseded`)
    } else {
      assert.equal(store.get(firstId)?.supersededBy, undefined, `${c.label}: first should remain active`)
      assert.equal(store.get(second.id)?.supersededBy, undefined, `${c.label}: second should remain active`)
    }
  }
})
