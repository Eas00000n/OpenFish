// Imports an existing companion (persona + raw memory dump) into OpenFish.
import type { App, ImportOnboardingRequest, Lang, MemoryKind } from '../types.ts'
import { t, tFor } from '../i18n/index.ts'
import { localName } from './lang/index.ts'

export interface ExtractedMemory {
  kind: MemoryKind
  text: string
  importance: number
}

export interface ImportExtractionResult {
  name: string
  userName: string
  species: string
  isWhale: boolean
  isHakimi: boolean
  tagline: string
  intro: string
  importedMemories: number
}

const VALID_KINDS: readonly MemoryKind[] = ['profile', 'preference', 'event', 'relationship', 'promise', 'self', 'skill']
const KIND_ALIASES: Record<string, MemoryKind> = {
  fact: 'profile',
  user: 'profile',
  info: 'profile',
  relation: 'relationship',
  bond: 'relationship',
  habit: 'preference',
  like: 'preference',
  dislike: 'preference',
  memory: 'event',
  history: 'event',
  milestone: 'event',
  joke: 'event',
  plan: 'promise',
  vow: 'promise',
  backstory: 'self',
  persona: 'self',
}

const MAX_RAW_MEMORY = 30_000
const MAX_PERSONA_PROMPT = 12_000
const CHUNK_THRESHOLD = 10_000
const CHUNK_SIZE = 8_000
const MAX_LLM_MEMORIES = 45
const MAX_FALLBACK_MEMORIES = 30
const MAX_MEMORY_TEXT = 280
const LLM_TIMEOUT_MS = 60_000

const LANG_LABEL: Record<Lang, string> = {
  'zh-CN': 'Simplified Chinese (简体中文)', // i18n-ok: model instruction
  'zh-TW': 'Traditional Chinese (繁體中文)', // i18n-ok: model instruction
  en: 'English',
  ja: 'Japanese (日本語)', // i18n-ok: model instruction
}

const WHALE_RE = /大肥[鱼魚]|大?[鲸鯨][鱼魚](?:女孩)?|小[鲸鯨][鱼魚]|whale\s*girl|big\s*fat\s*fish|\bdafeifish\b/i
const HAKIMI_RE = /哈基米|\bhakimi\b|ハキミ/i
const GENERIC_HEADING_RE = /^(?:人设|角色设定|角色信息|系统提示词?|记忆|记忆库|长期记忆|用户信息|备忘录?|system\s*prompt|persona|character|memory|memories|notes?|profile)$/i

// i18n-ok: LLM system prompt for structured import
const PRIMARY_SYSTEM = `You migrate an existing AI companion (persona + optional raw memories) into OpenFish.
Return STRICT JSON ONLY — no markdown fences, no commentary, no extra keys.

Schema:
{
  "name": "character name, 1-16 chars",
  "userName": "what she calls the user, or empty string if unknown",
  "species": "'dafeifish' ONLY if the persona explicitly identifies as 大肥鱼 / 鲸鱼女孩; 'hakimi' ONLY if it explicitly identifies as 哈基米 / Hakimi; otherwise a short 1-10 char role/character label inferred from the persona (e.g. 猫娘, 学姐, 青梅竹马, Catgirl, Childhood Friend)",
  "tagline": "short 1-line character summary (<= 40 chars) in the target language",
  "intro": "a warm, short, natural in-character reunion first message (1-3 sentences, like moving into a new home together) in the target language, matching the persona's voice and tone",
  "memories": [
    { "kind": "profile|preference|event|relationship|promise|self|skill", "text": "concise self-contained long-term memory", "importance": 1-10 }
  ]
}

Memory kinds:
- profile: user's facts (name, job, city, schedule, life situation)
- preference: user's likes, dislikes, habits, pet peeves
- event: shared history, milestones, inside jokes, notable moments
- relationship: relationship dynamic, nicknames, boundaries, bond
- promise: promises, agreements, future plans together
- self: the companion's own backstory, memories, traits not just boilerplate
- skill: skills or expertise of the user or companion

Rules:
- Preserve every meaningful personal detail, preference, shared memory, inside joke, habit, and promise from the raw memories.
- Keep each memory concise (<= 220 chars), concrete, and deduplicated.
- Aim for up to 35 rich memories in a single pass; do not invent facts not present in the input.`

