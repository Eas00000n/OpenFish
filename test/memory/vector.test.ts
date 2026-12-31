import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { chunkMemory, INPUT_LIMIT } from '../../src/memory/chunks.ts'
import { createMemory } from '../../src/memory/index.ts'
import { cosine, EmbeddingServiceError, mean } from '../../src/memory/embedding.ts'
import type { EmbeddingProvider } from '../../src/memory/search.ts'
import { makeApp, openDb, FakeLlm } from './helpers.ts'

const vec = (...xs: number[]) => Float32Array.from(xs)
const byTopic = (s: string) => /自行车|单车|cycling/.test(s) ? vec(1, 0) : vec(0, 1)
function setup(t: TestContext, embedder?: EmbeddingProvider, weight?: number) {
  const db = openDb(':memory:')
  const h = makeApp(db, new FakeLlm())
  const config = h.app.config.get()
  if (weight !== undefined) config.provider.vectorWeight = weight
  h.app.config.get = () => config
  const mem = createMemory(h.app, { embedder })
  t.after(() => { mem.close(); db.close() })
  return { ...h, db, mem, config }
}

test('chunks pack whole lines up to 2400 characters without overlap across newlines', () => {
  assert.equal(INPUT_LIMIT, 2400)
  const a = '春'.repeat(1600), b = '夏'.repeat(800), c = '秋'.repeat(1599)
  assert.deepEqual(chunkMemory(a + b), [{ index: 1, group: 1, text: a + b }])
  for (const newline of ['\n', '\r\n', '\r', '\n\n']) {
    const first = a + newline + '雨'.repeat(200)
    assert.deepEqual(chunkMemory(first + newline + b + '\n' + c), [
      { index: 1, group: 1, text: first },
      { index: 2, group: 2, text: b + '\n' + c },
    ])
  }
  assert.deepEqual(chunkMemory(' \n\t'), [])
})

test('internal cuts carry 80 characters on each side, counting overlap toward the cap', () => {
  const paragraph = '甲'.repeat(2319) + '。' + '乙'.repeat(2240) + '丙'.repeat(500)
  const parts = chunkMemory(paragraph + '\n晚安')
  assert.deepEqual(parts, [
    { index: 1, group: 1, text: paragraph.slice(0, 2400) },
    { index: 2, group: 1, text: paragraph.slice(2240, 4640) },
    { index: 3, group: 1, text: paragraph.slice(4480) },
    { index: 4, group: 4, text: '晚安' },
  ])
  assert.equal(parts[0].text.slice(-160), parts[1].text.slice(0, 160))
  assert.equal(parts[1].text.slice(-160), parts[2].text.slice(0, 160))
  const fish = chunkMemory('甲' + '🐠'.repeat(3000))
  assert.ok(fish.every(x => x.text.length <= INPUT_LIMIT && /^甲?🐠+$/u.test(x.text)))
  assert.equal(fish.map((x, i) => x.text.slice(i ? 160 : 0)).join(''), '甲' + '🐠'.repeat(3000))
})

test('semantic-only search returns the matching excerpt through existing recall paths and retains the full editable item', async t => {
  const { mem, tools, db } = setup(t, { async embed(texts) { return texts.map(byTopic) } })
  const first = '吃早餐。'.repeat(600)
  const last = '我喜欢骑自行车去上班。'
  const item = mem.add({ kind: 'preference', text: first + '\n\n' + last })
  mem.add({ kind: 'event', text: '看电影' })
  const hits = await mem.search('单车')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].text, item.text)
  assert.deepEqual(hits[0].chunk, { memoryId: item.id, index: 2, text: last, score: 0.75 })
  assert.equal(db.prepare('select count(*) c from mem_chunk where typeof(vector)=?').get('blob')!.c, 3)
  const ref = '[' + item.id + '#2]'
  const recall = await mem.recall('cycling', 'a', 500)
  assert.ok(recall.includes(ref) && recall.includes(last) && !recall.includes('早餐'))
  assert.equal(await mem.recall('单车', 'a', 500), '', 'dedup remains per parent in the segment')
  assert.equal(await mem.recall('单车', 'budget', 1), '')
  const manual = await tools.get('recall_memory')!.run({ query: '单车' }, {} as any)
  assert.ok(manual.text.includes(ref) && manual.text.includes(last) && !manual.text.includes('早餐'))
  assert.deepEqual(mem.list('单车'), [], 'private synchronous lookups do not send data or broaden matches')
  mem.snapshot(4000)
  assert.equal(await mem.recall('单车', 'b', 500), '', 'the frozen snapshot still excludes the parent')
})

