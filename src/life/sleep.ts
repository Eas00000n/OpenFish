// i18n-prompts: her persona line about sleep is written per language here; notes and tool results go through tFor.
// Her sleep times, per pet (life_kv 'sleep'). Free to the minute; the only bound is a night of 3 to 16 hours.
// Missing = the hatch answer (with its random ± minutes and weekend lie-in). Set by the user (settings page) or by her
// (tool set_bedtime, when the user asks in chat): then exact, no random minutes, no lie-in. A 'tonight' change is one
// night: its bed for that plan, its wake for the next morning.
//
// Times inside a plan are "key minutes": minutes from local midnight of the plan's date, her day running from her wake
// to her next wake. A wake before 05:00 belongs to the date before (05:00 is where dayKey turns), so it is + 1440.
// The plan of day K always ends where the plan of K+1 begins: plan(K).nextWake === plan(K+1).wake.
import type { App, Lang, SleepPatch, SleepSettings, Tool, ToolResult } from '../types.ts'
import { t, tFor } from '../i18n/index.ts'
import { type DayPlan, type PlanOverride, keyAfter, planDay, wakeMinOf } from './day.ts'
import { type Sheet, sheetLang } from './persona.ts'
import { DAY_START_H, MIN, at, clockOf, dayKey, pad, prevKey } from './util.ts'

export interface SleepKv { get<T>(k: string, d: T): T; set(k: string, v: unknown): void }
export interface SleepOpts {
  sheet(): Sheet
  now?(): number
  /** Called after every change: clear cached plans and emit a status. */
  changed?(): void
  /** Her language (default: the sheet's) and what she calls the user. */
  lang?(): Lang
  U?(): string
}
export interface Sleep {
  settings(): SleepSettings
  /** Throws an Error with a message in the UI language (or `lang`) when a time is not HH:MM or a night is not 3 to 16 h. */
  set(p: SleepPatch, lang?: Lang): SleepSettings
  /** What planDay needs for this day key (null: nothing changed, the hatch answer as before). */
  override(key: string): PlanOverride | null
  /** The persona with her current sleep times (an edited one: only the two clock times swapped). */
  patchPersona(text: string, sheet: Sheet): string
  /** One short line for the per-turn note, '' when nothing to say. */
  note(t: number, plan: DayPlan): string
  /** The set_bedtime tool (also registered on app.tools when there is one). */
  tool: Tool
}

export const NIGHT_MIN_H = 3
export const NIGHT_MAX_H = 16
const DAY_START = DAY_START_H * 60
const KEEP = 4 // past entries kept for plans of the last days

/** 'H:MM' / 'HH:MM' / 'HH：MM' / '23.30' / '2330' -> minutes of the day, else null. */
export function parseClock(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const m = v.trim().replace('：', ':').match(/^(\d{1,2})(?:[:.]?(\d{2}))?$/)
  if (!m) return null
  const h = Number(m[1]), mm = Number(m[2] ?? 0)
  if (h > 24 || mm > 59 || (h === 24 && mm > 0)) return null
  return (h % 24) * 60 + mm
}
export const fmtClock = (m: number) => `${pad(Math.floor(((m % 1440) + 1440) % 1440 / 60))}:${pad(((m % 60) + 60) % 60)}`
/** A wake clock time in key minutes of its own day. */
export const wakeKeyMin = (clock: number) => (clock < DAY_START ? clock + 1440 : clock)
/** Length of the night from bed to wake (clock times), in minutes: 1..1440. */
export const nightLen = (bed: number, wake: number) => ((wake - bed) % 1440 + 1440) % 1440 || 1440

interface Era { until: string; bed: string; wake: string; nap: boolean; exact: boolean } // settings that governed nights with key < until
interface Stored extends SleepSettings { at?: number }
type Tonight = NonNullable<SleepSettings['tonight']>

/** The occurrence of clock time c (minutes) nearest to the key minute `near`. */
const nearest = (c: number, near: number) => near + ((((c - near) % 1440) + 2160) % 1440) - 720

