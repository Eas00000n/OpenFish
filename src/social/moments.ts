import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { App, Lang, MomentComment, MomentPost, PetSummary, WeatherApi, WeatherCond } from '../types.ts'
import type { CoreHub } from '../core/hub.ts'
import { byLang, t } from '../i18n/index.ts'
import { personaBrief } from '../life/index.ts'

const initialized = new WeakSet<DatabaseSync>()

const LANG_LABEL: Record<Lang, string> = {
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  en: 'English',
  ja: 'Japanese',
}

interface MomentRow {
  id: string
  pet_id: string
  text: string
  mood: string | null
  mood_emoji: string | null
  weather: string | null
  outfit: string | null
  image_url: string | null
  likes_json: string
  created_at: number
}

interface CommentRow {
  id: string
  moment_id: string
  author_id: string
  reply_to_id: string | null
  text: string
  created_at: number
}

function socialError(msg: string, status = 400): Error {
  return Object.assign(new Error(msg), { status })
}

export function ensureMomentsTables(db: DatabaseSync): void {
  if (initialized.has(db)) return
  db.exec(`
    CREATE TABLE IF NOT EXISTS social_moments (
      id TEXT PRIMARY KEY, pet_id TEXT NOT NULL, text TEXT NOT NULL,
      mood TEXT, mood_emoji TEXT, weather TEXT, outfit TEXT, image_url TEXT,
      likes_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS social_comments (
      id TEXT PRIMARY KEY, moment_id TEXT NOT NULL, author_id TEXT NOT NULL,
      reply_to_id TEXT, text TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_social_moments_ts ON social_moments(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_social_comments_mid ON social_comments(moment_id, created_at ASC);
  `)
  initialized.add(db)
}

export function llmHasKey(app: App): boolean {
  if (!app.llm || typeof app.llm.chat !== 'function') return false
  const withKey = app.llm as { hasKey?: () => boolean }
  if (typeof withKey.hasKey === 'function') return withKey.hasKey()
  return true
}

export function petLang(app: App): Lang {
  const fromLife = app.life.lang?.()
  if (fromLife === 'zh-CN' || fromLife === 'zh-TW' || fromLife === 'en' || fromLife === 'ja') return fromLife
  const fromConf = app.config.get().lang
  if (fromConf === 'zh-CN' || fromConf === 'zh-TW' || fromConf === 'en' || fromConf === 'ja') return fromConf
  return 'zh-CN'
}

export function formatWeather(weather: WeatherApi | undefined, lang: Lang): string | undefined {
  try {
    const info = weather?.info()
    if (!info?.now) return undefined
    const condMap = byLang<Record<WeatherCond, string>>(lang, {
      'zh-CN': { clear: '晴', cloudy: '多云', fog: '雾', drizzle: '小雨', rain: '雨', snow: '雪', storm: '雷雨' },
      'zh-TW': { clear: '晴', cloudy: '多雲', fog: '霧', drizzle: '小雨', rain: '雨', snow: '雪', storm: '雷雨' },
      en: { clear: 'Clear', cloudy: 'Cloudy', fog: 'Foggy', drizzle: 'Drizzle', rain: 'Rainy', snow: 'Snowy', storm: 'Stormy' },
      ja: { clear: '晴れ', cloudy: 'くもり', fog: '霧', drizzle: '小雨', rain: '雨', snow: '雪', storm: '雷雨' },
    })
    const cond = condMap[info.now.cond] ?? info.now.cond
    const temp = `${Math.round(info.now.tempC)}°C`
    const place = info.place?.name?.trim()
    return place ? `${place} ${cond} ${temp}` : `${cond} ${temp}`
  } catch {
    return undefined
  }
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

function parseLikes(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.filter((x): x is string => typeof x === 'string' && x.length > 0))]
  } catch {
    return []
  }
}

function petSummaryMap(hub: CoreHub): Map<string, PetSummary> {
  const map = new Map<string, PetSummary>()
  for (const p of safe(() => hub.pets.list(), [])) map.set(p.id, p)
  return map
}

