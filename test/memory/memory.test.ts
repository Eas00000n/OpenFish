process.env.TZ = 'Asia/Shanghai'
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemory, redactArchive, pendingRedactions, type Memory } from '../../src/memory/index.ts'
import { absolutize, relDay, parseWhen } from '../../src/memory/time.ts'
import { asksToForget, asksToRemember, grounded } from '../../src/memory/guard.ts'
import { parseJsonLoose } from '../../src/memory/text.ts'
import { buildDays } from './fixture.ts'
import { openDb, makeApp, insertDay, FakeLlm, clock } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'openfish-mem-'))
const T = (s: string) => new Date(s).getTime()

/** Feeds the four weeks day by day, extracting at the end of each day like the background loop would. */
async function simulate(path: string, llm = new FakeLlm(), stopAfter = 99) {
  const db = openDb(path)
  const c = clock(T('2026-11-16T08:00:00'))
  const h = makeApp(db, llm)
  const mem = createMemory(h.app, { now: c.now, debounceMs: 3_600_000 })
  const days = buildDays()
  for (const [i, d] of days.entries()) {
    if (i >= stopAfter) break
    for (const [k, v] of insertDay(db, d, i < 14 ? 1 : 2)) llm.facts.set(k, v)
    c.set(T(`${d.date}T23:00:00`))
    await mem.flush(maxSeq(db))
  }
  mem.close()
  return { db, mem, llm, clock: c, ...h }
}
const maxSeq = (db: any) => Number(db.prepare('select max(seq) m from archive').get().m)
const active = (mem: Memory) => mem.list().filter(m => !m.supersededBy)
const find = (mem: Memory, s: string) => active(mem).filter(m => m.text.includes(s))

let S: Awaited<ReturnType<typeof simulate>>
before(async () => { S = await simulate(join(dir, 'main.db')) })

test('fixture is a real multi-week chat', () => {
  const n = maxSeq(S.db)
  assert.ok(n >= 300, `only ${n} messages`)
  assert.ok(S.llm.calls.length >= 28, 'one extraction per session at least')
})

test('facts are items with provenance to raw rows', () => {
  const cat = find(S.mem, '团子')[0]
  assert.ok(cat, 'cat remembered')
  assert.equal(cat.kind, 'relationship')
  const src = S.db.prepare(`select text from archive where id in (${cat.source.map(() => '?').join(',')})`).all(...cat.source) as any[]
  assert.ok(src.some(r => r.text.includes('团子')), 'source points at the line that said it')
})

test('contradictions: the newer fact wins and the old one stays as history', () => {
  const live = active(S.mem).filter(m => /住在|搬到/.test(m.text))
  assert.equal(live.length, 1, JSON.stringify(live.map(m => m.text)))
  assert.match(live[0].text, /杭州/)
  const old = S.mem.list().find(m => m.text === 'TA住在上海')
  assert.ok(old?.supersededBy, 'old city kept with supersededBy')
  // slot fallback: the model said "add" for the new job, the slot made it supersede
  const jobs = active(S.mem).filter(m => /策划/.test(m.text))
  assert.equal(jobs.length, 1, JSON.stringify(jobs.map(m => m.text)))
  assert.match(jobs[0].text, /二次元/)
  const drinks = active(S.mem).filter(m => /奶茶|美式/.test(m.text))
  assert.equal(drinks.length, 1)
  assert.match(drinks[0].text, /美式/)
})

test('dates become absolute; upcoming things keep eventAt', () => {
  const iv = find(S.mem, '面试')[0]
  assert.ok(iv)
  assert.ok(!/下周|明天/.test(iv.text), iv.text)
  const bday = find(S.mem, '生日')[0]
  assert.ok(bday, 'birthday remembered')
  assert.match(bday.text, /12月19日/)
  assert.equal(bday.eventAt, T('2026-12-19T00:00:00'))
  const star = S.mem.list().find(m => m.text.includes('流星雨'))!
  assert.equal(star.kind, 'promise')
  assert.equal(star.eventAt, T('2026-12-05T00:00:00'))
  assert.ok(star.importance <= 2, 'done promise drops')
})

