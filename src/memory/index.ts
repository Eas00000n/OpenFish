import type { App, MemoryApi, MemoryItem, MemoryKind } from '../types.ts'
import { Store, KINDS, pub } from './store.ts'
import { Extractor } from './extract.ts'
import { Recaller } from './recall.ts'
import { VectorIndex } from './vectors.ts'
import { prepareEpisodes } from './episodes.ts'
import { searchArchive, indexArchive, rowsOfTurn, maxSeq, hasArchive } from './archive.ts'
import { asksToForget, asksToRemember } from './guard.ts'
import { makeQuery, type EmbeddingProvider } from './search.ts'
import { registerMemoryTools } from './tools.ts'
import { t, tFor, tk } from '../i18n/index.ts'
import { petLang } from '../tools/util.ts'
export { registerMemoryTools }

export interface MemoryOptions {
  now?: () => number // for tests; default Date.now
  debounceMs?: number // quiet time after a turn before extraction runs; default 45 s
  embedder?: EmbeddingProvider // override the configured profile, e.g. for a local encoder
}

export type Memory = MemoryApi & { extractor: Extractor; store: Store; recaller: Recaller; now: () => number; close(): void; search(query: string): Promise<MemoryItem[]> }

export function createMemory(app: App, opts: MemoryOptions = {}): Memory {
  const now = opts.now ?? Date.now
  const store = new Store(app.db)
  store.prepareChunks(opts.embedder)
  prepareEpisodes(app, store)
  const vectors = new VectorIndex(app, store, opts.embedder)
  store.onEpisode = () => vectors.schedule()
  store.onChange = (op, memory) => {
    if (op !== 'remove') vectors.schedule()
    try { app.bus.emit({ type: 'memory', op, memory }) } catch {}
  }

  const names = () => {
    const p = safe(() => app.life?.profile())
    return { pet: p?.name || '大肥鱼', user: p?.userName || 'TA' } // i18n-ok: names inside the Chinese utility prompt
  }
  const cohesion = makeCohesion(store)
  const extractor = new Extractor(app, store, { now, debounceMs: opts.debounceMs ?? 45_000, names })
  extractor.cohesion = cohesion
  const recaller = new Recaller(app, store, cohesion, () => names().user, () => petLang(app), vectors)

  // pick up what was said while we were not running (crash, restart)
  let closed = false
  const initTimer = setTimeout(() => {
    if (closed) return
    safe(() => { if (extractor.cursor < maxSeq(app)) extractor.schedule(5_000) })
  }, 0)
  initTimer.unref?.()

  let registered = false
  const api: Memory = {
    extractor, store, recaller, now,
    snapshot: maxTokens => recaller.snapshot(maxTokens),
    recall: async (query, segmentId, maxTokens, signal) => {
      try { return await recaller.recall(query, segmentId, maxTokens, now(), signal) } catch (e) {
        app.log('memory', '回想失败：' + (e as Error).message); return ''
      }
    },
    searchArchive: (query, o) => searchArchive(app, store, cohesion, query, o),
    afterTurn(turnId) {
      const said = rowsOfTurn(app, turnId).filter(r => r.role === 'user').map(r => r.text).join('\n')
      const urgent = asksToForget(said) || asksToRemember(said) || maxSeq(app) - extractor.cursor > 120
      extractor.schedule(urgent ? 1_000 : undefined)
      safe(() => indexArchive(app, store, 2000))
    },
    flush: uptoSeq => extractor.runAll(true, uptoSeq),
    refreshEmbeddings: () => vectors.refresh(),
    async search(query) {
      if (!query.trim()) return api.list()
      const hits = await recaller.find(query, true)
      return hits.map(({ m, chunk, score }) => ({
        ...pub(m), chunk: { memoryId: m.id, index: chunk.index, text: chunk.text, score },
      }))
    },
    list(q) {
      if (q?.trim()) {
        const hits = recaller.search(makeQuery(q, cohesion), { includeOld: true, min: 0.3 })
        const seen = new Set<string>()
        return hits.filter(h => !seen.has(h.m.id) && seen.add(h.m.id)).map(h => pub(h.m))
      }
      const all = store.all()
      const order = (m: (typeof all)[number]) => (m.supersededBy ? 0 : 1000) + (m.pinned ? 100 : 0) + m.importance
      return all.sort((a, b) => order(b) - order(a) || b.updatedAt - a.updatedAt).map(pub)
    },
    add(m) {
      if (!KINDS.includes(m.kind)) throw new Error(t('记忆类型不对'))
      const text = m.text.trim()
      if (!text) throw new Error(t('记忆内容是空的'))
      return pub(store.tx(() => store.insert({ kind: m.kind, text, importance: m.importance ?? 7, confidence: m.confidence ?? 1,
        eventAt: m.eventAt, pinned: m.pinned ?? false, source: m.source ?? [], ts: now() })))
    },
    restore(m, opts) {
      if (!KINDS.includes(m.kind)) throw new Error(t('记忆类型不对'))
      const text = m.text.trim()
      if (!text) throw new Error(t('记忆内容是空的'))
      const emit = opts?.emit ?? false
      const run = () => store.insert({
        kind: m.kind,
        text,
        slot: m.slot ?? '',
        importance: m.importance ?? 6,
        confidence: m.confidence ?? 0.95,
        eventAt: m.eventAt,
        pinned: m.pinned ?? false,
        source: m.source ?? [],
        ts: now(),
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        emit,
      })
      const restored = pub(emit ? store.tx(run) : run())
      if (!emit) vectors.schedule()
      return restored
    },
    update(id, p) {
      const allowed: Partial<MemoryItem> = {}
      if (p.text !== undefined) allowed.text = String(p.text).trim()
      if (p.kind !== undefined && KINDS.includes(p.kind as MemoryKind)) allowed.kind = p.kind
      for (const k of ['importance', 'confidence', 'eventAt', 'pinned'] as const) if (p[k] !== undefined) (allowed as any)[k] = p[k]
      if (allowed.text === '') throw new Error(t('记忆内容是空的'))
      return pub(store.tx(() => store.patch(id, allowed, now(), 'edit')))
    },
    restoreSuperseded(id) {
      const row = store.tx(() => store.restoreSuperseded(id, now()))
      return row ? pub(row) : null
    },
    remove(id) {
      store.tx(() => { if (!store.delete(id)) throw new Error(t('没有这条记忆')) })
    },
    close() { closed = true; clearTimeout(initTimer); clearTimeout(regTimer); extractor.stop(); vectors.close() },
  }
  // the tool list is part of the cached prefix: register before the first chat, as soon as the registry exists
  const register = () => {
    if (closed || registered || !app.tools) return
    registered = true
    try { registerMemoryTools(app, api) } catch (e) { app.log('memory', '记忆工具注册失败：' + (e as Error).message) }
  }
  register()
  const regTimer = setTimeout(register, 0)
  regTimer.unref?.()
  return api
}

