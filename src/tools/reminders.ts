// Reminders live in our own table; a timer fires them through app.agent.proactive, also after a restart.
import { fmtDuration, t, tFor, tk } from '../i18n/index.ts'
import { randomBytes } from 'node:crypto'
import type { App, Tool } from '../types.ts'
import { errText, fail, fmtTime, petLang, short, str } from './util.ts'

type Repeat = 'none' | 'daily' | 'weekly'
interface Row { id: string; due: number; text: string; repeat: Repeat; state: string; tries: number }

const DAY = 86_400_000

export function createReminderTable(app: App): void {
  app.db.exec(`create table if not exists reminders(
    id text primary key, due integer not null, text text not null, repeat text not null default 'none',
    created integer not null, state text not null default 'pending', tries integer not null default 0, fired integer)`)
}

/** Parses 'in_minutes' or 'at' (ISO, "2026-12-18 08:30" local, or "08:30" = next time the clock shows it). */
export function parseWhen(at: unknown, inMinutes: unknown, now = Date.now()): number | string {
  const mins = Number(inMinutes)
  if (inMinutes != null && inMinutes !== '' && Number.isFinite(mins)) return mins > 0 ? now + Math.round(mins * 60_000) : t('分钟数要大于 0。')
  const s = str(at).trim()
  if (!s) return t('要给 at（几点）或者 in_minutes（多少分钟后）。')
  let m = /^(\d{1,2}):(\d{2})$/.exec(s)
  if (m) {
    const d = new Date(now)
    d.setHours(Number(m[1]), Number(m[2]), 0, 0)
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  const ms = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)).getTime() : Date.parse(s)
  if (!Number.isFinite(ms)) return t('看不懂这个时间：{s}。用 "2026-12-18 08:30" 这种格式。', { s })
  return ms
}

function nextDue(due: number, repeat: Repeat, now: number): number {
  const step = repeat === 'daily' ? DAY : 7 * DAY
  let d = due
  while (d <= now) d += step // keeps the wall-clock time except across DST changes; good enough
  return d
}

// one clock per pet: every pet's reminders go out, not only the first one's
const timers = new Map<App, NodeJS.Timeout>()
const busy = new Set<App>()

export function startReminders(app: App): void {
  if (timers.has(app)) return
  app.db.prepare(`update reminders set state='pending' where state='firing'`).run() // crashed while firing last time
  const timer = setInterval(() => void tick(app), 20_000)
  timer.unref()
  timers.set(app, timer)
  void tick(app)
}

/** Stops this pet's reminder clock (all of them without an app). */
export function stopReminders(app?: App): void {
  for (const [a, timer] of [...timers]) {
    if (app && a !== app) continue
    clearInterval(timer)
    timers.delete(a)
  }
}

export async function tick(app: App, now = Date.now()): Promise<void> {
  if (busy.has(app)) return
  busy.add(app)
  try {
    const due = app.db.prepare(`select * from reminders where state='pending' and due<=? order by due`).all(now) as unknown as Row[]
    for (const r of due) {
      if (r.repeat !== 'none') app.db.prepare(`update reminders set due=?, fired=? where id=?`).run(nextDue(r.due, r.repeat, now), now, r.id)
      else app.db.prepare(`update reminders set state='firing' where id=?`).run(r.id)
      const late = Math.round((now - r.due) / 60_000)
      const lang = petLang(app)
      const when = fmtTime(r.due, lang)
      const lateNote = late > 5 ? tFor(lang, '本来该在 {when} 提醒的，晚了 {late}（可能你刚才在睡觉或者程序没开着），提醒时顺口说一下。', { when, late: fmtDuration(late * 60_000, lang) }) : ''
      const instruction = tFor(lang, '【提醒到点】你之前答应过主人，到 {when} 提醒ta：「{text}」。现在到点了，用你平时说话的样子提醒ta，别像闹钟。{late}这条一定要说，不要 SKIP。', { when, text: r.text, late: lateNote })
      try {
        await app.agent.proactive(instruction, { wait: true })
        if (r.repeat === 'none') app.db.prepare(`update reminders set state='done', fired=? where id=?`).run(now, r.id)
      } catch (e) {
        app.log('tools.reminder', `提醒发送失败：${r.id}`, errText(e))
        if (r.repeat === 'none') {
          const tries = r.tries + 1
          app.db.prepare(`update reminders set state=?, tries=?, due=? where id=?`).run(tries >= 3 ? 'failed' : 'pending', tries, now + 2 * 60_000, r.id)
        }
      }
    }
  } finally {
    busy.delete(app)
  }
}

