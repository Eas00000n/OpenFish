// A sticker the user sends: an id ({sticker: 'hug'}) or, as the page sends it, the text 「[表情：抱抱]」.
// Stored as a sticker id on the message; the text stays the marker pets read, so the model sees it as before.
import type { Lang } from '../types.ts'
import { STICKERS } from '../life/presets/index.ts'
import { tFor } from '../i18n/index.ts'

const BY_LABEL = new Map<string, string>()
for (const [id, label] of Object.entries(STICKERS)) for (const l of ['zh-CN', 'zh-TW', 'en', 'ja'] as Lang[]) if (!BY_LABEL.has(tFor(l, label).toLowerCase())) BY_LABEL.set(tFor(l, label).toLowerCase(), id)
// i18n-ok: the markers pets and the page use, in every language
const ONLY = /^\s*[\[【]\s*(?:表情包|表情|貼圖|贴图|sticker|スタンプ)\s*[:：]\s*([^\]】]{1,16}?)\s*[\]】]\s*$/i

const idOf = (v: string): string | undefined => (Object.hasOwn(STICKERS, v) ? v : BY_LABEL.get(v.trim().toLowerCase()))

/** {text, sticker?} of a user message: a known sticker id wins; a message that is only a sticker marker becomes that sticker. */
export function userSticker(text: string, sticker: unknown): { text: string; sticker?: string } {
  const id = typeof sticker === 'string' ? idOf(sticker) : undefined
  if (id) return { text: text.trim() ? text : `[表情：${STICKERS[id]}]`, sticker: id } // i18n-ok: the marker pets read
  const m = text.match(ONLY)
  const fromText = m ? idOf(m[1]) : undefined
  return fromText ? { text, sticker: fromText } : { text }
}
