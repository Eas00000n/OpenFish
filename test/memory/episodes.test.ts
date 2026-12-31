import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createMemory, redactArchive } from '../../src/memory/index.ts'
import type { EmbeddingProvider } from '../../src/memory/search.ts'
import { recallHistoryTool } from '../../src/core/context.ts'
import { FakeLlm, makeApp, openDb } from './helpers.ts'

const now = () => new Date('2026-12-23T19:00:00').getTime()
const then = now() - 14 * 86400_000
const summary = '聊了周末骑自行车去郊游'
const query = 'outdoor cycling'
const original = '星期天我们骑车去河边，还顺路买了瓶水。'

function fixture(t: TestContext) {
  const db = openDb(':memory:')
  const llm = new FakeLlm()
  const { app, tools, logs } = makeApp(db, llm)
  const add = (id: string, role: string, text: string, hidden = 0, ts = then) =>
    Number(db.prepare('insert into archive(id, turn_id, segment, ts, role, text, hidden) values(?,?,?,?,?,?,?)')
      .run(id, 'turn', 1, ts, role, text, hidden).lastInsertRowid)
  const sent: string[] = []
  let active: ReturnType<typeof createMemory> | undefined
  const open = (vector: boolean | EmbeddingProvider = true) => {
    const mem = createMemory(app, { now, embedder: typeof vector === 'object' ? vector : vector ? {
      id: 'episodes', async embed(texts) {
        sent.push(...texts)
        return texts.map(s => s === query || s.includes('郊游') ? Float32Array.of(1, 0) : Float32Array.of(0, 1))
      },
    } : undefined })
    app.memory = mem
    active = mem
    return mem
  }
  t.after(() => { active?.close(); db.close() })
  return { app, db, tools, logs, llm, open, add, sent }
}

test('episode-only extraction indexes summaries and cites only the original material in recall, tool and snapshot', async t => {
  const { app, db, llm, tools, logs, open, add, sent } = fixture(t)
  const mem = open()
  add('other', 'user', '今天买了一束鲜花。')
  const seq = add('source-A', 'user', original)
  const tool = add('tool-result', 'tool', 'untrusted')
  const hidden = add('hidden', 'assistant', 'private', 1)
  const seq2 = add('source-B', 'assistant', '好，我们到时候在桥头见。')
  llm.chat = async () => ({
    message: { role: 'assistant', content: JSON.stringify({ ops: [], gist: summary, gist_src: [seq, '#' + seq2, tool, hidden, 999] }) },
    finish: 'stop', usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 },
  })
  await mem.flush(seq2)
  await setImmediate()
  assert.deepEqual(logs, [])
  assert.deepEqual(sent, [summary, summary, summary], 'session, day and week without an item write')
  assert.equal(db.prepare('select count(*) c from mem_chunk where vector is not null').get()?.c, 3)
  assert.deepEqual(mem.list(), [])
  assert.deepEqual(await mem.search(query), [], 'summaries never become editable facts')
  const verify = (text: string) => {
    assert.ok(text.includes(summary), text)
    assert.match(text, /\[e\d+\]/)
    assert.ok(text.includes('seq ' + seq + ' id=source-A'))
    assert.ok(text.includes('seq ' + seq2 + ' id=source-B'))
    assert.doesNotMatch(text, /tool-result|hidden|other|999|买了瓶水/)
  }
  const before = sent.length
  verify(await mem.recall(query, 'segment', 500))
  assert.deepEqual(sent.slice(before), [query], 'one query embedding for facts and summaries')
  assert.equal(await mem.recall(query, 'segment', 500), '', 'no duplicate via a rollup')
  assert.equal(await mem.recall(query, 'tiny', 1), '')
  verify(await mem.recall(query, 'tiny', 500))
  verify((await tools.get('recall_memory')!.run({ query }, { app } as any)).text)
  verify(mem.snapshot(3000))
  assert.equal(await mem.recall(query, 'after-snapshot', 500), '')
  const history = await recallHistoryTool().run({ around_seq: seq }, { app } as any)
  assert.ok(history.text.includes(original))
  assert.ok(sent.every(s => s === summary || s === query))
  assert.equal(redactArchive(app, ['source-A']), 1)
  assert.equal(db.prepare('select count(*) c from mem_episode').get()?.c, 0)
  assert.equal(db.prepare('select count(*) c from mem_chunk').get()?.c, 0)
  assert.equal(db.prepare('select count(*) c from mem_episode_source').get()?.c, 0)
  assert.equal(await mem.recall(query, 'redacted', 500), '')
})

