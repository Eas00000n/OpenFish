import type { PetProfile } from './api.ts'
import { t, tk } from './i18n.ts'

export const STICKERS: [string, string][] = Object.entries({
  hi: tk('打招呼'), morning: tk('早安'), night: tk('晚安'), hug: tk('抱抱'), love: tk('喜欢'), bixin: tk('比心'), haha: tk('笑死'), giggle: tk('偷笑'),
  smug: tk('得意'), shy: tk('害羞'), pout: tk('撅嘴'), angry: tk('生气'), cry: tk('大哭'), wronged: tk('委屈'), huh: tk('疑惑'), shock: tk('震惊'),
  meh: tk('无语'), sleepy: tk('困'), hungry: tk('饿'), cold: tk('好冷'), sick: tk('不舒服'), please: tk('拜托'), thanks: tk('谢谢'), thumbsup: tk('点赞'),
  roger: tk('收到'), cheer: tk('加油'), peek: tk('偷看'), runaway: tk('溜了'), slack: tk('摸鱼'), missyou: tk('想你'),
})
/** The name in the page language (the zh-CN one is the key, and what she writes as 【表情：…】). */
export const stickerName = (id: string) => { const n = STICKERS.find(s => s[0] === id)?.[1]; return n ? t(n) : id }
/** The pictures have Chinese lettering; for English readers the alt text says what it means. */
export const stickerAlt = (id: string) => t('表情：{name}', { name: stickerName(id) })
export const stickerUrl = (id: string, p?: PetProfile | null) =>
  `${isHakimi(p ?? null) ? '/art/hakimi/stickers' : '/art/stickers'}/${encodeURIComponent(id)}.webp`

export const isUrl = (a: string) => /^(\/|https?:|data:)/.test(a)
/** Picture of her, or '' when her avatar is an emoji (creatures other than the whale/hakimi). */
export function avatarUrl(p: PetProfile | null): string {
  const a = p?.avatar
  if (!a) return '/art/avatar.webp'
  return isUrl(a) ? a : ''
}
const WHALE_SPECIES = /^(dafeifish|大肥鱼|大肥魚|big fat fish|whale|whale girl|鲸鱼|鯨魚|大鲸鱼|大鯨魚|小鲸鱼|小鯨魚|鲸鱼女孩|鯨魚女孩|小鱼|小魚|鱼|魚|ビッグファットフィッシュ|おデブ魚)$/i
const HAKIMI_SPECIES = /^(hakimi|哈基米|ハキミ)$/i
type ExplicitRoomStyle = 'dafeifish' | 'hakimi' | 'none'
const explicitRoomStyle = (p: PetProfile | null): ExplicitRoomStyle | undefined => {
  const rs = (p as (PetProfile & { roomStyle?: ExplicitRoomStyle }) | null)?.roomStyle
  return rs === 'dafeifish' || rs === 'hakimi' || rs === 'none' ? rs : undefined
}
export const isHakimi = (p: PetProfile | null): boolean => {
  if (!p) return false
  const rs = explicitRoomStyle(p)
  if (rs) return rs === 'hakimi'
  const av = (p.avatar ?? '').trim()
  if (av.startsWith('/art/hakimi/')) return true
  if (av === '/art/avatar.webp' || av.startsWith('/art/avatars/')) return false
  if (av && !isUrl(av)) return false
  const sp = (p.species ?? '').trim()
  return !!sp && HAKIMI_SPECIES.test(sp)
}
/** The room art shows the illustrated whale girl; custom characters can also opt into the whale room via its avatar/room style. */
export const isWhale = (p: PetProfile | null) => {
  if (!p) return true
  const rs = explicitRoomStyle(p)
  if (rs) return rs === 'dafeifish'
  if (isHakimi(p)) return false
  const av = (p.avatar ?? '').trim()
  if (av === '/art/avatar.webp' || av.startsWith('/art/avatars/')) return true
  if (av && !isUrl(av)) return false
  const sp = (p.species ?? '').trim()
  if (sp && !WHALE_SPECIES.test(sp)) return false
  return !!avatarUrl(p)
}
export const characterOf = (p: PetProfile | null): 'whale' | 'hakimi' | 'other' =>
  isHakimi(p) ? 'hakimi' : isWhale(p) ? 'whale' : 'other'
export const petName = (p: PetProfile | null) => p?.name || t('大肥鱼')

// ---------- time (in the page language) ----------
export { ago, dayLabel, hm } from './i18n.ts'

// ---------- images ----------
const MAX_SIDE = 2048

/** Downscales big photos before upload; small PNGs (screenshots, stickers) are kept as they are. */
export async function prepareImage(file: Blob): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error(t('只能发图片'))
  if (file.type === 'image/gif') return file
  const bmp = await createImageBitmap(file).catch(() => null)
  // A PNG/JPG/WebP the browser cannot open is broken; other types (e.g. HEIC) go up as they are and the server says what it takes.
  if (!bmp) {
    if (file.size < 4 * 1024 * 1024 && !/^image\/(png|jpe?g|webp)$/.test(file.type)) return file
    throw new Error(t('这张图片打不开，换一张试试'))
  }
  const big = Math.max(bmp.width, bmp.height)
  if (big <= MAX_SIDE && file.type === 'image/png' && file.size < 1.5 * 1024 * 1024) { bmp.close(); return file }
  if (big <= MAX_SIDE && file.size < 600 * 1024 && file.type !== 'image/png') { bmp.close(); return file }
  const k = Math.min(1, MAX_SIDE / big)
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k)
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const out = await new Promise<Blob | null>(r => c.toBlob(r, 'image/webp', 0.86))
  if (out && out.type === 'image/webp') return out
  return await new Promise<Blob>((r, j) => c.toBlob(b => b ? r(b) : j(new Error(t('图片处理失败'))), 'image/jpeg', 0.86))
}