function hydrateComment(row: CommentRow, pets: Map<string, PetSummary>): MomentComment {
  const authorName = row.author_id === 'user' ? t('我') : (pets.get(row.author_id)?.profile?.name || row.author_id)
  return {
    id: row.id,
    momentId: row.moment_id,
    authorId: row.author_id,
    authorName,
    ...(row.reply_to_id ? { replyToId: row.reply_to_id } : {}),
    text: row.text,
    createdAt: Number(row.created_at),
  }
}

function hydrateMoment(row: MomentRow, comments: CommentRow[], pets: Map<string, PetSummary>): MomentPost {
  const summary = pets.get(row.pet_id)
  return {
    id: row.id,
    petId: row.pet_id,
    petName: summary?.profile?.name || row.pet_id,
    ...(summary?.profile?.avatar ? { petAvatar: summary.profile.avatar } : {}),
    text: row.text,
    ...(row.mood ? { mood: row.mood } : {}),
    ...(row.mood_emoji ? { moodEmoji: row.mood_emoji } : {}),
    ...(row.weather ? { weather: row.weather } : {}),
    ...(row.outfit ? { outfit: row.outfit } : {}),
    ...(row.image_url ? { imageUrl: row.image_url } : {}),
    likes: parseLikes(row.likes_json),
    comments: comments.map((c) => hydrateComment(c, pets)),
    createdAt: Number(row.created_at),
  }
}

