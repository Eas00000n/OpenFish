// i18n-prompts: Bilibili video metadata and audio perception formatting read by the model.
import { saveFile } from '../core/files.ts'
import type { App } from '../types.ts'
import {
  MAX_MEDIA_CLIP_SECONDS,
  analyzeAudioBuffer,
  canAnalyzeAudio,
  formatClipTime,
  parseTimeSeconds,
  transcodeAudioClipToMp3,
} from './media-audio.ts'
import { request } from './net.ts'
import { short } from './util.ts'

const BILI_HOSTS = new Set(['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'])
const B23_HOSTS = new Set(['b23.tv', 'www.b23.tv'])
const BVID_RE = /^\/(?:s\/)?video\/(BV[0-9A-Za-z]{10})(?:\/|$)/i
const AVID_RE = /^\/(?:s\/)?video\/av(\d+)(?:\/|$)/i
const IMG_TYPES = /^image\/(png|jpe?g|gif|webp)/i
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_AUDIO_BYTES = 15 * 1024 * 1024
const MAX_DESC_CHARS = 2000

export type ParsedBilibiliUrl =
  | { kind: 'video'; bvid?: string; aid?: string; page: number; startSeconds?: number; url: string }
  | { kind: 'short'; url: string }

export interface BilibiliFetchOptions {
  includeMedia?: boolean
  audioAnalysis?: boolean
  signal?: AbortSignal
  apiBase?: string
  shortBase?: string
  geminiBaseUrl?: string
  openAiBaseUrl?: string
}

export interface BilibiliFetchResult {
  text: string
  images: string[]
  url: string
  summary: string
}