// ---------- local videos -> timestamped storyboard image ----------
const MAX_VIDEO_FALLBACK_BYTES = 100 * 1024 * 1024
const VIDEO_EXT_RE = /\.(mp4|m4v|webm|mov|mkv|avi|flv|wmv|ogv|3gp|ts)$/i

export const isVideoFile = (f: File): boolean =>
  f.type.startsWith('video/') || VIDEO_EXT_RE.test(f.name)

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  return `${m}:${String(r).padStart(2, '0')}`
}

export interface PreparedVideo {
  blob: Blob
  duration: number
  frames: number
  cols: number
  rows: number
  name: string
}

type StoryboardFallback = (file: File) => Promise<{ blob: Blob; duration: number; frames: number; cols: number; rows: number }>

function waitVideoEvent(video: HTMLVideoElement, ev: 'loadedmetadata' | 'seeked', timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeoutMs)
    const onOk = () => { cleanup(); resolve() }
    const onErr = () => { cleanup(); reject(new Error('video error')) }
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener(ev, onOk)
      video.removeEventListener('error', onErr)
    }
    video.addEventListener(ev, onOk, { once: true })
    video.addEventListener('error', onErr, { once: true })
  })
}

async function extractVideoStoryboardLocal(file: File): Promise<{ blob: Blob; duration: number; frames: number; cols: number; rows: number }> {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  try {
    const metaReady = waitVideoEvent(video, 'loadedmetadata', 8000)
    video.src = url
    await metaReady
    const duration = video.duration
    const vw = video.videoWidth
    const vh = video.videoHeight
    if (!Number.isFinite(duration) || duration <= 0 || vw <= 0 || vh <= 0) throw new Error('invalid video metadata')

    const frames = duration < 3 ? 4 : duration > 60 ? 9 : 6
    const cols = frames === 4 ? 2 : 3
    const rows = frames === 9 ? 3 : 2
    const pad = 4
    let cellW = Math.min(420, vw)
    let cellH = Math.round((cellW * vh) / vw)
    if (cellH > 640) {
      cellH = 640
      cellW = Math.max(120, Math.round((cellH * vw) / vh))
    }

    const canvas = document.createElement('canvas')
    canvas.width = cols * cellW + (cols + 1) * pad
    canvas.height = rows * cellH + (rows + 1) * pad
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    const start = duration * 0.08
    const end = duration * 0.92
    for (let i = 0; i < frames; i++) {
      const ts = start + ((end - start) * i) / (frames - 1)
      const safeTs = Math.min(Math.max(0.05, ts), Math.max(0.05, duration - 0.05))
      const seekReady = waitVideoEvent(video, 'seeked', 3000)
      video.currentTime = safeTs
      await seekReady
      const col = i % cols
      const row = Math.floor(i / cols)
      const x = pad + col * (cellW + pad)
      const y = pad + row * (cellH + pad)
      ctx.drawImage(video, x, y, cellW, cellH)

      const label = formatDuration(safeTs)
      ctx.font = '600 13px system-ui, -apple-system, sans-serif'
      const tw = ctx.measureText(label).width
      const bx = x + 6
      const by = y + 6
      const bw = tw + 10
      const bh = 20
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)'
      ctx.beginPath()
      ctx.roundRect(bx, by, bw, bh, 5)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, bx + 5, by + bh / 2 + 0.5)
    }

    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/jpeg', 0.85),
    )
    return { blob, duration, frames, cols, rows }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

/** Converts a local video into a timestamped storyboard JPEG; falls back to backend ffmpeg if the browser cannot decode it. */
export async function prepareVideo(file: File, serverFallback?: StoryboardFallback): Promise<PreparedVideo> {
  try {
    const res = await extractVideoStoryboardLocal(file)
    return { ...res, name: file.name || 'video' }
  } catch {
    if (serverFallback && file.size <= MAX_VIDEO_FALLBACK_BYTES) {
      const res = await serverFallback(file)
      return { ...res, name: file.name || 'video' }
    }
    throw new Error(t('这个视频打不开，试试转成 MP4 或限制在 100 MB 以内'))
  }
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
export const coarsePointer = () => matchMedia('(pointer: coarse)').matches

/** Brings el to the top of the pane that scrolls it, and moves nothing else (scrollIntoView also shifts every clipped ancestor, even the window). */
export function revealInPane(el: Element | null, gap = 12) {
  for (let p = el?.parentElement; el && p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) {
      p.scrollTo({ top: p.scrollTop + el.getBoundingClientRect().top - p.getBoundingClientRect().top - gap, behavior: reducedMotion() ? 'auto' : 'smooth' })
      return
    }
  }
}