function getHydratedMoment(hub: CoreHub, id: string): MomentPost | null {
  ensureMomentsTables(hub.db)
  const row = hub.db.prepare('SELECT * FROM social_moments WHERE id = ?').get(id) as unknown as MomentRow | undefined
  if (!row) return null
  const comments = hub.db
    .prepare('SELECT * FROM social_comments WHERE moment_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(id) as unknown as CommentRow[]
  return hydrateMoment(row, comments, petSummaryMap(hub))
}

function cleanPostText(raw: string, maxLen = 220): string {
  let s = raw
    .replace(/^\s*```[\w-]*\s*|\s*```\s*$/g, '')
    .replace(/^\s*[「"“]([\s\S]*)[」"”]\s*$/, '$1')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (s.length > maxLen) s = s.slice(0, maxLen - 1).trimEnd() + '…'
  return s
}

function delayScale(): number {
  const n = Number(process.env.OPENFISH_RETRY_SCALE ?? 1)
  return Number.isFinite(n) && n > 0 ? Math.min(1, Math.max(0.005, n)) : 1
}

function pickTargetPet(hub: CoreHub, petId?: string): { petId: string; app: App } {
  const summaries = safe(() => hub.pets.list(), [])
  const onboarded = summaries.filter((p) => p.onboarded && p.profile)

  let chosenId: string | undefined
  if (petId) {
    const match = summaries.find((p) => p.id === petId)
    if (match?.onboarded && match.profile) chosenId = match.id
    else {
      const maybeApp = safe(() => hub.pets.get(petId), null)
      if (maybeApp && safe(() => maybeApp.life.profile(), null)) chosenId = petId
    }
  } else {
    const awake = onboarded.find((p) => p.awake)
    chosenId = (awake ?? onboarded[0])?.id
  }

  if (!chosenId) throw socialError(t('还没有孵化好的角色，等她出来再发朋友圈吧'), 400)
  const app = safe(() => hub.pets.get(chosenId), null)
  if (!app || !safe(() => app.life.profile(), null)) {
    throw socialError(t('还没有孵化好的角色，等她出来再发朋友圈吧'), 400)
  }
  return { petId: chosenId, app }
}

function buildFallbackMoment(
  lang: Lang,
  ctx: { doing?: string; latestEvent?: string; mood?: string; weather?: string; prompt?: string },
): string {
  const piece = ctx.prompt || ctx.doing || ctx.latestEvent || ''
  const mood = ctx.mood || ''
  const weather = ctx.weather || ''
  return byLang(lang, {
    'zh-CN': piece
      ? `${weather ? `外面${weather}，` : ''}刚刚${piece}${mood ? `，现在${mood}` : ''}，随便记一笔。`
      : `${weather ? `今天${weather}，` : ''}${mood ? `今天${mood}` : '慢悠悠地待着'}，发个呆也挺舒服的。`,
    'zh-TW': piece
      ? `${weather ? `外面${weather}，` : ''}剛剛${piece}${mood ? `，現在${mood}` : ''}，隨便記一筆。`
      : `${weather ? `今天${weather}，` : ''}${mood ? `今天${mood}` : '慢悠悠地待著'}，發個呆也挺舒服的。`,
    en: piece
      ? `${weather ? `${weather} outside. ` : ''}Just spent a quiet moment (${piece})${mood ? `, feeling ${mood}` : ''}.`
      : `${weather ? `${weather} today. ` : ''}${mood ? `Feeling ${mood}` : 'Taking it slow today'} — nice little breather.`,
    ja: piece
      ? `${weather ? `外は${weather}。` : ''}さっき「${piece}」してた${mood ? `、気分は${mood}` : ''}。ちょっとした記録。`
      : `${weather ? `今日は${weather}。` : ''}${mood ? `気分は${mood}` : 'のんびりしてる'}、たまにはこういうのもいいな。`,
  })
}

function buildFallbackReply(lang: Lang, userName?: string): string {
  const u = userName?.trim()
  return byLang(lang, {
    'zh-CN': u ? `嘿嘿，${u}刷到我啦～` : '嘿嘿，被你刷到啦～',
    'zh-TW': u ? `嘿嘿，${u}滑到我啦～` : '嘿嘿，被你滑到啦～',
    en: u ? `Hehe, caught you scrolling, ${u}!` : 'Hehe, glad you saw this!',
    ja: u ? `へへ、${u}に見つかっちゃった～` : 'へへ、見てくれたんだ～',
  })
}

async function generateMomentText(
  app: App,
  lang: Lang,
  ctx: {
    brief: string
    name: string
    userName?: string
    doing?: string
    mood?: string
    moodEmoji?: string
    weather?: string
    outfit?: string
    today: string[]
    memories: string[]
    prompt?: string
  },
): Promise<string> {
  if (!llmHasKey(app)) {
    return buildFallbackMoment(lang, {
      doing: ctx.doing,
      latestEvent: ctx.today.at(-1),
      mood: ctx.mood,
      weather: ctx.weather,
      prompt: ctx.prompt,
    })
  }

  const utilityModel = app.config.get().provider?.utilityModel?.trim() || undefined
  const ctl = new AbortController()
  const timeout = setTimeout(() => ctl.abort(), 30_000)
  timeout.unref?.()

  const system = [
    `You are ${ctx.name}. Write ONE short, authentic social-feed post (like WeChat Moments) in ${LANG_LABEL[lang]}.`,
    'Voice & rules:',
    '- Stay strictly in character, first-person, casual, warm, vivid, grounded in your real mood/activity/day.',
    '- Length: 15-110 characters for Chinese/Japanese, or 1-2 short natural sentences for English.',
    '- NO hashtag spam (no #tags), NO AI-isms, NO formal announcements, NO quotation marks wrapping the whole post.',
    '- Output ONLY the post text itself, nothing else.',
  ].join('\n')

  const userLines = [
    `Persona:\n${ctx.brief}`,
    ctx.mood ? `Current mood: ${ctx.mood}${ctx.moodEmoji ? ` ${ctx.moodEmoji}` : ''}` : '',
    ctx.doing ? `Doing right now: ${ctx.doing}` : '',
    ctx.weather ? `Weather: ${ctx.weather}` : '',
    ctx.outfit ? `Wearing: ${ctx.outfit}` : '',
    ctx.today.length ? `Today's moments:\n- ${ctx.today.join('\n- ')}` : '',
    ctx.memories.length ? `Recent memories:\n- ${ctx.memories.join('\n- ')}` : '',
    ctx.prompt ? `Topic hint from ${ctx.userName || 'user'}: ${ctx.prompt}` : '',
  ].filter(Boolean)

  try {
    const res = await app.llm.chat({
      purpose: 'social.moment',
      model: utilityModel,
      thinking: 'off',
      maxTokens: 260,
      signal: ctl.signal,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userLines.join('\n\n') },
      ],
    })
    const raw = typeof res.message?.content === 'string' ? res.message.content : ''
    const cleaned = cleanPostText(raw, 220)
    if (cleaned) return cleaned
  } catch (e) {
    app.log('social', '生成朋友圈失败，改用本地兜底文案', String(e))
  } finally {
    clearTimeout(timeout)
  }

  return buildFallbackMoment(lang, {
    doing: ctx.doing,
    latestEvent: ctx.today.at(-1),
    mood: ctx.mood,
    weather: ctx.weather,
    prompt: ctx.prompt,
  })
}

