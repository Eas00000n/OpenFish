// Activities: longer computer-use sessions (scrolling Douyin, looking around a website, the real desktop).
import { randomUUID } from 'node:crypto'
import type { Activity, ActivityApi, App, Lang, ScreenDriver } from '../types.ts'
import { LANGS, t, tFor, tk, type Vars } from '../i18n/index.ts'
import { createDesktopDriver, desktopSupported } from '../computer/index.ts'
import { personaBrief } from '../life/index.ts'
import { createSession, type Session } from './session.ts'
import { siteFor, siteName } from './sites.ts'
import { youWord } from '../life/lang/index.ts'

export interface ActivityOpts {
  timeScale?: number // tests: 0.01 makes every wait 100x shorter
  random?: () => number
  now?: () => number
  maxCalls?: number
  maxMs?: number
  desktop?: ScreenDriver | null // tests / no real desktop
}

export type ActivityModule = ActivityApi & {
  brief(): string
  recent(limit?: number): Activity[]
  frame(): { data: Buffer; mime: string } | null
  computerStatus(): Promise<{ browser: { ok: boolean; why?: string }; desktop: { ok: boolean; why?: string; unsupported?: boolean } }>
  shutdown(): Promise<void>
  /** The driver a single `computer` tool step uses. */
  driver(kind: 'browser' | 'desktop'): ScreenDriver | undefined
  /** Free time: maybe go scroll Douyin by herself (only with config.computer.selfStart). Runs on a timer; exposed for tests. */
  idleTick(): Promise<boolean>
  /** Desktop control is approved once per app run. */
  approveDesktop(signal?: AbortSignal): Promise<boolean>
  trustSession(id?: string): void
  session(): Session | null
}

const STOP_WORDS = /[别別]刷了|不要刷了|[别別]滑了|不要滑了|不滑了|[别別]看了|不要看了|不刷了|不看了|停下|停一下|停停|[关關]掉吧|[别別]玩了|去睡[觉覺]吧|stop|enough|quit (?:it|scrolling)|go to (?:bed|sleep)/i
const ACTIVE: Activity['state'][] = ['starting', 'running', 'waiting_user', 'paused']
/** Windows has no real-screen driver yet (src/computer/index.ts). */
export const NO_DESKTOP_WIN = tk('Windows 版暂时还不能让她用你真正的屏幕，以后的版本会加上。刷抖音、逛网页用她自己的浏览器窗口就行。')