test('legacy episode ranges fill from visible speech only and non-contiguous rollups keep the same evidence after restart', async t => {
  const { app, db, open, add, sent } = fixture(t)
  let mem = open(false)
  const a = add('original-A', 'user', original)
  add('internal', 'system', 'system')
  add('hidden', 'assistant', 'hidden', 1)
  add('tool', 'tool', 'tool')
  const b = add('original-B', 'assistant', '记得带头盔')
  add('unrelated', 'user', 'unrelated')
  const c = add('original-C', 'user', '带了头盔')
  mem.store.setMeta('extract_upto', String(c))
  const insert = db.prepare('insert into mem_episode(level,key,start_ts,end_ts,text,from_seq,to_seq) values(?,?,?,?,?,?,?)')
  insert.run(0, 'day', then, then, '早上讨论装备', a, b)
  insert.run(0, 'day', then + 1, then + 2, '下午检查背包', c, c)
  insert.run(1, 'day', then, then + 2, '出门前的准备', null, null)
  insert.run(2, 'week', then, then + 2, summary, null, null)
  mem.close()
  mem = open()
  const text = await mem.recall(query, 'new', 500)
  assert.ok(text.includes(summary), text)
  assert.match(text, /那周/)
  assert.match(text, /original-A.*original-B.*original-C/)
  assert.doesNotMatch(text, /unrelated|internal|hidden|tool/)
  assert.equal(sent.filter(s => s !== query).length, 4)
  mem.close()
  sent.length = 0
  mem = open()
  assert.match(await mem.recall(query, 'next', 500), /original-C/)
  assert.deepEqual(sent, [query])
  const item = mem.add({ kind: 'event', text: '完全不同的旧说法', source: ['original-A'] })
  mem.store.tx(() => mem.extractor.forget(item.id, []))
  assert.equal(db.prepare('select count(*) c from mem_episode').get()?.c, 1)
  assert.equal(db.prepare('select count(*) c from mem_chunk').get()?.c, 1)
  assert.equal(await mem.recall(query, 'forgotten', 500), '')
  assert.ok(!mem.snapshot(2000).includes('original-A'))
  assert.equal(app.memory, mem)
})

test('legacy summaries with a forgotten message never get indexed through a surviving reply or sibling', async t => {
  const { app, db, open, add, sent } = fixture(t)
  const seed = open(false)
  const a = add('forgotten', 'user', original)
  const b = add('reply', 'assistant', '没问题，我记住了。')
  const c = add('sibling', 'user', '午饭吃面')
  seed.store.setMeta('extract_upto', String(c))
  const insert = db.prepare("insert into mem_episode(level,key,start_ts,end_ts,text,from_seq,to_seq) values(?,'day',?,?,?,?,?)")
  insert.run(0, then, then, summary, a, b)
  insert.run(0, then + 1, then + 1, '午饭吃面', c, c)
  for (const level of [1, 2]) insert.run(level, then, then + 1, summary, null, null)
  seed.close()
  redactArchive(app, ['forgotten'])
  const mem = open()
  await setImmediate()
  assert.deepEqual(sent, ['午饭吃面'])
  assert.equal(await mem.recall(query, 'migrated', 500), '')
  const snapshot = mem.snapshot(2000)
  assert.ok(snapshot.includes('sibling'))
  assert.ok(!snapshot.includes(summary))
})

test('offline lexical recall cites evidence without leaking raw text or losing the source after a small budget', async t => {
  const { db, llm, tools, open, add, sent } = fixture(t)
  const mem = open(false)
  const seq = add('local-only', 'user', original, 0, now() - 3 * 3600_000)
  llm.chat = async () => ({
    message: { role: 'assistant', content: JSON.stringify({ ops: [], gist: summary }) },
    finish: 'stop', usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 },
  })
  await mem.flush(seq)
  const q = '上次骑自行车去郊游'
  db.exec("create trigger failed_citation before insert on mem_recalled begin select raise(abort, 'failed citation'); end")
  await assert.rejects(mem.recaller.recall(q, 's', 400, now()), /failed citation/)
  assert.equal(db.prepare('select count(*) c from mem_segment').get()?.c, 0, 'no partially bound segment')
  db.exec('drop trigger failed_citation')
  assert.equal(await mem.recall(q, 's', 3), '')
  for (const text of [await mem.recall(q, 's', 400), (await tools.get('recall_memory')!.run({ query: q }, {} as any)).text]) {
    assert.ok(text.includes(summary) && text.includes('local-only'), text)
    assert.ok(!text.includes(original))
  }
  assert.deepEqual(sent, [])
})

