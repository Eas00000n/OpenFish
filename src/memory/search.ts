import type { DatabaseSync } from 'node:sqlite'
import { STOP, tokenize, ftsQuery, toSimplified, type Tokens } from './text.ts'
import { QUERY_LIMIT } from './chunks.ts'

// One full-text index: FTS5 when node:sqlite has it, else a plain table scanned with LIKE (slower, same results shape).
export class Fts {
  readonly fts5: boolean
  version = 0 // bumped on every change, so caches built on df() know when to go
  private db: DatabaseSync
  private name: string
  constructor(db: DatabaseSync, name: string, plain = false) {
    this.db = db; this.name = name
    let ok = !plain
    if (ok) try {
      db.exec(`create virtual table if not exists ${name} using fts5(w, g, u, tokenize='unicode61 remove_diacritics 0')`)
      db.exec(`create virtual table if not exists ${name}_v using fts5vocab(${name}, 'row')`)
    } catch { ok = false }
    if (!ok) db.exec(`create table if not exists ${name}_plain(rowid integer primary key, w text, g text, u text)`)
    this.fts5 = ok
  }
  private get table() { return this.fts5 ? this.name : this.name + '_plain' }

  put(rowid: number, text: string, frequencies = false) {
    // Lexical overlap may extend a chunk past the normal tokenizer budget.
    const t = tokenize(text, frequencies ? text.length : 4000, frequencies)
    this.del(rowid)
    this.version++
    this.db.prepare(`insert into ${this.table}(rowid, w, g, u) values(?,?,?,?)`).run(rowid, t.w.join(' '), t.g.join(' '), t.u.join(' '))
  }
  clear() { this.version++; this.db.exec(`delete from ${this.table}`) }
  del(rowid: number) { this.version++; this.db.prepare(`delete from ${this.table} where rowid=?`).run(rowid) }
  has(rowid: number): boolean { return !!this.db.prepare(`select 1 from ${this.table} where rowid=?`).get(rowid) }
  count(): number { return Number((this.db.prepare(`select count(*) n from ${this.table}`).get() as any).n) }

  /** rowids of docs that share any of the terms, best first. */
  candidates(terms: string[], limit = 60, filter = ''): number[] {
    return this.ranked(terms, limit, filter).map(r => r.n)
  }

  /** FTS5 returns negative BM25, best first. Expose positive scores for fusion. */
  ranked(terms: string[], limit = 60, filter = ''): { n: number; bm25: number }[] {
    if (!terms.length) return []
    if (this.fts5) {
      const q = ftsQuery(terms.slice(0, 64))
      if (!q) return []
      const sql = `select rowid, bm25(${this.name}, 2, 1, 0.3) cost from ${this.name} where ${this.name} match ? ${filter} order by cost limit ?`
      return this.db.prepare(sql).all(q, limit).map(r => ({ n: Number(r.rowid), bm25: -Number(r.cost) }))
    }
    const ts = terms.slice(0, 12)
    const where = ts.map(() => `(' '||w||' '||g||' '||u||' ') like ?`).join(' or ')
    const rows = this.db.prepare(`select rowid from ${this.table} where (${where}) ${filter} order by rowid desc limit ?`)
      .all(...ts.map(t => `% ${t} %`), limit) as any[]
    return rows.map(r => ({ n: Number(r.rowid), bm25: 0 }))
  }

  /** In how many docs a term occurs. */
  df(term: string): number {
    if (this.fts5) {
      const r = this.db.prepare(`select doc from ${this.name}_v where term=?`).get(term) as any
      return r ? Number(r.doc) : 0
    }
    const r = this.db.prepare(`select count(*) n from ${this.table} where (' '||w||' '||g||' '||u||' ') like ?`).get(`% ${term} %`) as any
    return Number(r.n)
  }
}

const STOP_CHARS = new Set('的了吗吧呢啊哦嗯呀哈么我你他她它是在有和就都也还又很太这那个不没好要会能说去来到看想让把被给对'.split('')) // i18n-ok: stop characters

export interface Query { terms: Map<string, number>; tokens: Tokens }

/**
 * Weighted query terms. A bigram that the segmenter sees as (part of) a word counts fully; one that straddles two words
 * counts by how often its two characters stick together in everything said so far (cohesion), so names the segmenter
 * does not know (团子) still count and junk like 去吃 does not.
 */
export function makeQuery(text: string, cohesion: (gram: string) => number): Query {
  const tokens = tokenize(text, QUERY_LIMIT)
  const words = tokens.w
  const terms = new Map<string, number>()
  for (const g of tokens.g) {
    if (STOP.has(g)) continue
    if (STOP_CHARS.has(g[0]) && STOP_CHARS.has(g[1])) continue
    const inWord = words.some(w => w.length >= 2 && w.includes(g))
    terms.set(g, inWord ? 1 : Math.max(0.25, Math.min(1, cohesion(g))))
  }
  for (const w of words) if (!/[㐀-鿿]/.test(w) && !STOP.has(w)) terms.set(w, 1)
  // single CJK characters standing alone (猫, 狗) are words too
  for (const run of toSimplified(text || '').match(/[㐀-鿿]+/g) || []) if (run.length === 1 && !STOP_CHARS.has(run)) terms.set(run, 0.6)
  return { terms, tokens }
}

export interface Match { score: number; coverage: number; matched: string[]; strong: number } // strong: matched word-like terms

/** Lexical relevance of doc for q; idf(term) in 0..1. */
export function scoreDoc(q: Query, doc: string, idf: (t: string) => number, maxChars = 4000): Match {
  const d = tokenize(doc, maxChars)
  const have = new Set<string>([...d.g, ...d.w, ...d.u])
  let s = 0, total = 0, strong = 0
  const matched: string[] = []
  for (const [t, base] of q.terms) {
    const w = base * idf(t)
    total += w
    if (have.has(t)) { s += w; matched.push(t); if (base >= 0.9) strong++ }
  }
  return { score: s, coverage: total ? s / total : 0, matched, strong }
}

/** idf normalised to 0.2..1 over n docs. */
export function idfFor(n: number, df: number): number {
  const max = Math.log(1 + (n + 1) / 0.5)
  return 0.2 + 0.8 * Math.min(1, Math.log(1 + (n + 1) / (df + 0.5)) / max)
}

/** A stable id identifies the model/endpoint whose vectors may be reused after a restart. */
export interface EmbeddingProvider {
  id?: string
  /** Cosine scores are model-specific. A separate floor can gate unsolicited chat context. */
  minSimilarity?: number
  minRecallSimilarity?: number
  /** Limit time spent in a single background request on a serial local encoder. */
  maxBatchChars?: number
  /** Optional local tokenizer, excluding special tokens. */
  countTokens?(text: string): number
  /** Call before each internal retry so the queue can reject obsolete passages. */
  embed(texts: string[], signal?: AbortSignal, inputType?: 'passage' | 'query', beforeRetry?: () => void): Promise<Float32Array[]>
}
