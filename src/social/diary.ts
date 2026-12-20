import type { DatabaseSync } from 'node:sqlite'
import type { App, DiaryEntry, Lang } from '../types.ts'
import { byLang, t } from '../i18n/index.ts'
import { personaBrief } from '../life/index.ts'
import { formatWeather, llmHasKey, petLang } from './moments.ts'

const initialized = new WeakSet<DatabaseSync>()

const LANG_LABEL: Record<Lang, string> = {
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  en: 'English',
  ja: 'Japanese',
}

interface DiaryRow {
  day: string
  title: string
  mood: string | null
  mood_emoji: string | null
  weather: string | null
  body: string
  highlights_json: string
  created_at: number
  updated_at: number
}

interface BubbleRow {
  role: string
  text: string | null
  ts: number
}

function diaryError(msg: string, status = 400): Error {
  return Object.assign(new Error(msg), { status })
}

export function ensureDiaryTable(db: DatabaseSync): void {
  if (initialized.has(db)) return
  db.exec(`
    CREATE TABLE IF NOT EXISTS life_diary (
      day TEXT PRIMARY KEY, title TEXT NOT NULL, mood TEXT, mood_emoji TEXT,
      weather TEXT, body TEXT NOT NULL, highlights_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
  `)
  initialized.add(db)
}

export function localDayKey(ts = Date.now()): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function dayBounds(day: string): { start: number; end: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) {
    const now = new Date()
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
    return { start, end }
  }
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  return {
    start: new Date(y, mo, d).getTime(),
    end: new Date(y, mo, d + 1).getTime(),
  }
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

function parseHighlights(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((x): x is string => typeof x === 'string')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 5)
  } catch {
    return []
  }
}