test('actual BM25 scores retain term frequencies, and weighting can reverse the ranking', async t => {
  const { mem, config } = setup(t, { async embed(texts) { return texts.map(s => s.includes('train') ? vec(0, 1) : vec(1, 0)) } }, 0.25)
  const exact = mem.add({ kind: 'event', text: 'train bicycle bicycle bicycle' })
  const weak = mem.add({ kind: 'event', text: 'train bicycle red blue' })
  const semantic = mem.add({ kind: 'event', text: 'cycling' })
  const low = await mem.search('bicycle')
  assert.deepEqual(low.map(x => x.id), [exact.id, weak.id, semantic.id])
  assert.equal(low[0].chunk!.score, 0.75)
  assert.ok(low[1].chunk!.score > 0.25 && low[1].chunk!.score < 0.75)
  assert.equal(low[2].chunk!.score, 0.25)
  config.provider.vectorWeight = 0.8
  mem.refreshEmbeddings!()
  const high = await mem.search('bicycle')
  assert.equal(high[0].id, semantic.id)
  assert.equal(high[0].chunk!.score, 0.8)
  config.provider.vectorWeight = 0
  mem.refreshEmbeddings!()
  assert.deepEqual((await mem.search('bicycle')).map(x => x.id), [exact.id, weak.id])
})

test('a write immediately after the startup queue drains is visible to the first semantic query', async t => {
  const { mem } = setup(t, { async embed(texts) { return texts.map(byTopic) } })
  await Promise.resolve()
  const item = mem.add({ kind: 'event', text: '坐地铁' })
  assert.equal((await mem.search('subway'))[0]?.id, item.id)
})

test('mean pools all fragments in a paragraph and long queries, then local similarity chooses the excerpt', async t => {
  assert.deepEqual(mean([vec(2, 0), vec(0, 1)]), vec(1, 0.5))
  assert.equal(cosine(vec(1, 0), vec(0, 0)), 0)
  const encoded: string[] = []
  const { mem } = setup(t, { async embed(texts) {
    encoded.push(...texts)
    return texts.map(s => s.startsWith('甲') || s.startsWith('A') ? vec(2, 0) : vec(0, 1))
  } })
  const left = '甲'.repeat(2200) + '乙'.repeat(200), right = '乙'.repeat(1200)
  mem.add({ text: left + right, kind: 'event' })
  const results = await mem.search('A'.repeat(2200) + 'B'.repeat(1400))
  assert.equal(results.length, 1)
  assert.equal(results[0].chunk!.score, 0.75, 'cosine of both means is one')
  assert.equal(results[0].chunk!.text, left)
  assert.equal(encoded.length, 4)
  assert.deepEqual(encoded.map(s => s.length).sort(), [1360, 1360, 2400, 2400])
})

test('a supplied tokenizer budgets documents and queries in model tokens, including special tokens', async t => {
  const sent: string[] = []
  const countTokens = (s: string) => s.startsWith('甲') ? s.length * 3 : Math.ceil(s.length / 4)
  const { mem } = setup(t, {
    id: 'with-tokenizer',
    countTokens,
    async embed(texts) { sent.push(...texts); return texts.map(() => vec(1, 0)) },
  })
  mem.add({ kind: 'profile', text: '甲'.repeat(1000) })
  const query = 'word '.repeat(300).trim()
  const hits = await mem.search(query)
  assert.equal(hits[0].chunk!.text.length, 682)
  assert.equal(sent.length, 3)
  assert.ok(sent.includes(query))
  assert.ok(sent.includes('甲'.repeat(478)), 'the 160 overlapping characters count toward the token budget')
  assert.ok(sent.every(s => countTokens(s) + 2 <= 2048))
  assert.equal(chunkMemory('a'.repeat(2401), countTokens).length, 2)
  assert.throws(() => chunkMemory('鱼', () => 2047), /exceeds/)
})

test('large background windows get time for a 2K retry without extending foreground queries', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout')
  const { mem } = setup(t, { async embed(texts) { return texts.map(byTopic) } })
  mem.add({ kind: 'event', text: '短句' })
  await setImmediate()
  mem.add({ kind: 'event', text: '莓'.repeat(2400) })
  await setImmediate()
  await mem.search('莓'.repeat(2400))
  assert.deepEqual(timeout.mock.calls.map(c => c.arguments[0]), [30_000, 90_000, 4000])
})

