// A sticker the user sends: an id ({sticker: 'hug'}) or, as the page sends it, the text 「[表情：抱抱]」.
// Stored as a sticker id on the message; the text stays the marker pets read, so the model sees it as before.
import type { CustomSticker, Lang } from '../types.ts'
import { STICKERS } from '../life/presets/index.ts'
import { tFor } from '../i18n/index.ts'

const BY_LABEL = new Map<string, string>()
for (const [id, label] of Object.entries(STICKERS)) for (const l of ['zh-CN', 'zh-TW', 'en', 'ja'] as Lang[]) if (!BY_LABEL.has(tFor(l, label).toLowerCase())) BY_LABEL.set(tFor(l, label).toLowerCase(), id)
// i18n-ok: the markers pets and the page use, in every language
const ONLY = /^\s*[\[【]\s*(?:表情包|表情|貼圖|贴图|sticker|スタンプ)\s*[:：]\s*([^\]】]{1,24}?)\s*[\]】]\s*$/i

const idOf = (v: string): string | undefined => (Object.hasOwn(STICKERS, v) ? v : BY_LABEL.get(v.trim().toLowerCase()))

const customOf = (v: string, customStickers?: CustomSticker[]): CustomSticker | undefined => {
  if (!customStickers?.length) return undefined
  const trimmed = v.trim()
  if (!trimmed) return undefined
  const low = trimmed.toLowerCase()
  return customStickers.find((cs) => cs.id === trimmed || cs.label.trim().toLowerCase() === low)
}

/** {text, sticker?} of a user message: a known sticker id wins; a message that is only a sticker marker becomes that sticker. */
export function userSticker(text: string, sticker: unknown, customStickers?: CustomSticker[]): { text: string; sticker?: string } {
  if (typeof sticker === 'string') {
    const id = idOf(sticker)
    if (id) return { text: text.trim() ? text : `[表情：${STICKERS[id]}]`, sticker: id } // i18n-ok: the marker pets read
    const cs = customOf(sticker, customStickers)
    if (cs) return { text: text.trim() ? text : `[表情：${cs.label}]`, sticker: cs.id } // i18n-ok: the marker pets read
  }
  const m = text.match(ONLY)
  if (m) {
    const fromText = idOf(m[1])
    if (fromText) return { text, sticker: fromText }
    const cs = customOf(m[1], customStickers)
    if (cs) return { text, sticker: cs.id }
  }
  return { text }
}