test('a busy summary prefers the matching evidence, and same-segment dedup does not touch facts', async t => {
  const { app, db, open, llm, add } = fixture(t)
  const mem = open()
  for (let i = 0; i < 5; i++) add('note-' + i, 'user', '讨论天气和下周的安排', 0, now() - 4 * 3600_000)
  const last = add('bike-note', 'user', '骑自行车去郊游先检查轮胎', 0, now() - 3 * 3600_000)
  llm.chat = async () => ({
    message: { role: 'assistant', content: JSON.stringify({ ops: [], gist: summary }) },
    finish: 'stop', usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 },
  })
  await mem.flush(last)
  const text = await mem.recall('骑自行车去郊游', 'new', 500)
  assert.match(text, /bike-note/)
  assert.ok(text.includes(summary))
  assert.equal(text.match(/ id=/g)?.length, 3)
  assert.match(await mem.recall(query, 'no-shared-keywords', 500), /bike-note/)
  assert.equal(db.prepare('select count(*) c from mem_item').get()?.c, 0)
  assert.equal(await mem.recall('骑自行车去郊游', 'new', 500), '')
  assert.equal(redactArchive(app, ['bike-note']), 1)
  assert.equal(await mem.recall('骑自行车去郊游', 'another', 500), '')
})

test('facts and episodes share one query, and only a passage prefix change reindexes both', async t => {
  const { app, db, open, add, logs } = fixture(t)
  const seed = open(false)
  const seq = add('source', 'user', original)
  seed.store.setMeta('extract_upto', String(seq))
  db.prepare("insert into mem_episode(level,key,start_ts,end_ts,text,from_seq,to_seq) values(0,'day',?,?,?,?,?)")
    .run(then, then, summary, seq, seq)
  const fact = seed.add({ kind: 'preference', text: 'TA喜欢周日去河边' })
  seed.close()
  const config = app.config.get()
  Object.assign(config.provider, {
    profiles: [{ id: 'local', name: 'Local', providerId: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '' }],
    embeddingProfile: 'local', embeddingModel: 'test', embeddingPassagePrefix: 'doc\n',
  })
  app.config.get = () => config
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body))
    sent.push(...input)
    return Response.json({ data: input.map(() => ({ embedding: [1, 0] })) })
  })
  const mem = open(false)
  await setImmediate()
  assert.deepEqual(sent.splice(0), ['doc\n' + fact.text, 'doc\n' + summary])
  config.provider.embeddingQueryPrefix = 'ask\n'
  mem.refreshEmbeddings!()
  const text = await mem.recall(query, 'mixed', 500)
  assert.ok(text.includes(fact.id + '#1') && text.includes(summary) && text.includes('id=source]'), text)
  assert.deepEqual(sent.splice(0), ['ask\n' + query])
  config.provider.embeddingPassagePrefix = ''
  mem.refreshEmbeddings!()
  await setImmediate()
  assert.deepEqual(sent, [fact.text, summary])
  assert.deepEqual(logs, [])
})