export function createSleep(app: App, kv: SleepKv, o: SleepOpts): Sleep {
  const now = o.now ?? Date.now
  const lang = () => o.lang?.() ?? sheetLang(o.sheet())
  const U = () => o.U?.() || (lang() === 'en' ? 'you' : '你') // i18n-ok: "you" inside her own sentence

  const hatchSettings = (): SleepSettings => {
    const s = o.sheet()
    return { bed: fmtClock(s.sleepMin), wake: fmtClock(s.wakeMin), nap: s.napper, exact: false, source: 'hatch' }
  }
  const stored = () => kv.get<Stored | null>('sleep', null)
  const eras = () => kv.get<Era[]>('sleepEras', [])
  const tonights = () => kv.get<Tonight[]>('sleepTonights', [])

  /** The settings that govern the night of plan `key` (bed of key, wake of the next day). */
  function eraFor(key: string): { bed: string; wake: string; nap: boolean; exact: boolean } {
    const e = eras().filter(x => key < x.until).sort((a, b) => (a.until < b.until ? -1 : 1))[0]
    if (e) return e
    const s = stored()
    return s ? { bed: s.bed, wake: s.wake, nap: s.nap, exact: s.exact } : hatchSettings()
  }
  const tonightFor = (key: string) => tonights().find(x => x.day === key)

  /** The night after day `key`, in key minutes of `key`: when it ends, when it starts (undefined: the sheet's random minutes), and whether its end is exact. */
  function night(key: string): { wake: number; wakeExact: boolean; bed?: number } {
    const s = o.sheet()
    const e = eraFor(key), tn = tonightFor(key)
    const eBed = e.exact ? parseClock(e.bed)! : undefined, eWake = e.exact ? parseClock(e.wake)! : undefined
    let wake = 1440 + (eWake != null ? wakeKeyMin(eWake) : wakeMinOf(s, keyAfter(key)))
    let wakeExact = eWake != null
    const tBed = tn?.bed ? parseClock(tn.bed)! : undefined, tWake = tn?.wake ? parseClock(tn.wake)! : undefined
    const bedRef = eBed != null ? wake - nightLen(eBed, wake % 1440) : s.sleepMin
    if (tWake != null) {
      const anchor = tBed != null ? nearest(tBed, bedRef) : bedRef
      wake = anchor + nightLen(((anchor % 1440) + 1440) % 1440, tWake)
      wakeExact = true
    }
    const bedClock = tBed ?? eBed
    return { wake, wakeExact, ...(bedClock != null ? { bed: wake - nightLen(bedClock, ((wake % 1440) + 1440) % 1440) } : {}) }
  }

  function override(key: string): PlanOverride | null {
    const s = o.sheet()
    const e = eraFor(key)
    const out: PlanOverride = {}
    const before = night(prevKey(key)), n = night(key)
    if (before.wakeExact) out.wakeMin = before.wake - 1440
    if (n.wakeExact) out.nextWakeMin = n.wake - 1440
    if (n.bed != null) out.bedMin = n.bed
    if (e.exact) out.exact = true
    if (e.nap !== s.napper) out.nap = e.nap
    return Object.keys(out).length ? out : null
  }

  const planOf = (key: string) => planDay(o.sheet(), key, override(key) ?? undefined)
  /** The plan she is in at t (from her wake to her next wake). */
  function planAt(t: number): DayPlan {
    let p = planOf(dayKey(t))
    if (t < p.wake) p = planOf(prevKey(p.key))
    else if (t >= p.nextWake) p = planOf(keyAfter(p.key)) // a one-off wake before 05:00
    return p
  }
  /** The night "tonight" means at t: the coming one, or the one she is in if it is not yet half over. */
  function tonightKey(t: number): string {
    const p = planAt(t)
    if (t < p.sleep) return p.key
    return t - p.sleep < p.nextWake - t ? p.key : keyAfter(p.key)
  }

  /** Tonight is over once she woke up after it. */
  function activeTonight(t = now()): Tonight | undefined {
    const s = stored()
    const tn = s?.tonight
    if (!tn) return undefined
    const wake = planOf(keyAfter(tn.day)).wake
    return t < wake ? tn : undefined
  }

  function settings(): SleepSettings {
    const s = stored()
    const base: SleepSettings = s ? { bed: s.bed, wake: s.wake, nap: s.nap, exact: s.exact, source: s.source } : hatchSettings()
    const tn = activeTonight()
    return tn ? { ...base, tonight: tn } : base
  }

  const err = (l: Lang | undefined, zh: string, vars?: Record<string, string | number>) => new Error(l ? tFor(l, zh, vars) : t(zh, vars))
  function clockArg(v: unknown, l?: Lang): number | undefined {
    if (v == null || v === '') return undefined
    const m = parseClock(v)
    if (m == null) throw err(l, '时间要写成 23:30 这样（小时:分钟）')
    return m
  }
  function checkNight(bed: number, wake: number, l?: Lang) {
    const len = nightLen(bed, wake)
    if (len < NIGHT_MIN_H * 60) throw err(l, '从 {bed} 睡到 {wake} 起只有 {h}，一晚至少要睡 {min} 小时', { bed: fmtClock(bed), wake: fmtClock(wake), h: hours(len, l), min: NIGHT_MIN_H })
    if (len > NIGHT_MAX_H * 60) throw err(l, '从 {bed} 睡到 {wake} 起要睡 {h}，一晚最多 {max} 小时', { bed: fmtClock(bed), wake: fmtClock(wake), h: hours(len, l), max: NIGHT_MAX_H })
  }
  const hours = (len: number, l?: Lang) => {
    const h = Math.floor(len / 60), m = len % 60
    const zh = m ? '{h} 小时 {m} 分钟' : '{h} 小时'
    return l ? tFor(l, zh, { h, m }) : t(zh, { h, m })
  }

  /** Remembers the settings that governed nights before `since`, so plans already lived keep their times. */
  function keepEra(since: string) {
    const list = eras().filter(e => e.until !== since)
    const cur = eraFor(since)
    // nights before `since` keep what governed them; an earlier era already covering them stays as it is
    if (!eras().some(e => e.until === since)) list.push({ until: since, ...cur })
    else list.push(eras().find(e => e.until === since)!)
    const oldest = prevKey(prevKey(prevKey(dayKey(now()))))
    kv.set('sleepEras', list.filter(e => e.until >= oldest).sort((a, b) => (a.until < b.until ? -1 : 1)).slice(-KEEP))
  }

  function set(p: SleepPatch, l?: Lang): SleepSettings {
    const t0 = now()
    const by = p.by === 'chat' ? 'chat' : 'user'
    const cur = settings()
    const since = tonightKey(t0)
    if (p.reset) {
      keepEra(since)
      kv.set('sleep', null)
      kv.set('sleepTonights', tonights().filter(x => x.day < since))
      o.changed?.()
      return settings()
    }
    if (p.clearTonight) {
      const tn = activeTonight(t0)
      const s = stored()
      if (tn) kv.set('sleepTonights', tonights().filter(x => x.day !== tn.day))
      if (s?.tonight) kv.set('sleep', { ...s, tonight: undefined })
      if (p.bed == null && p.wake == null && p.nap == null) { o.changed?.(); return settings() }
    }
    const bed = clockArg(p.bed, l), wake = clockArg(p.wake, l)
    if ((p.scope ?? 'always') === 'tonight') {
      if (bed == null && wake == null) throw err(l, '要说今晚几点睡，或者明早几点起')
      const day = since
      const regular = eraFor(day)
      const s = o.sheet()
      const bedC = bed ?? (regular.exact ? parseClock(regular.bed)! : s.sleepMin % 1440)
      const wakeC = wake ?? (regular.exact ? parseClock(regular.wake)! : s.wakeMin % 1440)
      checkNight(bedC, wakeC, l)
      const prev = tonightFor(day)
      const tn: Tonight = { day, ...(bed != null ? { bed: fmtClock(bed) } : prev?.bed && wake != null ? { bed: prev.bed } : {}),
        ...(wake != null ? { wake: fmtClock(wake) } : prev?.wake && bed != null ? { wake: prev.wake } : {}), by }
      if (tn.bed && tn.wake) checkNight(parseClock(tn.bed)!, parseClock(tn.wake)!, l)
      kv.set('sleepTonights', [...tonights().filter(x => x.day !== day), tn].sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-KEEP))
      const base = stored() ?? { ...hatchSettings() }
      kv.set('sleep', { ...base, tonight: tn })
      o.changed?.()
      return settings()
    }
    // always (from now on)
    const newBed = bed ?? parseClock(cur.bed)!, newWake = wake ?? parseClock(cur.wake)!
    const timesChanged = bed != null || wake != null
    if (timesChanged) checkNight(newBed, newWake, l)
    const nap = typeof p.nap === 'boolean' ? p.nap : cur.nap
    if (!timesChanged && nap === cur.nap && !p.clearTonight) return settings()
    keepEra(since)
    const exact = cur.exact || timesChanged
    const next: Stored = { bed: fmtClock(newBed), wake: fmtClock(newWake), nap, exact,
      source: timesChanged ? by : cur.source, at: timesChanged ? t0 : stored()?.at }
    // a new "from now on" replaces tonight's one-off promise
    if (timesChanged) kv.set('sleepTonights', tonights().filter(x => x.day < since))
    else if (cur.tonight) next.tonight = cur.tonight
    kv.set('sleep', next)
    o.changed?.()
    return settings()
  }

  // ---------- what she knows about it ----------
  function note(t: number, plan: DayPlan): string {
    const l = lang()
    const tn = tonightFor(plan.key)
    const clock = (ts: number) => clockOf(l, Math.round((ts - at(plan.key, 0)) / MIN))
    if (tn && t < plan.nextWake) {
      const who = tn.by === 'chat' ? tFor(l, '（{U}让的）', { U: U() }) : tFor(l, '（{U}在设置里改的）', { U: U() })
      if (tn.bed && tn.wake) return tFor(l, '今晚你答应了 {bed} 睡、明早 {wake} 起', { bed: clock(plan.sleep), wake: clock(plan.nextWake) }) + who
      if (tn.bed) return tFor(l, '今晚你答应了 {bed} 睡', { bed: clock(plan.sleep) }) + who
      return tFor(l, '明早你 {wake} 起', { wake: clock(plan.nextWake) }) + who
    }
    const lines: string[] = []
    const s = stored()
    if (s?.at && s.exact && t - s.at < 24 * 60 * MIN && s.source !== 'hatch')
      lines.push(tFor(l, '你的作息改了：以后每天 {bed} 睡，{wake} 起', { bed: clockOf(l, parseClock(s.bed)!), wake: clockOf(l, parseClock(s.wake)!) }))
    else if (t >= plan.sleep - 90 * MIN && t < plan.sleep) lines.push(tFor(l, '你一般 {bed} 睡', { bed: clock(plan.sleep) }))
    return lines.join('\n')
  }

  function patchPersona(text: string, sheet: Sheet): string {
    const s = stored()
    if (!s || (!s.exact && s.nap === sheet.napper)) return text
    const l = sheetLang(sheet)
    const bed = parseClock(s.bed)!, wake = parseClock(s.wake)!
    const was = sleepLine(l, sheet.sleepMin, sheet.wakeMin, sheet.napper, false)
    const now = sleepLine(l, bed, wake, s.nap, s.exact)
    if (text.includes(was)) return text.replace(was, now)
    if (!s.exact) return text
    // edited or polished: only the two clock times change
    return swapClocks(text, [[clockOf(l, sheet.sleepMin), clockOf(l, bed)], [clockOf(l, sheet.wakeMin), clockOf(l, wake)]])
  }

  // ---------- the tool ----------
  const tool: Tool = {
    name: 'set_bedtime',
    description: '对方在聊天里让你几点睡、几点起的时候用（比如「今晚 1 点睡」「以后 11 点半睡，7 点起」「现在去睡吧」）。scope：只管今晚就写 tonight（今晚几点睡，明早几点起）；以后每天都这样就写 always，设置里会跟着改。bed 是几点睡，24 小时制 HH:MM（凌晨 1 点写 01:00）；现在就去睡写 now。wake 是几点起，不说就不改。一晚要睡 3 到 16 个小时。改完用你自己的话答应一声。你自己想熬夜、想早睡，或者只是聊到作息，都不用调用。',
    parameters: {
      type: 'object',
      properties: {
        bed: { type: 'string', description: '几点睡，HH:MM，比如 23:30、01:00；现在就去睡写 now' },
        wake: { type: 'string', description: '几点起，HH:MM，比如 07:30；不改就不填' },
        scope: { type: 'string', enum: ['tonight', 'always'], description: 'tonight 只管今晚；always 以后每天' },
      },
      required: ['bed', 'scope'],
    },
    label: (a: { bed?: string; scope?: string }) => (a?.scope === 'always' ? t('改作息：以后 {bed} 睡', { bed: String(a?.bed ?? '') }) : t('改作息：今晚 {bed} 睡', { bed: String(a?.bed ?? '') })),
    approval: () => null, // the user asked for it in chat: no card
    async run(a: { bed?: unknown; wake?: unknown; scope?: unknown }): Promise<ToolResult> {
      const l = lang()
      const scope = a?.scope === 'always' ? 'always' : 'tonight'
      let bed = typeof a?.bed === 'string' ? a.bed.trim() : ''
      if (/^(now|现在|現在|马上|馬上)$/i.test(bed)) { // i18n-ok: words the model may write
        if (scope === 'always') return { text: tFor(l, '「现在去睡」只能管今晚；以后每天几点睡要说个具体时间。'), isError: true }
        const d = new Date(now() + 5 * MIN)
        bed = `${pad(d.getHours())}:${pad(d.getMinutes())}`
      }
      try {
        const r = set({ ...(bed ? { bed } : {}), ...(typeof a?.wake === 'string' && a.wake.trim() ? { wake: a.wake.trim() } : {}), scope, by: 'chat' }, l)
        const c = (v: string) => clockOf(l, parseClock(v)!)
        if (scope === 'always') return { text: tFor(l, '改好了：以后每天 {bed} 睡，{wake} 起（设置里也改了）。', { bed: c(r.bed), wake: c(r.wake) }), summary: t('以后 {bed} 睡，{wake} 起', { bed: r.bed, wake: r.wake }) }
        const p = planOf(r.tonight!.day)
        const clock = (ts: number) => clockOf(l, Math.round((ts - at(p.key, 0)) / MIN))
        return { text: tFor(l, '好了：今晚 {bed} 睡，明早 {wake} 起（只管这一晚，之后还是 {usual} 睡）。', { bed: clock(p.sleep), wake: clock(p.nextWake), usual: c(r.bed) }),
          summary: t('今晚 {bed} 睡', { bed: fmtClock(Math.round((p.sleep - at(p.key, 0)) / MIN)) }) }
      } catch (e) {
        return { text: tFor(l, '没改成：{msg}', { msg: e instanceof Error ? e.message : String(e) }), isError: true }
      }
    },
  }
  try { app.tools?.register(tool) } catch (e) { app.log?.('life', 'set_bedtime 没注册上', String(e)) }

  return { settings, set, override, patchPersona, note, tool }
}

