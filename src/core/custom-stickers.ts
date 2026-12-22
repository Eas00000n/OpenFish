// Hub-wide custom sticker pack stored in <hubHome>/custom-stickers.json.
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { CustomSticker, Lang } from '../types.ts'
import { t } from '../i18n/index.ts'

export const MAX_CUSTOM_STICKERS = 200
const FILE_NAME = 'custom-stickers.json'
const FILE_ID_RE = /^[\w-]{1,80}$/
const STICKER_ID_RE = /^cs_[\w-]{1,32}$/

const storePath = (hubHome: string) => join(hubHome, FILE_NAME)

function sanitizeLabel(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\[\]【】:：\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanLabel(raw: unknown): string {
  const label = sanitizeLabel(raw)
  if (!label) throw new Error(t('「{label}」不能是空的', { label: t('表情包') }))
  if ([...label].length > 20) throw new Error(t('「{label}」太长了', { label: t('表情包') }))
  return label
}

function cleanFileId(raw: unknown): string {
  const fileId = typeof raw === 'string' ? raw.trim() : ''
  if (!FILE_ID_RE.test(fileId)) throw new Error(t('「{label}」格式不对', { label: t('图片') }))
  return fileId
}

function saveAtomic(hubHome: string, items: CustomSticker[]): void {
  const file = storePath(hubHome)
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(items, null, 2), { mode: 0o600 })
  renameSync(tmp, file)
}

export function loadCustomStickers(hubHome: string): CustomSticker[] {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(storePath(hubHome), 'utf8'))
  } catch {
    return []
  }
  if (!Array.isArray(raw)) return []
  const out: CustomSticker[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const fileId = typeof rec.fileId === 'string' ? rec.fileId.trim() : ''
    const label = sanitizeLabel(rec.label)
    if (!STICKER_ID_RE.test(id) || !FILE_ID_RE.test(fileId) || !label || [...label].length > 20 || seen.has(id)) continue
    seen.add(id)
    const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : 0
    out.push({
      id,
      label,
      fileId,
      url: '/files/' + encodeURIComponent(fileId),
      createdAt,
    })
    if (out.length >= MAX_CUSTOM_STICKERS) break
  }
  return out
}

export function addCustomSticker(hubHome: string, input: { fileId: string; label: string }): CustomSticker {
  const fileId = cleanFileId(input?.fileId)
  const label = cleanLabel(input?.label)
  const list = loadCustomStickers(hubHome)
  if (list.length >= MAX_CUSTOM_STICKERS) throw new Error(t('内容太大了'))
  const item: CustomSticker = {
    id: 'cs_' + randomBytes(6).toString('hex'),
    label,
    fileId,
    url: '/files/' + encodeURIComponent(fileId),
    createdAt: Date.now(),
  }
  saveAtomic(hubHome, [...list, item])
  return item
}

export function renameCustomSticker(hubHome: string, id: string, label: string): CustomSticker | null {
  const nextLabel = cleanLabel(label)
  const list = loadCustomStickers(hubHome)
  const idx = list.findIndex((x) => x.id === id)
  if (idx < 0) return null
  const updated: CustomSticker = { ...list[idx], label: nextLabel }
  const next = list.slice()
  next[idx] = updated
  saveAtomic(hubHome, next)
  return updated
}

export function removeCustomSticker(hubHome: string, id: string): boolean {
  const list = loadCustomStickers(hubHome)
  const next = list.filter((x) => x.id !== id)
  if (next.length === list.length) return false
  saveAtomic(hubHome, next)
  return true
}

export function customStickerHint(stickers: CustomSticker[], lang: Lang): string {
  if (!stickers.length) return ''
  const top = stickers.slice(0, 24)
  if (lang === 'en') {
    return `Custom stickers you can use: ${top.map((s) => `[sticker:${s.id}] (${s.label})`).join(', ')}`
  }
  if (lang === 'ja') {
    return `使えるカスタムスタンプ：${top.map((s) => `[sticker:${s.id}]（${s.label}）`).join('、')}` // i18n-ok: model prompt hint
  }
  if (lang === 'zh-TW') {
    return `可用自訂貼圖：${top.map((s) => `[sticker:${s.id}]（${s.label}）`).join('、')}` // i18n-ok: model prompt hint
  }
  return `可用自定义表情：${top.map((s) => `[sticker:${s.id}]（${s.label}）`).join('、')}` // i18n-ok: model prompt hint
}
