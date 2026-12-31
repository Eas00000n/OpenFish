import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { App } from '../types.ts'
import type { Store } from './store.ts'
import type { EmbeddingProvider } from './search.ts'
import { configuredEmbedder, cosine, EmbeddingServiceError, mean } from './embedding.ts'
import { DEFAULT_VECTOR_WEIGHT, MIN_SIMILARITY } from './defaults.ts'

const BATCH = 8
const QUERY_TIMEOUT = 4000 // the agent's outer recall budget is 8s
const INDEX_TIMEOUT = 30_000 // per 1024 characters of the longest passage in a background batch
const RETRY_MS = 30_000
interface Pending { n: number; text: string }
class StaleBatch extends Error {}
interface Session {
  provider: EmbeddingProvider
  controller: AbortController
  dimension?: number
  task?: Promise<void>
  deferred?: { through: number; until: number }
  pausedUntil?: number
}
export interface VectorQuery { vector: Float32Array; weight: number; minSimilarity: number; minRecallSimilarity: number }

async function embed(provider: EmbeddingProvider, texts: string[], signal: AbortSignal, inputType: 'passage' | 'query', beforeRetry?: () => void) {
  signal.throwIfAborted()
  // An injected encoder may not implement cancellation. Stop waiting even in that case.
  let abort: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const vectors = await Promise.race([provider.embed(texts, signal, inputType, beforeRetry), cancelled])
    if (vectors.length !== texts.length || vectors.some(v =>
      !(v instanceof Float32Array) || !v.length || v.length !== vectors[0].length || !v.every(Number.isFinite) || !v.some(x => x !== 0)
    )) throw new Error('Invalid embedding batch')
    return vectors
  } finally {
    signal.removeEventListener('abort', abort!)
  }
}

/** SQLite is the queue: a committed chunk with a NULL vector still needs indexing. */
export class VectorIndex {
  private app: App
  private store: Store
  private override?: EmbeddingProvider
  private anonymousId = randomUUID()
  private session?: Session
  private weight = DEFAULT_VECTOR_WEIGHT

  constructor(app: App, store: Store, override?: EmbeddingProvider) {
    this.app = app
    this.store = store
    this.override = override
    this.refresh()
  }

  close() {
    this.session?.controller.abort()
    this.session = undefined
  }

  refresh() {
    const config = this.app.config.get().provider
    const provider = this.override ?? configuredEmbedder(config)
    this.weight = config.vectorWeight ?? DEFAULT_VECTOR_WEIGHT
    if (!provider || !this.weight) return this.close()
    const id = provider.id || this.anonymousId
    // Query-only edits must not cancel an in-flight document batch or reset its retry budget.
    if (this.session && (this.session.provider.id || this.anonymousId) === id) {
      this.session.provider = provider
      return
    }
    this.close()
    if (this.store.meta('embedding_id') !== id) this.store.tx(() => {
      this.store.db.exec('update mem_chunk set vector=null where vector is not null')
      this.store.setMeta('embedding_id', id)
      this.store.setMeta('embedding_dim', '0')
    })
    this.session = { provider, controller: new AbortController() }
    this.schedule()
  }

  schedule() {
    const s = this.session
    if (!s || s.task || (s.pausedUntil && s.pausedUntil > Date.now())) return
    if (s.deferred && s.deferred.until <= Date.now()) s.deferred = undefined
    s.task = this.fill(s)
  }

  private async fill(s: Session) {
    // Defer until the current transaction and its notifications have finished.
    await Promise.resolve()
    try {
      if (this.session !== s) return
      const pending = this.store.db.prepare('select n, text from mem_chunk where vector is null and n > ? order by n limit ?')
      while (this.session === s) {
        const rows = pending.all(s.deferred?.through ?? 0, BATCH).map(r => ({ n: Number(r.n), text: String(r.text) }))
        if (!rows.length) break
        // A single-slot llama-server queues the chat query behind the whole batch.
        // Always let the first chunk through. Unsent rows stay in SQLite for the next pass.
        if (s.provider.maxBatchChars) {
          let size = rows[0].text.length
          for (let i = 1; i < rows.length; i++) {
            size += rows[i].text.length
            if (size > s.provider.maxBatchChars) { rows.length = i; break }
          }
        }
        await this.indexBatch(s, rows)
      }
    } catch {
      if (this.session === s) {
        s.pausedUntil = Date.now() + RETRY_MS
        this.app.log('memory', 'Embedding indexing paused. Pending chunks will retry after a cooldown.')
      }
    } finally {
      // Clear synchronously with the empty-queue check. A later microtask could miss a new write.
      s.task = undefined
    }
  }

