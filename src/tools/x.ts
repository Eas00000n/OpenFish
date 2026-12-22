// i18n-prompts: X/Twitter post formatting and storyboard notes read by the model.
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { saveFile } from '../core/files.ts'
import type { App } from '../types.ts'
import { request } from './net.ts'
import { short } from './util.ts'

const X_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
  'fxtwitter.com',
  'vxtwitter.com',
])
const STATUS_RE = /^\/([^/]+)\/status(?:es)?\/(\d+)(?:\/|$)/i
const IMG_TYPES = /^image\/(png|jpe?g|gif|webp)/i
const MAX_VIDEO_BYTES = 15 * 1024 * 1024
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

export interface XVideoVariant {
  url?: string
  bitrate?: number
  container?: string
  content_type?: string
}
export interface XVideo {
  url?: string
  thumbnail_url?: string
  duration?: number
  width?: number
  height?: number
  variants?: XVideoVariant[]
  formats?: XVideoVariant[]
}
interface XPhoto {
  url?: string
  altText?: string
  alt?: string
}

export function parseXStatusUrl(rawUrl: string): { user: string; id: string } | null {
  try {
    const u = new URL(rawUrl.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (!X_HOSTS.has(u.hostname.toLowerCase())) return null
    const m = STATUS_RE.exec(u.pathname)
    if (!m) return null
    return { user: m[1], id: m[2] }
  } catch {
    return null
  }
}

export function pickVideoVariant(video: XVideo): string | null {
  const raw = [...(Array.isArray(video.variants) ? video.variants : []), ...(Array.isArray(video.formats) ? video.formats : [])]
  const mp4s = raw.filter((v) => {
    const url = String(v?.url ?? '')
    if (!/^https?:\/\//i.test(url) || /\.m3u8(\?|$)/i.test(url)) return false
    const ct = String(v?.content_type ?? '').toLowerCase()
    const container = String(v?.container ?? '').toLowerCase()
    return ct === 'video/mp4' || container === 'mp4' || /\.mp4(\?|$)/i.test(url)
  })
  if (mp4s.length) {
    // Deduplicate by URL while keeping bitrate metadata.
    const byUrl = new Map<string, number>()
    for (const v of mp4s) {
      const url = String(v.url)
      const br = Number(v.bitrate) || 0
      if (!byUrl.has(url) || br > byUrl.get(url)!) byUrl.set(url, br)
    }
    const list = [...byUrl.entries()].map(([url, bitrate]) => ({ url, bitrate }))
    const sweet = list.filter((x) => x.bitrate >= 400_000 && x.bitrate <= 2_500_000)
    if (sweet.length) {
      sweet.sort((a, b) => Math.abs(a.bitrate - 950_000) - Math.abs(b.bitrate - 950_000))
      return sweet[0].url
    }
    list.sort((a, b) => (a.bitrate || Number.MAX_SAFE_INTEGER) - (b.bitrate || Number.MAX_SAFE_INTEGER))
    return list[0].url
  }
  const direct = String(video.url ?? '')
  return /^https?:\/\//i.test(direct) && !/\.m3u8(\?|$)/i.test(direct) ? direct : null
}

function runFfmpeg(args: string[], signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile('ffmpeg', args, { timeout: 20_000, signal, windowsHide: true }, (err) => {
        resolve(!err)
      })
    } catch {
      resolve(false)
    }
  })
}

export function probeVideoDuration(filePath: string, signal?: AbortSignal): Promise<number | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
        { timeout: 10_000, signal, windowsHide: true },
        (err, stdout) => {
          if (err) return resolve(undefined)
          const n = Number(String(stdout ?? '').trim())
          resolve(Number.isFinite(n) && n > 0 ? n : undefined)
        },
      )
    } catch {
      resolve(undefined)
    }
  })
}

export const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mkv', '.avi', '.flv', '.wmv', '.ogv', '.3gp', '.ts'])
const VIDEO_EXT_PATTERN = 'mp4|m4v|webm|mov|mkv|avi|flv|wmv|ogv|3gp|ts'

export function formatVideoDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  return `${m}:${String(r).padStart(2, '0')}`
}

