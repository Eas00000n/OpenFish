import type { PetProfile, PetStatus } from './api.ts'

// ---------- art ----------
const OUTFIT_SCENES = new Set(['anime', 'cook', 'eat', 'game_pc', 'game_tv', 'music', 'phone', 'plant', 'snack', 'sticker', 'tidy', 'window'])
const PJ_SCENES = new Set(['sleep', 'wake', 'sick', 'grumpy'])
const ALIASES: Record<string, string> = {
  game: 'game_tv', pcgame: 'game_pc', work: 'game_pc', browse: 'game_pc', read: 'window', knit: 'window', daydream: 'window',
  walk: 'window', chat: 'phone', journal: 'sticker', draw: 'sticker', drama: 'anime', nap: 'sleep', doze: 'sleep',
}

export function sceneFor(status: PetStatus | null, now = new Date(), whale = true): string {
  if (!whale) return '/art/scenes/room.webp'
  let a = status?.asleep ? 'sleep' : (status?.activity || 'room')
  a = ALIASES[a] ?? a
  if (PJ_SCENES.has(a)) return `/art/scenes/${a}-pj.webp`
  if (!OUTFIT_SCENES.has(a)) return '/art/scenes/room.webp'
  const m = now.getMonth()
  const cold = m >= 10 || m <= 2
  return `/art/scenes/${a}-${cold ? 'snowcape' : 'tophat'}.webp`
}

export const STICKERS: [string, string][] = Object.entries({
  hi: '打招呼', morning: '早安', night: '晚安', hug: '抱抱', love: '喜欢', bixin: '比心', haha: '笑死', giggle: '偷笑',
  smug: '得意', shy: '害羞', pout: '撅嘴', angry: '生气', cry: '大哭', wronged: '委屈', huh: '疑惑', shock: '震惊',
  meh: '无语', sleepy: '困', hungry: '饿', cold: '好冷', sick: '不舒服', please: '拜托', thanks: '谢谢', thumbsup: '点赞',
  roger: '收到', cheer: '加油', peek: '偷看', runaway: '溜了', slack: '摸鱼', missyou: '想你',
})
export const stickerName = (id: string) => STICKERS.find(s => s[0] === id)?.[1] ?? id
export const stickerUrl = (id: string) => `/art/stickers/${encodeURIComponent(id)}.webp`

export const isUrl = (a: string) => /^(\/|https?:|data:)/.test(a)
/** Picture of her, or '' when her avatar is an emoji (creatures other than the whale). */
export function avatarUrl(p: PetProfile | null): string {
  const a = p?.avatar
  if (!a) return '/art/avatar.webp'
  return isUrl(a) ? a : ''
}
/** The room art shows the whale girl; other creatures live in the empty room. */
export const isWhale = (p: PetProfile | null) => !!avatarUrl(p)
export const petName = (p: PetProfile | null) => p?.name || '大肥鱼'

// ---------- time ----------
const pad = (n: number) => String(n).padStart(2, '0')
export const hm = (ts: number) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }

export function dayLabel(ts: number, now = Date.now()): string {
  const d = new Date(ts), n = new Date(now)
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(n) - start(d)) / 86400000)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  if (diff < 7) return '星期' + '日一二三四五六'[d.getDay()]
  return d.getFullYear() === n.getFullYear() ? `${d.getMonth() + 1}月${d.getDate()}日` : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 60) return '刚刚'
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`
  return dayLabel(ts, now)
}

// ---------- images ----------
const MAX_SIDE = 2048

/** Downscales big photos before upload; small PNGs (screenshots, stickers) are kept as they are. */
export async function prepareImage(file: Blob): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('只能发图片')
  if (file.type === 'image/gif') return file
  const bmp = await createImageBitmap(file).catch(() => null)
  // A PNG/JPG/WebP the browser cannot open is broken; other types (e.g. HEIC) go up as they are and the server says what it takes.
  if (!bmp) {
    if (file.size < 4 * 1024 * 1024 && !/^image\/(png|jpe?g|webp)$/.test(file.type)) return file
    throw new Error('这张图片打不开，换一张试试')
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
  return await new Promise<Blob>((r, j) => c.toBlob(b => b ? r(b) : j(new Error('图片处理失败')), 'image/jpeg', 0.86))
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
