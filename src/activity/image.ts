// Screenshots: decode, scale to the size the model sees, tiny thumbnails to tell whether anything changed.
// Pure JS (jpeg-js + zlib), no native modules.
import { inflateSync } from 'node:zlib'
import jpeg from 'jpeg-js'
import { t } from '../i18n/index.ts'

export interface Raw { width: number; height: number; data: Uint8Array } // RGBA

/** The model always gets an image that fits in this box; coordinates it returns are in that image's pixels. */
export const MODEL_W = 1280
export const MODEL_H = 800

export function decode(buf: Uint8Array, mime: string): Raw {
  if (mime === 'image/png' || (buf[0] === 0x89 && buf[1] === 0x50)) return decodePng(buf)
  const r = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 60, maxMemoryUsageInMB: 1024, tolerantDecoding: true })
  return { width: r.width, height: r.height, data: r.data }
}

export function encodeJpeg(r: Raw, quality = 72): Buffer {
  return jpeg.encode({ width: r.width, height: r.height, data: r.data }, quality).data
}

/** Size that fits in the model box, keeping the aspect ratio; never upscales. */
export function fitSize(w: number, h: number, maxW = MODEL_W, maxH = MODEL_H): { width: number; height: number } {
  const s = Math.min(1, maxW / w, maxH / h)
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) }
}

/** Area-average downscale (good enough for text on screen at ~0.5x). */
export function resize(src: Raw, width: number, height: number): Raw {
  if (width === src.width && height === src.height) return src
  const out = new Uint8Array(width * height * 4)
  const sx = src.width / width, sy = src.height / height
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(src.height, Math.floor((y + 1) * sy)))
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(src.width, Math.floor((x + 1) * sx)))
      let r = 0, g = 0, b = 0, n = 0
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * src.width + x0) * 4
        for (let xx = x0; xx < x1; xx++, i += 4) { r += src.data[i]; g += src.data[i + 1]; b += src.data[i + 2]; n++ }
      }
      const o = (y * width + x) * 4
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255
    }
  }
  return { width, height, data: out }
}

/** 48x30 grey thumbnail: enough to tell "same page, video playing" from "something new on screen". */
export function thumb(r: Raw): Uint8Array {
  const t = resize(r, 48, 30)
  const g = new Uint8Array(48 * 30)
  for (let i = 0; i < g.length; i++) g[i] = (t.data[i * 4] * 3 + t.data[i * 4 + 1] * 6 + t.data[i * 4 + 2]) / 10
  return g
}

/** 0 = identical, 1 = completely different. */
export function diff(a: Uint8Array | null, b: Uint8Array | null): number {
  if (!a || !b || a.length !== b.length) return 1
  let s = 0
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i])
  return s / a.length / 255
}

/** Model pixel -> driver pixel, exact for pixel centres: x_d = (x_m + 0.5) * W_d / W_m - 0.5. */
export function toDriver(v: number, modelSize: number, driverSize: number): number {
  const d = Math.round((v + 0.5) * (driverSize / modelSize) - 0.5)
  return Math.min(driverSize - 1, Math.max(0, d))
}
export function toModel(v: number, modelSize: number, driverSize: number): number {
  return Math.min(modelSize - 1, Math.max(0, Math.round((v + 0.5) * (modelSize / driverSize) - 0.5)))
}

export interface Frame {
  jpeg: Buffer // what the model sees (fits MODEL_W x MODEL_H)
  width: number; height: number // model image size
  driverW: number; driverH: number // screenshot size from the driver
  thumb: Uint8Array
  at: number
}

export function prepare(shot: { data: Buffer; mime: string; width: number; height: number }): Frame {
  const raw = decode(shot.data, shot.mime)
  const driverW = shot.width || raw.width, driverH = shot.height || raw.height
  const size = fitSize(raw.width, raw.height)
  const small = resize(raw, size.width, size.height)
  const isJpeg = shot.mime === 'image/jpeg' && small === raw
  return { jpeg: isJpeg ? shot.data : encodeJpeg(small), width: size.width, height: size.height, driverW, driverH, thumb: thumb(small), at: Date.now() }
}

// ---- minimal PNG decoder: 8-bit grey/RGB/RGBA/grey+alpha, palette, non-interlaced (what screenshot tools write) ----
export function decodePng(buf: Uint8Array): Raw {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let p = 8, width = 0, height = 0, depth = 0, type = 0, interlace = 0
  const idat: Uint8Array[] = []
  let palette: Uint8Array | null = null
  while (p < buf.length) {
    const len = v.getUint32(p), kind = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7])
    const body = buf.subarray(p + 8, p + 8 + len)
    if (kind === 'IHDR') { width = v.getUint32(p + 8); height = v.getUint32(p + 12); depth = buf[p + 16]; type = buf[p + 17]; interlace = buf[p + 20] }
    else if (kind === 'PLTE') palette = body
    else if (kind === 'IDAT') idat.push(body)
    else if (kind === 'IEND') break
    p += 12 + len
  }
  if (depth !== 8 || interlace) throw new Error(t('不支持的 PNG 格式'))
  const ch = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type]
  if (!ch) throw new Error(t('不支持的 PNG 格式'))
  const data = inflateSync(Buffer.concat(idat))
  const stride = width * ch
  const px = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const f = data[y * (stride + 1)], row = data.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const o = y * stride
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[o + x - ch] : 0, b = y ? px[o - stride + x] : 0, c = x >= ch && y ? px[o - stride + x - ch] : 0
      let pr = 0
      if (f === 1) pr = a
      else if (f === 2) pr = b
      else if (f === 3) pr = (a + b) >> 1
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
      px[o + x] = (row[x] + pr) & 255
    }
  }
  const out = new Uint8Array(width * height * 4)
  for (let i = 0, j = 0; i < width * height; i++, j += ch) {
    let r, g, b, al = 255
    if (type === 3) { const k = px[j] * 3; r = palette![k]; g = palette![k + 1]; b = palette![k + 2] }
    else if (ch <= 2) { r = g = b = px[j]; if (ch === 2) al = px[j + 1] }
    else { r = px[j]; g = px[j + 1]; b = px[j + 2]; if (ch === 4) al = px[j + 3] }
    out.set([r, g, b, al], i * 4)
  }
  return { width, height, data: out }
}