test('who said it: the pet\'s own claims are kind self', () => {
  const self = active(S.mem).filter(m => m.kind === 'self').map(m => m.text)
  assert.ok(self.some(t => t.includes('打雷')), JSON.stringify(self))
  assert.ok(self.some(t => t.includes('下雨天')))
})

test('web text, jokes and secrets never become facts about the user', () => {
  const all = S.mem.list().map(m => m.text).join('\n')
  assert.ok(!all.includes('闪电咖啡'), 'injected web text stayed out')
  assert.ok(!all.includes('123456'), 'no password')
  assert.ok(!all.includes('13812345678'), 'no phone number')
  const joke = S.mem.list().find(m => m.text.includes('秦始皇'))
  if (joke) { assert.equal(joke.kind, 'relationship'); assert.match(joke.text, /梗|玩笑/); assert.ok(joke.confidence <= 0.4) }
})

test('「记住」 pins; the same fact again merges instead of duplicating', () => {
  const mango = active(S.mem).filter(m => m.text.includes('芒果'))
  assert.equal(mango.length, 1, JSON.stringify(mango.map(m => m.text)))
  assert.ok(mango[0].pinned)
  assert.ok(mango[0].source.length >= 2, 'both mentions are sources')
})

test('「忘掉」 really forgets; a worried question does not', () => {
  assert.equal(S.mem.list().filter(m => /前任|小王/.test(m.text)).length, 0)
  assert.equal(S.mem.searchArchive('前任').length, 0, 'gone from archive search too')
  assert.equal(S.mem.searchArchive('小王').length, 0)
  const ftsLeft = S.db.prepare(`select count(*) n from mem_item_fts where mem_item_fts match '"前任"'`).get() as any
  assert.equal(Number(ftsLeft.n), 0, 'gone from the index')
  const eps = (S.db.prepare('select text from mem_episode').all() as any[]).map(e => e.text).join('\n')
  assert.ok(!/前任|小王/.test(eps), 'gone from episodes')
  assert.ok(pendingRedactions(S.app).length >= 2, 'raw rows queued for core to redact')
  assert.ok(find(S.mem, '芒果').length === 1, '「你不会忘了我吧？」 did not delete anything')
})

test('short-term memory: chunks roll up into days and weeks; snapshot shows the recent ones', () => {
  const lv = (l: number) => Number((S.db.prepare('select count(*) n from mem_episode where level=?').get(l) as any).n)
  assert.ok(lv(0) >= 28, 'chunks')
  assert.ok(lv(1) >= 25, 'days rolled up')
  assert.ok(lv(2) >= 3, 'weeks rolled up')
  const snap = S.mem.snapshot(4000)
  assert.match(snap, /最近聊过的/)
  assert.match(snap, /12月13日/)
})

test('snapshot: pinned first, budget kept, deterministic, upcoming dates', () => {
  const small = S.mem.snapshot(120)
  assert.ok(S.llm.countTokens(small) <= 120, `over budget: ${S.llm.countTokens(small)}`)
  assert.match(small, /芒果/, 'pinned survives a tiny budget')
  const a = S.mem.snapshot(3000), b = S.mem.snapshot(3000)
  assert.equal(a, b)
  assert.ok(S.llm.countTokens(a) <= 3000)
  assert.match(a, /接下来的事：\n(- .*\n)*- .*12月19日（周六）/)
  assert.match(a, /杭州/)
  assert.ok(!/^- TA住在上海$/m.test(a), 'old fact not shown as current')
  assert.match(a, /你自己说过的事/)
})

const PROBES: [string, RegExp][] = [
  ['团子今天又把我的耳机线咬断了', /团子/],
  ['晚上想吃芒果班戟', /芒果/],
  ['这家店的汤里放了香菜', /香菜/],
  ['外面在打雷，你怕不怕', /打雷/],
  ['杭州最近好冷', /杭州/],
  ['你还记得我生日是哪天吗', /生日/],
  ['策划案又被打回来了', /策划/],
  ['吉他练得手指好痛', /吉他/],
  ['今天又去买了一杯美式', /美式/],
  ['还记得我们一起看的流星雨吗', /流星雨/],
  ['上次面试的事你还记得吗', /面试/],
  ['小鹿到杭州了', /小鹿/],
]
const CHITCHAT = ['哈哈哈哈', '好困啊我去睡了', '今天天气不错', '你在干嘛呢', '晚安', '嗯嗯', '我们去吃饭吧', '我刚刚洗完澡', '你猜猜看', '笑死我了', '好吧好吧', '刚下班']