/** Fast O(1)-seek storyboard generator operating directly on a local file path (never copies the video). */
export async function buildVideoStoryboardFromPath(
  filePath: string,
  durationSec?: number,
  signal?: AbortSignal,
): Promise<{ data: Buffer; frames: number; cols: number; rows: number; duration?: number } | null> {
  if (!existsSync(filePath)) return null
  const dir = mkdtempSync(join(tmpdir(), 'openfish-vid-'))
  const outPath = join(dir, 'out.jpg')
  try {
    let dur = Number.isFinite(durationSec) && (durationSec ?? 0) > 0 ? Number(durationSec) : undefined
    if (!dur) dur = await probeVideoDuration(filePath, signal)
    if (dur && dur >= 2) {
      const frames = dur < 3 ? 4 : dur > 60 ? 9 : 6
      const cols = frames === 4 ? 2 : 3
      const rows = frames === 9 ? 3 : 2
      const start = dur * 0.08
      const end = dur * 0.92
      const okFiles: string[] = []
      for (let i = 0; i < frames; i++) {
        if (signal?.aborted) break
        const ts = start + ((end - start) * i) / (frames - 1)
        const rawFrame = join(dir, `raw_${i}.jpg`)
        const ok = await runFfmpeg(
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            ts.toFixed(2),
            '-i',
            filePath,
            '-frames:v',
            '1',
            '-vf',
            'scale=420:-2:force_original_aspect_ratio=decrease',
            '-q:v',
            '4',
            rawFrame,
          ],
          signal,
        )
        if (ok && existsSync(rawFrame) && statSync(rawFrame).size >= 512) okFiles.push(rawFrame)
      }
      if (okFiles.length >= 2) {
        const useCount = okFiles.length
        const actualCols = useCount <= 4 ? 2 : 3
        const actualRows = Math.ceil(useCount / actualCols)
        const tileCount = actualCols * actualRows
        for (let i = 0; i < useCount; i++) renameSync(okFiles[i], join(dir, `tile_${i}.jpg`))
        const tiledOk = await runFfmpeg(
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            join(dir, 'tile_%d.jpg'),
            '-vf',
            `tile=${actualCols}x${actualRows}:padding=4:margin=4:color=white`,
            '-frames:v',
            '1',
            '-q:v',
            '4',
            outPath,
          ],
          signal,
        )
        if (tiledOk && existsSync(outPath)) {
          const data = readFileSync(outPath)
          if (data.length >= 2048) {
            return { data, frames: Math.min(useCount, tileCount), cols: actualCols, rows: actualRows, duration: dur }
          }
        }
      }
      if (okFiles.length >= 1 && existsSync(okFiles[0])) {
        const data = readFileSync(okFiles[0])
        if (data.length >= 2048) return { data, frames: 1, cols: 1, rows: 1, duration: dur }
      }
    }
    const shortOk = await runFfmpeg(
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        filePath,
        '-vf',
        'fps=2,scale=420:-2:force_original_aspect_ratio=decrease,tile=2x2:padding=4:margin=4:color=white',
        '-frames:v',
        '1',
        '-q:v',
        '4',
        outPath,
      ],
      signal,
    )
    if (shortOk && existsSync(outPath)) {
      const data = readFileSync(outPath)
      if (data.length >= 2048) return { data, frames: 4, cols: 2, rows: 2, ...(dur ? { duration: dur } : {}) }
    }
    const seek = dur ? (dur * 0.3).toFixed(2) : '0.5'
    const singleOk = await runFfmpeg(
      ['-y', '-hide_banner', '-loglevel', 'error', '-ss', seek, '-i', filePath, '-frames:v', '1', '-vf', 'scale=720:-2', '-q:v', '4', outPath],
      signal,
    )
    if (singleOk && existsSync(outPath)) {
      const data = readFileSync(outPath)
      if (data.length >= 2048) return { data, frames: 1, cols: 1, rows: 1, ...(dur ? { duration: dur } : {}) }
    }
    return null
  } catch {
    return null
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}

