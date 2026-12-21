// <home>/rooms.db: rooms, members over time, the raw room log (kept forever), each pet's own context per room,
// relations between pets, usage per room and open rounds (so a restart can finish what was started).
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type { ImageRef, Room, RoomMessage } from '../types.ts'

export const CHATTER_MODES = ['off', 'low', 'normal', 'lively'] as const
export const isChatter = (v: unknown): v is Room['chatter'] => CHATTER_MODES.includes(v as Room['chatter'])

export interface MsgRow extends RoomMessage { seq: number; meta: Record<string, any>; logged: boolean }
export interface MemberRow { petId: string; joinedAt: number; joinedSeq: number; leftAt: number | null; leftSeq: number | null }
export interface RoomRow { id: string; name: string; createdAt: number; muted: boolean; chatter: Room['chatter']; lastReadTs: number; lastUserTs: number }
export interface Relation { a: string; b: string; warmth: number; banter: number; n: number; jokes: { w: string; c: number }[]; updatedAt: number }

export function openRoomsDb(home: string, file = 'rooms.db'): DatabaseSync {
  const db = new DatabaseSync(file === ':memory:' ? file : join(home, file))
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;`)
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, name TEXT, created_at INTEGER, muted INTEGER DEFAULT 0,
      chatter TEXT DEFAULT 'low', last_read_ts INTEGER DEFAULT 0, last_user_ts INTEGER DEFAULT 0, deleted INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS members (room_id TEXT, pet_id TEXT, joined_at INTEGER, joined_seq INTEGER, left_at INTEGER, left_seq INTEGER);
    CREATE INDEX IF NOT EXISTS members_room ON members(room_id);
    CREATE TABLE IF NOT EXISTS msgs (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, room_id TEXT, from_id TEXT, text TEXT,
      images TEXT DEFAULT '[]', sticker TEXT, ts INTEGER, reply_to TEXT, mentions TEXT, thinking TEXT, client_id TEXT,
      meta TEXT DEFAULT '{}', logged INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS msgs_room ON msgs(room_id, seq);
    CREATE TABLE IF NOT EXISTS pctx_seg (id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT, pet_id TEXT, started_at INTEGER,
      start_n INTEGER, persona TEXT, misc TEXT, tools_json TEXT, sections TEXT DEFAULT '[]', reason TEXT);
    CREATE INDEX IF NOT EXISTS pctx_seg_rp ON pctx_seg(room_id, pet_id);
    CREATE TABLE IF NOT EXISTS pctx_log (n INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT, pet_id TEXT, ts INTEGER, role TEXT,
      llm_json TEXT, upto_seq INTEGER);
    CREATE INDEX IF NOT EXISTS pctx_log_rp ON pctx_log(room_id, pet_id, n);
    CREATE TABLE IF NOT EXISTS relations (a TEXT, b TEXT, warmth REAL DEFAULT 0, banter REAL DEFAULT 0.3, n INTEGER DEFAULT 0,
      jokes TEXT DEFAULT '[]', updated_at INTEGER DEFAULT 0, PRIMARY KEY (a, b));
    CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, room_id TEXT, pet_id TEXT, purpose TEXT,
      prompt INTEGER, completion INTEGER, hit INTEGER, miss INTEGER);
    CREATE INDEX IF NOT EXISTS usage_room ON usage(room_id);
    CREATE TABLE IF NOT EXISTS rounds (room_id TEXT PRIMARY KEY, trigger_seq INTEGER, created_at INTEGER, plan TEXT);
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
  `)
  return db
}

const parse = <T>(s: unknown, d: T): T => {
  try {
    return s ? JSON.parse(String(s)) : d
  } catch {
    return d
  }
}