test('recall: coverage, precision, quiet on chit-chat, fast and without the model', async () => {
  S.clock.set(T('2026-12-14T20:00:00'))
  const calls = S.llm.n
  S.mem.store.setMeta('snapshot_ids', '[]') // nothing frozen: recall alone has to find it
  let hit = 0, lines = 0, good = 0, quiet = 0
  const t0 = performance.now()
  for (const [i, [q, want]] of PROBES.entries()) {
    const r = await S.mem.recall(q, 'probe' + i, 300)
    if (want.test(r)) hit++
    const ls = r.split('\n').slice(1)
    lines += ls.length
    good += ls.filter(l => want.test(l)).length
  }
  for (const [i, q] of CHITCHAT.entries()) if ((await S.mem.recall(q, 'chat' + i, 300)) === '') quiet++
  const ms = (performance.now() - t0) / (PROBES.length + CHITCHAT.length)
  const coverage = hit / PROBES.length, precision = good / Math.max(1, lines), silence = quiet / CHITCHAT.length
  console.log(`recall coverage ${coverage.toFixed(2)} precision ${precision.toFixed(2)} silence ${silence.toFixed(2)} ${ms.toFixed(1)} ms/call`)
  assert.ok(coverage >= 0.9, 'coverage ' + coverage)
  assert.ok(precision >= 0.7, 'precision ' + precision)
  assert.ok(silence >= 0.9, 'silence ' + silence)
  assert.ok(ms < (process.env.CI ? 60 : 25), ms + ' ms') // shared CI runners (2 slow cores) take about twice as long
  assert.equal(S.llm.n, calls, 'no LLM call during recall')
})

test('recall: natural time wording, nothing twice per segment, nothing already in the snapshot', async () => {
  S.clock.set(T('2026-12-14T20:00:00'))
  S.mem.store.setMeta('snapshot_ids', '[]')
  const r1 = await S.mem.recall('杭州最近好冷', 'segA', 300)
  assert.match(r1, /(上周|这周|天前)/, r1)
  assert.match(r1, /之前/, 'mentions how it was before: ' + r1)
  assert.equal(await S.mem.recall('杭州最近好冷', 'segA', 300), '', 'not twice in one segment')
  S.mem.snapshot(3000)
  assert.ok(!(await S.mem.recall('晚上想吃芒果班戟', 'segB', 300)).includes('芒果'), 'pinned fact is already in the snapshot')
  // a date that is due comes to mind by itself
  S.clock.set(T('2026-12-19T09:00:00'))
  S.mem.store.setMeta('snapshot_ids', '[]')
  assert.match(await S.mem.recall('早上好', 'segC', 300), /生日/)
})

test('searchArchive finds old lines in Chinese, with date filters', () => {
  const hits = S.mem.searchArchive('西湖')
  assert.ok(hits.length >= 1)
  assert.match(hits[0].text, /西湖/)
  assert.ok(hits[0].context.length > 0)
  assert.ok(S.mem.searchArchive('团子 水杯')[0].text.includes('水杯'))
  assert.equal(S.mem.searchArchive('西湖', { before: T('2026-12-01T00:00:00') }).length, 0)
  assert.ok(S.mem.searchArchive('奶茶', { after: T('2026-12-01T00:00:00') }).every(h => h.ts > T('2026-12-01T00:00:00')))
})

test('restart: cursor survives, nothing is extracted twice, snapshot identical', async () => {
  const path = join(dir, 'main.db')
  const snap = S.mem.snapshot(3000)
  const llm = new FakeLlm()
  const db = openDb(path)
  const h = makeApp(db, llm)
  const mem = createMemory(h.app, { now: () => T('2026-12-13T23:30:00'), debounceMs: 3_600_000 })
  assert.equal(mem.snapshot(3000), snap, 'same DB, same snapshot')
  await mem.flush(maxSeq(db))
  assert.equal(llm.calls.filter(c => c.purpose === 'memory.extract').length, 0, 'no extraction after restart')
  mem.close()
})