export function createActivity(app: App, opts: ActivityOpts = {}): ActivityModule {
  app.db.exec(`CREATE TABLE IF NOT EXISTS activities(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, goal TEXT NOT NULL, url TEXT, state TEXT NOT NULL, note TEXT NOT NULL,
    remarks INTEGER NOT NULL DEFAULT 0, started_at INTEGER NOT NULL, ended_at INTEGER, summary TEXT, seen TEXT, tokens INTEGER DEFAULT 0, calls INTEGER DEFAULT 0)`)
  const upsert = app.db.prepare(`INSERT INTO activities(id, kind, title, goal, url, state, note, remarks, started_at, ended_at, summary, seen, tokens, calls)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, note=excluded.note, remarks=excluded.remarks,
    ended_at=excluded.ended_at, summary=excluded.summary, seen=excluded.seen, tokens=excluded.tokens, calls=excluded.calls`)
  const toActivity = (r: any): Activity => {
    const a: Activity = { id: r.id, kind: r.kind, title: r.title, goal: r.goal, state: r.state, note: r.note, remarks: r.remarks, startedAt: r.started_at }
    if (r.ended_at) a.endedAt = r.ended_at
    if (r.summary) a.summary = r.summary
    return a
  }
  const desktop = opts.desktop === undefined ? createDesktopDriver(app) : opts.desktop
  let session: Session | null = null
  let desktopOk = false
  const timeScale = opts.timeScale ?? 1
  // her texts (notes, approvals, memory) are in her language; errors thrown at the UI use t()
  const lang = (): Lang => { try { return app.life.lang?.() ?? 'zh-CN' } catch { return 'zh-CN' } }
  const tl = (zh: string, v?: Vars) => tFor(lang(), zh, v)

  // A previous run ended without closing its activity (crash, power off): close it now and keep what she saw.
  for (const r of app.db.prepare(`SELECT * FROM activities WHERE state IN ('starting','running','waiting_user','paused')`).all() as any[]) {
    const seen: string[] = JSON.parse(r.seen || '[]')
    const summary = seen.length ? tl('看了这些：{what}', { what: seen.slice(-6).join(tl('；')) }).slice(0, 400) : null
    app.db.prepare('UPDATE activities SET state = ?, note = ?, ended_at = ?, summary = ? WHERE id = ?').run('stopped', tl('上次没看完程序就关了'), Date.now(), summary, r.id)
    if (summary) {
      try {
        const d = new Date(r.started_at)
        app.memory?.add({ kind: 'event', text: tl('{m}月{d}日{title}（中途断了）：{summary}', { m: d.getMonth() + 1, d: d.getDate(), title: r.title, summary }), importance: 3, eventAt: r.started_at, source: [] })
      } catch (e) {
        app.log('activity', '补写记忆失败', e)
      }
    }
  }

  // Free time: only when the owner allowed it, she is awake, not chatting, daytime, at most every 3 hours.
  const SELF_EVERY = 3 * 3600_000
  const SELF_GOAL = tk('闲着没事，自己刷会儿') // the goal of a session she started by herself, stored in her language
  const selfGoals = LANGS.map(l => tFor(l, SELF_GOAL))
  const now = opts.now ?? Date.now
  const rnd = opts.random ?? Math.random
  let lastSelf = Number((app.db.prepare(`SELECT max(started_at) AS t FROM activities WHERE goal IN (${selfGoals.map(() => '?').join(',')})`).get(...selfGoals) as any)?.t ?? 0)
  async function idleTick(): Promise<boolean> {
    const c = app.config.get()
    if (!c.computer?.enabled || !c.computer.selfStart || !c.provider.vision || !app.screens?.browser) return false
    if (session && ACTIVE.includes(session.activity.state)) return false
    const h = new Date(now()).getHours()
    if (h < 10 || h >= 23 || now() - lastSelf < SELF_EVERY) return false
    try {
      const st = app.life.status()
      if (st.asleep || st.activity === 'chat' || st.busyWith) return false
    } catch {
      return false
    }
    // not in the middle of a chat: nothing said by either side for 20 minutes
    const last = Number((app.db.prepare('SELECT max(ts) AS t FROM bubbles').get() as any)?.t ?? 0)
    if (now() - last < 20 * 60_000) return false
    if (rnd() > 0.2) return false
    lastSelf = now()
    try {
      await api.start({ kind: 'douyin', goal: tl(SELF_GOAL) })
      return true
    } catch (e) {
      app.log('activity', '自己去刷没开始成', String((e as Error)?.message ?? e))
      return false
    }
  }
  const idleTimer = setInterval(() => void idleTick(), 10 * 60_000)
  idleTimer.unref?.()

  const driverFor = (kind: 'browser' | 'desktop'): ScreenDriver | undefined => (kind === 'browser' ? app.screens?.browser : app.screens?.desktop ?? desktop ?? undefined)

  async function approveDesktop(signal?: AbortSignal): Promise<boolean> {
    if (desktopOk) return true
    if (!app.agent.requestApproval) return false
    const d = await app.agent.requestApproval({
      tool: 'computer', risk: 'outside', title: t('她想用你的电脑屏幕'),
      detail: t('她会看你的屏幕、动鼠标和键盘，直到这次结束。\n你一动鼠标、按 Esc，或者点「停下」，她马上停手。\n付款、密码、账号设置她不会碰，点赞评论之类还会单独问。'),
    }, signal)
    desktopOk = d === 'allow'
    return desktopOk
  }

  function titleFor(kind: Activity['kind'], site: ReturnType<typeof siteFor>) {
    return kind === 'douyin' ? tl('刷抖音') : kind === 'desktop' ? tl('用电脑') : tl('逛{site}', { site: siteName(site, lang()) })
  }

  const api: ActivityModule = {
    current: () => (session ? { ...session.activity } : null),
    async start({ kind, goal, url }) {
      const conf = app.config.get()
      if (session && ACTIVE.includes(session.activity.state)) {
        if (session.activity.kind === kind && !url) return { ...session.activity }
        await api.stop()
      }
      if (!conf.computer?.enabled) throw new Error(t('电脑操作没打开：去「设置 → 电脑操作」打开就行'))
      if (!conf.provider.vision) throw new Error(kind === 'douyin' ? t('刷抖音得用能看图的模型，现在的「{model}」看不了图。去「设置 → 模型」换一个能看图的，再叫她。', { model: conf.provider.model }) : t('看网页得用能看图的模型，现在的「{model}」看不了图。去「设置 → 模型」换一个能看图的，再叫她。', { model: conf.provider.model }))
      const screen = kind === 'desktop' ? 'desktop' : 'browser'
      if (screen === 'desktop' && !driverFor('desktop') && !desktopSupported())
        throw new Error(process.platform === 'win32' ? t(NO_DESKTOP_WIN) : t('这台电脑上还用不了屏幕操作'))
      if (screen === 'desktop' && !conf.computer.desktop) throw new Error(t('用你电脑屏幕的功能没打开：去「设置 → 电脑操作」打开「允许用整个屏幕」'))
      const driver = driverFor(screen)
      if (!driver) throw new Error(screen === 'browser' ? t('她自己的浏览器窗口只有在桌面版 OpenFish 里才有，网页版里用不了') : t('这台电脑上还用不了屏幕操作'))
      const ok = await driver.available()
      if (!ok.ok) throw new Error(ok.why || t('屏幕操作现在用不了'))
      if (screen === 'desktop') desktopOk = false // every desktop session asks again
      if (screen === 'desktop' && !(await approveDesktop())) throw new Error(t('没同意用电脑屏幕，那就不弄了'))
      const site = siteFor(kind, url)
      const a: Activity = { id: randomUUID(), kind, title: titleFor(kind, site), goal: String(goal ?? '').slice(0, 300), state: 'starting', note: tl('准备中'), remarks: 0, startedAt: Date.now() }
      const user = app.life.profile()?.userName?.trim() || tl('对方')
      let persona = ''
      try {
        persona = personaBrief(app)
      } catch {}
      if (!persona) persona = app.life.persona().slice(0, 600)
      // read on every check, so a lower 「每次最多用多久」 also ends a session that is already running (0 = unlimited)
      const maxMs = () => {
        if (opts.maxMs !== undefined) return opts.maxMs
        const m = app.config.get().computer?.maxMinutes
        if (m === 0) return Number.MAX_SAFE_INTEGER
        return Math.max(1, m || 30) * 60_000
      }
      const maxCalls = () => {
        if (opts.maxCalls !== undefined) return opts.maxCalls
        const ms = maxMs()
        if (ms >= Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER
        return Math.max(40, Math.ceil(ms / 60_000) * 15)
      }
      session = createSession({
        app, driver, activity: a, site, persona, user, timeScale, lang: lang(),
        // she went by herself and 主动找你 is 从不: she scrolls without writing to the owner
        quiet: () => selfGoals.includes(a.goal) && app.config.get().human?.proactive === 'off',
        limits: { get maxMs() { return maxMs() }, get maxCalls() { return maxCalls() } },
        save(x, extra) {
          upsert.run(x.id, x.kind, x.title, x.goal, url ?? site.url ?? null, x.state, x.note, x.remarks, x.startedAt, x.endedAt ?? null, x.summary ?? null,
            JSON.stringify(extra?.seen ?? []), extra?.tokens ?? 0, extra?.calls ?? 0)
          app.bus.emit({ type: 'activity', activity: { ...x } })
        },
      })
      const s = session
      s.run().catch((e) => app.log('activity', '活动异常', e))
      return { ...s.activity }
    },
    async stop(id) {
      if (!session || (id && session.activity.id !== id)) return
      await session.stop()
    },
    async resume(id) {
      if (session && session.activity.id === id) session.resume()
    },
    trustSession(id) {
      if (!session || (id && session.activity.id !== id)) return
      session.trustSession()
    },
    onUserMessage(text) {
      if (!session || !ACTIVE.includes(session.activity.state)) return
      if (STOP_WORDS.test(text) && text.length < 30) {
        void session.stop(tl('{U}叫她别看了', { U: app.life.profile()?.userName || youWord(lang()) }))
        return
      }
      session.tell(text)
    },
    brief: () => session?.brief() ?? '',
    recent(limit = 10) {
      return (app.db.prepare('SELECT * FROM activities ORDER BY started_at DESC LIMIT ?').all(Math.min(100, limit)) as any[]).map(toActivity)
    },
    frame: () => session?.frame() ?? null,
    async computerStatus() {
      const conf = app.config.get().computer
      const b = app.screens?.browser
      const d = driverFor('desktop')
      const check = async (x: ScreenDriver | undefined, missing: string) => {
        if (!x) return { ok: false, why: missing }
        try {
          return await x.available()
        } catch (e) {
          return { ok: false, why: String((e as Error)?.message ?? e) }
        }
      }
      const browser = conf.enabled ? await check(b, t('她自己的浏览器窗口只在桌面版 OpenFish 里有')) : { ok: false, why: t('电脑操作没打开（设置 → 电脑操作）') }
      // Non-macOS (Windows / Linux): no real-screen driver yet (src/computer/index.ts); the settings page greys it out
      if (!d && !desktopSupported())
        return { browser, desktop: { ok: false, unsupported: true, why: process.platform === 'win32' ? t(NO_DESKTOP_WIN) : t('这台电脑上还用不了屏幕操作') } }
      const desk = conf.desktop ? await check(d, t('这台电脑上还用不了屏幕操作')) : { ok: false, why: t('默认关着：要在设置里打开「允许用整个屏幕」') }
      return { browser, desktop: desk }
    },
    async shutdown() {
      clearInterval(idleTimer)
      if (session && ACTIVE.includes(session.activity.state)) {
        await session.stop(tl('程序关掉了'))
        await Promise.race([session.done(), new Promise((r) => setTimeout(r, 4000))])
      }
    },
    driver: driverFor,
    idleTick,
    approveDesktop,
    session: () => session,
  }
  return api
}
