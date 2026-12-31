import type { App } from '../types.ts'
import type { Store } from './store.ts'
import { hasArchive, rowsAfter, type ArchiveRow } from './archive.ts'
import { gramSet } from './text.ts'

const visible = `a.hidden=0 and a.role in ('user','assistant') and coalesce(a.turn_id,'')!='backup'
  and not exists(select 1 from mem_archive_hidden where seq=a.seq)
  and not exists(select 1 from mem_redact_queue where archive_id=a.id)`

/** Keep the durable archive ID together with the local sequence accepted by recall_history. */
export function linkMessages(store: Store, n: number, rows: ArchiveRow[]) {
  const insert = store.db.prepare(`insert or ignore into mem_episode_source(episode,seq,archive_id)
    select ?,a.seq,a.id from archive a where a.seq=? and a.id=? and ${visible}`)
  for (const r of rows) if (r.text) insert.run(n, r.seq, r.id)
}

/** Use the exact children of a rollup. A time span could also contain unrelated sessions. */
export function linkChildren(store: Store, n: number, children: number[]) {
  const copy = store.db.prepare(`insert or ignore into mem_episode_source(episode,seq,archive_id)
    select ?,seq,archive_id from mem_episode_source where episode=?`)
  for (const child of children) copy.run(n, child)
}

export function hasSources(store: Store, n: number) {
  return !!store.db.prepare('select 1 from mem_episode_source where episode=? limit 1').get(n)
}

/** Backfill pre-index episodes bottom up. Reuse stored links after a chunk/tokenizer rebuild. */
export function prepareEpisodes(app: App, store: Store) {
  if (!hasArchive(app)) return
  const db = store.db
  const missing = db.prepare(`select * from mem_episode e where not exists
    (select 1 from mem_chunk c where c.item_id='e'||e.n) order by e.level, e.n`).all()
  if (!missing.length) return
  const forgotten = db.prepare(`select 1 from archive a where a.seq between ? and ? and
    (exists(select 1 from mem_archive_hidden where seq=a.seq)
    or exists(select 1 from mem_redact_queue where archive_id=a.id)) limit 1`)
  store.tx(() => {
    for (const e of missing) {
      const n = Number(e.n)
      if (!hasSources(store, n)) {
        if (e.level === 0 && e.from_seq && e.to_seq) {
          // Older summaries have no precise citations. A surviving reply cannot
          // vouch for a summary that may also repeat a forgotten message.
          if (forgotten.get(e.from_seq, e.to_seq)) continue
          linkMessages(store, n, rowsAfter(app, Number(e.from_seq) - 1, Number(e.to_seq), -1))
        } else if (e.level === 1 || e.level === 2) {
          const parts = db.prepare(`select n from mem_episode where level=? and start_ts>=? and end_ts<=?
            and (level=1 or key=?)`).all(Number(e.level) - 1, e.start_ts, e.end_ts, e.key)
          const children = parts.map(p => Number(p.n))
          if (children.every(child => hasSources(store, child))) linkChildren(store, n, children)
        }
      }
      // Never send an orphaned summary whose sources can no longer be verified.
      if (hasSources(store, n)) store.indexEpisode(n, String(e.text))
    }
  })
}

/** Keep raw chat out of the embedding request. Prefer evidence matching the query
 * when a rollup links more messages than will fit comfortably in the prompt. */
export function episodeReference(store: Store, n: number, query = ''): string | undefined {
  if (!hasSources(store, n)) return
  const source = `from mem_episode_source s join archive a on a.seq=s.seq and a.id=s.archive_id
    where s.episode=? and ${visible}`
  const refs = store.db.prepare(`select a.id, a.seq ${source} order by s.seq limit 4`).all(n)
  if (!refs.length) return
  if (refs.length > 3 && query) {
    // Reuse the archive index instead of reading and tokenizing an entire week of chat.
    const seqs = store.archive.candidates([...gramSet(query)], 3,
      'and rowid in (select seq from mem_episode_source where episode=' + Number(n) + ')')
    const get = store.db.prepare(`select a.id, a.seq ${source} and s.seq=?`)
    for (const seq of seqs.reverse()) {
      const r = get.get(n, seq)
      if (r) refs.unshift(r)
    }
  }
  const rows = [...new Map(refs.map(r => [r.seq, r])).values()].slice(0, 3)
  return '[e' + n + '] ' + rows.map(r => '[seq ' + r.seq + ' id=' + r.id + ']').join(' ')
}
