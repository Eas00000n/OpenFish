// i18n-prompts: YouTube video metadata formatting read by the model.
import { saveFile } from '../core/files.ts'
import type { App } from '../types.ts'
import { isBotWall, request } from './net.ts'
import { decodeEntities, short, stripTags } from './util.ts'
import { analyzeYouTubeMedia, formatClipTime, parseTimeSeconds } from './media-audio.ts'

const YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
])
const YOUTU_BE_HOSTS = new Set(['youtu.be', 'www.youtu.be'])
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/
const IMG_TYPES = /^image\/(png|jpe?g|gif|webp)/i
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_DESC_CHARS = 2000
const MAX_CAPTION_CHARS = 4000

export type YouTubeKind = 'watch' | 'shorts' | 'live'

export interface ParsedYouTubeUrl {
  id: string
  url: string
  canonicalUrl: string
  kind: YouTubeKind
}

export interface YouTubePlayerMetadata {
  title?: string
  author?: string
  description?: string
  lengthSeconds?: number
  viewCount?: number
  publishDate?: string
  keywords?: string[]
  captionUrl?: string
  captionLang?: string
}

export interface YouTubeFetchOptions {
  includeMedia?: boolean
  mediaAnalysis?: boolean
  signal?: AbortSignal
  oembedEndpoints?: string[]
  watchBase?: string
  thumbBase?: string
  geminiBaseUrl?: string
}

export interface YouTubeFetchResult {
  text: string
  images: string[]
  url: string
  summary: string
}

export function parseYouTubeUrl(rawUrl: string): ParsedYouTubeUrl | null {
  try {
    const u = new URL(rawUrl.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const host = u.hostname.toLowerCase()
    let id = ''
    let kind: YouTubeKind = 'watch'
    if (YOUTU_BE_HOSTS.has(host)) {
      const seg = u.pathname.split('/').filter(Boolean)[0] ?? ''
      if (!VIDEO_ID_RE.test(seg)) return null
      id = seg
    } else if (YT_HOSTS.has(host)) {
      const parts = u.pathname.split('/').filter(Boolean)
      if (parts[0] === 'watch') {
        const v = u.searchParams.get('v') ?? ''
        if (!VIDEO_ID_RE.test(v)) return null
        id = v
      } else if (parts[0] === 'shorts' && parts[1] && VIDEO_ID_RE.test(parts[1])) {
        id = parts[1]
        kind = 'shorts'
      } else if (parts[0] === 'live' && parts[1] && VIDEO_ID_RE.test(parts[1])) {
        id = parts[1]
        kind = 'live'
      } else if ((parts[0] === 'embed' || parts[0] === 'v') && parts[1] && VIDEO_ID_RE.test(parts[1])) {
        id = parts[1]
      } else {
        return null
      }
    } else {
      return null
    }
    const canonicalUrl = `https://www.youtube.com/watch?v=${id}`
    return { id, url: u.href, canonicalUrl, kind }
  } catch {
    return null
  }
}

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  return `${m}:${String(sec).padStart(2, '0')}`
}

function extractBalancedJson(src: string, marker: string): Record<string, any> | null {
  const idx = src.indexOf(marker)
  if (idx < 0) return null
  const start = src.indexOf('{', idx + marker.length)
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let escaped = false
  for (let i = start; i < src.length; i++) {
    const ch = src[i]
    if (inStr) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inStr = false
      }
      continue
    }
    if (ch === '"') {
      inStr = true
    } else if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        const raw = src.slice(start, i + 1)
        try {
          const parsed = JSON.parse(raw)
          return parsed && typeof parsed === 'object' ? parsed : null
        } catch {
          return null
        }
      }
    }
  }
  return null
}

function isAllowedCaptionUrl(rawUrl: string, allowedOrigin?: string): boolean {
  try {
    const u = new URL(rawUrl)
    if (u.protocol === 'https:' && u.hostname.toLowerCase() === 'www.youtube.com' && u.pathname === '/api/timedtext') {
      return true
    }
    if (allowedOrigin && u.origin === allowedOrigin && u.pathname === '/api/timedtext') {
      return true
    }
    return false
  } catch {
    return false
  }
}

const CAPTION_LANG_PRIORITY = ['zh-hans', 'zh-cn', 'zh', 'zh-hant', 'zh-tw', 'en', 'en-us', 'en-gb', 'ja']