test('a mismatched query dimension leaves valid stored vectors intact and falls back to text', async t => {
  const { mem, db } = setup(t, { async embed(texts) {
    return texts.map(s => s === '自行车' ? vec(0, 1, 0) : byTopic(s))
  } })
  const m = mem.add({ kind: 'event', text: '骑自行车上班' })
  assert.equal((await mem.search('单车'))[0].id, m.id)
  assert.equal((await mem.search('自行车'))[0].chunk!.score, 1)
  assert.equal(db.prepare('select length(vector) bytes from mem_chunk').get()!.bytes, 8)
  assert.equal((await mem.search('单车'))[0].id, m.id)
})

test('stopping recall_memory cancels the first query batch before ranking or updating usage', async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const batches: AbortSignal[] = []
  const { mem, tools } = setup(t, { async embed(texts, signal, type) {
    if (type === 'query') {
      batches.push(signal!)
      if (batches.length === 1) await gate // ignores cancellation
    }
    return texts.map(() => vec(1, 0))
  } })
  const item = mem.add({ kind: 'event', text: '花园' })
  await setImmediate()
  const ranked = t.mock.method(mem.store.chunks, 'ranked')
  const recall = tools.get('recall_memory')!
  const turn = new AbortController()
  const run = (query: string) => recall.run({ query }, { signal: turn.signal } as any)
  const pending = run('花园'.repeat(11000))
  await setImmediate()
  assert.equal(batches.length, 1)
  turn.abort()
  const stopped = await Promise.race([pending, setImmediate().then(() => null)])
  release()
  await pending
  assert.equal(batches[0].aborted, true)
  assert.ok(stopped && !stopped.text.includes(item.id))
  await run('花园')
  assert.equal(batches.length, 1)
  assert.equal(ranked.mock.callCount(), 0)
  assert.equal(mem.store.get(item.id)?.useCount, 0)
  assert.match((await recall.run({ query: '花园' }, {} as any)).text, /花园/)
  assert.equal(mem.store.get(item.id)?.useCount, 1)
})

test('a stalled encoder cannot consume the entire agent recall timeout, even if it ignores cancellation', async t => {
  const { mem } = setup(t, { embed: () => new Promise(() => {}) })
  const item = mem.add({ kind: 'event', text: '隧道旁的花园' })
  const fail = setTimeout(() => assert.fail('recall hung'), 7500)
  t.after(() => clearTimeout(fail))
  const result = await mem.recall('花园', 'timeout', 300)
  assert.ok(result.includes(item.id) && result.includes(item.text))
})

test('recalling and forgetting remain separate even when an encoder treats everything as similar', async t => {
  const { mem, tools, db } = setup(t, { async embed(texts) { return texts.map(() => vec(1, 0)) } })
  const a = mem.add({ kind: 'event', text: '自行车去上班' })
  const b = mem.add({ kind: 'event', text: '跟朋友去看电影' })
  assert.equal((await mem.search('自行车')).length, 2)
  db.prepare("insert into archive(id, turn_id, ts, role, text) values('f', 'turn', ?, 'user', '忘掉自行车的事')").run(Date.now())
  const result = await tools.get('forget_memory')!.run({ query: '自行车' }, { turnId: 'turn' } as any)
  assert.ok(!result.isError)
  assert.equal(mem.store.get(a.id), undefined)
  assert.equal(mem.store.get(b.id)?.text, b.text)
  assert.deepEqual((await mem.search('自行车')).map(x => x.id), [b.id])
})