export function createStore(db: DatabaseSync) {
  const toMsg = (r: any): MsgRow => {
    const m: MsgRow = { seq: Number(r.seq), id: r.id, roomId: r.room_id, from: r.from_id, text: r.text ?? '', images: parse<ImageRef[]>(r.images, []), ts: Number(r.ts), meta: parse(r.meta, {}), logged: !!r.logged }
    if (r.sticker) m.sticker = r.sticker
    if (r.reply_to) m.replyTo = r.reply_to
    const mentions = parse<string[]>(r.mentions, [])
    if (mentions.length) m.mentions = mentions
    if (r.thinking) m.thinking = r.thinking
    if (r.client_id) m.clientId = r.client_id
    return m
  }
  const toRoom = (r: any): RoomRow => ({ id: r.id, name: r.name, createdAt: Number(r.created_at), muted: !!r.muted, chatter: isChatter(r.chatter) ? r.chatter : 'low', lastReadTs: Number(r.last_read_ts), lastUserTs: Number(r.last_user_ts) })

  const s = {
    db,
    kvGet: (k: string) => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as { v: string } | undefined)?.v,
    kvSet: (k: string, v: string) => void db.prepare('INSERT INTO kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v),

    // ---- rooms ----
    rooms: (): RoomRow[] => (db.prepare('SELECT * FROM rooms WHERE deleted = 0 ORDER BY created_at').all() as any[]).map(toRoom),
    room: (id: string): RoomRow | null => {
      const r = db.prepare('SELECT * FROM rooms WHERE id = ? AND deleted = 0').get(id)
      return r ? toRoom(r) : null
    },
    roomAny: (id: string): RoomRow | null => {
      const r = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id)
      return r ? toRoom(r) : null
    },
    insertRoom: (r: { id: string; name: string; createdAt: number; chatter: Room['chatter'] }) =>
      void db.prepare('INSERT INTO rooms(id, name, created_at, chatter) VALUES(?,?,?,?)').run(r.id, r.name, r.createdAt, r.chatter),
    patchRoom(id: string, p: { name?: string; muted?: boolean; chatter?: Room['chatter']; lastReadTs?: number; lastUserTs?: number; deleted?: boolean }) {
      const cols: [string, unknown][] = []
      if (p.name !== undefined) cols.push(['name', p.name])
      if (p.muted !== undefined) cols.push(['muted', p.muted ? 1 : 0])
      if (p.chatter !== undefined) cols.push(['chatter', p.chatter])
      if (p.lastReadTs !== undefined) cols.push(['last_read_ts', p.lastReadTs])
      if (p.lastUserTs !== undefined) cols.push(['last_user_ts', p.lastUserTs])
      if (p.deleted !== undefined) cols.push(['deleted', p.deleted ? 1 : 0])
      if (!cols.length) return
      db.prepare(`UPDATE rooms SET ${cols.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...(cols.map(([, v]) => v) as any[]), id)
    },

    // ---- members ----
    /** Current members, in the order they joined. */
    members: (roomId: string): MemberRow[] =>
      (db.prepare('SELECT * FROM members WHERE room_id = ? AND left_at IS NULL ORDER BY joined_at, rowid').all(roomId) as any[])
        .map((r) => ({ petId: r.pet_id, joinedAt: Number(r.joined_at), joinedSeq: Number(r.joined_seq), leftAt: null, leftSeq: null })),
    /** Every stay of a pet in a room (for "was she there when this was said?"). */
    stays: (roomId: string): MemberRow[] =>
      (db.prepare('SELECT * FROM members WHERE room_id = ? ORDER BY joined_at, rowid').all(roomId) as any[])
        .map((r) => ({ petId: r.pet_id, joinedAt: Number(r.joined_at), joinedSeq: Number(r.joined_seq), leftAt: r.left_at == null ? null : Number(r.left_at), leftSeq: r.left_seq == null ? null : Number(r.left_seq) })),
    /** Every room stay of one pet across all rooms (for 1:1 awareness and scoped room history). */
    staysByPet: (petId: string): Array<MemberRow & { roomId: string }> =>
      (db.prepare('SELECT room_id, pet_id, joined_at, joined_seq, left_at, left_seq FROM members WHERE pet_id = ? ORDER BY joined_at, rowid').all(petId) as any[])
        .map((r) => ({ roomId: r.room_id, petId: r.pet_id, joinedAt: Number(r.joined_at), joinedSeq: Number(r.joined_seq), leftAt: r.left_at == null ? null : Number(r.left_at), leftSeq: r.left_seq == null ? null : Number(r.left_seq) })),
    join: (roomId: string, petId: string, ts: number, seq: number) =>
      void db.prepare('INSERT INTO members(room_id, pet_id, joined_at, joined_seq) VALUES(?,?,?,?)').run(roomId, petId, ts, seq),
    /** Leaves after everything said so far (seq = the last message she could have seen). */
    leave: (roomId: string, petId: string, ts: number, seq: number) =>
      void db.prepare('UPDATE members SET left_at = ?, left_seq = ? WHERE room_id = ? AND pet_id = ? AND left_at IS NULL').run(ts, seq, roomId, petId),

    // ---- messages ----
    maxSeq: (roomId?: string): number =>
      Number((roomId ? db.prepare('SELECT MAX(seq) AS n FROM msgs WHERE room_id = ?').get(roomId) : db.prepare('SELECT MAX(seq) AS n FROM msgs').get() as any)?.n ?? 0),
    insertMsg(m: RoomMessage & { meta?: Record<string, unknown>; logged?: boolean }): MsgRow {
      const r = db.prepare(`INSERT INTO msgs(id, room_id, from_id, text, images, sticker, ts, reply_to, mentions, thinking, client_id, meta, logged)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(m.id, m.roomId, m.from, m.text, JSON.stringify(m.images ?? []), m.sticker ?? null, m.ts, m.replyTo ?? null,
        JSON.stringify(m.mentions ?? []), m.thinking ?? null, m.clientId ?? null, JSON.stringify(m.meta ?? {}), m.logged ? 1 : 0)
      return { ...m, seq: Number(r.lastInsertRowid), meta: m.meta ?? {}, logged: !!m.logged }
    },
    msg: (id: string): MsgRow | null => {
      const r = db.prepare('SELECT * FROM msgs WHERE id = ?').get(id)
      return r ? toMsg(r) : null
    },
    msgsAfter: (roomId: string, seq: number, limit = 500): MsgRow[] =>
      (db.prepare('SELECT * FROM msgs WHERE room_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(roomId, seq, limit) as any[]).map(toMsg),
    lastMsgs: (roomId: string, limit: number, beforeSeq = Number.MAX_SAFE_INTEGER): MsgRow[] =>
      (db.prepare('SELECT * FROM msgs WHERE room_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(roomId, beforeSeq, limit) as any[]).map(toMsg).reverse(),
    setLogged: (ids: string[]) => {
      if (ids.length) db.prepare(`UPDATE msgs SET logged = 1 WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids)
    },
    setThinking: (id: string, thinking: string) => void db.prepare('UPDATE msgs SET thinking = ? WHERE id = ?').run(thinking, id),
    search: (roomId: string, q: string, afterSeq: number, limit: number): MsgRow[] =>
      (db.prepare("SELECT * FROM msgs WHERE room_id = ? AND seq > ? AND text LIKE ? ESCAPE '\\' ORDER BY seq DESC LIMIT ?")
        .all(roomId, afterSeq, `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`, limit) as any[]).map(toMsg),
    countSince: (roomId: string, ts: number, notFrom = 'user'): number =>
      Number((db.prepare("SELECT COUNT(*) AS n FROM msgs WHERE room_id = ? AND ts > ? AND from_id != ? AND from_id != 'system'").get(roomId, ts, notFrom) as any).n),

    // ---- relations (a < b) ----
    relation(x: string, y: string): Relation {
      const [a, b] = x < y ? [x, y] : [y, x]
      const r = db.prepare('SELECT * FROM relations WHERE a = ? AND b = ?').get(a, b) as any
      return r ? { a, b, warmth: Number(r.warmth), banter: Number(r.banter), n: Number(r.n), jokes: parse(r.jokes, []), updatedAt: Number(r.updated_at) }
        : { a, b, warmth: 0, banter: 0.3, n: 0, jokes: [], updatedAt: 0 }
    },
    saveRelation: (r: Relation) =>
      void db.prepare(`INSERT INTO relations(a, b, warmth, banter, n, jokes, updated_at) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(a, b) DO UPDATE SET warmth = excluded.warmth, banter = excluded.banter, n = excluded.n, jokes = excluded.jokes, updated_at = excluded.updated_at`)
        .run(r.a, r.b, r.warmth, r.banter, r.n, JSON.stringify(r.jokes), r.updatedAt),

    // ---- usage ----
    logUsage: (u: { ts: number; roomId: string; petId: string; purpose: string; prompt: number; completion: number; hit: number; miss: number }) =>
      void db.prepare('INSERT INTO usage(ts, room_id, pet_id, purpose, prompt, completion, hit, miss) VALUES(?,?,?,?,?,?,?,?)')
        .run(u.ts, u.roomId, u.petId, u.purpose, u.prompt, u.completion, u.hit, u.miss),
    usage(roomId: string, since = 0) {
      const r = db.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(prompt),0) AS prompt, COALESCE(SUM(completion),0) AS completion, COALESCE(SUM(hit),0) AS hit, COALESCE(SUM(miss),0) AS miss FROM usage WHERE room_id = ? AND ts >= ?').get(roomId, since) as any
      return { calls: Number(r.calls), prompt: Number(r.prompt), completion: Number(r.completion), hit: Number(r.hit), miss: Number(r.miss) }
    },

    // ---- open rounds ----
    round: (roomId: string): { triggerSeq: number; createdAt: number; plan: { petId: string; done: boolean }[] } | null => {
      const r = db.prepare('SELECT * FROM rounds WHERE room_id = ?').get(roomId) as any
      return r ? { triggerSeq: Number(r.trigger_seq), createdAt: Number(r.created_at), plan: parse(r.plan, []) } : null
    },
    saveRound: (roomId: string, r: { triggerSeq: number; createdAt: number; plan: { petId: string; done: boolean }[] } | null) => {
      if (!r) db.prepare('DELETE FROM rounds WHERE room_id = ?').run(roomId)
      else db.prepare('INSERT INTO rounds(room_id, trigger_seq, created_at, plan) VALUES(?,?,?,?) ON CONFLICT(room_id) DO UPDATE SET trigger_seq = excluded.trigger_seq, created_at = excluded.created_at, plan = excluded.plan')
        .run(roomId, r.triggerSeq, r.createdAt, JSON.stringify(r.plan))
    },
  }
  return s
}
export type Store = ReturnType<typeof createStore>