// i18n-ok: LLM system prompt for extra memory chunks
const CHUNK_SYSTEM = `You extract long-term memories from a chunk of raw companion memories.
Return STRICT JSON ONLY — no markdown fences, no commentary.

Schema:
{
  "memories": [
    { "kind": "profile|preference|event|relationship|promise|self|skill", "text": "concise self-contained long-term memory", "importance": 1-10 }
  ]
}

Rules:
- Extract all concrete user facts, preferences, shared history, inside jokes, promises, habits, and relationship milestones.
- Keep each memory concise (<= 220 chars) and deduplicated. Do not invent facts.`

function cleanShort(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanName(v: unknown, max = 20): string {
  return cleanShort(v, max).replace(/[<>「」"“”\n\r]/g, '').trim()
}

export function isExplicitWhale(persona: string): boolean {
  return WHALE_RE.test(persona)
}

export function isExplicitHakimi(persona: string): boolean {
  return HAKIMI_RE.test(persona)
}

export function normalizeKind(raw: unknown, text = ''): MemoryKind {
  if (typeof raw === 'string') {
    const k = raw.trim().toLowerCase()
    if ((VALID_KINDS as readonly string[]).includes(k)) return k as MemoryKind
    if (k in KIND_ALIASES) return KIND_ALIASES[k]
  }
  return inferKind(text)
}

function inferKind(text: string): MemoryKind {
  if (/约定|答应|承诺|说好|以后一起|下次一起|promise|agreed\s+to|plan\s+to/i.test(text)) return 'promise'
  if (/关系|称呼|叫我|叫你|恋人|情侣|青梅竹马|室友|朋友|主人|相处|relationship|call\s+me/i.test(text)) return 'relationship'
  if (/喜欢|爱吃|讨厌|不吃|习惯|偏好|爱好|最爱|过敏|雷点|\blike\b|\blove\b|\bhate\b|prefer|favorite|allerg/i.test(text)) return 'preference'
  if (/生日|年龄|住在|城市|工作|职业|公司|学校|专业|身高|作息|名字|birthday|live\s+in|work\s+as|\bjob\b/i.test(text)) return 'profile'
  if (/擅长|会写|精通|技能|good\s+at|skilled/i.test(text)) return 'skill'
  if (/我以前|我的过去|我其实|我自己|my\s+past|i\s+used\s+to/i.test(text)) return 'self'
  return 'event'
}

export function parseJsonLoose(raw: string): Record<string, unknown> | null {
  if (!raw) return null
  let s = raw.replace(/```(?:json)?/gi, '').trim()
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  s = s.slice(a, b + 1)
  try {
    const o = JSON.parse(s)
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null
  } catch { /* try lenient repair */ }
  const fixed = s
    .replace(/[“”]/g, '"')
    .replace(/：(?=\s*["\[{\d-])/g, ':')
    .replace(/，(?=\s*")/g, ',')
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/\/\/[^\n"]*\n/g, '\n')
  try {
    const o = JSON.parse(fixed)
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function chunkText(text: string, maxLen = CHUNK_SIZE): string[] {
  const clean = text.trim()
  if (!clean) return []
  if (clean.length <= maxLen) return [clean]
  const out: string[] = []
  let rest = clean
  while (rest.length > maxLen) {
    const window = rest.slice(0, maxLen)
    let cut = window.lastIndexOf('\n\n')
    if (cut < maxLen * 0.4) cut = window.lastIndexOf('\n')
    if (cut < maxLen * 0.4) {
      // i18n-ok: sentence boundary punctuation
      const m = Math.max(window.lastIndexOf('。'), window.lastIndexOf('. '), window.lastIndexOf('！'), window.lastIndexOf('？'))
      if (m >= maxLen * 0.4) cut = m + 1
    }
    if (cut < maxLen * 0.3) cut = maxLen
    const piece = rest.slice(0, cut).trim()
    if (piece) out.push(piece)
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out
}

function dedupeKey(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

function clipMemory(text: string): string {
  const s = text.replace(/\s+/g, ' ').trim()
  if (s.length <= MAX_MEMORY_TEXT) return s
  return s.slice(0, MAX_MEMORY_TEXT - 1).trimEnd() + '…'
}

export function dedupeAndCapMemories(list: ExtractedMemory[], cap: number): ExtractedMemory[] {
  const seen = new Set<string>()
  const unique: ExtractedMemory[] = []
  for (const m of list) {
    const text = clipMemory(m.text)
    const key = dedupeKey(text)
    if (key.length < 3 || seen.has(key)) continue
    seen.add(key)
    const importance = Math.max(1, Math.min(10, Math.round(Number(m.importance) || 6)))
    unique.push({ kind: normalizeKind(m.kind, text), text, importance })
  }
  if (unique.length <= cap) return unique
  return unique
    .map((m, idx) => ({ m, idx }))
    .sort((a, b) => b.m.importance - a.m.importance || a.idx - b.idx)
    .slice(0, cap)
    .sort((a, b) => a.idx - b.idx)
    .map(x => x.m)
}

function splitLongParagraph(p: string): string[] {
  if (p.length <= MAX_MEMORY_TEXT) return [p]
  const sentences = p.split(/(?<=[。！？.!?;；])\s*/).map(s => s.trim()).filter(Boolean)
  if (sentences.length <= 1) return [clipMemory(p)]
  const chunks: string[] = []
  let cur = ''
  for (const s of sentences) {
    if (!cur) {
      cur = s.length > MAX_MEMORY_TEXT ? clipMemory(s) : s
    } else if (cur.length + 1 + s.length <= MAX_MEMORY_TEXT) {
      cur += (/[a-z0-9]$/i.test(cur) ? ' ' : '') + s
    } else {
      chunks.push(cur)
      cur = s.length > MAX_MEMORY_TEXT ? clipMemory(s) : s
    }
  }
  if (cur) chunks.push(cur)
  return chunks
}

/** Deterministic fallback: splits raw memories into clean deduplicated items so user memories are never lost. */
export function extractFallbackMemories(rawMemory: string, cap = MAX_FALLBACK_MEMORIES): ExtractedMemory[] {
  if (!rawMemory.trim()) return []
  const rawLines = rawMemory.replace(/\r\n/g, '\n').split('\n')
  const items: ExtractedMemory[] = []
  for (const rawLine of rawLines) {
    let line = rawLine.trim()
    if (!line) continue
    if (/^[-=*_~—─]{3,}$/.test(line)) continue
    if (/^#{1,6}\s+/.test(line)) {
      const heading = line.replace(/^#{1,6}\s+/, '').trim().replace(/[:：]$/, '')
      if (heading.length <= 12 || GENERIC_HEADING_RE.test(heading)) continue
      line = heading
    }
    // strip common markdown/bullet prefixes
    line = line
      .replace(/^(?:>\s*)+/, '')
      .replace(/^(?:[-*•·▪▫◦‣⁃–—]\s+|\d{1,3}[.)、．]\s+|\[\s*[xX✓✔]?\s*\]\s+)/, '')
      .replace(/^\*\*([^*]{1,24})\*\*[:：]?\s*/, '$1: ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!line) continue
    if (GENERIC_HEADING_RE.test(line.replace(/[:：]$/, ''))) continue
    if (dedupeKey(line).length < 4) continue
    for (const part of splitLongParagraph(line)) {
      const kind = inferKind(part)
      const importance = kind === 'profile' || kind === 'relationship' || kind === 'promise' ? 7 : 6
      items.push({ kind, text: part, importance })
    }
  }
  return dedupeAndCapMemories(items, cap)
}

function inferName(persona: string, rawMemory: string, lang: Lang, isWhale: boolean, isHakimi = false): string {
  const combined = persona + '\n' + rawMemory.slice(0, 1500)
  const patterns = [
    /你是[「“"]([^」”"\n]{1,16})[」”"]/,
    /(?:^|\n)\s*(?:[-*]\s*)?(?:名字|姓名|昵称|角色名?|称呼我|我叫|名叫)(?:是|叫|为)?\s*[:：]\s*[「“"]?([^\s，。！？,.\n()（）「」“”]{1,16})/m,
    /(?:我叫|名叫|叫我)[「“"]?([^\s，。！？,.\n()（）「」“”]{1,12})[」”"]?/,
    /(?:^|\n)\s*(?:[-*]\s*)?(?:Name|Character\s*Name|Persona\s*Name)\s*[:：]\s*["“]?([^\n,;."”]{1,20})/im,
  ]
  for (const re of patterns) {
    const m = combined.match(re)
    const hit = cleanName(m?.[1])
    if (hit && !GENERIC_HEADING_RE.test(hit)) return hit
  }
  const heading = persona.match(/^#\s+([^\n]{1,16})/m)?.[1]
  const cleanHeading = cleanName(heading)
  if (cleanHeading && !GENERIC_HEADING_RE.test(cleanHeading)) return cleanHeading
  if (isWhale) return localName(lang, '大肥鱼') // i18n-ok: preset key
  if (isHakimi) return localName(lang, '哈基米') // i18n-ok: preset key
  return tFor(lang, '小雪')
}

function inferUserName(persona: string, rawMemory: string): string {
  const combined = persona + '\n' + rawMemory.slice(0, 2000)
  const patterns = [
    /(?:用户(?:名|称呼|昵称|叫)|称呼用户(?:为)?|叫用户|称呼对方(?:为)?|对方叫|主人(?:叫|名(?:字)?是?)|User\s*Name)\s*[:：]?\s*[「“"]?([^\s，。！？,.\n()（）「」“”]{1,16})/i,
  ]
  for (const re of patterns) {
    const m = combined.match(re)
    const hit = cleanName(m?.[1])
    if (hit && !GENERIC_HEADING_RE.test(hit)) return hit
  }
  return ''
}

function inferSpecies(persona: string, lang: Lang, isWhale: boolean, isHakimi = false): string {
  if (isWhale) return 'dafeifish'
  if (isHakimi) return 'hakimi'
  const m = persona.match(/(?:^|[\n，,；;。])\s*(?:[-*]\s*)?(?:身份|种族|设定|职业|角色定位|Species|Role)\s*[:：]\s*([^\s，。！？,.\n]{1,12})/im)
  const hit = cleanShort(m?.[1], 12)
  if (hit && !GENERIC_HEADING_RE.test(hit)) return hit
  return tFor(lang, '角色')
}

function inferTagline(persona: string, lang: Lang): string {
  const lines = persona.replace(/\r\n/g, '\n').split('\n').map(l => l.replace(/^[#>*\-\s]+/, '').trim()).filter(Boolean)
  for (const l of lines) {
    if (GENERIC_HEADING_RE.test(l.replace(/[:：]$/, ''))) continue
    const firstSentence = l.split(/[。！？\n]/)[0]?.trim() ?? l
    if (firstSentence.length >= 4) {
      return firstSentence.length <= 40 ? firstSentence : firstSentence.slice(0, 39).trimEnd() + '…'
    }
  }
  return tFor(lang, '从旧居搬来的老朋友')
}

function defaultIntro(userName: string, lang: Lang): string {
  if (userName) return tFor(lang, '{userName}，我搬来新家啦，之前的点点滴滴我都好好带着呢。', { userName })
  return tFor(lang, '我搬来新家啦，之前的点点滴滴我都好好带着呢。')
}

function llmHasKey(app: App): boolean {
  if (!app.llm || typeof app.llm.chat !== 'function') return false
  const withKey = app.llm as { hasKey?: () => boolean }
  if (typeof withKey.hasKey === 'function') return withKey.hasKey()
  return true
}

function parseMemoriesField(raw: unknown): ExtractedMemory[] {
  if (!Array.isArray(raw)) return []
  const out: ExtractedMemory[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const text = typeof obj.text === 'string' ? obj.text.trim() : ''
    if (!text) continue
    out.push({
      kind: normalizeKind(obj.kind, text),
      text,
      importance: Math.max(1, Math.min(10, Math.round(Number(obj.importance) || 6))),
    })
  }
  return out
}

async function callImportLlm(app: App, system: string, user: string): Promise<Record<string, unknown> | null> {
  const ctl = new AbortController()
  const timeout = setTimeout(() => ctl.abort(), LLM_TIMEOUT_MS)
  try {
    const res = await app.llm.chat({
      purpose: 'life.import',
      json: true,
      thinking: 'off',
      maxTokens: 2500,
      signal: ctl.signal,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    })
    const content = typeof res.message?.content === 'string' ? res.message.content : ''
    return parseJsonLoose(content)
  } catch (e) {
    app.log('life', '导入整理调用模型失败，改用本地规则整理', String(e))
    return null
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Organizes pasted persona + optional raw memory dump via LLM (with chunking and deterministic fallback),
 * saves extracted memories to `app.memory`, and returns structured profile/intro fields.
 */
export async function runImportOnboarding(
  app: App,
  input: ImportOnboardingRequest,
  opts: { lang?: Lang; now?: () => number } = {},
): Promise<ImportExtractionResult> {
  const personaText = typeof input?.persona === 'string' ? input.persona.trim() : ''
  if (!personaText) throw new Error(t('请先填写之前的人设内容'))

  const lang: Lang = opts.lang ?? input.lang ?? 'zh-CN'
  const rawMemory = typeof input.rawMemory === 'string' ? input.rawMemory.trim().slice(0, MAX_RAW_MEMORY) : ''
  const suppliedName = cleanName(input.name, 20)
  const suppliedUserName = cleanName(input.userName, 20)
  const roomStyle = input.roomStyle ?? 'auto'
  const detectedWhale = isExplicitWhale(personaText)
  const detectedHakimi = !detectedWhale && isExplicitHakimi(personaText)
  const whale = roomStyle === 'dafeifish' ? true : roomStyle === 'hakimi' || roomStyle === 'none' ? false : detectedWhale
  const hakimi = roomStyle === 'hakimi' ? true : roomStyle === 'dafeifish' || roomStyle === 'none' ? false : detectedHakimi

  let llmName = ''
  let llmUserName = ''
  let llmSpecies = ''
  let llmTagline = ''
  let llmIntro = ''
  const collectedMemories: ExtractedMemory[] = []
  let primaryOk = false

  if (llmHasKey(app)) {
    const chunks = rawMemory.length > CHUNK_THRESHOLD ? chunkText(rawMemory, CHUNK_SIZE) : rawMemory ? [rawMemory] : []
    const firstChunk = chunks[0] ?? ''
    const primaryUser = [
      `Target language: ${LANG_LABEL[lang]}`,
      suppliedName ? `User-supplied character name (must use this): ${suppliedName}` : '',
      suppliedUserName ? `User-supplied user nickname (must use this): ${suppliedUserName}` : '',
      '',
      '=== PERSONA ===',
      personaText.slice(0, MAX_PERSONA_PROMPT),
      firstChunk ? `\n=== RAW MEMORIES (part 1/${Math.max(1, chunks.length)}) ===\n${firstChunk}` : '',
    ].filter(Boolean).join('\n')

    const first = await callImportLlm(app, PRIMARY_SYSTEM, primaryUser)
    if (first) {
      primaryOk = true
      llmName = cleanName(first.name, 20)
      llmUserName = cleanName(first.userName, 20)
      llmSpecies = cleanShort(first.species, 16)
      llmTagline = cleanShort(first.tagline, 40)
      llmIntro = typeof first.intro === 'string' ? first.intro.trim().slice(0, 400) : ''
      const firstMems = parseMemoriesField(first.memories)
      if (firstMems.length) collectedMemories.push(...firstMems)
      else if (firstChunk.length >= 10) collectedMemories.push(...extractFallbackMemories(firstChunk, 20))
    }

    if (primaryOk && chunks.length > 1) {
      const charName = suppliedName || llmName || inferName(personaText, rawMemory, lang, whale, hakimi)
      const uName = suppliedUserName || llmUserName || inferUserName(personaText, rawMemory)
      for (let i = 1; i < chunks.length; i++) {
        const chunkUser = [
          `Target language: ${LANG_LABEL[lang]}`,
          `Companion: ${charName}${uName ? ` | User: ${uName}` : ''}`,
          '',
          `=== RAW MEMORIES (part ${i + 1}/${chunks.length}) ===`,
          chunks[i],
        ].join('\n')
        const extra = await callImportLlm(app, CHUNK_SYSTEM, chunkUser)
        const extraMems = extra ? parseMemoriesField(extra.memories) : []
        if (extraMems.length) collectedMemories.push(...extraMems)
        else collectedMemories.push(...extractFallbackMemories(chunks[i], 15))
      }
    }
  }

  const name = suppliedName || llmName || inferName(personaText, rawMemory, lang, whale, hakimi)
  const userName = suppliedUserName || llmUserName || inferUserName(personaText, rawMemory)

  // Respect explicit roomStyle while preserving custom species labels when roomStyle overrides auto-detection
  const isWhale = whale
  const isHakimi = hakimi
  let species = detectedWhale && isWhale
    ? 'dafeifish'
    : detectedHakimi && isHakimi
      ? 'hakimi'
      : (llmSpecies && !/^(?:dafeifish|hakimi)$/i.test(llmSpecies) ? llmSpecies : inferSpecies(personaText, lang, false, false))
  if (!species) species = tFor(lang, '角色')

  const tagline = llmTagline || inferTagline(personaText, lang)
  const intro = llmIntro || defaultIntro(userName, lang)

  const finalMemories = primaryOk
    ? dedupeAndCapMemories(collectedMemories, MAX_LLM_MEMORIES)
    : extractFallbackMemories(rawMemory, MAX_FALLBACK_MEMORIES)

  let importedMemories = 0
  if (app.memory && typeof app.memory.add === 'function') {
    for (const m of finalMemories) {
      try {
        app.memory.add({ kind: m.kind, text: m.text, importance: m.importance })
        importedMemories++
      } catch (e) {
        app.log('life', '写入导入记忆失败，已跳过一条', String(e))
      }
    }
  }

  return { name, userName, species, isWhale, isHakimi, tagline, intro, importedMemories }
}