test('late responses cannot resurrect chunks after edits, supersession, rollback or deletion', async t => {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const encoded: string[] = []
  const { mem, db } = setup(t, { async embed(texts) {
    encoded.push(...texts)
    if (texts.includes('旧的自行车')) await wait
    return texts.map(byTopic)
  } })
  const old = mem.add({ text: '旧的自行车', kind: 'event' })
  const gone = mem.add({ text: '另一辆自行车', kind: 'event' })
  await setImmediate()
  assert.ok(encoded.includes(old.text))
  mem.update(old.id, { text: '看电影' })
  mem.remove(gone.id)
  assert.throws(() => mem.store.tx(() => {
    mem.update(old.id, { text: '回滚的自行车' })
    throw new Error('abort')
  }))
  release()
  assert.equal((await mem.search('单车')).length, 0)
  assert.ok(!encoded.includes('回滚的自行车'))
  assert.equal(mem.store.chunks.count(), 1)
  mem.update(old.id, { pinned: true })
  assert.equal((await mem.search('电影'))[0].id, old.id)
  assert.equal(encoded.filter(s => s === '看电影').length, 1, 'metadata edits reuse vectors')
  const latest = mem.add({ kind: 'event', text: '骑自行车' })
  mem.store.tx(() => mem.store.patch(old.id, { supersededBy: latest.id }, Date.now()))
  assert.deepEqual((await mem.search('单车')).map(m => m.id), [latest.id])
  assert.equal(mem.store.chunks.count(), 1)
  mem.remove(latest.id)
  assert.equal(mem.store.chunks.count(), 0)
  assert.equal(db.prepare('select count(*) n from mem_chunk').get()!.n, 0)
  assert.equal(mem.list().length, 0)
})

test('migration backfills active memories once, persists vectors across restarts, and re-embeds on model switch', async t => {
  const db = openDb(':memory:')
  const inputs: string[] = []
  const open = (id: string) => createMemory(makeApp(db, new FakeLlm()).app, {
    embedder: { id, async embed(texts) { inputs.push(...texts); return texts.map(byTopic) } },
  })
  let mem = open('one')
  t.after(() => { mem.close(); db.close() })
  const item = mem.add({ kind: 'event', text: '自行车旅行' })
  mem.close()
  db.exec("delete from mem_meta where k='chunk_format'; drop table mem_chunk; drop table mem_chunk_fts")
  mem = open('one')
  assert.equal((await mem.search('单车'))[0].id, item.id)
  assert.ok(inputs.includes(item.text))
  mem.close()
  inputs.length = 0
  mem = open('one')
  assert.equal((await mem.search('单车'))[0].id, item.id)
  assert.deepEqual(inputs, ['单车'])
  mem.close()
  mem = open('two')
  await mem.search('单车')
  assert.ok(inputs.includes(item.text))
})

test('offline and failed or malformed encoders use lexical chunks, including beyond the old 4000-char cap', async t => {
  for (const provider of [
    undefined,
    { async embed() { throw new Error('offline') } },
    { async embed() { return [] } },
    { async embed(texts: string[]) { return texts.map(() => vec(NaN)) } },
    { async embed(texts: string[]) { return texts.map(() => vec(0, 0)) } },
  ]) {
    const { mem } = setup(t, provider)
    const item = mem.add({ text: '一'.repeat(4100) + '\n\n海底隧道', kind: 'event' })
    const hit = (await mem.search('隧道'))[0]
    assert.equal(hit.chunk?.text, '海底隧道')
    assert.equal(hit.chunk?.memoryId, item.id)
    assert.equal(hit.chunk?.score, 1)
    assert.match(await mem.recall('海底隧道', 'segment', 200), /海底隧道/)
  }
})

test('keyword search and recall retain CJK bigrams across hard splits only', async t => {
  const { mem } = setup(t)
  const left = '甲'.repeat(2399) + '芒', right = '果' + '乙'.repeat(299)
  const item = mem.add({ kind: 'event', text: left + right })
  for (const separator of [' ', '\n', '。']) mem.add({ kind: 'event', text: left + separator + right })
  const hits = await mem.search('芒果')
  assert.deepEqual(hits.map(x => x.id), [item.id])
  assert.ok(hits[0].chunk!.text.includes('芒果'))
  assert.match(await mem.recall('芒果', 'boundary', 1500), /芒果/)
  mem.update(item.id, { text: left + ' ' + right })
  assert.deepEqual(await mem.search('芒果'), [])
})

test('hard splits preserve complete English and alphanumeric search terms without joining separate words', async t => {
  const { mem } = setup(t)
  for (const word of ['OpenFish', 'RX7600XT']) {
    const left = '甲'.repeat(2396) + word.slice(0, 4), right = word.slice(4) + '乙'.repeat(296)
    const item = mem.add({ kind: 'event', text: left + right })
    for (const separator of [' ', '\n', '-']) mem.add({ kind: 'event', text: left + separator + right })
    assert.ok(chunkMemory(item.text).every(c => c.text.length <= INPUT_LIMIT))
    const hits = await mem.search(word)
    assert.deepEqual(hits.map(h => h.id), [item.id])
    assert.ok(hits[0].chunk!.text.includes(word))
    assert.ok((await mem.recall(word, word, 1500)).includes(word))
  }
})