function pickCaptionTrack(tracks: unknown, allowedOrigin?: string): { url: string; lang: string } | null {
  if (!Array.isArray(tracks) || !tracks.length) return null
  const valid = tracks
    .map((tr: any) => {
      const url = typeof tr?.baseUrl === 'string' ? tr.baseUrl : ''
      const lang = String(tr?.languageCode ?? '').toLowerCase()
      const kind = String(tr?.kind ?? '')
      if (!url || !isAllowedCaptionUrl(url, allowedOrigin)) return null
      const pIdx = CAPTION_LANG_PRIORITY.findIndex((p) => lang === p || lang.startsWith(p + '-'))
      const score = (pIdx >= 0 ? pIdx : 50) * 10 + (kind === 'asr' ? 5 : 0)
      return { url, lang: String(tr?.languageCode ?? ''), score }
    })
    .filter((x): x is { url: string; lang: string; score: number } => !!x)
  if (!valid.length) return null
  valid.sort((a, b) => a.score - b.score)
  return { url: valid[0].url, lang: valid[0].lang }
}

function metaContent(html: string, attrRe: RegExp): string {
  const m = attrRe.exec(html)
  return m ? decodeEntities(m[1]).trim() : ''
}

export function extractPlayerMetadata(html: string, allowedCaptionOrigin?: string): YouTubePlayerMetadata {
  const out: YouTubePlayerMetadata = {}
  const data =
    extractBalancedJson(html, 'ytInitialPlayerResponse =') ??
    extractBalancedJson(html, 'var ytInitialPlayerResponse =') ??
    extractBalancedJson(html, 'window["ytInitialPlayerResponse"] =')
  if (data) {
    const vd = data.videoDetails
    if (vd && typeof vd === 'object') {
      if (typeof vd.title === 'string' && vd.title.trim()) out.title = vd.title.trim()
      if (typeof vd.author === 'string' && vd.author.trim()) out.author = vd.author.trim()
      if (typeof vd.shortDescription === 'string' && vd.shortDescription.trim()) out.description = vd.shortDescription.trim()
      const len = Number(vd.lengthSeconds)
      if (Number.isFinite(len) && len > 0) out.lengthSeconds = len
      const views = Number(vd.viewCount)
      if (Number.isFinite(views) && views >= 0) out.viewCount = views
      if (Array.isArray(vd.keywords)) {
        const kw = vd.keywords.filter((x: unknown): x is string => typeof x === 'string' && !!x.trim()).slice(0, 8)
        if (kw.length) out.keywords = kw
      }
    }
    const pub = data.microformat?.playerMicroformatRenderer?.publishDate
    if (typeof pub === 'string' && pub.trim()) out.publishDate = pub.trim()
    const track = pickCaptionTrack(data.captions?.playerCaptionsTracklistRenderer?.captionTracks, allowedCaptionOrigin)
    if (track) {
      out.captionUrl = track.url
      out.captionLang = track.lang
    }
  }
  if (!out.title) {
    const t = metaContent(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i)
    if (t) out.title = t
  }
  if (!out.description) {
    const d = metaContent(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i)
    if (d) out.description = d
  }
  return out
}

export function parseCaptionXml(xml: string): string {
  const chunks: string[] = []
  const textMatches = [...xml.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)]
  if (textMatches.length) {
    for (const m of textMatches) {
      const line = decodeEntities(stripTags(m[1])).replace(/\s+/g, ' ').trim()
      if (line) chunks.push(line)
    }
  } else {
    const pMatches = [...xml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    for (const m of pMatches) {
      const inner = m[1]
      const sMatches = [...inner.matchAll(/<s\b[^>]*>([\s\S]*?)<\/s>/gi)]
      const text = sMatches.length ? sMatches.map((x) => x[1]).join('') : inner
      const line = decodeEntities(stripTags(text)).replace(/\s+/g, ' ').trim()
      if (line) chunks.push(line)
    }
  }
  const joined = chunks.join('\n').trim()
  if (joined.length <= MAX_CAPTION_CHARS) return joined
  return joined.slice(0, MAX_CAPTION_CHARS) + '…'
}

interface OEmbedInfo {
  title?: string
  authorName?: string
  authorUrl?: string
  thumbnailUrl?: string
}