function schedulePeerReactions(hub: CoreHub, momentId: string, authorPetId: string, authorName: string, postText: string): void {
  const candidates = safe(() => hub.pets.list(), [])
    .filter((p) => p.id !== authorPetId && p.awake && p.onboarded && p.profile)

  if (!candidates.length) return

  // Pick up to 2 other awake onboarded pets (shuffled)
  const shuffled = [...candidates].sort(() => Math.random() - 0.5).slice(0, 2)
  const scale = delayScale()

  for (const peer of shuffled) {
    const delayMs = Math.round((1500 + Math.random() * 2500) * scale)
    const timer = setTimeout(() => {
      void runPeerReaction(hub, momentId, peer.id, authorName, postText).catch(() => {})
    }, delayMs)
    timer.unref?.()
  }
}

async function runPeerReaction(
  hub: CoreHub,
  momentId: string,
  reactorId: string,
  authorName: string,
  postText: string,
): Promise<void> {
  // Confirm moment still exists (and DB is still open)
  let row: MomentRow | undefined
  try {
    ensureMomentsTables(hub.db)
    row = hub.db.prepare('SELECT * FROM social_moments WHERE id = ?').get(momentId) as unknown as MomentRow | undefined
  } catch {
    return
  }
  if (!row) return

  const reactorApp = safe(() => hub.pets.get(reactorId), null)
  const reactorProfile = reactorApp ? safe(() => reactorApp.life.profile(), null) : null
  if (!reactorApp || !reactorProfile) return

  // Chance to like (~75%)
  const didLike = Math.random() < 0.75
  if (didLike) {
    try {
      const likes = parseLikes(row.likes_json)
      if (!likes.includes(reactorId)) {
        likes.push(reactorId)
        hub.db.prepare('UPDATE social_moments SET likes_json = ? WHERE id = ?').run(JSON.stringify(likes), momentId)
      }
    } catch {
      return
    }
  }

  // If LLM has key, leave 1 short playful in-character comment (10-40 chars) — never triggers chains!
  if (!llmHasKey(reactorApp)) return
  if (didLike && Math.random() > 0.7) return

  const lang = petLang(reactorApp)
  const brief = safe(() => personaBrief(reactorApp), '')
  const utilityModel = reactorApp.config.get().provider?.utilityModel?.trim() || undefined
  const ctl = new AbortController()
  const timeout = setTimeout(() => ctl.abort(), 20_000)
  timeout.unref?.()

  try {
    const res = await reactorApp.llm.chat({
      purpose: 'social.comment',
      model: utilityModel,
      thinking: 'off',
      maxTokens: 100,
      signal: ctl.signal,
      messages: [
        {
          role: 'system',
          content: [
            `You are ${reactorProfile.name}. You just saw your housemate ${authorName}'s Moments post.`,
            `Write ONE short, playful, in-character comment in ${LANG_LABEL[lang]} (10-40 chars for CJK, or 1 brief casual line for English).`,
            'No quotes around the reply, no hashtags, no AI-isms. Output ONLY the comment text.',
          ].join('\n'),
        },
        {
          role: 'user',
          content: `Your persona:\n${brief}\n\n${authorName}'s post:\n${postText}`,
        },
      ],
    })
    const text = cleanPostText(typeof res.message?.content === 'string' ? res.message.content : '', 120)
    if (!text) return
    // Re-check moment wasn't deleted while LLM ran
    const stillThere = hub.db.prepare('SELECT 1 FROM social_moments WHERE id = ?').get(momentId)
    if (!stillThere) return
    const cid = 'c_' + randomBytes(6).toString('hex')
    hub.db
      .prepare('INSERT INTO social_comments(id, moment_id, author_id, reply_to_id, text, created_at) VALUES(?,?,?,?,?,?)')
      .run(cid, momentId, reactorId, null, text, Date.now())
  } catch (e) {
    reactorApp.log('social', '其他鱼评论朋友圈失败', String(e))
  } finally {
    clearTimeout(timeout)
  }
}

