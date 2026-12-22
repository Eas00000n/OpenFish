import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

// Core tables. Other modules create their own tables in their create*().
export function openDb(home: string, file = 'openfish.db'): DatabaseSync {
  const db = new DatabaseSync(join(home, file))
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;`)
  db.exec(`
    CREATE TABLE IF NOT EXISTS archive (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, turn_id TEXT, segment INTEGER, ts INTEGER,
      role TEXT, text TEXT, llm_json TEXT, hidden INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS archive_turn ON archive(turn_id);
    CREATE TABLE IF NOT EXISTS bubbles (
      id TEXT PRIMARY KEY, role TEXT, text TEXT, images TEXT, sticker TEXT, ts INTEGER, turn_id TEXT,
      proactive INTEGER DEFAULT 0, client_id TEXT, consumed INTEGER DEFAULT 1);
    CREATE INDEX IF NOT EXISTS bubbles_ts ON bubbles(ts);
    CREATE TABLE IF NOT EXISTS segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER, start_seq INTEGER,
      persona TEXT, tools_json TEXT, misc TEXT, summary_json TEXT, reason TEXT);
    CREATE TABLE IF NOT EXISTS usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, purpose TEXT, model TEXT,
      prompt INTEGER, completion INTEGER, hit INTEGER, miss INTEGER, ms INTEGER, est INTEGER);
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, mime TEXT, size INTEGER, width INTEGER, height INTEGER, path TEXT, ts INTEGER);
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS devices (token_hash TEXT PRIMARY KEY, name TEXT, created_at INTEGER, last_seen INTEGER);
  `)
  // round 2: her chain of thought and activity remarks on bubbles
  const cols = new Set((db.prepare('PRAGMA table_info(bubbles)').all() as { name: string }[]).map((c) => c.name))
  if (!cols.has('thinking')) db.exec('ALTER TABLE bubbles ADD COLUMN thinking TEXT')
  if (!cols.has('activity_id')) db.exec('ALTER TABLE bubbles ADD COLUMN activity_id TEXT')
  // round 4: food/drink/gift cards handed over in the chat (JSON CareRef)
  if (!cols.has('care')) db.exec('ALTER TABLE bubbles ADD COLUMN care TEXT')
  // chat apps: a user bubble that came from Telegram/QQ/WeChat (JSON ChannelVia)
  if (!cols.has('via')) db.exec('ALTER TABLE bubbles ADD COLUMN via TEXT')
  // 1:1 quote-reply: id of the bubble being replied to
  if (!cols.has('reply_to')) db.exec('ALTER TABLE bubbles ADD COLUMN reply_to TEXT')
  return db
}

export function kvGet(db: DatabaseSync, key: string): string | undefined {
  const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined
  return r?.value
}
export function kvSet(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

const txDepth = new WeakMap<DatabaseSync, number>()

export function tx<T>(db: DatabaseSync, fn: () => T): T {
  const depth = txDepth.get(db) ?? 0
  const nested = depth > 0 || Boolean((db as { isTransaction?: boolean }).isTransaction)
  txDepth.set(db, depth + 1)
  if (nested) {
    const sp = `of_tx_${depth + 1}`
    db.exec(`SAVEPOINT ${sp}`)
    try {
      const r = fn()
      db.exec(`RELEASE SAVEPOINT ${sp}`)
      return r
    } catch (e) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${sp}`)
        db.exec(`RELEASE SAVEPOINT ${sp}`)
      } catch {}
      throw e
    } finally {
      if (depth === 0) txDepth.delete(db)
      else txDepth.set(db, depth)
    }
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch {}
    throw e
  } finally {
    txDepth.delete(db)
  }
}
