import type { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import type { MemoryItem, MemoryKind } from '../types.ts'
import { Fts, type EmbeddingProvider } from './search.ts'
import { chunkMemory } from './chunks.ts'

export const KINDS: MemoryKind[] = ['profile', 'preference', 'event', 'relationship', 'promise', 'self', 'skill']

export interface Row extends MemoryItem { n: number; slot: string; useCount: number }

/** Long-term memory items, their edit history, episodes and bookkeeping. Every table is prefixed mem_. */
import { t } from '../i18n/index.ts'

const TOKENIZER = '2'

export class Store {
  db: DatabaseSync
  items: Fts
  old: Fts
  chunks: Fts
  split = chunkMemory
  episodes: Fts
  archive: Fts
  onChange: (op: 'add' | 'update' | 'remove', m: MemoryItem) => void = () => {}
  onEpisode?: () => void

  constructor(db: DatabaseSync) {
    this.db = db
    db.exec(`
      create table if not exists mem_item(n integer primary key autoincrement, id text unique not null, kind text not null,
        text text not null, slot text not null default '', importance real not null, confidence real not null,
        created_at integer not null, updated_at integer not null, event_at integer, last_used_at integer,
        use_count integer not null default 0, pinned integer not null default 0, source text not null default '[]',
        superseded_by text);
      create index if not exists mem_item_active on mem_item(superseded_by, kind);
      create table if not exists mem_chunk(n integer primary key autoincrement, item_id text not null,
        idx integer not null, group_no integer not null, text text not null, prefix text not null default '', vector blob, unique(item_id, idx));
      create index if not exists mem_chunk_pending on mem_chunk(n) where vector is null;
      create table if not exists mem_history(n integer primary key autoincrement, item_id text not null, ts integer not null,
        op text not null, old_text text, new_text text, source text);
      create index if not exists mem_history_item on mem_history(item_id);
      create table if not exists mem_episode(n integer primary key autoincrement, level integer not null, key text not null,
        start_ts integer not null, end_ts integer not null, text text not null, from_seq integer, to_seq integer);
      create index if not exists mem_episode_lvl on mem_episode(level, start_ts);
      create table if not exists mem_episode_source(episode integer not null, seq integer not null, archive_id text not null,
        primary key(episode, seq));
      create index if not exists mem_episode_by_source on mem_episode_source(archive_id);
      create table if not exists mem_meta(k text primary key, v text);
      create table if not exists mem_segment(segment_id text primary key, snapshot_ids text not null, bound_at integer not null);
      create table if not exists mem_recalled(segment_id text not null, item_id text not null, ts integer not null,
        primary key(segment_id, item_id));
      create table if not exists mem_archive_hidden(seq integer primary key, archive_id text);
      create table if not exists mem_redact_queue(archive_id text primary key);
    `)
    this.items = new Fts(db, 'mem_item_fts')
    this.old = new Fts(db, 'mem_old_fts')
    this.chunks = new Fts(db, 'mem_chunk_fts')
    this.episodes = new Fts(db, 'mem_episode_fts')
    this.archive = new Fts(db, 'mem_archive_fts')
    if (this.meta('tokenizer') !== TOKENIZER) this.reindex()
  }

  /** Only the memory owner sets the chunk format. Temporary stores for archive redaction leave it alone. */
  prepareChunks(provider?: EmbeddingProvider) {
    const count = provider?.countTokens?.bind(provider)
    this.split = text => chunkMemory(text, count)
    const tokenizer = count ? (provider?.id || randomBytes(8).toString('hex')) : 'default'
    const layout = [TOKENIZER, this.chunks.fts5, tokenizer].join('-')
    const format = '3-' + layout
    // A replacement may share no keywords with its predecessor. Keep a separate
    // local-only history index so old text never enters the embedding queue or active IDF.
    const oldFormat = TOKENIZER + '-' + this.old.fts5
    if (this.meta('old_format') !== oldFormat) this.tx(() => {
      this.old.clear()
      for (const r of this.db.prepare('select n, text from mem_item where superseded_by is not null').iterate()) {
        this.old.put(Number(r.n), String(r.text), true)
      }
      this.setMeta('old_format', oldFormat)
    })
    const missingPrefix = !this.db.prepare('pragma table_info(mem_chunk)').all().some(c => c.name === 'prefix')
    const previous = this.meta('chunk_format')
    if (missingPrefix || previous !== format) this.tx(() => {
      if (missingPrefix) this.db.exec("alter table mem_chunk add column prefix text not null default ''")
      if (previous === '1-' + layout || previous === '2-' + layout || previous === format) {
        // Keep vectors for unchanged memories when upgrading the window size and overlap.
        const rows = this.db.prepare('select idx, group_no, text, prefix from mem_chunk where item_id=? order by idx')
        for (const m of this.active()) {
          const before = rows.all(m.id)
          const after = this.split(m.text)
          if (before.length === after.length && after.every((c, i) => before[i].idx === c.index &&
            before[i].group_no === c.group && before[i].text === c.text && before[i].prefix === (c.prefix ?? ''))) continue
          this.removeChunks(m.id)
          this.addChunks(m.id, m.text)
        }
      } else {
        this.chunks.clear()
        this.db.exec('delete from mem_chunk')
        for (const m of this.active()) this.addChunks(m.id, m.text)
      }
      this.setMeta('chunk_format', format)
    })
  }

  private addChunks(id: string, text: string) {
    const insert = this.db.prepare('insert into mem_chunk(item_id, idx, group_no, text, prefix) values(?,?,?,?,?)')
    for (const c of this.split(text)) {
      const prefix = c.prefix ?? ''
      const { lastInsertRowid } = insert.run(id, c.index, c.group, c.text, prefix)
      // Episodes have their own full-text corpus. Only the embedding queue is shared.
      if (!id.startsWith('e')) this.chunks.put(Number(lastInsertRowid), prefix + c.text, true)
    }
  }

  private removeChunks(id: string) {
    for (const row of this.db.prepare('select n from mem_chunk where item_id=?').all(id)) this.chunks.del(Number(row.n))
    this.db.prepare('delete from mem_chunk where item_id=?').run(id)
  }

  indexEpisode(n: number, text: string) {
    this.episodes.put(n, text)
    this.addChunks('e' + n, text)
    this.onEpisode?.()
  }

  deleteEpisode(n: number) {
    this.episodes.del(n)
    this.db.prepare('delete from mem_chunk where item_id=?').run('e' + n)
    this.db.prepare('delete from mem_episode_source where episode=?').run(n)
    this.db.prepare('delete from mem_episode where n=?').run(n)
    this.db.prepare('delete from mem_recalled where item_id=?').run('e' + n)
  }

  forgetEpisodesFor(id: string) {
    for (const r of this.db.prepare('select episode from mem_episode_source where archive_id=?').all(id)) {
      this.deleteEpisode(Number(r.episode))
    }
  }

  /** Tokens changed (Traditional folded to Simplified, English stemmed): index everything again; the archive refills lazily. */
  private reindex() {
    this.tx(() => {
      for (const r of this.db.prepare('select n, text from mem_item').all() as any[]) if (this.items.has(Number(r.n))) this.items.put(Number(r.n), r.text)
      for (const r of this.db.prepare('select n, text from mem_episode').all() as any[]) this.episodes.put(Number(r.n), r.text)
      this.archive.clear()
      this.setMeta('archive_indexed', '0')
      this.setMeta('tokenizer', TOKENIZER)
    })
  }

  meta(k: string): string | undefined { return (this.db.prepare('select v from mem_meta where k=?').get(k) as any)?.v ?? undefined }
  setMeta(k: string, v: string) { this.db.prepare('insert into mem_meta(k,v) values(?,?) on conflict(k) do update set v=excluded.v').run(k, v) }

  tx<T>(fn: () => T): T {
    // savepoints nest, so this works inside someone else's transaction on the shared handle too
    const outer = this.queued === null
    if (outer) this.queued = []
    this.db.exec('savepoint mem_tx')
    try {
      const r = fn()
      this.db.exec('release mem_tx')
      if (outer) { const q = this.queued!; this.queued = null; for (const [op, m] of q) this.onChange(op, m) }
      return r
    } catch (e) {
      this.db.exec('rollback to mem_tx'); this.db.exec('release mem_tx')
      if (outer) this.queued = null
      throw e
    }
  }
  private queued: ['add' | 'update' | 'remove', MemoryItem][] | null = null
  private emit(op: 'add' | 'update' | 'remove', m: MemoryItem) {
    if (this.queued) this.queued.push([op, m]); else this.onChange(op, m)
  }

  private row(r: any): Row | undefined {
    if (!r) return undefined
    const m: Row = {
      n: Number(r.n), id: r.id, kind: r.kind, text: r.text, slot: r.slot, importance: r.importance, confidence: r.confidence,
      createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), pinned: !!r.pinned, source: JSON.parse(r.source || '[]'),
      useCount: Number(r.use_count),
    }
    if (r.event_at != null) m.eventAt = Number(r.event_at)
    if (r.last_used_at != null) m.lastUsedAt = Number(r.last_used_at)
    if (r.superseded_by) m.supersededBy = r.superseded_by
    return m
  }
  get(id: string): Row | undefined { return this.row(this.db.prepare('select * from mem_item where id=?').get(id)) }
  byN(n: number): Row | undefined { return this.row(this.db.prepare('select * from mem_item where n=?').get(n)) }
  active(): Row[] { return (this.db.prepare('select * from mem_item where superseded_by is null order by n').all() as any[]).map(r => this.row(r)!) }
  all(): Row[] { return (this.db.prepare('select * from mem_item order by n').all() as any[]).map(r => this.row(r)!) }
  activeCount(): number { return Number((this.db.prepare('select count(*) c from mem_item where superseded_by is null').get() as any).c) }
  predecessors(id: string): Row[] {
    return (this.db.prepare('select * from mem_item where superseded_by=? order by updated_at').all(id) as any[]).map(r => this.row(r)!)
  }

  insert(m: { kind: MemoryKind; text: string; slot?: string; importance?: number; confidence?: number; eventAt?: number;
    pinned?: boolean; source?: string[]; ts: number; createdAt?: number; updatedAt?: number; emit?: boolean }): Row {
    const createdAt = typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) && m.createdAt > 0 ? Math.round(m.createdAt) : m.ts
    const updatedAt = typeof m.updatedAt === 'number' && Number.isFinite(m.updatedAt) && m.updatedAt >= createdAt ? Math.round(m.updatedAt) : createdAt
    const id = 'm' + createdAt.toString(36) + randomBytes(3).toString('hex')
    this.db.prepare(`insert into mem_item(id, kind, text, slot, importance, confidence, created_at, updated_at, event_at, pinned, source)
      values(?,?,?,?,?,?,?,?,?,?,?)`).run(id, m.kind, m.text, m.slot || '', clampImp(m.importance ?? 5), clamp01(m.confidence ?? 0.8),
      createdAt, updatedAt, m.eventAt ?? null, m.pinned ? 1 : 0, JSON.stringify(uniq(m.source || [])))
    const r = this.get(id)!
    this.items.put(r.n, r.text)
    this.addChunks(id, r.text)
    this.history(id, createdAt, 'add', null, m.text, m.source)
    if (m.emit !== false) this.emit('add', pub(r))
    return r
  }

  patch(id: string, p: Partial<MemoryItem> & { slot?: string }, ts: number, op = 'update', source?: string[]): Row {
    const cur = this.get(id)
    if (!cur) throw new Error(t('没有这条记忆'))
    const next = { ...cur, ...p }
    if (source?.length) next.source = uniq([...cur.source, ...source])
    this.db.prepare(`update mem_item set kind=?, text=?, slot=?, importance=?, confidence=?, updated_at=?, event_at=?, last_used_at=?,
      pinned=?, source=?, superseded_by=? where id=?`).run(next.kind, next.text, next.slot || '', clampImp(next.importance),
      clamp01(next.confidence), ts, next.eventAt ?? null, next.lastUsedAt ?? null, next.pinned ? 1 : 0, JSON.stringify(next.source),
      next.supersededBy ?? null, id)
    if (next.text !== cur.text) this.history(id, ts, op, cur.text, next.text, source)
    else if (op !== 'update' || source?.length) this.history(id, ts, op, null, null, source)
    if (next.text !== cur.text || next.supersededBy !== cur.supersededBy) {
      this.removeChunks(id)
      if (next.supersededBy) {
        this.items.del(cur.n)
        this.old.put(cur.n, next.text, true)
      } else {
        if (cur.supersededBy) this.old.del(cur.n)
        this.items.put(cur.n, next.text)
        this.addChunks(id, next.text)
      }
    }
    const r = this.get(id)!
    this.emit('update', pub(r))
    return r
  }

  /** Restore a previously superseded memory back to active state and re-index it in FTS. */
  restoreSuperseded(id: string, ts = Date.now()): Row | null {
    const cur = this.get(id)
    if (!cur) return null
    if (!cur.supersededBy) return cur
    this.db.prepare('update mem_item set superseded_by=null, updated_at=? where id=?').run(ts, id)
    this.old.del(cur.n)
    this.items.put(cur.n, cur.text)
    this.addChunks(id, cur.text)
    this.history(id, ts, 'restore', cur.supersededBy, cur.text)
    const r = this.get(id)!
    this.emit('update', pub(r))
    return r
  }

  /** Really forget: the row, its edit history and its index entry go. Returns the removed item. */
  delete(id: string): Row | undefined {
    const cur = this.get(id)
    if (!cur) return undefined
    this.items.del(cur.n)
    if (cur.supersededBy) this.old.del(cur.n)
    this.removeChunks(id)
    this.db.prepare('delete from mem_history where item_id=?').run(id)
    this.db.prepare('delete from mem_recalled where item_id=?').run(id)
    this.db.prepare('delete from mem_item where id=?').run(id)
    // older versions it replaced are the same memory
    for (const p of this.predecessors(id)) this.delete(p.id)
    this.emit('remove', pub(cur))
    return cur
  }

  touch(ids: string[], ts: number) {
    const st = this.db.prepare('update mem_item set last_used_at=?, use_count=use_count+1 where id=?')
    for (const id of ids) st.run(ts, id)
  }

  private history(id: string, ts: number, op: string, oldText: string | null, newText: string | null, source?: string[]) {
    this.db.prepare('insert into mem_history(item_id, ts, op, old_text, new_text, source) values(?,?,?,?,?,?)')
      .run(id, ts, op, oldText, newText, JSON.stringify(source || []))
  }
}

export function pub(r: Row): MemoryItem {
  const { n: _n, slot: _s, useCount: _u, ...m } = r
  return m
}
const uniq = (a: string[]) => [...new Set(a)]
const clamp01 = (x: number) => Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0.8))
const clampImp = (x: number) => Math.max(1, Math.min(10, Number.isFinite(x) ? Math.round(x) : 5))