test('one word spanning several tokenizer cuts stays searchable in active and historical chunks', async t => {
  const { mem } = setup(t, {
    countTokens: text => text.length * 682,
    async embed(texts) { return texts.map(() => vec(1, 0)) },
  }, 0)
  const item = mem.add({ kind: 'event', text: '甲OpenFish乙' })
  assert.ok(mem.store.split(item.text).every(c => c.text.length <= 3))
  assert.ok((await mem.search('openfish'))[0]?.chunk?.text.includes('OpenFish'))
  const next = mem.add({ kind: 'event', text: '变更' })
  mem.store.tx(() => mem.store.patch(item.id, { supersededBy: next.id }, Date.now()))
  assert.ok((await mem.search('openfish'))[0]?.chunk?.text.includes('OpenFish'))
  assert.equal(await mem.recall('openfish', 'old', 500), '')
})

test('upgrading 510-character indexes only re-encodes memories whose windows changed', async t => {
  const db = openDb(':memory:')
  const sent: string[] = []
  const open = () => createMemory(makeApp(db, new FakeLlm()).app, { embedder: {
    id: 'boundary-migration',
    async embed(texts) { sent.push(...texts); return texts.map(s => s === '芒果' || s === 'OpenFish' ? vec(0, 1) : vec(1, 0)) },
  } })
  let mem = open()
  t.after(() => { mem.close(); db.close() })
  const item = mem.add({ kind: 'event', text: '甲'.repeat(299) + '芒果' + '乙'.repeat(299) })
  const word = mem.add({ kind: 'event', text: '甲'.repeat(296) + 'OpenFish' + '乙'.repeat(296) })
  mem.add({ kind: 'event', text: '保留原有短记忆的向量' })
  await mem.search('初始化')
  // Emulate two short non-overlapping windows per paragraph in the previous format.
  for (const m of [item, word]) {
    db.prepare('update mem_chunk set text=? where item_id=?').run(m.text.slice(0, 300), m.id)
    db.prepare('insert into mem_chunk(item_id,idx,group_no,text) values(?,2,1,?)').run(m.id, m.text.slice(300))
  }
  mem.store.setMeta('chunk_format', mem.store.meta('chunk_format')!.replace(/^3-/, '2-'))
  mem.close()
  sent.length = 0
  mem = open()
  assert.deepEqual((await mem.search('芒果')).map(hit => hit.id), [item.id])
  assert.deepEqual((await mem.search('OpenFish')).map(hit => hit.id), [word.id])
  assert.deepEqual(sent.sort(), [item.text, word.text, '芒果', 'OpenFish'].sort())
  assert.equal(mem.store.chunks.count(), 3)
  mem.close()
  db.exec('alter table mem_chunk drop column prefix')
  sent.length = 0
  mem = open()
  assert.equal((await mem.search('芒果'))[0]?.id, item.id)
  assert.deepEqual(sent, ['芒果'])
})

test('a match near the end of a full window fits the automatic recall budget', async t => {
  const { mem } = setup(t)
  const item = mem.add({ kind: 'event', text: '甲'.repeat(2396) + '海底隧道' })
  const text = await mem.recall('海底隧道', 'full-window', 1500)
  assert.ok(text.includes('[' + item.id + '#1]') && text.includes('海底隧道'))
  assert.ok(Math.ceil(text.length * 0.75) <= 1500)
  assert.equal((await mem.search('海底隧道'))[0].chunk?.text, item.text)
})

test('explicit history matches a predecessor even when its successor only shares a weak term', async t => {
  const { mem, tools } = setup(t)
  const old = mem.add({ kind: 'relationship', text: 'TA的猫叫芒果' })
  const current = mem.add({ kind: 'relationship', text: 'TA的猫叫喵呜' })
  mem.store.tx(() => mem.store.patch(old.id, { supersededBy: current.id }, Date.now()))
  const query = '猫 芒果'
  assert.deepEqual((await mem.search(query)).map(x => x.id), [old.id])
  const manual = await tools.get('recall_memory')!.run({ query }, {} as any)
  assert.ok(manual.text.includes(old.id + '#1') && manual.text.includes('已经过时') && manual.text.includes('芒果'))
  assert.equal(await mem.recall(query, 'current-only', 1500), '')
  assert.equal(mem.store.chunks.count(), 1)
})

