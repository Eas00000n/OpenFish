import { createHash } from 'node:crypto'
import { t } from '../i18n/index.ts'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { App, ImageRef } from '../types.ts'

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

export class FileError extends Error {}

/** Real type from the bytes; the declared mime is not trusted. */
export function sniffImage(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b.length >= 12 && str(b, 0, 4) === 'RIFF' && str(b, 8, 4) === 'WEBP') return 'image/webp'
  return null
}
const str = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n))

export function imageSize(b: Uint8Array, mime: string): { width?: number; height?: number } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  try {
    if (mime === 'image/png') return { width: v.getUint32(16), height: v.getUint32(20) }
    if (mime === 'image/gif') return { width: v.getUint16(6, true), height: v.getUint16(8, true) }
    if (mime === 'image/webp') {
      const kind = str(b, 12, 4)
      if (kind === 'VP8X') return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) }
      if (kind === 'VP8 ') return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff }
      if (kind === 'VP8L') {
        const n = v.getUint32(21, true)
        return { width: (n & 0x3fff) + 1, height: ((n >> 14) & 0x3fff) + 1 }
      }
    }
    if (mime === 'image/jpeg') {
      let i = 2
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue }
        const m = b[i + 1]
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: v.getUint16(i + 5), width: v.getUint16(i + 7) }
        i += 2 + v.getUint16(i + 2)
      }
    }
  } catch {}
  return {}
}

/** Content-addressed: the same bytes always get the same id, so a resend is byte-identical. */
export function saveFile(app: Pick<App, 'home' | 'db'>, bytes: Uint8Array, mime: string): ImageRef {
  if (bytes.length > MAX_IMAGE_BYTES) throw new FileError(t('图片太大了，最大 10 MB'))
  const real = sniffImage(bytes)
  if (!real) throw new FileError(t('这不是支持的图片格式（{mime}），只能发 PNG、JPG、GIF、WebP', { mime: mime || t('未知') }))
  const id = 'img_' + createHash('sha256').update(bytes).digest('hex').slice(0, 24)
  const old = app.db.prepare('SELECT width, height FROM files WHERE id = ?').get(id) as { width: number | null; height: number | null } | undefined
  if (old) return ref(id, old.width, old.height)
  const dir = join(app.home, 'files')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${id}.${EXT[real]}`)
  if (!existsSync(path)) writeFileSync(path, bytes)
  const { width, height } = imageSize(bytes, real)
  app.db.prepare('INSERT OR IGNORE INTO files(id, mime, size, width, height, path, ts) VALUES(?,?,?,?,?,?,?)')
    .run(id, real, bytes.length, width ?? null, height ?? null, `${id}.${EXT[real]}`, Date.now())
  return ref(id, width, height)
}

const ref = (id: string, width?: number | null, height?: number | null): ImageRef => {
  const r: ImageRef = { id, url: `/files/${id}` }
  if (width) r.width = width
  if (height) r.height = height
  return r
}

export function fileInfo(app: Pick<App, 'home' | 'db'>, id: string): (ImageRef & { mime: string; path: string }) | null {
  if (!/^[\w-]{1,80}$/.test(id)) return null
  const r = app.db.prepare('SELECT mime, width, height, path FROM files WHERE id = ?').get(id) as
    { mime: string; width: number | null; height: number | null; path: string } | undefined
  return r ? { ...ref(id, r.width, r.height), mime: r.mime, path: join(app.home, 'files', r.path) } : null
}

export function readFileRef(app: Pick<App, 'home' | 'db'>, id: string): { bytes: Uint8Array; mime: string; path: string } | null {
  const f = fileInfo(app, id)
  if (!f) return null
  try {
    return { bytes: readFileSync(f.path), mime: f.mime, path: f.path }
  } catch {
    return null
  }
}

const dataUrls = new Map<string, string>()
/** Always the same string for the same id (same bytes, same base64), which keeps the cached prefix valid. */
export function dataUrl(app: Pick<App, 'home' | 'db'>, id: string): string | null {
  const hit = dataUrls.get(id)
  if (hit) return hit
  const f = readFileRef(app, id)
  if (!f) return null
  const url = `data:${f.mime};base64,${Buffer.from(f.bytes).toString('base64')}`
  if (dataUrls.size > 64) dataUrls.delete(dataUrls.keys().next().value!)
  dataUrls.set(id, url)
  return url
}