/** The 作息 line of the generated persona, per language. exact: the user set it (no 「大概」). */
export function sleepLine(l: Lang, bed: number, wake: number, nap: boolean, exact: boolean): string {
  const b = clockOf(l, bed), w = clockOf(l, wake)
  const late = isLate(bed)
  if (l === 'en') {
    const tail = late ? ' That\'s your own rhythm; outside those hours you\'re up, and while they last you\'re asleep unless something wakes you.'
      : ' You don\'t stay up late; don\'t claim you were still awake at 2 or 3am unless something actually woke you.'
    return `- Sleep: you ${exact ? '' : 'usually '}go to bed ${exact ? 'at' : 'around'} ${b} and get up ${exact ? 'at' : 'around'} ${w}${nap ? ', and often nap in the afternoon' : ''}.${tail}`
  }
  if (l === 'zh-TW') {
    const tail = late ? '這是你自己的作息，這段時間在睡，別的時候醒著；除非被吵醒。' : '不熬夜，別說自己半夜兩三點還醒著，除非真的被吵醒。'
    return `- 作息：每天${exact ? '' : '大概'} ${b} 睡，${w} 起床${nap ? '，下午常常睡個午覺' : ''}。${tail}`
  }
  const tail = late ? '这是你自己的作息：这段时间在睡，别的时候醒着；除非被吵醒。' : '不熬夜，别说自己半夜两三点还醒着，除非真的被吵醒了。'
  return `- 作息：每天${exact ? '' : '大概'} ${b} 睡，${w} 起${nap ? '，下午常常睡个午觉' : ''}。${tail}`
}
/** Bed after 01:30 or before 19:00: a night owl or a day sleeper, not "goes to bed early". */
const isLate = (bed: number) => { const c = ((bed % 1440) + 1440) % 1440; return c > 90 && c < 19 * 60 }

/** Swaps clock times as whole tokens (1:30 is not inside 11:30), all at once. */
function swapClocks(text: string, pairs: [string, string][]): string {
  const live = pairs.filter(([a, b]) => a && a !== b)
  if (!live.length) return text
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?<![\\d:])(${live.map(([a]) => esc(a)).join('|')})(?![\\d]|[ap]m)`, 'g')
  return text.replace(re, m => live.find(([a]) => a === m)?.[1] ?? m)
}