/**
 * How strongly two characters stick together: df(ab) / min(df(a), df(b)), in everything said so far and in the memory
 * items (short and curated, so a pair that shows up there is usually a name or a real word).
 */
function makeCohesion(store: Store): (g: string) => number {
  const cache = new Map<string, number>()
  const of = (f: { df(t: string): number }, g: string, minDf: number) => {
    const ab = f.df(g)
    if (ab < minDf) return 0
    return Math.min(1, ab / Math.max(1, Math.min(f.df(g[0]), f.df(g[1]))))
  }
  // The memory-item part is looked up again whenever the items change: a name said only once or twice becomes a word as
  // soon as a memory holds it (the extractor asks before the memory exists). The archive part stays cached as before.
  const fromItems = new Map<string, number>()
  let seen = -1
  return g => {
    if (store.items.version !== seen) { fromItems.clear(); seen = store.items.version }
    let a = cache.get(g)
    if (a === undefined) {
      a = store.archive.df(g) < 2 ? 0.4 : of(store.archive, g, 2)
      if (cache.size > 20_000) cache.clear()
      cache.set(g, a)
    }
    let i = fromItems.get(g)
    if (i === undefined) { i = of(store.items, g, 1); fromItems.set(g, i) }
    return Math.max(a, i)
  }
}

function safe<T>(fn: () => T): T | undefined { try { return fn() } catch { return undefined } }

const REDACTED = tk('（这条按主人的要求忘掉了）')

/**
 * For core: overwrite archive rows the owner asked to forget (text and the message content in llm_json), mark them hidden.
 * Without ids it takes the queue that forgetting filled (see pendingRedactions). Rows still in the live context change the
 * cached prefix, so call it when a new segment starts. Returns how many rows were changed.
 */
export function redactArchive(app: App, ids?: string[]): number {
  if (!hasArchive(app)) return 0
  const store = new Store(app.db)
  const list = ids ?? pendingRedactions(app)
  let n = 0
  const gone = tFor(petLang(app), REDACTED)
  store.tx(() => {
    for (const id of list) {
      const r = app.db.prepare('select seq, llm_json from archive where id=?').get(id) as any
      if (r) {
        let json = r.llm_json
        try {
          const m = JSON.parse(r.llm_json)
          if (m && typeof m === 'object') { m.content = gone; delete m.reasoning_content; json = JSON.stringify(m) }
        } catch { json = JSON.stringify({ role: 'user', content: gone }) }
        app.db.prepare('update archive set text=?, llm_json=?, hidden=1 where id=?').run(gone, json, id)
        app.db.prepare('insert or ignore into mem_archive_hidden(seq, archive_id) values(?,?)').run(r.seq, id)
        store.archive.del(Number(r.seq))
        store.forgetEpisodesFor(id)
        n++
      }
      app.db.prepare('delete from mem_redact_queue where archive_id=?').run(id)
    }
  })
  return n
}

/** Archive ids that an explicit forget asked to redact and that core has not redacted yet. */
export function pendingRedactions(app: App): string[] {
  new Store(app.db)
  return (app.db.prepare('select archive_id from mem_redact_queue order by archive_id').all() as any[]).map(r => r.archive_id)
}