export function parseBilibiliUrl(rawUrl: string): ParsedBilibiliUrl | null {
  try {
    const u = new URL(rawUrl.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const host = u.hostname.toLowerCase()
    if (B23_HOSTS.has(host)) {
      const hasPath = u.pathname.split('/').filter(Boolean).length > 0
      return hasPath ? { kind: 'short', url: u.href } : null
    }
    if (!BILI_HOSTS.has(host)) return null
    const pRaw = Number(u.searchParams.get('p'))
    const page = Number.isInteger(pRaw) && pRaw >= 1 ? pRaw : 1
    const startSeconds = parseTimeSeconds(u.searchParams.get('t'))
    const bm = BVID_RE.exec(u.pathname)
    if (bm) {
      // Preserve original BV casing because Bilibili APIs are case-sensitive for BV IDs.
      const bvid = 'BV' + bm[1].slice(2)
      return { kind: 'video', bvid, page, ...(startSeconds !== undefined ? { startSeconds } : {}), url: u.href }
    }
    const am = AVID_RE.exec(u.pathname)
    if (am) {
      return { kind: 'video', aid: am[1], page, ...(startSeconds !== undefined ? { startSeconds } : {}), url: u.href }
    }
    return null
  } catch {
    return null
  }
}

export function pickLowestAudioUrl(playData: any): { urls: string[]; ext: string } | null {
  const pushHttp = (out: string[], seen: Set<string>, v: unknown) => {
    if (typeof v !== 'string') return
    const s = v.trim()
    if (!/^https?:\/\//i.test(s) || seen.has(s)) return
    seen.add(s)
    out.push(s)
  }

  const dashAudios = Array.isArray(playData?.dash?.audio) ? playData.dash.audio.slice() : []
  if (dashAudios.length) {
    dashAudios.sort((a: any, b: any) => (Number(a?.bandwidth) || Number.MAX_SAFE_INTEGER) - (Number(b?.bandwidth) || Number.MAX_SAFE_INTEGER))
    const urls: string[] = []
    const seen = new Set<string>()
    for (const track of dashAudios) {
      pushHttp(urls, seen, track?.baseUrl)
      pushHttp(urls, seen, track?.base_url)
      if (Array.isArray(track?.backupUrl)) for (const u of track.backupUrl) pushHttp(urls, seen, u)
      if (Array.isArray(track?.backup_url)) for (const u of track.backup_url) pushHttp(urls, seen, u)
    }
    if (urls.length) return { urls, ext: '.m4s' }
  }

  const durl0 = Array.isArray(playData?.durl) ? playData.durl[0] : null
  if (durl0 && typeof durl0 === 'object') {
    const urls: string[] = []
    const seen = new Set<string>()
    pushHttp(urls, seen, durl0.url)
    if (Array.isArray(durl0.backup_url)) for (const u of durl0.backup_url) pushHttp(urls, seen, u)
    if (urls.length) return { urls, ext: '.mp4' }
  }
  return null
}

function formatPubDate(unixSeconds: unknown): string | undefined {
  const n = Number(unixSeconds)
  if (!Number.isFinite(n) || n <= 0) return undefined
  const d = new Date(n * 1000)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function normalizePicUrl(pic: unknown): string | null {
  if (typeof pic !== 'string') return null
  const s = pic.trim()
  if (!s) return null
  const full = s.startsWith('//') ? `https:${s}` : s
  return /^https?:\/\//i.test(full) ? full : null
}

async function saveCover(app: App, picUrl: string | null, referer: string, signal?: AbortSignal): Promise<string | null> {
  if (!picUrl || signal?.aborted) return null
  try {
    const r = await request(picUrl, {
      signal,
      timeoutMs: 10_000,
      maxBytes: MAX_IMAGE_BYTES,
      headers: { referer, accept: 'image/*' },
    })
    const ct = String(r.headers['content-type'] || '').toLowerCase()
    if (r.status !== 200 || r.truncated || !IMG_TYPES.test(ct) || r.body.length < 2048) return null
    return saveFile(app, new Uint8Array(r.body), ct.split(';')[0]).id
  } catch {
    return null
  }
}

async function fetchAndAnalyzeAudio(
  app: App,
  apiBase: string,
  ids: { bvid?: string; aid?: string; cid: number },
  canonicalUrl: string,
  opts: {
    startSeconds?: number
    clipDuration?: number
    contextHint?: string
    signal?: AbortSignal
    geminiBaseUrl?: string
    openAiBaseUrl?: string
  },
) {
  if (opts.signal?.aborted) return null
  const queryId = ids.bvid ? `bvid=${encodeURIComponent(ids.bvid)}` : `avid=${encodeURIComponent(String(ids.aid))}`
  const playUrl = `${apiBase}/x/player/playurl?${queryId}&cid=${encodeURIComponent(String(ids.cid))}&fnval=16&qn=64`
  let picked: { urls: string[]; ext: string } | null = null
  try {
    const pr = await request(playUrl, {
      signal: opts.signal,
      timeoutMs: 10_000,
      maxBytes: 512 * 1024,
      headers: { referer: canonicalUrl, accept: 'application/json' },
    })
    if (pr.status !== 200 || pr.truncated) return null
    const pj = JSON.parse(pr.body.toString('utf8'))
    if (pj?.code !== 0 || !pj?.data) return null
    picked = pickLowestAudioUrl(pj.data)
  } catch {
    return null
  }
  if (!picked?.urls.length) return null

  let audioBuf: Buffer | null = null
  for (const streamUrl of picked.urls) {
    if (opts.signal?.aborted) return null
    try {
      const ar = await request(streamUrl, {
        signal: opts.signal,
        timeoutMs: 25_000,
        maxBytes: MAX_AUDIO_BYTES,
        headers: { referer: canonicalUrl, accept: '*/*' },
      })
      if (ar.status >= 200 && ar.status < 300 && !ar.truncated && ar.body.length > 0) {
        audioBuf = ar.body
        break
      }
    } catch {
      // Try next backup audio stream URL.
    }
  }
  if (!audioBuf) return null

  const rawStart = opts.startSeconds && opts.startSeconds > 0 ? Math.floor(opts.startSeconds) : 0
  const effectiveStart = opts.clipDuration && rawStart >= opts.clipDuration ? 0 : rawStart
  const mp3Buf = await transcodeAudioClipToMp3(audioBuf, {
    startSeconds: effectiveStart,
    maxDurationSeconds: MAX_MEDIA_CLIP_SECONDS,
    ext: picked.ext,
    signal: opts.signal,
  })
  if (!mp3Buf) return null

  return analyzeAudioBuffer(app, mp3Buf, {
    signal: opts.signal,
    startSeconds: effectiveStart,
    durationSeconds: opts.clipDuration,
    contextHint: opts.contextHint,
    geminiBaseUrl: opts.geminiBaseUrl,
    openAiBaseUrl: opts.openAiBaseUrl,
  })
}

export async function fetchBilibiliVideo(
  app: App,
  rawUrl: string,
  opts: BilibiliFetchOptions = {},
): Promise<BilibiliFetchResult | null> {
  let parsed = parseBilibiliUrl(rawUrl)
  if (!parsed) return null

  if (parsed.kind === 'short') {
    if (opts.signal?.aborted) return null
    try {
      const shortTarget = opts.shortBase
        ? `${opts.shortBase.replace(/\/+$/, '')}${new URL(parsed.url).pathname}`
        : parsed.url
      const r = await request(shortTarget, {
        signal: opts.signal,
        timeoutMs: 10_000,
        maxBytes: 256 * 1024,
        maxRedirects: 5,
      })
      let finalUrl = r.url
      if (opts.shortBase) {
        const sb = new URL(opts.shortBase)
        const fu = new URL(r.url)
        if (fu.origin === sb.origin) finalUrl = `https://www.bilibili.com${fu.pathname}${fu.search}`
      }
      const next = parseBilibiliUrl(finalUrl)
      if (!next || next.kind !== 'video') return null
      parsed = next
    } catch {
      return null
    }
  }

  const apiBase = (opts.apiBase ?? 'https://api.bilibili.com').replace(/\/+$/, '')
  const query = parsed.bvid
    ? `bvid=${encodeURIComponent(parsed.bvid)}`
    : `aid=${encodeURIComponent(String(parsed.aid))}`
  let data: any
  try {
    const vr = await request(`${apiBase}/x/web-interface/view?${query}`, {
      signal: opts.signal,
      timeoutMs: 10_000,
      maxBytes: 512 * 1024,
      headers: { referer: 'https://www.bilibili.com/', accept: 'application/json' },
    })
    if (vr.status !== 200 || vr.truncated) return null
    const vj = JSON.parse(vr.body.toString('utf8'))
    if (vj?.code !== 0 || !vj?.data || typeof vj.data !== 'object') return null
    data = vj.data
  } catch {
    return null
  }

  const bvid = typeof data.bvid === 'string' && data.bvid ? data.bvid : parsed.bvid
  const aid = data.aid !== undefined && data.aid !== null ? String(data.aid) : parsed.aid
  const title = typeof data.title === 'string' ? data.title.trim() : ''
  const desc = typeof data.desc === 'string' ? data.desc.trim() : ''
  const tname = typeof data.tname === 'string' ? data.tname.trim() : ''
  const ownerName = typeof data.owner?.name === 'string' ? data.owner.name.trim() : ''
  const pubDate = formatPubDate(data.pubdate)
  const pages = Array.isArray(data.pages) ? data.pages : []
  const pageIdx = Math.min(Math.max(0, parsed.page - 1), Math.max(0, pages.length - 1))
  const pageObj = pages[pageIdx]
  const pageNum = pages.length > 0 ? pageIdx + 1 : parsed.page
  const cid = Number(pageObj?.cid ?? data.cid) || 0
  const partTitle = pages.length > 1 && typeof pageObj?.part === 'string' ? pageObj.part.trim() : ''
  const totalDuration = Number(data.duration) > 0 ? Number(data.duration) : undefined
  const clipDuration = Number(pageObj?.duration) > 0 ? Number(pageObj.duration) : totalDuration
  const picUrl = normalizePicUrl(data.pic)

  const idPath = bvid ? `BV${bvid.slice(2)}` : `av${aid}`
  const canonicalUrl = `https://www.bilibili.com/video/${idPath}${pageNum > 1 ? `?p=${pageNum}` : ''}`

  const shouldAnalyzeAudio = opts.audioAnalysis !== false && cid > 0 && canAnalyzeAudio(app, opts) && !opts.signal?.aborted
  const [coverId, audio] = await Promise.all([
    opts.includeMedia ? saveCover(app, picUrl, canonicalUrl, opts.signal) : Promise.resolve(null),
    shouldAnalyzeAudio
      ? fetchAndAnalyzeAudio(app, apiBase, { bvid, aid, cid }, canonicalUrl, {
          startSeconds: parsed.startSeconds,
          clipDuration,
          contextHint: title,
          signal: opts.signal,
          geminiBaseUrl: opts.geminiBaseUrl,
          openAiBaseUrl: opts.openAiBaseUrl,
        })
      : Promise.resolve(null),
  ])

  const images: string[] = []
  if (coverId) images.push(coverId)

  const statParts: string[] = []
  const st = data.stat
  if (st && typeof st === 'object') {
    if (Number.isFinite(Number(st.view)) && Number(st.view) >= 0) statParts.push(`播放 ${Number(st.view).toLocaleString('en-US')}`)
    if (Number.isFinite(Number(st.danmaku)) && Number(st.danmaku) >= 0) statParts.push(`弹幕 ${Number(st.danmaku).toLocaleString('en-US')}`)
    if (Number.isFinite(Number(st.like)) && Number(st.like) >= 0) statParts.push(`点赞 ${Number(st.like).toLocaleString('en-US')}`)
    if (Number.isFinite(Number(st.coin)) && Number(st.coin) >= 0) statParts.push(`投币 ${Number(st.coin).toLocaleString('en-US')}`)
    if (Number.isFinite(Number(st.favorite)) && Number(st.favorite) >= 0) statParts.push(`收藏 ${Number(st.favorite).toLocaleString('en-US')}`)
  }

  const lines: string[] = ['B站视频']
  if (title) lines.push(`标题：${title}`)
  if (ownerName) lines.push(`UP主：${ownerName}`)
  if (tname) lines.push(`分区：${tname}`)
  if (pubDate) lines.push(`发布时间：${pubDate}`)
  if (pages.length > 1) lines.push(`分P：P${pageNum}/${pages.length}${partTitle ? ` - ${partTitle}` : ''}`)
  if (clipDuration !== undefined) lines.push(`时长：${formatClipTime(clipDuration)}`)
  if (statParts.length) lines.push(`数据：${statParts.join(' · ')}`)
  if (desc && desc !== '-') {
    const clipped = desc.length > MAX_DESC_CHARS ? desc.slice(0, MAX_DESC_CHARS) + '…' : desc
    lines.push('', '简介：', clipped)
  }
  if (audio) {
    const rangeLabel = audio.endSeconds !== undefined
      ? `${formatClipTime(audio.startSeconds)}–${formatClipTime(audio.endSeconds)}`
      : `${formatClipTime(audio.startSeconds)} 起`
    lines.push('', `音频听感（${rangeLabel}${audio.clipped ? '，截取片段' : ''}）：`, audio.text)
  }
  if (coverId) {
    lines.push('', `封面图（图片 id：${coverId}）`)
  }
  if (audio) {
    const rangeLabel = audio.endSeconds !== undefined
      ? `${formatClipTime(audio.startSeconds)}–${formatClipTime(audio.endSeconds)}`
      : `${formatClipTime(audio.startSeconds)} 起`
    lines.push(
      '',
      `说明：已获取到视频元信息${coverId ? '、封面图' : ''}，并实际听过音频片段（${rangeLabel}${audio.clipped ? '，超出部分未覆盖' : ''}）；但看不到完整动态画面，不要编造未听过或没看过的细节。`,
    )
  } else {
    lines.push(
      '',
      `说明：已获取到视频元信息${coverId ? '与封面图' : ''}，但当前未能获取或解析音频（可能当前模型不支持音频、缺少 ffmpeg 或接口受限），也看不到完整动态画面；不要编造没听过或没看过的细节。`,
    )
  }

  return {
    text: lines.join('\n'),
    images,
    url: canonicalUrl,
    summary: short(title || idPath, 30),
  }
}