test('a rejected document does not block its batch, later batches or new edits, and retries are bounded', async t => {
  const rejected = 'bad input'
  let attempts = 0
  const { mem, db } = setup(t, { async embed(texts) {
    if (texts.includes(rejected)) { attempts++; throw new Error('rejected input') }
    return texts.map(byTopic)
  } })
  const bad = mem.add({ kind: 'event', text: rejected })
  for (let i = 0; i < 18; i++) mem.add({ kind: 'event', text: 'document ' + i })
  const last = mem.add({ kind: 'event', text: '骑自行车' })
  assert.deepEqual((await mem.search('cycling')).map(m => m.id), [last.id])
  assert.deepEqual(db.prepare('select text from mem_chunk where vector is null').all().map(r => r.text), [rejected])
  const failed = attempts
  assert.ok(failed > 0 && failed <= 4)
  const fresh = mem.add({ kind: 'event', text: '自行车出行' })
  assert.ok((await mem.search('cycling')).some(m => m.id === fresh.id))
  assert.equal(attempts, failed)
  mem.update(bad.id, { text: '自行车修理' })
  assert.ok((await mem.search('cycling')).some(m => m.id === bad.id))
})

test('a rejected document can be retried after the cooldown without editing it', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let failed = false
  const { mem } = setup(t, { async embed(texts) {
    if (!failed && texts.includes('骑自行车')) { failed = true; throw new Error('temporary failure') }
    return texts.map(byTopic)
  } })
  const item = mem.add({ kind: 'event', text: '骑自行车' })
  assert.deepEqual(await mem.search('cycling'), [])
  now += 31_000
  assert.equal((await mem.search('cycling'))[0]?.id, item.id)
})

test('isolating a failed batch never resends a deleted or edited memory', async t => {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const sent: string[][] = []
  const { mem } = setup(t, { async embed(texts) {
    sent.push(texts)
    if (sent.length === 1) { await wait; throw new Error('invalid input') }
    return texts.map(byTopic)
  } })
  const removed = mem.add({ kind: 'event', text: 'forgotten' })
  const edited = mem.add({ kind: 'event', text: 'outdated' })
  await setImmediate()
  mem.remove(removed.id)
  mem.update(edited.id, { text: '骑自行车' })
  release()
  assert.equal((await mem.search('cycling'))[0]?.id, edited.id)
  assert.deepEqual(sent[0], ['forgotten', 'outdated'])
  assert.ok(!sent.slice(1).flat().some(s => s === 'forgotten' || s === 'outdated'))
})

test('service failures pause indexing without splitting the batch or losing lexical matches', async t => {
  const batches: string[][] = []
  const { mem } = setup(t, { async embed(texts) {
    if (texts[0] === 'bicycle') return [vec(1, 0)]
    batches.push(texts)
    throw new EmbeddingServiceError('HTTP 429')
  } })
  for (let i = 0; i < 20; i++) mem.add({ kind: 'event', text: 'bicycle ' + i })
  assert.equal((await mem.search('bicycle')).length, 20)
  assert.equal((await mem.search('bicycle')).length, 20)
  assert.deepEqual(batches.map(b => b.length), [8])
})

test('an incomplete paragraph cannot produce a partial mean and retains lexical matches at full vector weight', async t => {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const left = '甲'.repeat(2319) + '。' + '乙'.repeat(80), right = '乙'.repeat(298) + '芒果'
  const { mem, db } = setup(t, { async embed(texts) {
    if (texts.some(s => s.endsWith(right))) await wait
    return texts.map(s => s.startsWith('document') ? vec(0, -1) : s === left || s === 'cycling' ? vec(1, 0) : vec(0, 3))
  } }, 1)
  const guard = setTimeout(release, 5000)
  t.after(() => { clearTimeout(guard); release() })
  for (let i = 0; i < 7; i++) mem.add({ kind: 'event', text: 'document ' + i })
  const item = mem.add({ kind: 'event', text: left + right })
  await setImmediate()
  assert.equal(db.prepare('select count(*) n from mem_chunk where vector is null').get()!.n, 1)
  assert.deepEqual(await mem.search('cycling'), [], 'the first fragment alone would be a perfect match')
  const exact = await mem.search('芒果')
  assert.equal(exact[0]?.id, item.id)
  assert.equal(exact[0]?.chunk?.score, 1)
  release()
  assert.deepEqual(await mem.search('cycling'), [], 'the complete mean is below the semantic threshold')
  assert.equal(db.prepare('select count(*) n from mem_chunk where vector is null').get()!.n, 0)
})