function hydrateDiary(row: DiaryRow, petId: string): DiaryEntry {
  const highlights = parseHighlights(row.highlights_json)
  return {
    day: row.day,
    petId,
    title: row.title,
    ...(row.mood ? { mood: row.mood } : {}),
    ...(row.mood_emoji ? { moodEmoji: row.mood_emoji } : {}),
    ...(row.weather ? { weather: row.weather } : {}),
    body: row.body,
    highlights,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function parseJsonLoose(raw: string): Record<string, unknown> | null {
  if (!raw) return null
  let s = raw.replace(/```(?:json)?/gi, '').trim()
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  s = s.slice(a, b + 1)
  try {
    const o = JSON.parse(s)
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null
  } catch {
    /* try lenient repair */
  }
  const fixed = s
    .replace(/[“”]/g, '"')
    .replace(/,\s*([}\]])/g, '$1')
  try {
    const o = JSON.parse(fixed)
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function sanitizeHighlights(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.replace(/\s+/g, ' ').trim().slice(0, 24)
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= 4) break
  }
  return out
}

function buildFallbackDiary(
  lang: Lang,
  ctx: {
    day: string
    userName?: string
    mood?: string
    doing?: string
    weather?: string
    todayEvents: string[]
    chatSnippet?: string
  },
): { title: string; body: string; highlights: string[] } {
  const u = ctx.userName?.trim()
  const ev = ctx.todayEvents.slice(-3)
  const mood = ctx.mood?.trim() || ''
  const doing = ctx.doing?.trim() || ''
  const weather = ctx.weather?.trim() || ''
  const snippet = ctx.chatSnippet?.trim() || ''

  const title = byLang(lang, {
    'zh-CN': mood ? `${ctx.day.slice(5)} · ${mood}的一天` : `${ctx.day.slice(5)} 的小秘密`,
    'zh-TW': mood ? `${ctx.day.slice(5)} · ${mood}的一天` : `${ctx.day.slice(5)} 的小秘密`,
    en: mood ? `${ctx.day.slice(5)} · A ${mood} day` : `Little notes · ${ctx.day.slice(5)}`,
    ja: mood ? `${ctx.day.slice(5)}・${mood}な一日` : `${ctx.day.slice(5)} のひみつ日記`,
  })

  const body = byLang(lang, {
    'zh-CN': [
      weather ? `今天外面${weather}。` : '今天也悄悄过去啦。',
      ev.length ? `翻了翻今天的流水账：${ev.join('，')}。` : doing ? `白天大部分时候都在${doing}。` : '慢悠悠地待在屋里，把时间过得很安静。',
      snippet
        ? `最让我记在心里的，是${u ? `和${u}` : '和你'}聊到的那句「${snippet}」。`
        : `${u ? `想到${u}` : '想到你'}的时候，心里还是暖暖的。`,
      mood ? `睡前记下此刻的心情：${mood}。明天也要好好见面呀。` : '把今天折好放进本子里，晚安啦。',
    ].join(''),
    'zh-TW': [
      weather ? `今天外面${weather}。` : '今天也悄悄過去啦。',
      ev.length ? `翻了翻今天的流水帳：${ev.join('，')}。` : doing ? `白天大部分時候都在${doing}。` : '慢悠悠地待在屋裡，把時間過得很安靜。',
      snippet
        ? `最讓我記在心裡的，是${u ? `和${u}` : '和你'}聊到的那句「${snippet}」。`
        : `${u ? `想到${u}` : '想到你'}的時候，心裡還是暖暖的。`,
      mood ? `睡前記下此刻的心情：${mood}。明天也要好好見面呀。` : '把今天摺好放進本子裡，晚安啦。',
    ].join(''),
    en: [
      weather ? `It was ${weather} today. ` : 'Another quiet day slipped by. ',
      ev.length ? `Looking back at today: ${ev.join(', ')}. ` : doing ? `Spent much of the day ${doing}. ` : 'Mostly took it slow in my little room. ',
      snippet
        ? `What stayed with me most was chatting${u ? ` with ${u}` : ''} about "${snippet}". `
        : `Thinking of ${u || 'you'} still made the evening feel warm. `,
      mood ? `Writing this down feeling ${mood} before sleep. See you tomorrow.` : 'Folding today neatly into my notebook. Goodnight.',
    ].join(''),
    ja: [
      weather ? `今日は${weather}だった。` : '今日もそっと過ぎていった。',
      ev.length ? `今日の出来事は、${ev.join('、')}。` : doing ? `だいたい「${doing}」をして過ごした。` : 'お部屋でのんびり静かに過ごしたよ。',
      snippet
        ? `${u ? `${u}と` : 'あなたと'}話した「${snippet}」のことが、まだ頭に残ってる。`
        : `${u ? `${u}の` : 'あなたの'}ことを思い出すと、なんだかほっとする。`,
      mood ? `今の気分は${mood}。また明日ね、おやすみ。` : '今日をそっとノートにしまって、おやすみなさい。',
    ].join(''),
  })

  const highlights: string[] = []
  if (mood) highlights.push(mood.slice(0, 18))
  if (ev.at(-1)) highlights.push(ev.at(-1)!.slice(0, 18))
  if (weather) highlights.push(weather.slice(0, 18))
  if (!highlights.length) {
    highlights.push(
      byLang(lang, {
        'zh-CN': '安静的一天',
        'zh-TW': '安靜的一天',
        en: 'Quiet day',
        ja: '静かな一日',
      }),
    )
  }

  return { title, body, highlights: highlights.slice(0, 3) }
}

export function listDiaries(app: App, limit = 30): DiaryEntry[] {
  ensureDiaryTable(app.db)
  const cap = Math.max(1, Math.min(365, Math.floor(Number(limit) || 30)))
  const rows = app.db
    .prepare('SELECT * FROM life_diary ORDER BY day DESC LIMIT ?')
    .all(cap) as unknown as DiaryRow[]
  const petId = app.petId ?? 'main'
  return rows.map((r) => hydrateDiary(r, petId))
}

export async function generateDiary(app: App, opts?: { day?: string; force?: boolean }): Promise<DiaryEntry> {
  const profile = safe(() => app.life.profile(), null)
  if (!profile) throw diaryError(t('还没有孵化好的角色，暂时没有日记'), 400)

  ensureDiaryTable(app.db)
  const petId = app.petId ?? 'main'
  const day = opts?.day && /^\d{4}-\d{2}-\d{2}$/.test(opts.day) ? opts.day : localDayKey()

  const existing = app.db.prepare('SELECT * FROM life_diary WHERE day = ?').get(day) as unknown as DiaryRow | undefined
  if (existing && !opts?.force) return hydrateDiary(existing, petId)

  const lang = petLang(app)
  const brief = safe(() => personaBrief(app), '')
  const status = safe(() => app.life.status(), null)
  const todayEvents = safe(() => app.life.today().map((e) => e.text).filter(Boolean), [])
  const memories = safe(() => app.memory.list().slice(0, 10).map((m) => m.text).filter(Boolean), [])
  const weather = formatWeather(app.weather ?? app.hub?.weather, lang)

  let bubbles: BubbleRow[] = []
  try {
    const { start, end } = dayBounds(day)
    bubbles = app.db
      .prepare('SELECT role, text, ts FROM bubbles WHERE ts >= ? AND ts < ? ORDER BY ts ASC LIMIT 60')
      .all(start, end) as unknown as BubbleRow[]
  } catch {
    bubbles = []
  }

  const chatLines = bubbles
    .filter((b) => typeof b.text === 'string' && b.text.trim().length > 0)
    .map((b) => `${b.role === 'user' ? (profile.userName || 'User') : profile.name}: ${b.text!.trim().slice(0, 160)}`)
  const lastUserBubble = [...bubbles].reverse().find((b) => b.role === 'user' && b.text?.trim())?.text?.trim().slice(0, 40)

  let title = ''
  let body = ''
  let highlights: string[] = []

  if (llmHasKey(app)) {
    const utilityModel = app.config.get().provider?.utilityModel?.trim() || undefined
    const ctl = new AbortController()
    const timeout = setTimeout(() => ctl.abort(), 35_000)
    timeout.unref?.()

    const system = [
      `You are ${profile.name}. Write tonight's secret diary entry for ${day} in ${LANG_LABEL[lang]}.`,
      'Return STRICT JSON ONLY — no markdown fences, no commentary:',
      '{ "title": "short poetic/warm diary title (4-24 chars)", "body": "intimate first-person secret-notebook diary entry (120-320 chars for CJK, or 80-180 words for English)", "highlights": ["2-3 short highlight chips, <= 16 chars each"] }',
      'Rules:',
      '- Warm, genuine, secret-notebook voice — like writing to yourself before bed.',
      '- Grounded in today\'s real chats, events, mood, weather, and memories; never invent major events.',
      '- No AI-isms, no bullet lists inside body, no markdown.',
    ].join('\n')

    const userParts = [
      `Persona:\n${brief}`,
      `Date: ${day}`,
      status ? `Current mood: ${status.mood}${status.moodEmoji ? ` ${status.moodEmoji}` : ''} | Doing: ${status.text}` : '',
      weather ? `Weather: ${weather}` : '',
      todayEvents.length ? `Today's schedule & events:\n- ${todayEvents.slice(-12).join('\n- ')}` : '',
      chatLines.length ? `Today's conversation snippets:\n${chatLines.slice(-30).join('\n')}` : '',
      memories.length ? `Recent memories:\n- ${memories.join('\n- ')}` : '',
    ].filter(Boolean)

    try {
      const res = await app.llm.chat({
        purpose: 'social.diary',
        model: utilityModel,
        json: true,
        thinking: 'off',
        maxTokens: 700,
        signal: ctl.signal,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userParts.join('\n\n') },
        ],
      })
      const raw = typeof res.message?.content === 'string' ? res.message.content : ''
      const parsed = parseJsonLoose(raw)
      if (parsed) {
        const tStr = typeof parsed.title === 'string' ? parsed.title.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
        const bStr = typeof parsed.body === 'string' ? parsed.body.replace(/\r\n/g, '\n').trim().slice(0, 1200) : ''
        if (tStr && bStr) {
          title = tStr
          body = bStr
          highlights = sanitizeHighlights(parsed.highlights)
        }
      }
    } catch (e) {
      app.log('social', '生成秘密日记失败，改用本地兜底日记', String(e))
    } finally {
      clearTimeout(timeout)
    }
  }

  if (!title || !body) {
    const fb = buildFallbackDiary(lang, {
      day,
      userName: profile.userName,
      mood: status?.mood,
      doing: status?.text,
      weather,
      todayEvents,
      chatSnippet: lastUserBubble,
    })
    title = fb.title
    body = fb.body
    highlights = fb.highlights
  }

  const now = Date.now()
  const createdAt = existing?.created_at ?? now
  app.db
    .prepare(
      `INSERT INTO life_diary(day, title, mood, mood_emoji, weather, body, highlights_json, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)
       ON CONFLICT(day) DO UPDATE SET
         title = excluded.title,
         mood = excluded.mood,
         mood_emoji = excluded.mood_emoji,
         weather = excluded.weather,
         body = excluded.body,
         highlights_json = excluded.highlights_json,
         updated_at = excluded.updated_at`,
    )
    .run(
      day,
      title,
      status?.mood ?? null,
      status?.moodEmoji ?? null,
      weather ?? null,
      body,
      JSON.stringify(highlights),
      createdAt,
      now,
    )

  const saved = app.db.prepare('SELECT * FROM life_diary WHERE day = ?').get(day) as unknown as DiaryRow
  return hydrateDiary(saved, petId)
}

export function deleteDiary(app: App, day: string): void {
  ensureDiaryTable(app.db)
  app.db.prepare('DELETE FROM life_diary WHERE day = ?').run(day)
}