export async function buildVideoStoryboard(
  mp4Bytes: Buffer,
  durationSec: number | undefined,
  signal?: AbortSignal,
  opts?: { ext?: string },
): Promise<{ data: Buffer; frames: number; cols: number; rows: number; duration?: number } | null> {
  if (!mp4Bytes.length) return null
  const dir = mkdtempSync(join(tmpdir(), 'openfish-x-'))
  const rawExt = String(opts?.ext ?? '.mp4').trim()
  const ext = /^\.[a-z0-9]{1,8}$/i.test(rawExt) ? rawExt.toLowerCase() : '.mp4'
  const inPath = join(dir, `in${ext}`)
  try {
    writeFileSync(inPath, mp4Bytes)
    return await buildVideoStoryboardFromPath(inPath, durationSec, signal)
  } catch {
    return null
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}

/** Extracts existing local video file paths pasted by the local user (quoted, unquoted, or file:// URIs). */
export function extractLocalVideoPaths(text: string, max = 2): string[] {
  if (!text || max <= 0) return []
  const candidates: string[] = []
  const seen = new Set<string>()
  const push = (raw: string) => {
    let p = raw.trim().replace(/^["'“”‘’]+|["'“”‘’.,，。;；!！?？）)\]]+$/g, '').trim()
    if (!p) return
    if (/^file:\/\//i.test(p)) {
      try {
        p = fileURLToPath(p)
      } catch {
        return
      }
    }
    if (!VIDEO_EXTS.has(extname(p).toLowerCase())) return
    try {
      const full = resolve(p)
      const key = process.platform === 'win32' ? full.toLowerCase() : full
      if (seen.has(key)) return
      if (!existsSync(full) || !statSync(full).isFile()) return
      seen.add(key)
      candidates.push(full)
    } catch {}
  }

  // 1) Quoted paths (handles spaces from Explorer "Copy as path")
  const quotedRe = new RegExp(`["'“‘]((?:file:\\/\\/\\/|[A-Za-z]:[\\\\/]|\\/)[^\\r\\n"'”’<>|*?]+?\\.(?:${VIDEO_EXT_PATTERN}))["'”’]`, 'gi')
  for (const m of text.matchAll(quotedRe)) push(m[1])

  // 2) file:// URIs
  const fileUriRe = new RegExp(`file:\\/\\/\\/[^\\s"'<>|*?]+?\\.(?:${VIDEO_EXT_PATTERN})(?=$|[\\s,，。;；!！?？）)\\]])`, 'gi')
  for (const m of text.matchAll(fileUriRe)) push(m[0])

  // 3) Unquoted Windows absolute paths (may contain spaces if ending cleanly before punctuation/newline)
  const winRe = new RegExp(`[A-Za-z]:[\\\\/][^\\r\\n"'<>|*?]+?\\.(?:${VIDEO_EXT_PATTERN})(?=$|[\\s,，。;；!！?？）)\\]])`, 'gi')
  for (const m of text.matchAll(winRe)) push(m[0])

  // 4) Unquoted POSIX absolute paths
  const posixRe = new RegExp(`(?<![:/\\w])\\/[^\\r\\n"'<>|*?]+?\\.(?:${VIDEO_EXT_PATTERN})(?=$|[\\s,，。;；!！?？）)\\]])`, 'gi')
  for (const m of text.matchAll(posixRe)) push(m[0])

  return candidates.slice(0, max)
}

/** Local-owner helper: turns pasted local video paths in a chat message into attached storyboard images. */
export async function attachLocalVideosFromText(
  app: Pick<App, 'home' | 'db' | 'log'>,
  text: string,
  images: string[],
  signal?: AbortSignal,
): Promise<{ text: string; images: string[]; attached: number }> {
  const roomLeft = Math.max(0, 9 - images.length)
  const paths = extractLocalVideoPaths(text, Math.min(2, roomLeft))
  if (!paths.length) return { text, images, attached: 0 }
  const outImages = [...images]
  const notes: string[] = []
  let attached = 0
  for (const p of paths) {
    if (signal?.aborted) break
    try {
      const sb = await buildVideoStoryboardFromPath(p, undefined, signal)
      if (!sb) continue
      const ref = saveFile(app, new Uint8Array(sb.data), 'image/jpeg')
      if (!outImages.includes(ref.id)) outImages.push(ref.id)
      const dur = sb.duration ? `，时长 ${formatVideoDuration(sb.duration)}` : ''
      const grid = sb.frames > 1
        ? `已按时间顺序从 8%～92% 抽取 ${sb.frames} 帧拼成 ${sb.cols}×${sb.rows} 分镜图（从左到右、从上到下推进）`
        : '已截取视频中段单帧画面'
      notes.push(`[本地视频：${basename(p)}${dur}，${grid}；只能看到画面，听不到声音]`)
      attached++
    } catch (e) {
      app.log('video', '本地视频抽帧失败', e)
    }
  }
  return {
    text: notes.length ? [text.trim(), ...notes].filter(Boolean).join('\n') : text,
    images: outImages,
    attached,
  }
}

function normalizeTweet(raw: any): {
  url?: string
  text: string
  authorName: string
  authorHandle: string
  createdAt?: string
  stats: string[]
  quote?: { author: string; text: string }
  photos: XPhoto[]
  videos: XVideo[]
} | null {
  const tw = raw?.tweet ?? raw
  if (!tw || typeof tw !== 'object') return null
  const text = String(tw.text ?? tw.raw_text?.text ?? '').trim()
  const authorName = String(tw.author?.name ?? tw.user_name ?? '').trim()
  const authorHandle = String(tw.author?.screen_name ?? tw.user_screen_name ?? '').trim()
  if (!text && !authorName && !authorHandle) return null

  const stats: string[] = []
  const views = Number(tw.views)
  const likes = Number(tw.likes)
  const retweets = Number(tw.retweets)
  const replies = Number(tw.replies)
  if (Number.isFinite(views) && views > 0) stats.push(`浏览 ${views}`)
  if (Number.isFinite(likes) && likes > 0) stats.push(`点赞 ${likes}`)
  if (Number.isFinite(retweets) && retweets > 0) stats.push(`转发 ${retweets}`)
  if (Number.isFinite(replies) && replies > 0) stats.push(`回复 ${replies}`)

  const photos: XPhoto[] = []
  const videos: XVideo[] = []
  if (Array.isArray(tw.media?.photos)) {
    for (const p of tw.media.photos) if (p && typeof p === 'object') photos.push(p)
  }
  if (Array.isArray(tw.media?.videos)) {
    for (const v of tw.media.videos) if (v && typeof v === 'object') videos.push(v)
  }
  // vxtwitter compatibility (media_extended).
  if (!photos.length && !videos.length && Array.isArray(tw.media_extended)) {
    for (const m of tw.media_extended) {
      if (!m || typeof m !== 'object') continue
      if (m.type === 'image') photos.push({ url: m.url, altText: m.altText })
      else if (m.type === 'video' || m.type === 'gif') {
        videos.push({
          url: m.url,
          thumbnail_url: m.thumbnail_url,
          duration: typeof m.duration_millis === 'number' ? m.duration_millis / 1000 : undefined,
        })
      }
    }
  }

  let quote: { author: string; text: string } | undefined
  if (tw.quote && typeof tw.quote === 'object') {
    const qText = String(tw.quote.text ?? '').trim()
    const qAuthor = [tw.quote.author?.name, tw.quote.author?.screen_name ? `(@${tw.quote.author.screen_name})` : ''].filter(Boolean).join(' ')
    if (qText) quote = { author: qAuthor || '引用推文', text: qText }
  }

  return {
    url: typeof tw.url === 'string' && tw.url ? tw.url : undefined,
    text,
    authorName,
    authorHandle,
    createdAt: typeof tw.created_at === 'string' && tw.created_at ? tw.created_at : undefined,
    stats,
    quote,
    photos,
    videos,
  }
}

async function fetchImageSaved(app: App, url: string, referer: string, signal: AbortSignal): Promise<string | null> {
  try {
    const ir = await request(url, {
      signal,
      timeoutMs: 12_000,
      maxBytes: MAX_IMAGE_BYTES,
      headers: { referer, accept: 'image/*' },
    })
    const ct = String(ir.headers['content-type'] || '').toLowerCase()
    if (ir.status >= 400 || ir.truncated || !IMG_TYPES.test(ct) || ir.body.length < 2048) return null
    return saveFile(app, new Uint8Array(ir.body), ct.split(';')[0]).id
  } catch {
    return null
  }
}

export async function fetchXStatus(
  app: App,
  rawUrl: string,
  opts: { includeMedia: boolean; signal: AbortSignal; apiBases?: string[] },
): Promise<{ url: string; title: string; text: string; images: string[]; summary: string } | null> {
  const parsed = parseXStatusUrl(rawUrl)
  if (!parsed) return null
  const bases = opts.apiBases ?? ['https://api.fxtwitter.com', 'https://api.vxtwitter.com']
  let tweet: ReturnType<typeof normalizeTweet> = null
  for (const base of bases) {
    if (opts.signal.aborted) break
    try {
      const apiUrl = `${base.replace(/\/+$/, '')}/${encodeURIComponent(parsed.user)}/status/${parsed.id}`
      const r = await request(apiUrl, {
        signal: opts.signal,
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
        headers: { accept: 'application/json' },
      })
      if (r.status >= 400 || r.truncated) continue
      const j = JSON.parse(r.body.toString('utf8'))
      const norm = normalizeTweet(j)
      if (norm) {
        tweet = norm
        break
      }
    } catch {}
  }
  if (!tweet) return null

  const canonicalUrl = tweet.url || `https://x.com/${parsed.user}/status/${parsed.id}`
  const authorLine = tweet.authorName && tweet.authorHandle
    ? `${tweet.authorName} (@${tweet.authorHandle})`
    : tweet.authorHandle
      ? `@${tweet.authorHandle}`
      : tweet.authorName || parsed.user

  const lines: string[] = [`作者：${authorLine}`]
  if (tweet.createdAt) lines.push(`时间：${tweet.createdAt}`)
  if (tweet.stats.length) lines.push(`数据：${tweet.stats.join(' · ')}`)
  if (tweet.text) lines.push('', tweet.text)
  if (tweet.quote) lines.push('', `> 引用 ${tweet.quote.author}：${tweet.quote.text}`)

  const images: string[] = []
  const mediaNotes: string[] = []

  if (tweet.videos.length) {
    const v = tweet.videos[0]
    const durLabel = typeof v.duration === 'number' && v.duration > 0 ? `（时长 ${Math.round(v.duration)} 秒）` : ''
    if (!opts.includeMedia) {
      mediaNotes.push(`[附带 ${tweet.videos.length} 个视频${durLabel}；当前模型看不了画面，也听不到声音]`)
    } else {
      let handled = false
      const mp4Url = pickVideoVariant(v)
      if (mp4Url && !opts.signal.aborted) {
        try {
          const vr = await request(mp4Url, {
            signal: opts.signal,
            timeoutMs: 25_000,
            maxBytes: MAX_VIDEO_BYTES,
            headers: { referer: canonicalUrl, accept: 'video/mp4,*/*' },
          })
          if (vr.status < 400 && !vr.truncated && vr.body.length > 0) {
            const sb = await buildVideoStoryboard(vr.body, v.duration, opts.signal)
            if (sb) {
              const ref = saveFile(app, new Uint8Array(sb.data), 'image/jpeg')
              images.push(ref.id)
              if (sb.frames > 1) {
                mediaNotes.push(
                  `[视频${durLabel}：已按时间顺序从视频 8%～92% 均匀抽取 ${sb.frames} 帧拼成 ${sb.cols}×${sb.rows} 分镜图（从左到右、从上到下推进），图片 id ${ref.id}；只能看到画面，听不到声音]`,
                )
              } else {
                mediaNotes.push(`[视频${durLabel}：已截取视频中段单帧画面（图片 id ${ref.id}）；只能看到画面，听不到完整过程与声音]`)
              }
              handled = true
            }
          }
        } catch {}
      }
      if (!handled && v.thumbnail_url && !opts.signal.aborted) {
        const thumbId = await fetchImageSaved(app, v.thumbnail_url, canonicalUrl, opts.signal)
        if (thumbId) {
          images.push(thumbId)
          mediaNotes.push(`[视频${durLabel}：未能抽帧，仅获取到封面缩略图（图片 id ${thumbId}），无法看到完整视频过程与声音]`)
          handled = true
        }
      }
      if (!handled) {
        mediaNotes.push(`[视频${durLabel}：视频和封面暂未抓取到，只能看到推文文字]`)
      }
    }
  }

  if (tweet.photos.length) {
    if (!opts.includeMedia) {
      mediaNotes.push(`[附带 ${tweet.photos.length} 张图片；当前模型看不了图]`)
    } else {
      for (const p of tweet.photos) {
        if (images.length >= 4 || opts.signal.aborted) break
        if (!p.url) continue
        const id = await fetchImageSaved(app, p.url, canonicalUrl, opts.signal)
        if (!id) continue
        images.push(id)
        const alt = String(p.altText ?? p.alt ?? '').trim()
        mediaNotes.push(`图片 ${images.length}（id ${id}）${alt ? `: ${short(alt, 80)}` : ''}`)
      }
    }
  }

  if (mediaNotes.length) lines.push('', ...mediaNotes)
  const title = `X · ${authorLine}`
  return {
    url: canonicalUrl,
    title,
    text: lines.join('\n').trim(),
    images,
    summary: short(tweet.text || title, 30),
  }
}