  private async indexBatch(s: Session, rows: Pending[]): Promise<void> {
    if (this.session !== s) return
    // A dense 2400-character passage may require two sequential model calls on a CPU.
    const longest = Math.max(...rows.map(r => r.text.length))
    const signal = AbortSignal.any([s.controller.signal, AbortSignal.timeout(INDEX_TIMEOUT * Math.ceil(longest / 1024))])
    let vectors: Float32Array[]
    try {
      vectors = await embed(s.provider, rows.map(r => r.text), signal, 'passage', () => {
        // Even fragments of a single input belong to the original AUTOINCREMENT row.
        // Check only on retry. A changed batch is picked up afresh by fill().
        if (this.session !== s) throw new StaleBatch()
        const pending = this.store.db.prepare('select 1 from mem_chunk where n=? and vector is null')
        if (!rows.every(r => pending.get(r.n))) throw new StaleBatch()
      })
    } catch (e) {
      if (this.session !== s || e instanceof StaleBatch) return
      if (signal.aborted || e instanceof EmbeddingServiceError) throw e
      if (rows.length > 1) {
        const mid = Math.floor(rows.length / 2)
        // A memory can be edited or forgotten while either request is in flight.
        const pending = this.store.db.prepare('select 1 from mem_chunk where n=? and vector is null')
        for (const half of [rows.slice(0, mid), rows.slice(mid)]) {
          if (this.session !== s) return
          const live = half.filter(r => pending.get(r.n))
          if (live.length) await this.indexBatch(s, live)
        }
        return
      }
      // Earlier rows are saved or deferred. New writes get larger ids and can proceed immediately.
      if (!s.deferred) this.app.log('memory', 'Skipping a rejected memory chunk until the next retry.')
      s.deferred = { through: rows[0].n, until: s.deferred?.until ?? Date.now() + RETRY_MS }
      return
    }
    if (this.session !== s) return
    this.store.tx(() => {
      this.checkDimension(s, vectors[0].length)
      // AUTOINCREMENT ids are never reused, even when editing the same item twice in a millisecond.
      const save = this.store.db.prepare('update mem_chunk set vector=? where n=? and vector is null')
      rows.forEach((r, i) => save.run(vectors[i], r.n))
    })
  }

  private checkDimension(s: Session, dim: number) {
    // A changing dimension across batches must not start an endless invalidate/backfill cycle.
    if (s.dimension && s.dimension !== dim) throw new Error('Embedding dimensions changed during indexing')
    s.dimension = dim
    const previous = Number(this.store.meta('embedding_dim'))
    if (dim === previous) return
    if (previous) this.store.db.exec('update mem_chunk set vector=null where vector is not null')
    this.store.setMeta('embedding_dim', String(dim))
  }

  async query(text: string, caller?: AbortSignal): Promise<VectorQuery | undefined> {
    const s = this.session
    if (caller?.aborted || !s || !text.trim() || !this.store.db.prepare('select 1 from mem_chunk limit 1').get()) return
    this.schedule()
    const signals = [s.controller.signal, AbortSignal.timeout(QUERY_TIMEOUT)]
    if (caller) signals.push(caller)
    const signal = AbortSignal.any(signals)
    try {
      const parts = this.store.split(text)
      const provider = s.provider // keep the same prefix across all batches of this query
      const all: Float32Array[] = []
      for (let i = 0; i < parts.length; i += BATCH) {
        all.push(...await embed(provider, parts.slice(i, i + BATCH).map(c => c.text), signal, 'query'))
      }
      if (signal.aborted) return
      const vector = mean(all)
      // Allow fresh writes to catch up, but never wait on an entire historical backfill.
      if (s.task) await Promise.race([s.task, delay(500, undefined, { signal, ref: false })])
      if (signal.aborted || this.session !== s) return
      // Only document batches may change the stored dimension. A bad query must not erase an index.
      if (Number(this.store.meta('embedding_dim')) !== vector.length) return
      const minSimilarity = s.provider.minSimilarity ?? MIN_SIMILARITY
      return { vector, weight: this.weight, minSimilarity,
        minRecallSimilarity: s.provider.minRecallSimilarity ?? minSimilarity }
    } catch {
      if (this.session === s && !caller?.aborted) this.app.log('memory', 'Embedding query failed. Using full-text search.')
    }
  }
}

interface Similarity { n: number; similarity: number; local: number }

/** Stream one paragraph at a time. Keep all lexical candidates plus the best semantic hits per parent. */
export function vectorScores(store: Store, query: Float32Array, lexical: Map<number, number>, limit: number,
  minSimilarity = MIN_SIMILARITY, episodes?: Map<number, number>) {
  const scores = new Map<number, Similarity>()
  const best = new Map<string, Similarity>()
  let group: { n: number; v: Float32Array }[] = []
  let item = '', section = 0
  let complete = true
  const finish = () => {
    if (!complete || !group.length) return
    if (!episodes && item.startsWith('e')) return
    const similarity = Math.max(0, cosine(query, mean(group.map(x => x.v))))
    if (item.startsWith('e')) {
      // Summary candidates have a separate quota. Never crowd out editable memories.
      const n = Number(item.slice(1))
      if (episodes) episodes.set(n, Math.max(similarity, episodes.get(n) ?? 0))
      return
    }
    for (const { n, v } of group) {
      if (similarity < minSimilarity && !lexical.has(n)) continue
      const local = group.length === 1 ? similarity : cosine(query, v)
      const hit = { n, similarity, local }
      if (lexical.has(n)) scores.set(n, hit)
      const prev = best.get(item)
      if (similarity >= minSimilarity && (!prev || similarity > prev.similarity || (similarity === prev.similarity && local > prev.local))) best.set(item, hit)
    }
  }
  const stmt = store.db.prepare('select n, item_id, group_no, vector from mem_chunk order by n')
  for (const row of stmt.iterate()) {
    if (row.item_id !== item || row.group_no !== section) {
      finish()
      group = []
      complete = true
      item = String(row.item_id)
      section = Number(row.group_no)
    }
    const bytes = row.vector as Uint8Array | null
    if (bytes?.byteLength !== query.byteLength) complete = false
    else if (complete) group.push({ n: Number(row.n), v: new Float32Array(bytes.buffer, bytes.byteOffset, query.length) })
  }
  finish()
  for (const hit of [...best.values()].sort((a, b) => b.similarity - a.similarity).slice(0, limit)) scores.set(hit.n, hit)
  return scores
}