async function fetchOEmbed(canonicalUrl: string, signal: AbortSignal | undefined, endpoints?: string[]): Promise<OEmbedInfo | null> {
  const enc = encodeURIComponent(canonicalUrl)
  const list = endpoints ?? [
    `https://www.youtube.com/oembed?url=${enc}&format=json`,
    `https://noembed.com/embed?url=${enc}`,
  ]
  for (const endpoint of list) {
    if (signal?.aborted) break
    try {
      const r = await request(endpoint, { signal, timeoutMs: 8_000, maxBytes: 256 * 1024, headers: { accept: 'application/json' } })
      if (r.status !== 200) continue
      const d = JSON.parse(r.body.toString('utf8'))
      if (!d || typeof d !== 'object' || d.error) continue
      const title = typeof d.title === 'string' && d.title.trim() ? d.title.trim() : undefined
      const authorName = typeof d.author_name === 'string' && d.author_name.trim() ? d.author_name.trim() : undefined
      const authorUrl = typeof d.author_url === 'string' && /^https?:\/\//i.test(d.author_url) ? d.author_url.trim() : undefined
      const thumbnailUrl = typeof d.thumbnail_url === 'string' && /^https?:\/\//i.test(d.thumbnail_url) ? d.thumbnail_url.trim() : undefined
      if (title || authorName || thumbnailUrl) return { title, authorName, authorUrl, thumbnailUrl }
    } catch {
      // Try next public oEmbed endpoint.
    }
  }
  return null
}

async function saveThumbnail(
  app: App,
  id: string,
  oembedThumb: string | undefined,
  signal: AbortSignal | undefined,
  thumbBase?: string,
): Promise<string | null> {
  const base = thumbBase ? thumbBase.replace(/\/$/, '') : `https://i.ytimg.com/vi/${id}`
  const candidates = [`${base}/maxresdefault.jpg`, oembedThumb, `${base}/hqdefault.jpg`].filter(
    (u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u),
  )
  const seen = new Set<string>()
  for (const url of candidates) {
    if (seen.has(url) || signal?.aborted) continue
    seen.add(url)
    try {
      const r = await request(url, { signal, timeoutMs: 10_000, maxBytes: MAX_IMAGE_BYTES, headers: { accept: 'image/*' } })
      const ct = String(r.headers['content-type'] || '').toLowerCase()
      if (r.status !== 200 || r.truncated || !IMG_TYPES.test(ct) || r.body.length < 2048) continue
      const ref = saveFile(app, new Uint8Array(r.body), ct.split(';')[0])
      return ref.id
    } catch {
      // Fall back to next thumbnail resolution.
    }
  }
  return null
}

