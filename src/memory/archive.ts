import type { App, ArchiveHit } from '../types.ts'
import type { Store } from './store.ts'
import { makeQuery, scoreDoc, idfFor } from './search.ts'
import { clip, ftsQuery } from './text.ts'
import { t, tk } from '../i18n/index.ts'

// Reading core's raw archive (never writing it, except redactArchive which core calls itself).
export interface ArchiveRow { seq: number; id: string; turnId: string; segment: number; ts: number; role: string; text: string; hidden: number }

// Whatever core glues to the end of a user message (time, mood, recalled memories) is not what the user said.
const NOTE_START = /\n\s*(?:【(?:你想起来的事|你想起來的事|现在|現在|此刻|系统|系統|备注|備註|提醒)|\[(?:Things you remember|Now|System|Note|Reminder)|<note>|\(系统|（系统|（系統)/ // i18n-ok: pattern

export function cleanText(role: string, text: string): string {
  let t = text || ''
  if (role === 'user') {
    t = t.replace(/<(备注|備註|note)>[\s\S]*?<\/\1>/g, '') // i18n-ok: pattern
    const m = t.match(NOTE_START); if (m) t = t.slice(0, m.index)
  }
  return t.trim()
}

export function hasArchive(app: App): boolean {
  return !!app.db.prepare(`select 1 from sqlite_master where type='table' and name='archive'`).get()
}

const COLS = 'seq, id, turn_id, segment, ts, role, text, hidden'
function toRow(r: any): ArchiveRow {
  return { seq: Number(r.seq), id: r.id, turnId: r.turn_id ?? '', segment: Number(r.segment ?? 0), ts: Number(r.ts), role: r.role,
    text: cleanText(r.role, r.text ?? ''), hidden: Number(r.hidden ?? 0) }
}
export function rowsAfter(app: App, afterSeq: number, uptoSeq: number, limit: number): ArchiveRow[] {
  if (!hasArchive(app)) return []
  return (app.db.prepare(`select ${COLS} from archive where seq>? and seq<=? and coalesce(turn_id, '')!='backup' order by seq limit ?`).all(afterSeq, uptoSeq, limit) as any[]).map(toRow)
}
export function maxSeq(app: App): number {
  if (!hasArchive(app)) return 0
  return Number((app.db.prepare('select max(seq) m from archive').get() as any).m ?? 0)
}
export function rowsByIds(app: App, ids: string[]): ArchiveRow[] {
  if (!ids.length || !hasArchive(app)) return []
  return (app.db.prepare(`select ${COLS} from archive where id in (${ids.map(() => '?').join(',')})`).all(...ids) as any[]).map(toRow)
}
export function rowsOfTurn(app: App, turnId: string): ArchiveRow[] {
  if (!hasArchive(app)) return []
  return (app.db.prepare(`select ${COLS} from archive where turn_id=? order by seq`).all(turnId) as any[]).map(toRow)
}
export function recentRows(app: App, role: string, limit: number): ArchiveRow[] {
  if (!hasArchive(app)) return []
  return (app.db.prepare(`select ${COLS} from archive where role=? and hidden=0 and coalesce(turn_id, '')!='backup' order by seq desc limit ?`).all(role, limit) as any[]).map(toRow)
}

/** Adds archive rows that are not indexed yet (user and pet text only; tool output is not something anyone said). */
export function indexArchive(app: App, store: Store, budget = 5000) {
  if (!hasArchive(app)) return
  let from = Number(store.meta('archive_indexed') ?? 0)
  const hidden = store.db.prepare('select 1 from mem_archive_hidden where seq=?')
  while (budget > 0) {
    const rows = app.db.prepare(`select ${COLS} from archive where seq>? order by seq limit 500`).all(from) as any[]
    if (!rows.length) break
    store.tx(() => {
      for (const r of rows.map(toRow)) {
        if ((r.role === 'user' || r.role === 'assistant') && !r.hidden && r.text && !hidden.get(r.seq)) store.archive.put(r.seq, r.text)
        from = r.seq
      }
      store.setMeta('archive_indexed', String(from))
    })
    budget -= rows.length
  }
}

/** Archive rows leave search for good (an explicit forget). Their text is redacted only when core calls redactArchive. */
export function hideArchiveRows(app: App, store: Store, ids: string[]) {
  for (const r of rowsByIds(app, ids)) {
    store.db.prepare('insert or ignore into mem_archive_hidden(seq, archive_id) values(?,?)').run(r.seq, r.id)
    store.archive.del(r.seq)
    store.forgetEpisodesFor(r.id)
  }
}

export function searchArchive(app: App, store: Store, cohesion: (g: string) => number, query: string,
  opts: { limit?: number; before?: number; after?: number } = {}): ArchiveHit[] {
  if (!hasArchive(app)) return []
  indexArchive(app, store)
  const q = makeQuery(query, cohesion)
  const terms = [...q.terms.keys()]
  if (!terms.length) return []
  const limit = Math.max(1, Math.min(50, opts.limit ?? 8))
  let rows: any[]
  const where = `${opts.before ? ' and a.ts<' + Number(opts.before) : ''}${opts.after ? ' and a.ts>' + Number(opts.after) : ''}`
  if (store.archive.fts5) {
    const m = ftsQuery(terms.slice(0, 64))
    if (!m) return []
    rows = app.db.prepare(`select a.seq, a.id, a.turn_id, a.segment, a.ts, a.role, a.text, a.hidden from mem_archive_fts f
      join archive a on a.seq=f.rowid where mem_archive_fts match ?${where} order by bm25(mem_archive_fts, 2, 1, 0.3) limit 300`).all(m) as any[]
  } else {
    const seqs = store.archive.candidates(terms, 300)
    rows = seqs.length ? app.db.prepare(`select ${COLS.split(', ').map(c => 'a.' + c).join(', ')} from archive a where a.seq in (${seqs.join(',')})${where}`).all() as any[] : []
  }
  const n = store.archive.count()
  const dfCache = new Map<string, number>()
  const idf = (t: string) => { if (!dfCache.has(t)) dfCache.set(t, idfFor(n, store.archive.df(t))); return dfCache.get(t)! }
  const newest = rows.reduce((m, r) => Math.max(m, Number(r.ts)), 0)
  const scored = rows.map(toRow).map(r => {
    const s = scoreDoc(q, r.text, idf)
    const age = (newest - r.ts) / 86_400_000
    return { r, s, rank: s.score * (1 + s.coverage) + 0.15 / (1 + age / 30) }
  }).filter(x => x.s.score >= 0.35 && (x.s.coverage >= 0.3 || x.s.score >= 1.2))
  scored.sort((a, b) => b.rank - a.rank)
  const near = app.db.prepare(`select role, text from archive where seq<? and role in ('user','assistant') and hidden=0 order by seq desc limit 1`)
  const next = app.db.prepare(`select role, text from archive where seq>? and role in ('user','assistant') and hidden=0 order by seq limit 1`)
  return scored.slice(0, limit).map(({ r }) => {
    const p = near.get(r.seq) as any, x = next.get(r.seq) as any
    const before = (role: string, text: string) => t(role === 'user' ? tk('前一句（对方说）：{text}') : tk('前一句（她说）：{text}'), { text })
    const after = (role: string, text: string) => t(role === 'user' ? tk('后一句（对方说）：{text}') : tk('后一句（她说）：{text}'), { text })
    const context = [p && before(p.role, clip(cleanText(p.role, p.text), 60)), x && after(x.role, clip(cleanText(x.role, x.text), 60))]
      .filter(Boolean).join(t('｜'))
    return { seq: r.seq, ts: r.ts, role: r.role, text: clip(r.text, 400), context }
  })
}