function scheduleOwnerReply(hub: CoreHub, momentId: string, ownerPetId: string, userCommentId: string): void {
  const scale = delayScale()
  const delayMs = Math.round((1000 + Math.random() * 2000) * scale)
  const timer = setTimeout(() => {
    void runOwnerReply(hub, momentId, ownerPetId, userCommentId).catch(() => {})
  }, delayMs)
  timer.unref?.()
}

async function runOwnerReply(hub: CoreHub, momentId: string, ownerPetId: string, userCommentId: string): Promise<void> {
  let row: MomentRow | undefined
  let recent: CommentRow[] = []
  try {
    ensureMomentsTables(hub.db)
    row = hub.db.prepare('SELECT * FROM social_moments WHERE id = ?').get(momentId) as unknown as MomentRow | undefined
    if (!row) return
    recent = hub.db
      .prepare('SELECT * FROM social_comments WHERE moment_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 8')
      .all(momentId) as unknown as CommentRow[]
  } catch {
    return
  }

  const app = safe(() => hub.pets.get(ownerPetId), null)
  const profile = app ? safe(() => app.life.profile(), null) : null
  if (!app || !profile) return

  const lang = petLang(app)
  const pets = petSummaryMap(hub)
  const ordered = [...recent].reverse()
  const threadText = ordered
    .map((c) => {
      const who = c.author_id === 'user' ? (profile.userName || t('我')) : (pets.get(c.author_id)?.profile?.name || c.author_id)
      return `${who}: ${c.text}`
    })
    .join('\n')

  let replyText = ''
  if (llmHasKey(app)) {
    const brief = safe(() => personaBrief(app), '')
    const utilityModel = app.config.get().provider?.utilityModel?.trim() || undefined
    const ctl = new AbortController()
    const timeout = setTimeout(() => ctl.abort(), 20_000)
    timeout.unref?.()
    try {
      const res = await app.llm.chat({
        purpose: 'social.reply',
        model: utilityModel,
        thinking: 'off',
        maxTokens: 120,
        signal: ctl.signal,
        messages: [
          {
            role: 'system',
            content: [
              `You are ${profile.name}. ${profile.userName || 'The user'} just commented on your Moments post.`,
              `Write ONE short, warm, in-character reply in ${LANG_LABEL[lang]} (8-50 chars for CJK, or 1 short casual sentence for English).`,
              'No quotes wrapping the reply, no AI-isms. Output ONLY the reply text.',
            ].join('\n'),
          },
          {
            role: 'user',
            content: `Your persona:\n${brief}\n\nYour post:\n${row.text}\n\nRecent comments:\n${threadText}`,
          },
        ],
      })
      replyText = cleanPostText(typeof res.message?.content === 'string' ? res.message.content : '', 140)
    } catch (e) {
      app.log('social', '回复朋友圈评论失败，使用兜底回复', String(e))
    } finally {
      clearTimeout(timeout)
    }
  }

  if (!replyText) replyText = buildFallbackReply(lang, profile.userName)

  try {
    const stillThere = hub.db.prepare('SELECT 1 FROM social_moments WHERE id = ?').get(momentId)
    if (!stillThere) return
    const cid = 'c_' + randomBytes(6).toString('hex')
    hub.db
      .prepare('INSERT INTO social_comments(id, moment_id, author_id, reply_to_id, text, created_at) VALUES(?,?,?,?,?,?)')
      .run(cid, momentId, ownerPetId, userCommentId, replyText, Date.now())
  } catch {
    // DB may have been closed during shutdown
  }
}