test('explicit history works without any shared words in the successor and stays local across rebuild and deletion', async t => {
  const db = openDb(':memory:')
  const sent: string[] = []
  const open = () => createMemory(makeApp(db, new FakeLlm()).app, {
    embedder: { id: 'history', async embed(texts) {
      sent.push(...texts)
      return texts.map(s => s === '住在海棠街' ? vec(1, 0) : vec(0, 1))
    } },
  })
  let mem = open()
  t.after(() => { mem.close(); db.close() })
  const old = mem.add({ text: '旧址是桐树巷二号', kind: 'profile' })
  const current = mem.add({ text: '住在海棠街', kind: 'profile' })
  mem.store.tx(() => mem.store.patch(old.id, { supersededBy: current.id }, Date.now()))
  const query = '桐树巷'
  assert.deepEqual((await mem.search(query)).map(m => m.id), [old.id])
  assert.equal(await mem.recall(query, 'current', 1000), '')
  mem.close()
  mem.store.old.clear()
  db.exec("delete from mem_meta where k='old_format'")
  mem = open()
  assert.deepEqual((await mem.search(query)).map(m => m.id), [old.id])
  assert.ok(!sent.includes(old.text))
  mem.remove(current.id)
  assert.deepEqual(await mem.search(query), [])
  assert.equal(mem.store.old.count(), 0)
})

test('a calibrated automatic floor filters stray keyword hits but preserves deliberate search and exact terms', async t => {
  const { mem } = setup(t, {
    minSimilarity: 0.55, minRecallSimilarity: 0.55,
    async embed(texts) {
      return texts.map(s => s === '产品周会' ? vec(1, 0) : s === 'standup' ? vec(0.56, 0.828) : vec(0.54, 0.842))
    },
  })
  const item = mem.add({ kind: 'event', text: '产品周会' })
  const wrongTeam = '设计组周会几点？'
  assert.equal(await mem.recall(wrongTeam, 'auto', 1000), '')
  assert.equal((await mem.search(wrongTeam))[0].id, item.id)
  assert.ok((await mem.recall('周会', 'exact', 1000)).includes(item.id))
  assert.ok((await mem.recall('standup', 'semantic', 1000)).includes(item.id))
  assert.deepEqual(await mem.search('unrelated'), [])
})

test('backup imports and restored history rejoin the active chunk index and leave the local history index', async t => {
  const { mem, db } = setup(t, { async embed(texts) { return texts.map(byTopic) } })
  const old = mem.restore!({ kind: 'preference', text: '骑自行车', createdAt: 100, updatedAt: 200 })
  const current = mem.add({ kind: 'preference', text: '坐地铁' })
  await setImmediate()
  assert.equal(db.prepare('select count(*) n from mem_chunk where vector is not null').get()!.n, 2)
  assert.equal(old.createdAt, 100)
  mem.store.tx(() => mem.store.patch(old.id, { supersededBy: current.id }, Date.now()))
  assert.deepEqual(await mem.search('cycling'), [])
  assert.equal(mem.store.old.count(), 1)
  mem.restoreSuperseded!(old.id)
  assert.equal(mem.store.old.count(), 0)
  assert.deepEqual((await mem.search('cycling')).map(m => m.id), [old.id])
  assert.equal(mem.store.chunks.count(), 2)
})

test('serial encoders bound background work by size without starving a long chunk or delaying queries', async t => {
  const batches: string[][] = []
  const { mem, db } = setup(t, {
    maxBatchChars: 10,
    async embed(texts, _signal, purpose) {
      if (purpose === 'passage') batches.push(texts)
      return texts.map(byTopic)
    },
  })
  for (const text of ['short', 'other', 'longer than the budget', '骑自行车']) mem.add({ text, kind: 'event' })
  assert.equal((await mem.search('cycling'))[0]?.text, '骑自行车')
  assert.deepEqual(batches, [['short', 'other'], ['longer than the budget'], ['骑自行车']])
  assert.equal(db.prepare('select count(*) n from mem_chunk where vector is null').get()!.n, 0)
})