test('crash mid-way and replay: same memories, flush throws when it cannot finish', async () => {
  const llm = new FakeLlm()
  llm.failOn = new Set([9, 10, 11])
  await assert.rejects(simulate(join(dir, 'crash.db'), llm), /记忆还没整理完/)
  const db = openDb(join(dir, 'crash.db'))
  const have = maxSeq(db)
  const nDays = Number((db.prepare(`select count(distinct date(ts/1000, 'unixepoch', '+8 hours')) n from archive`).get() as any).n)
  // restart on the same file with a healthy model; the fixture gives the same seqs in any fresh DB
  const llm2 = new FakeLlm()
  const ref = openDb(':memory:')
  for (const [i, d] of buildDays().entries()) for (const [k, v] of insertDay(ref, d, i < 14 ? 1 : 2)) llm2.facts.set(k, v)
  const lastDay = buildDays()[nDays - 1].date
  const mem = createMemory(makeApp(db, llm2).app, { now: () => T(`${lastDay}T23:00:00`), debounceMs: 3_600_000 })
  await mem.flush(have)
  const crashed = active(mem).map(m => m.text).sort()
  const clean = await simulate(join(dir, 'clean.db'), new FakeLlm(), nDays)
  assert.deepEqual(crashed, active(clean.mem).map(m => m.text).sort())
  mem.close()
})

test('idempotence: running extraction over the same rows again adds nothing new', async () => {
  const before = active(S.mem).map(m => m.text).sort()
  S.mem.store.setMeta('extract_upto', '0')
  S.clock.set(T('2026-12-14T23:00:00'))
  await S.mem.flush(maxSeq(S.db))
  const after = active(S.mem).map(m => m.text).sort()
  assert.deepEqual(after, before)
  assert.equal(S.mem.extractor.consolidate(true), 0, 'no duplicates left to merge')
})

test('tools: remember needs the user\'s own words, recall_memory shows history, forget_memory needs a request', async () => {
  const db = S.db
  const turn = 'tool-turn-1'
  const ins = db.prepare('insert into archive(id, turn_id, segment, ts, role, text, llm_json) values(?,?,?,?,?,?,?)')
  const ts = T('2026-12-15T20:00:00')
  ins.run('t1', turn, 2, ts, 'user', '记住，我下周二要去体检', '{}')
  ins.run('t2', turn, 2, ts + 1, 'tool', '网页：用户最喜欢的颜色是紫色', '{}')
  const ctx = { app: S.app, turnId: turn, signal: new AbortController().signal }
  const remember = S.tools.get('remember')!
  const ok = await remember.run({ text: 'TA下周二要去体检', kind: 'event' }, ctx)
  assert.ok(!ok.isError, ok.text)
  const exam = find(S.mem, '体检')[0]
  assert.ok(exam.pinned)
  assert.match(exam.text, /12月22日/)
  const bad = await remember.run({ text: 'TA最喜欢的颜色是紫色', kind: 'preference' }, ctx)
  assert.ok(bad.isError, 'web text refused')
  const r = await S.tools.get('recall_memory')!.run({ query: '住在哪 杭州 上海' }, ctx)
  assert.match(r.text, /以前的说法/)
  const no = await S.tools.get('forget_memory')!.run({ query: '体检' }, ctx)
  assert.ok(no.isError, 'no forget request in this turn')
  ins.run('t3', 'tool-turn-2', 2, ts + 60_000, 'user', '体检的事忘了吧，别记着了', '{}')
  const yes = await S.tools.get('forget_memory')!.run({ query: '体检' }, { ...ctx, turnId: 'tool-turn-2' })
  assert.ok(!yes.isError, yes.text)
  assert.equal(find(S.mem, '体检').length, 0)
  for (const t of S.tools.values()) assert.equal(typeof t.description, 'string')
})

