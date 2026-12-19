import { DatabaseSync } from 'node:sqlite'
import { t } from '../i18n/index.ts'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Activity, App, ConfigStore, Hub, HubEvent, Lang, PetProvider, PetSummary, WireEvent } from '../types.ts'
import { createConfig, createPetConfig, cleanPetProvider } from './config.ts'
import { kvSet } from './db.ts'
import { closeStats } from '../stats/index.ts'
import { stopWeather } from '../weather/index.ts'

export const MAX_PETS = 12
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const TIMING = {
  dormantMs: 3 * DAY, // a pet the user has not written to for this long is "dormant": not kept in memory, rare proactive messages only
  unloadMs: 30 * MIN, // a dormant pet nobody used for this long goes to sleep
  sweepMs: 5 * MIN,
  proSpacingMs: 20 * MIN, // proactive messages over all pets: spread out and capped together
  proPerDay: 8,
  proDormantEveryMs: 3 * DAY,
}
const ACTIVE: Activity['state'][] = ['starting', 'running', 'waiting_user', 'paused']
// Files of the first pet inside the home (everything else there is shared).
const MAIN_FILES = ['openfish.db', 'openfish.db-wal', 'openfish.db-shm', 'files', 'pet.json']

export class HubError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** A started pet and how to stop it (agent, timers, activity, database). */
export interface PetHandle { app: App; stop(): Promise<void> }
export type PetFactory = (o: { dir: string; petId: string; config: ConfigStore; hub: CoreHub }) => PetHandle

export interface HubOptions { quiet?: boolean; makePet: PetFactory; now?: () => number; random?: () => number; timing?: Partial<typeof TIMING> }

interface Row { id: string; created_at: number; ord: number; muted: number; last_read: number; removed_at: number | null; last_user_at: number; woke_at: number; cache: string | null }
interface Slot { handle: PetHandle | null; broken?: string; touched: number; off: (() => void)[] }

export interface CorePets {
  list(): PetSummary[]; get(id: string): App | null; ids(): string[]
  create(): Promise<PetSummary>
  remove(id: string): Promise<void>
  patch(id: string, p: { muted?: boolean; order?: number; lang?: Lang; provider?: PetProvider | null; name?: string }): PetSummary
  summary(id: string): PetSummary | null
  read(id: string): PetSummary
  /** Loaded right now (pets the user hasn't talked to for days sleep and cost nothing). */
  awake(id: string): boolean
  loaded(): App[]
}

export type CoreHub = Hub & {
  db: DatabaseSync
  pets: CorePets
  /** The pet `?pet=` means when it is missing: 'main', or the first one if 'main' was removed. */
  defaultPet(): string | null
  /** The pet for a request; throws HubError(404) for an unknown or removed id. Marks it as used. */
  pet(id?: string | null): App
  /** Who uses her browser window now (one activity at a time over all pets). */
  windowOwner(): { petId: string; name: string; activity: Activity } | null
  /** A proactive message may go out now (global spacing, daily cap, dormant pets rarely). */
  mayProactive(petId: string, instruction: string): boolean
  start(): void
  shutdown(): Promise<void>
  /** One round of putting idle dormant pets to sleep and waking those with something due (runs on a timer). */
  sweep(): Promise<void>
}