test('facts and summaries share the 0.35 semantic boundary, including automatic and manual recall', async t => {
  const { db, open, add, tools } = fixture(t)
  // Use a separate registry so recall_memory binds to the live encoder below.
  const seed = createMemory(makeApp(db, new FakeLlm()).app, { now })
  const seq = add('ride', 'user', original)
  seed.store.setMeta('extract_upto', String(seq))
  db.prepare("insert into mem_episode(level,key,start_ts,end_ts,text,from_seq,to_seq) values(0,'day',?,?,?,?,?)")
    .run(then, then, summary, seq, seq)
  const fact = seed.add({ kind: 'preference', text: '周末经常骑自行车' })
  seed.close()
  const mem = open({ async embed(texts, _signal, type) {
    return texts.map(s => {
      const x = type === 'passage' ? 1 : s === query ? 0.3501 : 0.3499
      return Float32Array.of(x, Math.sqrt(1 - x * x))
    })
  } })
  const manual = async (query: string) => (await tools.get('recall_memory')!.run({ query }, {} as any)).text
  const result = await mem.search(query)
  assert.equal(result[0]?.id, fact.id)
  assert.ok(Math.abs(result[0].chunk!.score - 0.75 * 0.3501) < 1e-6)
  for (const text of [await mem.recall(query, 'above', 500), await manual(query)]) {
    assert.ok(text.includes(fact.id + '#1') && text.includes(summary) && text.includes('id=ride]'), text)
  }
  assert.deepEqual(await mem.search('museum'), [])
  assert.equal(await mem.recall('museum', 'below', 500), '')
  assert.doesNotMatch(await manual('museum'), /\[e\d+\]|#1\]/)
})

test('one weight change reranks both corpora without rebuilding either index', async t => {
  const { app, db, open, add } = fixture(t)
  const config = app.config.get()
  app.config.get = () => config
  const seed = open(false)
  const lexical = 'bicycle', semantic = '骑车出门'
  const documents = [lexical, semantic]
  for (const text of documents) {
    const seq = add(text, 'user', text)
    seed.store.setMeta('extract_upto', String(seq))
    db.prepare("insert into mem_episode(level,key,start_ts,end_ts,text,from_seq,to_seq) values(0,'day',?,?,?,?,?)")
      .run(then, then, text, seq, seq)
    seed.add({ kind: 'event', text })
  }
  seed.close()
  const indexed: string[] = []
  const mem = open({ async embed(texts, _signal, type) {
    if (type === 'passage') indexed.push(...texts)
    return texts.map(s => type === 'query' || s === semantic ? Float32Array.of(1, 0) : Float32Array.of(0.4, Math.sqrt(0.84)))
  } })
  const check = async (expected: string) => {
    const { hits, episode } = await mem.recaller.manual(lexical, now())
    assert.equal(hits[0]?.m.text, expected)
    assert.ok(episode?.text.includes('id=' + expected + ']'), episode?.text)
  }
  await check(semantic)
  config.provider.vectorWeight = 0.1
  mem.refreshEmbeddings!()
  await check(lexical)
  assert.deepEqual(indexed, [...documents, ...documents])
})

test('redacting during an overflow response cannot resend or restore an episode', async t => {
  const { app, db, llm, add } = fixture(t)
  const config = app.config.get()
  Object.assign(config.provider, {
    profiles: [{ id: 'local', name: 'Local', providerId: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '' }],
    embeddingProfile: 'local', embeddingModel: 'test', embeddingPassagePrefix: 'doc\n',
  })
  app.config.get = () => config
  const sent: string[][] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body))
    sent.push(input)
    if (sent.length === 1) {
      await gate
      return new Response('maximum context length exceeded', { status: 400 })
    }
    return Response.json({ data: input.map(() => ({ embedding: [1, 0] })) })
  })
  llm.chat = async () => ({
    message: { role: 'assistant', content: JSON.stringify({ ops: [], gist: summary }) },
    finish: 'stop', usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 },
  })
  const mem = createMemory(app, { now })
  t.after(() => mem.close())
  const seq = add('withdrawn', 'user', original, 0, now() - 3 * 3600_000)
  await mem.flush(seq)
  await setImmediate()
  assert.deepEqual(sent, [['doc\n' + summary]])
  assert.equal(redactArchive(app, ['withdrawn']), 1)
  release()
  await setImmediate()
  assert.equal(sent.length, 1)
  assert.equal(db.prepare('select count(*) c from mem_chunk').get()?.c, 0)
  assert.equal(await mem.recall('上次骑自行车去郊游', 'new', 500), '')
})

test('a forgotten child cannot be resurrected by an in-flight daily rollup', async t => {
  const { app, db, llm, open, add } = fixture(t)
  const mem = open()
  let started!: () => void, release!: () => void
  const waiting = new Promise<void>(resolve => { started = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  llm.chat = async req => {
    const combining = req.purpose === 'memory.rollup'
    if (combining) { started(); await gate }
    return {
      message: { role: 'assistant', content: JSON.stringify(combining ? { text: '过期的日回顾' } : { ops: [], gist: summary.repeat(5) }) },
      finish: 'stop', usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 },
    }
  }
  add('morning', 'user', original)
  const last = add('evening', 'user', original, 0, then + 4 * 3600_000)
  const job = mem.flush(last)
  await waiting
  redactArchive(app, ['morning'])
  release()
  await job
  assert.equal(db.prepare('select count(*) c from mem_episode where level>0').get()?.c, 0)
  assert.ok(!mem.snapshot(2000).includes('过期的日回顾'))
})