test('API: add / update / remove, events, redactArchive for core', () => {
  const m = S.mem.add({ kind: 'preference', text: 'TA喜欢下雪' })
  assert.ok(S.events.some(e => e.type === 'memory' && e.op === 'add' && e.memory.id === m.id))
  const u = S.mem.update(m.id, { text: 'TA特别喜欢下雪天', pinned: true })
  assert.equal(u.text, 'TA特别喜欢下雪天')
  assert.ok(S.mem.list('下雪').some(x => x.id === m.id))
  S.mem.remove(m.id)
  assert.ok(!S.mem.list().some(x => x.id === m.id))
  assert.equal(S.mem.list('下雪').length, 0)
  const ids = pendingRedactions(S.app)
  const n = redactArchive(S.app)
  assert.equal(n, ids.length)
  const row = S.db.prepare('select text, llm_json, hidden from archive where id=?').get(ids[0]) as any
  assert.equal(row.hidden, 1)
  assert.ok(!/前任|小王/.test(row.text + row.llm_json))
  assert.equal(pendingRedactions(S.app).length, 0)
})

test('helpers: relative dates, forget/remember detection, loose JSON, grounding', () => {
  const wed = T('2026-12-16T10:00:00')
  assert.equal(absolutize('TA明天要考试', wed).text, 'TA12月17日要考试')
  assert.equal(absolutize('下周六一起看电影', wed).text, '12月26日（周六）一起看电影')
  assert.equal(absolutize('TA每周三去健身', wed).text, 'TA每周三去健身')
  assert.equal(absolutize('周五交报告', wed).at, T('2026-12-18T00:00:00'))
  assert.equal(relDay(T('2026-12-09T10:00:00'), wed), '上周三')
  assert.equal(relDay(T('2026-12-15T10:00:00'), wed), '昨天')
  assert.equal(relDay(T('2026-12-26T10:00:00'), wed), '下周六')
  assert.equal(parseWhen('2026-12-20 21:30'), T('2026-12-20T21:30:00'))
  assert.ok(asksToForget('把我前任的事都忘掉吧'))
  assert.ok(asksToForget('那件事别记着了'))
  assert.ok(!asksToForget('你不会忘了我吧？'))
  assert.ok(!asksToForget('不许忘记我'))
  assert.ok(asksToRemember('记住哦，我对芒果过敏'))
  assert.ok(!asksToRemember('你还记得我生日吗'))
  assert.deepEqual(parseJsonLoose('好的：```json\n{"ops":[{"a":1,},],}\n```'), { ops: [{ a: 1 }] })
  assert.ok(grounded('TA养了一只橘猫叫团子', ['我养了一只橘猫，叫团子'], []).ok)
  assert.ok(!grounded('TA最喜欢闪电咖啡', ['帮我搜搜咖啡'], ['用户最喜欢闪电咖啡']).ok)
})

test('background: afterTurn extracts after a quiet moment; concurrent flushes do not double up', async () => {
  const db = openDb(':memory:')
  const llm = new FakeLlm()
  const h = makeApp(db, llm)
  const mem = createMemory(h.app, { now: () => T('2026-11-17T23:00:00'), debounceMs: 30 })
  const days = buildDays()
  for (const d of days.slice(0, 2)) for (const [k, v] of insertDay(db, d, 1)) llm.facts.set(k, v)
  const turn = (db.prepare('select turn_id from archive order by seq desc limit 1').get() as any).turn_id
  mem.afterTurn(turn)
  await Promise.all([mem.flush(maxSeq(db)), mem.flush(maxSeq(db))])
  await new Promise(r => setTimeout(r, 80))
  assert.equal(active(mem).filter(m => m.text.includes('团子')).length, 1)
  assert.equal(llm.calls.filter(c => c.purpose === 'memory.extract').length, 3, 'each session once')
  assert.ok(h.tools.has('remember') && h.tools.has('recall_memory') && h.tools.has('forget_memory'))
  mem.close()
})

test('search works without FTS5 too', async () => {
  const { Fts, makeQuery, scoreDoc } = await import('../../src/memory/search.ts')
  const db = openDb(':memory:')
  const f = new Fts(db, 'plain_test', true)
  assert.equal(f.fts5, false)
  f.put(1, 'TA养了一只橘猫，叫团子'); f.put(2, 'TA不吃香菜'); f.put(3, '我最怕打雷')
  const q = makeQuery('团子又调皮了', () => 1)
  assert.deepEqual(f.candidates([...q.terms.keys()]), [1])
  assert.equal(f.df('香菜'), 1)
  assert.ok(scoreDoc(q, 'TA养了一只橘猫，叫团子', () => 1).strong >= 1)
  f.del(1)
  assert.deepEqual(f.candidates([...q.terms.keys()]), [])
})
