// Run with a local llama-server serving the Etsu Memory Q8_0 model. No app home or existing database is opened.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { configuredEmbedder } from '../src/memory/embedding.ts'
import { DEFAULT_VECTOR_WEIGHT, MIN_SIMILARITY } from '../src/memory/defaults.ts'
import { createMemory } from '../src/memory/index.ts'
import { makeQuery, scoreDoc } from '../src/memory/search.ts'
import { makeApp, openDb, FakeLlm } from '../test/memory/helpers.ts'
import { splits } from './memory-cases.mjs'

const encoder = configuredEmbedder({
  profiles: [{ id: 'local', baseUrl: 'http://127.0.0.1:18751/v1', providerId: 'custom', apiKey: '' }],
  embeddingProfile: 'local', embeddingModel: 'Etsu-Embedding-0.8B-Memory-Q8_0.gguf',
  embeddingQueryPrefix: 'Instruct: Given a query, retrieve relevant passages that answer the query\nQuery: ',
  embeddingPassagePrefix: '',
})
const facts = splits.flatMap(s => s.facts)
const vectors = { passage: new Map(), query: new Map() }

// Encode once through the real SQLite, chunking, candidate, ranking and automatic recall paths.
// A new segment and a rolled-back transaction per question prevent use-count or snapshot leakage.
async function evaluate(s, weight, minSimilarity, minRecallSimilarity = 0, live = false) {
  const db = openDb(':memory:')
  const { app, logs } = makeApp(db, new FakeLlm())
  const config = app.config.get()
  if (!live) config.provider.vectorWeight = weight
  app.config.get = () => config
  const embedder = {
    minSimilarity, minRecallSimilarity,
    maxBatchChars: encoder.maxBatchChars,
    async embed(texts, signal, purpose) {
      const cache = vectors[purpose]
      const missing = texts.filter(t => !cache.has(t))
      if (missing.length) {
        assert.ok(live, 'Missing vector during replay')
        const result = await encoder.embed(missing, signal, purpose)
        for (const [j, v] of result.entries()) {
          assert.equal(v.length, 1024)
          assert.ok(Math.abs(Math.hypot(...v) - 1) < 0.001)
          cache.set(missing[j], v)
        }
      }
      return texts.map(t => cache.get(t))
    },
  }
  const mem = createMemory(app, { embedder, now: () => 1800000000000 })
  const previous = new Map()
  const ids = facts.map(([text, , old]) => {
    const item = mem.add({ kind: 'profile', text })
    if (old) {
      const id = mem.add({ kind: 'profile', text: old }).id
      mem.store.tx(() => mem.store.patch(id, { supersededBy: item.id }, mem.now()))
      previous.set(item.id, id)
    }
    return item.id
  })
  const result = { top1: 0, hit: 0, long: 0, extra: 0, hard: 0, topic: 0, unrelated: 0, falseHits: 0, history: 0 }
  async function recall(q) {
    db.exec('savepoint question')
    const text = await mem.recall(q, q, 1500)
    db.exec('rollback to question; release question')
    const hits = [...text.matchAll(/\[(m\w+)#\d+\]/g)].map(m => m[1])
    assert.ok(hits.every(id => ids.includes(id)), 'old item in automatic results')
    return { hits, text }
  }
  try {
    // Flush asynchronous document encoding before opening the first savepoint.
    const pending = db.prepare('select count(*) n from mem_chunk where vector is null')
    const deadline = Date.now() + 120000
    while (weight && pending.get().n) {
      assert.deepEqual(logs, [])
      assert.ok(Date.now() < deadline, 'Indexing timed out')
      await wait(live ? 50 : 0)
    }
    for (const fact of s.facts) {
      const [, q, , answer] = fact
      const id = ids[facts.indexOf(fact)]
      const { hits, text } = await recall(q)
      const good = hits.includes(id) && (!answer || text.includes(answer))
      if (good) {
        result.hit++
        if (hits[0] === id) result.top1++
        if (answer) result.long++
      }
      result.extra += hits.length - Number(good)
    }
    for (const kind of ['hard', 'topic', 'unrelated']) for (const q of s[kind]) {
      const { hits } = await recall(q)
      if (hits.length) result[kind]++
      result.falseHits += hits.length
    }
    for (const [q, index] of s.history) {
      const old = previous.get(ids[facts.indexOf(s.facts[index])])
      if ((await mem.search(q)).slice(0, 8).some(m => m.id === old && m.supersededBy)) result.history++
      await recall(q)
    }
    assert.deepEqual(logs, [])
    return { weight, minSimilarity, minRecallSimilarity, ...result }
  } finally {
    mem.close()
    db.close()
  }
}

// Compare the previous admission rule, the calibrated rule, and the effect of weight.
for (const [i, s] of splits.entries()) {
  const defaults = await evaluate(s, DEFAULT_VECTOR_WEIGHT, encoder.minSimilarity, encoder.minRecallSimilarity, true)
  console.log('Encoded so far', vectors.passage.size, 'passages and', vectors.query.size, 'questions')
  const rows = [await evaluate(s, 0, 0.6)]
  for (const f of [MIN_SIMILARITY, 0.45, 0.5, 0.55, 0.6, 0.65]) {
    rows.push(await evaluate(s, 0.5, f))
    rows.push(await evaluate(s, 0.5, f, f))
  }
  for (const weight of [0.25, 0.75, 1]) {
    rows.push(await evaluate(s, weight, encoder.minSimilarity, encoder.minRecallSimilarity))
  }
  assert.deepEqual(rows.find(r => r.weight === DEFAULT_VECTOR_WEIGHT && r.minSimilarity === encoder.minSimilarity &&
    r.minRecallSimilarity === encoder.minRecallSimilarity), defaults)
  console.log(i ? 'Check' : 'Calibration', '— counts, higher hit/top1/long/history is better. Lower error counts are better.')
  console.log('hit = relevant answer in top 4. extra = wrong excerpts on positive questions.')
  console.log('hard/topic/unrelated = negative questions with any hit. falseHits = all excerpts on those negatives.')
  console.log('history = superseded fact in top 8 on explicit search. Zero minRecallSimilarity = no automatic gate.')
  console.table(rows)
}

// The four original long cases fit a 2400-character window now. Exercise actual
// boundaries separately without changing the corpus or denominators above.
const journal = facts.map(([text]) => text.replaceAll('\n', '')).join('')
const db = openDb(':memory:')
const { app, logs } = makeApp(db, new FakeLlm())
const mem = createMemory(app, { embedder: encoder })
try {
  const item = mem.add({ kind: 'event', text: journal + '\n活动的纸质收据在蓝色文件夹里。' })
  const chunks = mem.store.split(item.text)
  assert.deepEqual(chunks.map(c => c.group), [1, 1, 3])
  assert.equal(chunks[0].text.slice(-160), chunks[1].text.slice(0, 160))
  const deadline = Date.now() + 90_000
  while (db.prepare('select 1 from mem_chunk where vector is null').get()) {
    assert.deepEqual(logs, [])
    assert.ok(Date.now() < deadline, 'Long-memory indexing timed out')
    await wait(50)
  }
  for (const [term, answer] of [
    ['自行车', '二十分钟'], ['门禁卡', '周阿姨'], ['露营', '松果相册'], ['纸质收据', '蓝色文件夹'],
  ]) {
    const recall = await mem.recall(term, term, 1500)
    assert.ok(recall.includes(item.id + '#') && recall.includes(answer), 'Missing answer for ' + term)
  }
  assert.deepEqual(logs, [])
  console.log('Long-memory check passed: 4 keyword probes; window lengths', chunks.map(c => c.text.length))
} finally {
  mem.close()
  db.close()
}

// An independent episode-only probe. Include broad paraphrases and misses, without
// tuning the admission threshold or changing the item benchmark's denominators.
async function evaluateEpisodes() {
  const db = openDb(':memory:')
  const { app, logs } = makeApp(db, new FakeLlm())
  const summaries = [
    ['公司离家不远，我天天骑自行车过去，路上要二十分钟。', '聊了每天骑自行车去公司，单程二十分钟。'],
    ['外婆教我包馄饨，肉馅里还要拌荠菜。', '外婆包馄饨用的是荠菜和鲜肉。'],
    ['下周陶艺展的作品请寄到银杏书店二层。', '聊了下周的陶艺展，作品寄到银杏书店二楼。'],
    ['晚上不能碰咖啡因，我只喝洋甘菊茶。', 'TA晚上喝洋甘菊茶，避免咖啡因。'],
  ]
  const seed = createMemory(app)
  const then = Date.now() - 4 * 3600_000
  for (const [i, [text, summary]] of summaries.entries()) {
    const { lastInsertRowid: seq } = db.prepare("insert into archive(id,turn_id,segment,ts,role,text) values(?,'turn',1,?,'user',?)")
      .run('source-' + i, then, text)
    db.prepare("insert into mem_episode(level,key,start_ts,end_ts,text,from_seq,to_seq) values(0,'day',?,?,?,?,?)")
      .run(then, then, summary, seq, seq)
    seed.store.setMeta('extract_upto', String(seq))
  }
  seed.close()
  const mem = createMemory(app, { embedder: encoder })
  try {
    const deadline = Date.now() + 30_000
    while (db.prepare('select 1 from mem_chunk where vector is null').get()) {
      assert.deepEqual(logs, [])
      assert.ok(Date.now() < deadline, 'Episode indexing timed out')
      await wait(50)
    }
    assert.equal(db.prepare('select count(*) c from mem_chunk where length(vector)=4096').get().c, summaries.length)
    const probes = [
      ['平时上班用什么交通工具？', 0], ['通勤是踩单车吗？', 0], ['我骑车上班要多久？', 0],
      ['上下班是骑车还是开车？', 0], ['我骑单车上班得花多少时间？', 0],
      ['姥姥的云吞里放什么馅？', 1], ['姥姥包的云吞馅是猪肉配野菜吗？', 1],
      ['Does my grandma put pork in her wontons?', 1], ['陶瓷作品在哪交？', 2],
      ['睡前会泡哪种花草茶？', 3], ['晚间会泡什么不含咖啡因的花茶？', 3],
      ['我睡前喝什么花草茶以免摄入咖啡碱？', 3], ['我睡前泡的是菊花茶吗？', 3],
      ['怎样写一个归并排序？', -1],
    ]
    let hits = 0, disjoint = 0, semantic = 0, falseHits = 0
    for (const [q, target] of probes) {
      const recall = await mem.recall(q, q, 500)
      const index = summaries.findIndex(([, text]) => recall.includes(text))
      if (recall) {
        assert.ok(index >= 0 && recall.includes('[seq ' + (index + 1) + ' id=source-' + index + ']'), recall)
        if (index !== target) falseHits++
      }
      if (target < 0) continue
      if (index === target) hits++
      if (!scoreDoc(makeQuery(q, () => 1), summaries[target][1], () => 1).matched.length) {
        disjoint++
        if (index === target) semantic++
      }
    }
    assert.deepEqual(logs, [])
    console.log('Episode probes', { hits, positives: probes.length - 1, semantic, disjoint, falseHits })
  } finally {
    mem.close()
    db.close()
  }
}
await evaluateEpisodes()