export function listMoments(hub: CoreHub, limit = 30): MomentPost[] {
  ensureMomentsTables(hub.db)
  const cap = Math.max(1, Math.min(200, Math.floor(Number(limit) || 30)))
  const rows = hub.db
    .prepare('SELECT * FROM social_moments ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(cap) as unknown as MomentRow[]
  if (!rows.length) return []

  const ids = rows.map((r) => r.id)
  const placeholders = ids.map(() => '?').join(',')
  const allComments = hub.db
    .prepare(`SELECT * FROM social_comments WHERE moment_id IN (${placeholders}) ORDER BY created_at ASC, rowid ASC`)
    .all(...ids) as unknown as CommentRow[]

  const byMoment = new Map<string, CommentRow[]>()
  for (const c of allComments) {
    let list = byMoment.get(c.moment_id)
    if (!list) {
      list = []
      byMoment.set(c.moment_id, list)
    }
    list.push(c)
  }

  const pets = petSummaryMap(hub)
  return rows.map((r) => hydrateMoment(r, byMoment.get(r.id) ?? [], pets))
}

export async function generateMoment(hub: CoreHub, opts?: { petId?: string; prompt?: string }): Promise<MomentPost> {
  ensureMomentsTables(hub.db)
  const { petId, app } = pickTargetPet(hub, opts?.petId)
  const profile = app.life.profile()!
  const lang = petLang(app)
  const brief = safe(() => personaBrief(app), '')
  const status = safe(() => app.life.status(), null)
  const today = safe(() => app.life.today().slice(-6).map((e) => e.text).filter(Boolean), [])
  const memories = safe(() => app.memory.list().slice(0, 8).map((m) => m.text).filter(Boolean), [])
  const weather = formatWeather(app.weather ?? hub.weather, lang)
  const outfit = status?.outfit ? `${status.outfit.emoji} ${status.outfit.name}`.trim() : undefined
  const prompt = opts?.prompt?.trim().slice(0, 200) || undefined

  const text = await generateMomentText(app, lang, {
    brief,
    name: profile.name,
    userName: profile.userName,
    doing: status?.text,
    mood: status?.mood,
    moodEmoji: status?.moodEmoji,
    weather,
    outfit,
    today,
    memories,
    prompt,
  })

  const id = 'm_' + randomBytes(6).toString('hex')
  const createdAt = Date.now()
  hub.db
    .prepare(
      'INSERT INTO social_moments(id, pet_id, text, mood, mood_emoji, weather, outfit, image_url, likes_json, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      id,
      petId,
      text,
      status?.mood ?? null,
      status?.moodEmoji ?? null,
      weather ?? null,
      outfit ?? null,
      null,
      '[]',
      createdAt,
    )

  schedulePeerReactions(hub, id, petId, profile.name, text)
  return getHydratedMoment(hub, id)!
}

export function toggleLikeMoment(hub: CoreHub, id: string, actor = 'user'): MomentPost {
  ensureMomentsTables(hub.db)
  const row = hub.db.prepare('SELECT * FROM social_moments WHERE id = ?').get(id) as unknown as MomentRow | undefined
  if (!row) throw socialError(t('这条朋友圈不见了'), 404)

  const who = actor.trim() || 'user'
  const likes = parseLikes(row.likes_json)
  const idx = likes.indexOf(who)
  if (idx >= 0) likes.splice(idx, 1)
  else likes.push(who)

  hub.db.prepare('UPDATE social_moments SET likes_json = ? WHERE id = ?').run(JSON.stringify(likes), id)
  return getHydratedMoment(hub, id)!
}

export async function addMomentComment(
  hub: CoreHub,
  id: string,
  text: string,
  opts?: { authorId?: string; replyToId?: string },
): Promise<MomentPost> {
  ensureMomentsTables(hub.db)
  const clean = String(text ?? '').trim().slice(0, 500)
  if (!clean) throw socialError(t('评论内容不能为空'), 400)

  const row = hub.db.prepare('SELECT * FROM social_moments WHERE id = ?').get(id) as unknown as MomentRow | undefined
  if (!row) throw socialError(t('这条朋友圈不见了'), 404)

  const authorId = opts?.authorId?.trim() || 'user'
  const replyToId = opts?.replyToId?.trim() || null
  const cid = 'c_' + randomBytes(6).toString('hex')
  const createdAt = Date.now()

  hub.db
    .prepare('INSERT INTO social_comments(id, moment_id, author_id, reply_to_id, text, created_at) VALUES(?,?,?,?,?,?)')
    .run(cid, id, authorId, replyToId, clean, createdAt)

  if (authorId === 'user') {
    scheduleOwnerReply(hub, id, row.pet_id, cid)
  }

  return getHydratedMoment(hub, id)!
}

export function deleteMoment(hub: CoreHub, id: string): void {
  ensureMomentsTables(hub.db)
  hub.db.prepare('DELETE FROM social_comments WHERE moment_id = ?').run(id)
  hub.db.prepare('DELETE FROM social_moments WHERE id = ?').run(id)
}