export function createHub(home: string, opts: HubOptions): CoreHub {
  const now = opts.now ?? Date.now
  const rand = opts.random ?? Math.random
  const T = { ...TIMING, ...opts.timing }
  const DORMANT = T.dormantMs, IDLE_UNLOAD = T.unloadMs, SWEEP_MS = T.sweepMs
  mkdirSync(home, { recursive: true })
  const config = createConfig(home)
  const db = new DatabaseSync(join(home, 'hub.db'))
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS pets (id TEXT PRIMARY KEY, created_at INTEGER, ord INTEGER, muted INTEGER DEFAULT 0, last_read INTEGER DEFAULT 0,
      removed_at INTEGER, last_user_at INTEGER DEFAULT 0, woke_at INTEGER DEFAULT 0, cache TEXT);
    CREATE TABLE IF NOT EXISTS devices (token_hash TEXT PRIMARY KEY, name TEXT, created_at INTEGER, last_seen INTEGER);
    CREATE TABLE IF NOT EXISTS proactive (ts INTEGER, pet_id TEXT);
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);`)
  const listeners = new Set<(e: WireEvent) => void>()
  const slots = new Map<string, Slot>()
  let closed = false
  let sweepTimer: NodeJS.Timeout | null = null
  let petsTimer: NodeJS.Timeout | null = null
  let proInFlight = false
  const starting = new Set<string>()

  const log = (scope: string, msg: string, extra?: unknown) => {
    const a = slots.get('main')?.handle?.app ?? [...slots.values()].find((s) => s.handle)?.handle?.app
    a?.log(scope, msg, extra)
  }

  // ---- registry ----
  const rows = (): Row[] => db.prepare('SELECT * FROM pets WHERE removed_at IS NULL ORDER BY ord, created_at').all() as unknown as Row[]
  const row = (id: string): Row | undefined => db.prepare('SELECT * FROM pets WHERE id = ? AND removed_at IS NULL').get(id) as unknown as Row | undefined
  const dirOf = (id: string) => (id === 'main' ? home : join(home, 'pets', id))
  if (!(db.prepare('SELECT 1 FROM pets LIMIT 1').get())) {
    // Round 2 (or a fresh install): the pet whose data is the home itself.
    db.prepare('INSERT INTO pets(id, created_at, ord) VALUES(?,?,0)').run('main', now())
  }
  // Pets whose folder vanished (moved by hand) are dropped from the list, not recreated empty.
  for (const r of rows()) if (r.id !== 'main' && !existsSync(dirOf(r.id))) db.prepare('UPDATE pets SET removed_at = ? WHERE id = ?').run(now(), r.id)
  returnFromTrash()

  /** A pet brought back by hand: her folder from <home>/trash moved into <home>/pets comes back (with her old id when
   *  the folder still has the trash name <id>-<time>). A folder of the main pet gets its own config.json. */
  function returnFromTrash() {
    const petsDir = join(home, 'pets')
    let names: string[] = []
    try {
      names = readdirSync(petsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    } catch {
      return
    }
    for (let name of names) {
      if (!/^[\w-]{1,80}$/.test(name) || name === 'main' || !existsSync(join(petsDir, name, 'openfish.db'))) continue
      const trashed = name.match(/^(p[0-9a-f]{8})-\d{4}-/)?.[1]
      if (trashed && !existsSync(join(petsDir, trashed)) && !row(trashed)) {
        renameSync(join(petsDir, name), join(petsDir, trashed))
        name = trashed
      }
      const known = db.prepare('SELECT removed_at FROM pets WHERE id = ?').get(name) as { removed_at: number | null } | undefined
      if (known && known.removed_at == null) continue
      if (rows().length >= MAX_PETS) break
      const dir = join(petsDir, name)
      if (!existsSync(join(dir, 'config.json'))) {
        // the main pet's folder: pet.json has her language and model; hatched if her database has a profile
        let own: Record<string, unknown> = {}
        try {
          own = JSON.parse(readFileSync(join(dir, 'pet.json'), 'utf8'))
        } catch {}
        let hatched = false
        try {
          const pdb = new DatabaseSync(join(dir, 'openfish.db'), { readOnly: true })
          try {
            hatched = !!pdb.prepare("SELECT 1 FROM life_kv WHERE k = 'profile'").get()
          } finally {
            pdb.close()
          }
        } catch {}
        const c = config.get()
        writeFileSync(join(dir, 'config.json'), JSON.stringify({ human: c.human, context: c.context, onboarded: hatched, ...(own.lang ? { lang: own.lang } : {}), ...(own.provider ? { provider: own.provider } : {}) }, null, 2), { mode: 0o600 })
      }
      const ord = ((db.prepare('SELECT MAX(ord) AS m FROM pets WHERE removed_at IS NULL').get() as { m: number | null }).m ?? -1) + 1
      if (known) db.prepare('UPDATE pets SET removed_at = NULL, ord = ?, cache = NULL WHERE id = ?').run(ord, name)
      else db.prepare('INSERT INTO pets(id, created_at, ord) VALUES(?,?,?)').run(name, now(), ord)
    }
  }

  const emit = (e: WireEvent) => {
    for (const fn of [...listeners]) {
      try {
        fn(e)
      } catch (err) {
        log('hub', '事件处理出错', err)
      }
    }
  }
  /** pets list changed (unread, last message, status): sent at most every 300 ms. */
  function petsChanged() {
    if (petsTimer || closed) return
    petsTimer = setTimeout(() => {
      petsTimer = null
      if (!closed) emit({ type: 'pets', pets: pets.list() })
    }, 300)
    petsTimer.unref?.()
  }

  const uiLang = (): Lang => {
    const l = config.get().ui.language
    if (l === 'zh-CN' || l === 'zh-TW' || l === 'en' || l === 'ja') return l
    const sys = Intl.DateTimeFormat().resolvedOptions().locale || ''
    return /^ja/i.test(sys) ? 'ja' : /^zh[-_](TW|HK|MO|Hant)/i.test(sys) ? 'zh-TW' : /^zh/i.test(sys) || !sys ? 'zh-CN' : 'en'
  }

  // ---- loading and unloading ----
  function load(id: string): App | null {
    const s = slots.get(id)
    if (s?.handle) {
      s.touched = now()
      return s.handle.app
    }
    if (s?.broken || closed) return null
    const r = row(id)
    if (!r) return null
    const slot: Slot = { handle: null, touched: now(), off: [] }
    slots.set(id, slot)
    try {
      const dir = dirOf(id)
      mkdirSync(dir, { recursive: true })
      // a pet from before round 3 speaks Chinese; a new egg the UI language
      const old = id === 'main' && !existsSync(join(dir, 'pet.json')) && config.get().onboarded
      const conf = createPetConfig(config, dir, id, { lang: old ? 'zh-CN' : uiLang() })
      const handle = opts.makePet({ dir, petId: id, config: conf, hub })
      slot.handle = handle
      wire(id, handle.app, slot)
      if (!r.last_user_at) {
        const u = handle.app.db.prepare("SELECT MAX(ts) AS t FROM bubbles WHERE role = 'user'").get() as { t: number | null }
        if (u?.t) db.prepare('UPDATE pets SET last_user_at = ? WHERE id = ?').run(u.t, id)
      }
      if (id === 'main') syncDevices(handle.app)
      return handle.app
    } catch (e) {
      slot.broken = t('打不开她的数据：{why}', { why: String((e as Error)?.message ?? e).slice(0, 200) })
      log('hub', `鱼 ${id} 打不开`, e)
      petsChanged()
      return null
    }
  }

  function wire(id: string, app: App, slot: Slot) {
    app.hub = hub
    app.petId = id
    slot.off.push(
      app.bus.on((e) => {
        emit({ ...e, petId: id } as WireEvent)
        if (e.type === 'message') {
          if (e.message.role === 'user') db.prepare('UPDATE pets SET last_user_at = ?, last_read = ? WHERE id = ?').run(e.message.ts, now(), id)
          petsChanged()
        } else if (e.type === 'status') petsChanged()
      }),
    )
    // proactive messages pass the hub's gate (spread over all pets, dormant ones rarely)
    const agent = app.agent
    const proactive = agent.proactive.bind(agent)
    agent.proactive = async (instruction: string, o?: { wait?: boolean }) => {
      // what she must say (a reminder, hello after pairing a chat app: wait) is not held back by the spacing
      if (!o?.wait && !hub.mayProactive(id, instruction)) return []
      proInFlight = true
      try {
        const out = await proactive(instruction, o)
        if (out.length) db.prepare('INSERT INTO proactive(ts, pet_id) VALUES(?,?)').run(now(), id)
        return out
      } finally {
        proInFlight = false
      }
    }
    // her browser window is one: a second pet hears who is using it
    const act = app.activity
    if (act) {
      const start = act.start.bind(act)
      act.start = async (a) => {
        const o = hub.windowOwner()
        if ((o && o.petId !== id) || [...starting].some((x) => x !== id)) {
          const who = o?.name ?? t('另一条鱼')
          throw new Error(o ? t('{name}正在用浏览器窗口（{title}），等她用完再说吧', { name: who, title: o.activity.title }) : t('{name}正在用浏览器窗口，等她用完再说吧', { name: who }))
        }
        starting.add(id)
        try {
          return await start(a)
        } finally {
          starting.delete(id)
        }
      }
    }
  }

  async function unload(id: string) {
    const s = slots.get(id)
    if (!s?.handle) return
    const h = s.handle
    try {
      const sum = summaryOf(id)
      if (sum) db.prepare('UPDATE pets SET cache = ? WHERE id = ?').run(JSON.stringify({ ...sum, awake: false }), id)
    } catch {}
    for (const off of s.off) off()
    slots.delete(id)
    try {
      await h.stop()
    } catch (e) {
      log('hub', `让鱼 ${id} 睡下时出错`, e)
    }
  }

  function syncDevices(main: App) {
    try {
      const list = main.db.prepare('SELECT token_hash, name, created_at, last_seen FROM devices').all() as any[]
      const ins = db.prepare('INSERT OR IGNORE INTO devices(token_hash, name, created_at, last_seen) VALUES(?,?,?,?)')
      for (const d of list) ins.run(d.token_hash, d.name, d.created_at, d.last_seen)
    } catch (e) {
      log('hub', '同步配对的手机失败', e)
    }
  }

  const isDormant = (r: Row) => now() - Math.max(r.last_user_at || 0, r.created_at || 0) > DORMANT
  const busyPet = (app: App) => {
    try {
      const cur = app.activity?.current()
      if (cur && ACTIVE.includes(cur.state)) return true
      if (app.agent.pendingApprovals().length) return true
      const ag = app.agent as { busy?: () => boolean }
      return !!ag.busy?.()
    } catch {
      return true
    }
  }

  /** Sleeping pets that have something due wake up; dormant pets nobody used for a while go to sleep. */
  async function sweep() {
    if (closed) return
    const t = now()
    for (const r of rows()) {
      const s = slots.get(r.id)
      if (s?.broken) continue
      if (s?.handle) {
        if (r.id !== 'main' && isDormant(r) && t - s.touched > IDLE_UNLOAD && !busyPet(s.handle.app) && !inRoomUse(r.id)) await unload(r.id)
        continue
      }
      if (reminderDue(r.id, t + SWEEP_MS)) {
        load(r.id)
        continue
      }
      // a rare chance to say something by herself: wake her for an hour now and then, in the daytime
      const h = new Date(t).getHours()
      if (h >= 10 && h < 21 && t - (r.woke_at || 0) > 2 * DAY && rand() < 0.05) {
        db.prepare('UPDATE pets SET woke_at = ? WHERE id = ?').run(t, r.id)
        const app = load(r.id)
        const sl = slots.get(r.id)
        if (app && sl) sl.touched = t + IDLE_UNLOAD // stays up about an hour
      }
    }
  }
  const inRoomUse = (id: string) => {
    try {
      return (hub.rooms?.list() ?? []).some((room) => room.members.includes(id) && (room.lastMessage?.ts ?? 0) > now() - IDLE_UNLOAD)
    } catch {
      return false
    }
  }
  function reminderDue(id: string, before: number): boolean {
    const file = join(dirOf(id), 'openfish.db')
    if (!existsSync(file)) return false
    let d: DatabaseSync | null = null
    try {
      d = new DatabaseSync(file, { readOnly: true })
      const hasTable = d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'reminders'").get()
      return !!hasTable && !!d.prepare("SELECT 1 FROM reminders WHERE state = 'pending' AND due <= ? LIMIT 1").get(before)
    } catch {
      return false
    } finally {
      d?.close()
    }
  }

  // ---- summaries ----
  function summaryOf(id: string): PetSummary | null {
    const r = row(id)
    if (!r) return null
    const s = slots.get(id)
    const base = { id, createdAt: r.created_at, order: r.ord, muted: !!r.muted }
    if (!s?.handle) {
      let cache: Partial<PetSummary> = {}
      try {
        cache = r.cache ? JSON.parse(r.cache) : {}
      } catch {}
      let lang: Lang | undefined, provider: PetProvider | null = null
      try {
        const c = createPetConfig(config, dirOf(id), id).get()
        lang = c.lang
        provider = c.petProvider ?? null
      } catch {}
      return {
        profile: cache.profile ?? null, status: cache.status ?? null, onboarded: !!cache.onboarded, unread: cache.unread ?? 0,
        ...(cache.lastMessage ? { lastMessage: cache.lastMessage } : {}), ...base, lang, provider, awake: false, ...(s?.broken ? { broken: s.broken } : {}),
      }
    }
    const app = s.handle.app
    const safe = <T>(fn: () => T, d: T): T => {
      try {
        return fn()
      } catch {
        return d
      }
    }
    const profile = safe(() => app.life.profile(), null)
    const c = app.config.get()
    const last = safe(() => app.db.prepare('SELECT role, text, sticker, images, ts FROM bubbles ORDER BY ts DESC, rowid DESC LIMIT 1').get() as any, null)
    const unread = safe(() => (app.db.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE role = 'pet' AND ts > ?").get(r.last_read || 0) as { n: number }).n, 0)
    const out: PetSummary = {
      ...base, profile, status: safe(() => app.life.status(), null), onboarded: !!c.onboarded && !!profile, unread,
      lang: c.lang, provider: c.petProvider ?? null, awake: true,
    }
    if (last) out.lastMessage = { text: String(last.text || (last.sticker ? t('[表情]') : last.images && last.images !== '[]' ? t('[图片]') : '')).slice(0, 200), ts: last.ts, role: last.role }
    return out
  }

  // ---- pets api ----
  const pets: CorePets = {
    list: () => rows().map((r) => summaryOf(r.id)).filter((x): x is PetSummary => !!x),
    ids: () => rows().map((r) => r.id),
    get: (id) => load(id),
    summary: summaryOf,
    awake: (id) => !!slots.get(id)?.handle,
    loaded: () => [...slots.values()].map((s) => s.handle?.app).filter((a): a is App => !!a),
    async create() {
      if (rows().length >= MAX_PETS) throw new HubError(400, t('最多同时养 {n} 条，先送走一条再来吧', { n: MAX_PETS }))
      const id = 'p' + randomBytes(4).toString('hex')
      const ord = ((db.prepare('SELECT MAX(ord) AS m FROM pets').get() as { m: number | null }).m ?? 0) + 1
      mkdirSync(dirOf(id), { recursive: true })
      db.prepare('INSERT INTO pets(id, created_at, ord) VALUES(?,?,?)').run(id, now(), ord)
      if (!load(id)) {
        const why = slots.get(id)?.broken ?? t('新的蛋没孵出来')
        slots.delete(id)
        db.prepare('DELETE FROM pets WHERE id = ?').run(id)
        throw new HubError(500, why)
      }
      petsChanged()
      return summaryOf(id)!
    },
    async remove(id) {
      const r = row(id)
      if (!r) throw new HubError(404, t('没有这条鱼'))
      if (rows().length <= 1) throw new HubError(400, t('这是最后一条了，至少要留一条'))
      const name = summaryOf(id)?.profile?.name ?? t('她')
      // out of every group first, then everything of hers stops, then her folder goes to the trash
      try {
        for (const room of hub.rooms?.list() ?? []) if (room.members.includes(id)) hub.rooms!.patch(room.id, { members: room.members.filter((m) => m !== id) })
      } catch (e) {
        log('hub', '把她移出群聊时出错', e)
      }
      const s = slots.get(id)
      if (s?.handle) {
        try {
          const cur = s.handle.app.activity?.current()
          if (cur && ACTIVE.includes(cur.state)) await s.handle.app.activity!.stop(cur.id)
        } catch {}
        await unload(id)
      }
      slots.delete(id)
      const trash = join(home, 'trash', `${id}-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`)
      mkdirSync(trash, { recursive: true })
      if (id === 'main') {
        for (const f of MAIN_FILES) if (existsSync(join(home, f))) renameSync(join(home, f), join(trash, f))
      } else if (existsSync(dirOf(id))) {
        for (const f of readdirSync(dirOf(id))) renameSync(join(dirOf(id), f), join(trash, f))
        try {
          renameSync(dirOf(id), join(trash, '.folder'))
        } catch {}
      }
      db.prepare('UPDATE pets SET removed_at = ? WHERE id = ?').run(now(), id)
      log('hub', `${name}（${id}）送走了，数据在 ${trash}`)
      petsChanged()
    },
    patch(id, p) {
      if (!row(id)) throw new HubError(404, t('没有这条鱼'))
      if (typeof p.muted === 'boolean') db.prepare('UPDATE pets SET muted = ? WHERE id = ?').run(p.muted ? 1 : 0, id)
      if (typeof p.order === 'number' && Number.isFinite(p.order)) {
        // move to position `order` and renumber the others
        const ids = rows().map((r) => r.id).filter((x) => x !== id)
        ids.splice(Math.max(0, Math.min(ids.length, Math.round(p.order))), 0, id)
        ids.forEach((x, i) => db.prepare('UPDATE pets SET ord = ? WHERE id = ?').run(i, x))
      }
      if (p.lang !== undefined || p.provider !== undefined) {
        const app = load(id)
        const patch: Record<string, unknown> = {}
        if (p.lang !== undefined) {
          if (!['zh-CN', 'zh-TW', 'en', 'ja'].includes(p.lang)) throw new HubError(400, t('语言只有简体中文、繁體中文和 English'))
          patch.lang = p.lang
        }
        if (p.provider !== undefined) {
          const pv = p.provider === null ? null : cleanPetProvider(p.provider)
          if (p.provider !== null && !pv) throw new HubError(400, t('她自己的模型设置不对：要选服务商和模型'))
          patch.petProvider = pv
        }
        if (app) {
          const before = app.config.get()
          if (patch.lang !== undefined && app.life.setLang) {
            app.life.setLang(patch.lang as Lang) // also re-renders an unedited persona from the next segment on
            delete patch.lang
          }
          const next = app.config.patch(patch as any)
          const ag = app.agent as { settingsChanged?: () => void; kick?: () => void }
          if (next.provider.model !== before.provider.model || next.provider.id !== before.provider.id) ag.settingsChanged?.()
          if (JSON.stringify(next.provider) !== JSON.stringify(before.provider)) ag.kick?.()
        } else createPetConfig(config, dirOf(id), id).patch(patch as any)
      }
      if (p.name !== undefined) {
        const app = load(id)
        if (!app) throw new HubError(503, t('她现在打不开'))
        if (!app.life.setName) throw new HubError(503, t('这个版本还不能改名字'))
        try {
          app.life.setName(String(p.name))
        } catch (e) {
          throw new HubError(400, (e as Error).message)
        }
        // the persona is frozen per segment: the new name counts from the next one; groups follow the pets event
        ;(app.agent as { personaChanged?: () => void }).personaChanged?.()
        const sum = summaryOf(id)
        if (sum) db.prepare('UPDATE pets SET cache = ? WHERE id = ?').run(JSON.stringify({ ...sum, awake: false }), id)
      }
      petsChanged()
      return summaryOf(id)!
    },
    read(id) {
      if (!row(id)) throw new HubError(404, t('没有这条鱼'))
      db.prepare('UPDATE pets SET last_read = ? WHERE id = ?').run(now(), id)
      const r = row(id)!
      if (!slots.get(id)?.handle && r.cache) {
        try {
          db.prepare('UPDATE pets SET cache = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(r.cache), unread: 0 }), id)
        } catch {}
      }
      petsChanged()
      return summaryOf(id)!
    },
  }

  const hub: CoreHub = {
    home,
    config,
    db,
    pets,
    emit: (e: HubEvent) => emit(e),
    on(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    log,
    defaultPet() {
      const ids = pets.ids()
      return ids.includes('main') ? 'main' : (ids[0] ?? null)
    },
    pet(id) {
      const want = id || hub.defaultPet()
      if (!want || !row(want)) throw new HubError(404, t('没有这条鱼，可能已经送走了'))
      const app = load(want)
      if (!app) throw new HubError(503, slots.get(want)?.broken ?? t('她现在打不开'))
      return app
    },
    windowOwner() {
      for (const [id, s] of slots) {
        const cur = s.handle?.app.activity?.current()
        if (cur && ACTIVE.includes(cur.state)) {
          let name = t('另一条鱼')
          try {
            name = s.handle!.app.life.profile()?.name || name
          } catch {}
          return { petId: id, name, activity: cur }
        }
      }
      return null
    },
    mayProactive(petId, instruction) {
      if (/【提醒到[点點]】|\[Reminder due\]|【リマインダー/.test(instruction)) return true // a promised reminder always goes out
      if (proInFlight || closed) return false
      const t = now()
      const last = (db.prepare('SELECT MAX(ts) AS t FROM proactive').get() as { t: number | null }).t ?? 0
      if (t - last < T.proSpacingMs) return false
      const today = (db.prepare('SELECT COUNT(*) AS n FROM proactive WHERE ts > ?').get(t - DAY) as { n: number }).n
      if (today >= T.proPerDay) return false
      const r = row(petId)
      if (r && isDormant(r)) {
        const mine = (db.prepare('SELECT MAX(ts) AS t FROM proactive WHERE pet_id = ?').get(petId) as { t: number | null }).t ?? 0
        if (t - mine < T.proDormantEveryMs) return false
      }
      return true
    },
    start() {
      // main and every pet the user talked to lately are awake; the others sleep until they are needed
      for (const r of rows()) if (r.id === 'main' || !isDormant(r)) load(r.id)
      if (!pets.loaded().length && rows()[0]) load(rows()[0].id)
      sweepTimer = setInterval(() => void sweep().catch((e) => log('hub', '整理睡着的鱼时出错', e)), SWEEP_MS)
      sweepTimer.unref?.()
    },
    sweep,
    async shutdown() {
      closed = true
      if (sweepTimer) clearInterval(sweepTimer)
      if (petsTimer) clearTimeout(petsTimer)
      const ids = [...slots.keys()]
      await Promise.all(ids.map((id) => unload(id)))
      try {
        db.close()
      } catch {}
      // what all pets of this folder share: nothing of <home> may stay open or keep writing after shutdown
      closeStats(home)
      stopWeather(home)
    },
  }
  kvSet(db, 'hub.version', '3')
  return hub
}