export async function fetchYouTubeVideo(app: App, rawUrl: string, opts: YouTubeFetchOptions = {}): Promise<YouTubeFetchResult | null> {
  const parsed = parseYouTubeUrl(rawUrl)
  if (!parsed) return null

  const oembed = await fetchOEmbed(parsed.canonicalUrl, opts.signal, opts.oembedEndpoints)

  // Single best-effort watch page request for description/duration/captions; on 429 or bot wall, fall back silently without retrying.
  let meta: YouTubePlayerMetadata = {}
  let allowedCaptionOrigin: string | undefined
  let watchUrl = parsed.canonicalUrl
  if (opts.watchBase) {
    const cleanBase = opts.watchBase.replace(/\/$/, '')
    watchUrl = `${cleanBase}/watch?v=${parsed.id}`
    try { allowedCaptionOrigin = new URL(cleanBase).origin } catch {}
  }
  if (!opts.signal?.aborted) {
    try {
      const wr = await request(watchUrl, {
        signal: opts.signal,
        timeoutMs: 8_000,
        maxBytes: 2 * 1024 * 1024,
        headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
      })
      if (wr.status === 200 && !wr.truncated) {
        const html = wr.body.toString('utf8')
        if (!isBotWall(wr, html)) {
          meta = extractPlayerMetadata(html, allowedCaptionOrigin)
        }
      }
    } catch {
      // Keep oEmbed result when watch page is unreachable or rate-limited.
    }
  }

  const title = meta.title ?? oembed?.title
  const author = meta.author ?? oembed?.authorName
  const description = meta.description

  let captionText = ''
  if (meta.captionUrl && !opts.signal?.aborted) {
    try {
      const cr = await request(meta.captionUrl, { signal: opts.signal, timeoutMs: 8_000, maxBytes: 512 * 1024 })
      if (cr.status === 200 && !cr.truncated) captionText = parseCaptionXml(cr.body.toString('utf8'))
    } catch {
      // Captions are optional.
    }
  }

  let startSeconds: number | undefined
  try {
    const sp = new URL(parsed.url).searchParams
    startSeconds = parseTimeSeconds(sp.get('t') ?? sp.get('start'))
  } catch {}

  const [thumbId, media] = await Promise.all([
    opts.includeMedia ? saveThumbnail(app, parsed.id, oembed?.thumbnailUrl, opts.signal, opts.thumbBase) : Promise.resolve(null),
    opts.mediaAnalysis !== false && !opts.signal?.aborted
      ? analyzeYouTubeMedia(app, parsed.canonicalUrl, {
          signal: opts.signal,
          startSeconds,
          durationSeconds: meta.lengthSeconds,
          contextHint: title,
          geminiBaseUrl: opts.geminiBaseUrl,
        })
      : Promise.resolve(null),
  ])

  if (!title && !description && !media) return null

  const images: string[] = []
  if (thumbId) images.push(thumbId)

  const kindLabel = parsed.kind === 'shorts' ? 'YouTube Shorts' : parsed.kind === 'live' ? 'YouTube 直播' : 'YouTube 视频'
  const lines: string[] = [kindLabel]
  if (title) lines.push(`标题：${title}`)
  if (author) lines.push(`频道：${author}${oembed?.authorUrl ? ` (${oembed.authorUrl})` : ''}`)
  if (meta.publishDate) lines.push(`发布时间：${meta.publishDate}`)
  if (meta.lengthSeconds !== undefined) lines.push(`时长：${formatDuration(meta.lengthSeconds)}`)
  if (meta.viewCount !== undefined) lines.push(`观看数：${meta.viewCount.toLocaleString('en-US')}`)
  if (meta.keywords?.length) lines.push(`标签：${meta.keywords.join('、')}`)
  if (description) {
    const clipped = description.length > MAX_DESC_CHARS ? description.slice(0, MAX_DESC_CHARS) + '…' : description
    lines.push('', '简介：', clipped)
  }
  if (captionText) {
    lines.push('', `字幕摘录${meta.captionLang ? `（${meta.captionLang}）` : ''}：`, captionText)
  }
  if (media) {
    const rangeLabel = media.endSeconds !== undefined
      ? `${formatClipTime(media.startSeconds)}–${formatClipTime(media.endSeconds)}`
      : `${formatClipTime(media.startSeconds)} 起`
    lines.push('', `音画感知（${rangeLabel}${media.clipped ? '，截取片段' : ''}）：`, media.text)
  }
  if (thumbId) {
    lines.push('', `封面图（图片 id：${thumbId}）`)
  }
  const gotWatch = Boolean(description || meta.lengthSeconds !== undefined)
  if (media) {
    const rangeLabel = media.endSeconds !== undefined
      ? `${formatClipTime(media.startSeconds)}–${formatClipTime(media.endSeconds)}`
      : `${formatClipTime(media.startSeconds)} 起`
    lines.push(
      '',
      `说明：已通过音画感知实际听过音频并看过该视频片段（${rangeLabel}${media.clipped ? '，超出部分未覆盖' : ''}）` +
        `${captionText ? '，同时附有公开字幕' : ''}` +
        `${thumbId ? '与封面图' : ''}。对未覆盖的片段或未提供的字幕/简介不要编造。`,
    )
  } else if (captionText) {
    lines.push('', '说明：已获取到标题、简介/元数据、公开字幕与封面（若有），但听不到音频/音乐，也看不到完整动态画面；不要编造没听过或没看过的细节。')
  } else if (gotWatch) {
    lines.push('', '说明：已获取到标题、简介/元数据与封面（若有），但听不到音频/音乐，也没有字幕和完整动态画面；不要编造没听过或没看过的细节。')
  } else {
    lines.push('', '说明：YouTube 播放页当前无法直接打开（可能被限流 429），以上信息来自公开 oEmbed 接口和封面图（若有）；没有简介、字幕或音频，也看不到完整动态画面，不要编造没听过或没看过的细节。')
  }

  return {
    text: lines.join('\n'),
    images,
    url: parsed.url,
    summary: short(title || parsed.id, 30),
  }
}