const REPEAT_ZH: Record<Repeat, string> = { none: '', daily: tk('（每天）'), weekly: tk('（每周）') }
const repeatText = (r: Repeat) => (REPEAT_ZH[r] ? t(REPEAT_ZH[r]) : '')

export function reminderTools(app: App): Tool[] {
  const setReminder: Tool = {
    name: 'set_reminder',
    description: '定一个提醒，到点时你会主动找主人说。at 是本地时间如 "2026-12-18 08:30" 或 "08:30"，也可以用 in_minutes。repeat 可选每天/每周。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要提醒什么' },
        at: { type: 'string', description: '什么时候，本地时间' },
        in_minutes: { type: 'number', description: '多少分钟后（和 at 二选一）' },
        repeat: { type: 'string', enum: ['none', 'daily', 'weekly'], description: '重复，默认 none' },
      },
      required: ['text'],
    },
    label: (a) => t('定提醒：{text}', { text: short(a?.text, 20) }),
    async run(a) {
      const text = str(a.text).trim()
      if (!text) return fail(t('提醒内容是空的。'))
      const due = parseWhen(a.at, a.in_minutes)
      if (typeof due === 'string') return fail(due)
      const now = Date.now()
      if (due < now - 60_000) return fail(t('{when} 已经过去了。', { when: fmtTime(due) }))
      if (due > now + 366 * DAY) return fail(t('太远了，最多定一年以内的。'))
      const repeat: Repeat = a.repeat === 'daily' || a.repeat === 'weekly' ? a.repeat : 'none'
      const id = 'r_' + randomBytes(4).toString('hex')
      app.db.prepare(`insert into reminders(id, due, text, repeat, created) values(?,?,?,?,?)`).run(id, due, text, repeat, now)
      return { text: t('记下了：{when}{repeat} 提醒「{text}」（编号 {id}）', { when: fmtTime(due), repeat: repeatText(repeat), text, id }), summary: fmtTime(due) }
    },
  }

  const listReminders: Tool = {
    name: 'list_reminders',
    description: '看还没到点的提醒。',
    parameters: { type: 'object', properties: {} },
    label: () => t('翻提醒列表'),
    async run() {
      const rows = app.db.prepare(`select * from reminders where state in ('pending','firing') order by due limit 100`).all() as unknown as Row[]
      if (!rows.length) return { text: t('现在没有待办的提醒。'), summary: t('没有提醒') }
      return { text: rows.map((r) => `${r.id}  ${fmtTime(r.due)}${repeatText(r.repeat)}  ${r.text}`).join('\n'), summary: t('{n} 个提醒', { n: rows.length }) }
    },
  }

  const cancelReminder: Tool = {
    name: 'cancel_reminder',
    description: '取消一个提醒，id 从 list_reminders 里看。',
    parameters: { type: 'object', properties: { id: { type: 'string', description: '提醒编号' } }, required: ['id'] },
    label: () => t('取消提醒'),
    async run(a) {
      const r = app.db.prepare(`select * from reminders where id=? and state='pending'`).get(str(a.id).trim()) as unknown as Row | undefined
      if (!r) return fail(t('没有这个提醒，或者已经提醒过了。先用 list_reminders 看看。'))
      app.db.prepare(`update reminders set state='cancelled' where id=?`).run(r.id)
      return { text: t('取消了：{when} 的「{text}」', { when: fmtTime(r.due), text: r.text }), summary: t('取消了') }
    },
  }

  return [setReminder, listReminders, cancelReminder]
}
