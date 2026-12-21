// Token statistics (SPEC4 §9, package G): every model call of every pet, per local day, in one hub-wide file
// <home>/stats.db that survives restarts, upgrades and a pet being sent away. src/core/llm.ts calls recordUsage()
// where it already writes the pet's own `usage` row; the first open fills in older days from those rows.
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { Lang, LlmUsage, TokenCounts, TokenDay, TokenKind, TokenPetStats, TokenStats } from '../types.ts'
import { fmtCompact, tFor } from '../i18n/index.ts'

const pad = (n: number) => String(n).padStart(2, '0')

/** 'YYYY-MM-DD' of this computer's local day. */
export function dayOf(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
/** The day `n` calendar days after `day` (negative: before), by the local calendar (DST-safe). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  return dayOf(new Date(y, m - 1, d + n, 12).getTime())
}

export function kindOf(purpose: string): TokenKind {
  const p = purpose || ''
  if (p === 'chat') return 'chat'
  if (p.startsWith('room')) return 'group'
  if (p.startsWith('memory')) return 'memory'
  if (p.startsWith('compact')) return 'tidy'
  if (p.startsWith('activity')) return 'activity'
  if (p.startsWith('life') || p.startsWith('social')) return 'other'
  return 'other'
}

export const zeroCounts = (): TokenCounts => ({ calls: 0, hit: 0, miss: 0, unknown: 0, output: 0, reasoning: 0 })
const add = (a: TokenCounts, b: TokenCounts) => {
  a.calls += b.calls; a.hit += b.hit; a.miss += b.miss; a.unknown += b.unknown; a.output += b.output; a.reasoning += b.reasoning
}
export const tokensOf = (c: TokenCounts) => c.hit + c.miss + c.unknown + c.output

/** The data folder that holds the shared files: the pet's own folder for 'main', else <home> of <home>/pets/<id>. */
export function statsRoot(home: string, petId?: string): string {
  const h = resolve(home)
  if (!petId || petId === 'main') return h
  return basename(dirname(h)) === 'pets' ? dirname(dirname(h)) : h
}

/** A pet as the page shows her: live pets from the hub's list, sent-away ones from the hub's last summary. */
export interface PetRef { petId: string; name: string; avatar: string; species: string; deleted?: boolean }

export interface StatsStore {
  /** One call. ts: when it came back (Date.now()). Never throws. */
  record(petId: string, purpose: string, u: LlmUsage, ts?: number): void
  /** Remembers names and avatars, so a pet sent away later keeps hers on the page. */
  remember(pets: PetRef[]): void
  query(o: { days: number; pets: PetRef[]; now?: number }): TokenStats
  /** Today's (or another day's) numbers of one pet, and of everyone. */
  day(petId: string, day?: string): { pet: TokenCounts; all: TokenCounts }
  countedFrom(): string
  close(): void
}

const stores = new Map<string, { file: string; store: StatsStore }>()

/** One store per data folder (shared by all pets of a hub). Opening the first time fills in older days. */
export function openStats(root: string, o: { now?: () => number; log?: (m: string, e?: unknown) => void } = {}): StatsStore {
  const key = resolve(root)
  const file = join(key, 'stats.db')
  const had = stores.get(key)
  if (had && existsSync(file)) return had.store
  if (had) try { had.store.close() } catch {}
  const store = createStore(key, file, o.now ?? (() => Date.now()), o.log ?? (() => {}))
  stores.set(key, { file, store })
  return store
}
/** Closes the store of one data folder (the hub's shutdown): no handle on <home>/stats.db stays open, so the folder can
 * be moved or deleted right after (Windows refuses that for an open file). The next openStats() opens it again. */
export function closeStats(root: string) {
  const key = resolve(root)
  const had = stores.get(key)
  stores.delete(key)
  users.delete(key)
  if (had) try { had.store.close() } catch {}
}
/** Tests: forget open stores (as after a restart of the program). */
export function closeAllStats() {
  for (const { store } of stores.values()) try { store.close() } catch {}
  stores.clear()
  users.clear()
}

// The pets using a store: it is closed when the last one closes her database (a pet put to sleep by the hub, a test's
// app), so a folder whose pets are all closed has no open stats.db either.
const users = new Map<string, Set<object>>()
function holdStats(root: string, app: { db?: { close(): void } }) {
  const key = resolve(root)
  let set = users.get(key)
  if (!set) users.set(key, (set = new Set()))
  if (set.has(app) || !app.db) return
  set.add(app)
  const db = app.db
  const close = db.close.bind(db)
  db.close = () => {
    try {
      close()
    } finally {
      const now = users.get(key)
      if (now?.delete(app) && now.size === 0) closeStats(key)
    }
  }
}

function createStore(root: string, file: string, now: () => number, log: (m: string, e?: unknown) => void): StatsStore {
  const fresh = !existsSync(file)
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS days (day TEXT, pet_id TEXT, kind TEXT, cache_known INTEGER,
      calls INTEGER DEFAULT 0, hit INTEGER DEFAULT 0, miss INTEGER DEFAULT 0, unknown INTEGER DEFAULT 0, output INTEGER DEFAULT 0, reasoning INTEGER DEFAULT 0,
      PRIMARY KEY (day, pet_id, kind, cache_known));
    CREATE TABLE IF NOT EXISTS pets (pet_id TEXT PRIMARY KEY, name TEXT, avatar TEXT, species TEXT, seen_at INTEGER);
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);`)
  const kvGet = (k: string) => (db.prepare('SELECT value FROM kv WHERE key = ?').get(k) as { value: string } | undefined)?.value
  const kvSet = (k: string, v: string) => db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v)
  const upsert = db.prepare(`INSERT INTO days(day, pet_id, kind, cache_known, calls, hit, miss, unknown, output, reasoning) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(day, pet_id, kind, cache_known) DO UPDATE SET calls = calls + excluded.calls, hit = hit + excluded.hit, miss = miss + excluded.miss,
      unknown = unknown + excluded.unknown, output = output + excluded.output, reasoning = reasoning + excluded.reasoning`)

  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)
  function put(petId: string, purpose: string, ts: number, u: LlmUsage, calls = 1) {
    const known = u.cacheKnown !== false
    const prompt = n(u.prompt) || n(u.cacheHit) + n(u.cacheMiss)
    const hit = known ? Math.min(n(u.cacheHit), prompt) : 0
    const miss = known ? prompt - hit : 0
    upsert.run(dayOf(ts), petId, kindOf(purpose), known ? 1 : 0, calls, hit, miss, known ? 0 : prompt, n(u.completion), Math.min(n(u.reasoning), n(u.completion)))
  }

  /** Older calls from each pet's own `usage` table (pets, the first pet in the home, and those in the trash). */
  function backfill(before: number) {
    const dbs: { petId: string; path: string }[] = []
    if (existsSync(join(root, 'openfish.db'))) dbs.push({ petId: 'main', path: join(root, 'openfish.db') })
    for (const [dir, trash] of [[join(root, 'pets'), false], [join(root, 'trash'), true]] as const) {
      let names: string[] = []
      try { names = readdirSync(dir) } catch { continue }
      for (const name of names) {
        const path = join(dir, name, 'openfish.db')
        if (!existsSync(path)) continue
        const petId = trash ? name.match(/^(.+?)-\d{4}-\d\d-\d\dT/)?.[1] : name
        if (petId) dbs.push({ petId, path })
      }
    }
    let rows = 0
    for (const { petId, path } of dbs) {
      let src: DatabaseSync | null = null
      try {
        try {
          src = new DatabaseSync(path, { readOnly: true })
          src.prepare('SELECT 1 FROM usage LIMIT 1').get()
        } catch {
          try { src?.close() } catch {}
          src = new DatabaseSync(path) // a WAL file without its -shm can't be opened read-only
        }
        const list = src.prepare('SELECT ts, purpose, model, prompt, completion, hit, miss FROM usage WHERE ts < ? ORDER BY id').all(before) as
          { ts: number; purpose: string; model: string; prompt: number; completion: number; hit: number; miss: number }[]
        // Old rows don't say whether the provider reported the cache: a model that never had a hit counts as "didn't say".
        const hits = new Set(list.filter((r) => r.hit > 0).map((r) => r.model))
        db.exec('BEGIN')
        try {
          for (const r of list) put(petId, r.purpose, r.ts, { prompt: r.prompt, completion: r.completion, cacheHit: r.hit, cacheMiss: r.miss, cacheKnown: hits.has(r.model) })
          db.exec('COMMIT')
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
        rows += list.length
      } catch (e) {
        log(`统计：读旧的用量没成功（${petId}）`, e)
      } finally {
        try { src?.close() } catch {}
      }
    }
    return rows
  }

  if (fresh || !kvGet('countedFrom')) {
    const t = now()
    kvSet('startedAt', String(t))
    kvSet('countedFrom', dayOf(t))
    const rows = backfill(t)
    kvSet('backfilled', String(rows))
  }

  const sum = (where: string, ...args: (string | number)[]): TokenCounts => {
    const r = db.prepare(`SELECT COALESCE(SUM(calls),0) calls, COALESCE(SUM(hit),0) hit, COALESCE(SUM(miss),0) miss, COALESCE(SUM(unknown),0) unknown,
      COALESCE(SUM(output),0) output, COALESCE(SUM(reasoning),0) reasoning FROM days WHERE ${where}`).get(...args) as unknown as TokenCounts
    return { ...r }
  }

  const store: StatsStore = {
    record(petId, purpose, u, ts = now()) {
      try {
        put(petId || 'main', purpose, ts, u)
      } catch (e) {
        log('统计：记用量没成功', e)
      }
    },
    remember(pets) {
      const st = db.prepare(`INSERT INTO pets(pet_id, name, avatar, species, seen_at) VALUES(?,?,?,?,?)
        ON CONFLICT(pet_id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar, species = excluded.species, seen_at = excluded.seen_at`)
      for (const p of pets) if (!p.deleted && p.name) st.run(p.petId, p.name, p.avatar ?? '', p.species ?? '', now())
    },
    countedFrom: () => kvGet('countedFrom') ?? dayOf(now()),
    day(petId, day = dayOf(now())) {
      return { pet: sum('day = ? AND pet_id = ?', day, petId), all: sum('day = ?', day) }
    },
    query({ days, pets, now: at }) {
      const t = at ?? now()
      const today = dayOf(t)
      store.remember(pets)
      const firstRow = db.prepare('SELECT MIN(day) AS d FROM days WHERE calls > 0').get() as { d: string | null }
      const first = firstRow.d ?? ''
      let from = days > 0 ? addDays(today, -(Math.round(days) - 1)) : first && first < today ? first : today
      if (from > today) from = today
      const rows = db.prepare(`SELECT day, pet_id, kind, SUM(calls) calls, SUM(hit) hit, SUM(miss) miss, SUM(unknown) unknown, SUM(output) output, SUM(reasoning) reasoning
        FROM days WHERE day >= ? AND day <= ? GROUP BY day, pet_id, kind`).all(from, today) as unknown as (TokenCounts & { day: string; pet_id: string; kind: TokenKind })[]
      const total = zeroCounts()
      const byDay = new Map<string, TokenCounts>()
      const per = new Map<string, { total: TokenCounts; days: Map<string, TokenCounts>; kinds: Map<TokenKind, number> }>()
      for (const r of rows) {
        const c: TokenCounts = { calls: r.calls, hit: r.hit, miss: r.miss, unknown: r.unknown, output: r.output, reasoning: r.reasoning }
        add(total, c)
        if (!byDay.has(r.day)) byDay.set(r.day, zeroCounts())
        add(byDay.get(r.day)!, c)
        let p = per.get(r.pet_id)
        if (!p) per.set(r.pet_id, (p = { total: zeroCounts(), days: new Map(), kinds: new Map() }))
        add(p.total, c)
        if (!p.days.has(r.day)) p.days.set(r.day, zeroCounts())
        add(p.days.get(r.day)!, c)
        p.kinds.set(r.kind, (p.kinds.get(r.kind) ?? 0) + tokensOf(c))
      }
      const allDays: TokenDay[] = []
      for (let d = from, i = 0; d <= today && i < 20_000; d = addDays(d, 1), i++) allDays.push({ day: d, ...(byDay.get(d) ?? zeroCounts()) })
      const live = new Map(pets.filter((p) => !p.deleted).map((p) => [p.petId, p]))
      const known = new Map(pets.map((p) => [p.petId, p]))
      const snap = new Map((db.prepare('SELECT pet_id, name, avatar, species FROM pets').all() as { pet_id: string; name: string; avatar: string; species: string }[]).map((r) => [r.pet_id, r]))
      const ids = new Set([...live.keys(), ...per.keys()])
      const out: TokenPetStats[] = []
      for (const id of ids) {
        const p = per.get(id)
        const ref = live.get(id) ?? known.get(id)
        const s = snap.get(id)
        const deleted = !live.has(id)
        let avatar = ref?.avatar || s?.avatar || ''
        if (deleted && avatar.startsWith('/files/')) avatar = '' // her own picture went with her folder
        out.push({
          petId: id, name: ref?.name || s?.name || '', species: ref?.species || s?.species || '', avatar, deleted,
          total: p?.total ?? zeroCounts(),
          days: p ? [...p.days].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([day, c]) => ({ day, ...c })) : [],
          kinds: p ? [...p.kinds].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([kind, tokens]) => ({ kind, tokens })) : [],
        })
      }
      const order = new Map(pets.map((p, i) => [p.petId, i]))
      out.sort((a, b) => tokensOf(b.total) - tokensOf(a.total) || Number(a.deleted) - Number(b.deleted) || (order.get(a.petId) ?? 99) - (order.get(b.petId) ?? 99))
      return { from, to: today, today, first, countedFrom: store.countedFrom(), total, days: allDays, pets: out }
    },
    close() {
      db.close()
    },
  }
  return store
}

/** Called by src/core/llm.ts for every call that came back with usage. */
export function recordUsage(app: { home: string; petId?: string; log?: (s: string, m: string, e?: unknown) => void }, purpose: string, u: LlmUsage, ts = Date.now()) {
  try {
    const log = (m: string, e?: unknown) => app.log?.('stats', m, e)
    openStats(statsRoot(app.home, app.petId), { log }).record(app.petId ?? 'main', purpose, u, ts)
  } catch (e) {
    app.log?.('stats', '统计：记用量没成功', e)
  }
}

/** Opened when a pet is created, so the first fill-in of older days happens before her first new call. */
export function attachStats(app: { home: string; petId?: string; db?: { close(): void }; log?: (s: string, m: string, e?: unknown) => void }) {
  try {
    const root = statsRoot(app.home, app.petId)
    openStats(root, { log: (m, e) => app.log?.('stats', m, e) })
    holdStats(root, app)
  } catch (e) {
    app.log?.('stats', '统计：打不开统计文件', e)
  }
}


/** One line for openfish_settings in her language: today's tokens of hers and of all pets (the page has the rest). */
export function usageLine(app: { home: string; petId?: string }, lang: Lang): string {
  try {
    const { pet, all } = openStats(statsRoot(app.home, app.petId)).day(app.petId ?? 'main')
    const known = pet.hit + pet.miss
    const cache = !tokensOf(pet) ? '' : known ? tFor(lang, '，读进去的 {p} 命中了缓存', { p: `${Math.round((pet.hit / known) * 100)}%` }) : tFor(lang, '，服务商没说命中了多少缓存')
    return tFor(lang, '今天用的 token：你 {mine}（输出 {out}）{cache}；所有鱼一共 {all}。每天的在「{page}」页', {
      mine: fmtCompact(tokensOf(pet), lang), out: fmtCompact(pet.output, lang), cache, all: fmtCompact(tokensOf(all), lang), page: tFor(lang, '统计'),
    })
  } catch {
    return ''
  }
}
