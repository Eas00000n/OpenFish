// Raw model reply -> chat bubbles. Tolerant of whatever the model actually writes.
import type { Lang } from '../types.ts'
import { tFor } from '../i18n/index.ts'
import { STICKERS } from './presets/index.ts'
import './lang/index.ts'

export interface ShapeOpts { typingSpeed: number; rand: () => number; serious: boolean; drowsy: boolean; lang?: Lang; customStickers?: { id: string; label: string }[] }
export interface Shaped { bubbles: { text: string; sticker?: string; delayMs: number }[]; moodDelta: number }

// a sticker may be named by id or by its label in any of the supported languages
const BY_LABEL: Record<string, string> = {}
for (const [id, label] of Object.entries(STICKERS)) for (const l of ['zh-CN', 'zh-TW', 'en', 'ja'] as Lang[]) BY_LABEL[tFor(l, label).toLowerCase()] ??= id
const MAX_BUBBLES = 4

const MOOD_RE = /[\[【(（]\s*(?:心情|mood)\s*[:：]?\s*([+＋\-－]?\s*\d)\s*[\]】)）]/gi
const STICKER_RE = /[\[【]\s*(?:表情包|表情|貼圖|贴图|スタンプ|sticker)\s*[:：]\s*([^\]】]{1,24}?)\s*[\]】]/gi
const SPLIT_RE = /(?:\r?\n|^)[ \t]*(?:\/\/|／／)[ \t]*|[ \t]+(?:\/\/|／／)(?:[ \t]+|(?=\r?\n|$))/g
const DSML_MARK = '[\\uFF5C|]{1,2}\\s*DSML\\s*[\\uFF5C|]{1,2}'
const DSML_FC_RE = new RegExp(`<${DSML_MARK}\\s*function_calls\\b[^>]*>[\\s\\S]*?(?:</${DSML_MARK}\\s*function_calls\\s*>|$)`, 'g')
const DSML_INVOKE_RE = new RegExp(`<${DSML_MARK}\\s*invoke\\b[^>]*>[\\s\\S]*?(?:</${DSML_MARK}\\s*invoke\\s*>|$)`, 'g')
const DSML_PARAM_RE = new RegExp(`<${DSML_MARK}\\s*parameter\\b[^>]*>[\\s\\S]*?(?:</${DSML_MARK}\\s*parameter\\s*>|$)`, 'g')
const DSML_TAG_RE = new RegExp(`</?${DSML_MARK}(?:[^>]*>|$)`, 'g')

// stock openers and service-desk closers; only removed when something real is left
// zh-CN, zh-TW and English in one pattern; [简繁] where the scripts differ
const OPENERS = /^(?:好的[呀呢]?[！!，,。~～]\s*|[当當]然(?:可以|啦)?[！!，,。]\s*|[没沒][问問][题題][！!，,。]\s*|[说說]真的[，,]\s*|[话話][说說]回[来來][，,]\s*|行吧行吧[，,。]?\s*|作[为為]一[个個](?:AI|人工智[能慧])(?:助手|[语語]言模型)?[，,]\s*|(?:sure|of course|absolutely|certainly)!+\s*|(?:what a |that'?s a )?(?:great|good) question[!.,]*\s*|as an ai(?: language model| assistant)?,\s*)/i
const CLOSERS = /(?:[，,]?\s*(?:希望(?:[这這]些|[这這][个個]|以上|能|[对對]你)[^。！!\n]{0,20}(?:[帮幫]助|有用|[帮幫]到你)[^。！!\n]{0,6}|如果(?:你)?[还還]有(?:其他|什[么麼])?[^。！!\n]{0,10}(?:[问問][题題]|需要)[^。！!\n]{0,16}|有(?:什[么麼]|任何)(?:需要|[问問][题題])[^。！!\n]{0,6}(?:[随隨][时時]|[尽儘]管)[^。！!\n]{0,12})[。！!～~]*\s*)$|\s*(?:(?:i )?hope (?:this|that) helps|let me know if (?:you )?(?:need|have|want)[^.!?\n]{0,40}|feel free to (?:ask|reach out)[^.!?\n]{0,40}|(?:i'?m )?(?:always )?here (?:for you|if you need (?:me|anything))[^.!?\n]{0,20})[.!~]*\s*$/i

/** Code blocks, inline code, links and paths are swapped out while the text is cleaned, then put back. */
function protect(text: string): { text: string; restore: (s: string) => string } {
  const saved: string[] = []
  const keep = (m: string) => `\u0000${saved.push(m) - 1}\u0000`
  const out = text
    .replace(/```[\s\S]*?(?:```|$)/g, keep)
    .replace(/`[^`\n]+`/g, keep)
    .replace(/\[[^\]\n]*\]\((?:https?:\/\/|\/|\.)[^)\s]*\)/g, keep)
    .replace(/https?:\/\/[^\s，。！？、）)\]】"'<>]+/g, keep)
    .replace(/(?:~|\.{1,2})?(?:\/[\w.@+\-一-龥]+){2,}\/?|[A-Za-z]:\\[^\s，。]+/g, keep)
  const restore = (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => saved[Number(i)])
  return { text: out, restore }
}

function stripMarkdown(s: string): string {
  return s
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/__([^_\n]+)__/g, '$1')
    .replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\w)/g, '$1$2')
    .replace(/^[ \t]*[-*+•][ \t]+/gm, '')
}

const sentenceSplit = (s: string) => s.match(/[^。！？!?\n]+[。！？!?…~～]*[」』”）)]*|\n+/g)?.filter(x => x.trim()) ?? [s]

/** A single long bubble is broken at paragraphs, or failing that at sentence ends; never inside a sentence. */
function breakLong(b: string): string[] {
  if (b.length <= 120 || b.includes('\u0000')) return [b]
  const paras = b.split(/\n{2,}/).map(x => x.trim()).filter(Boolean)
  if (paras.length > 1) return paras
  if (/\n/.test(b)) return [b] // lines of a result belong together
  const parts = sentenceSplit(b)
  const want = Math.min(3, Math.ceil(b.length / 90))
  const size = b.length / want
  const out: string[] = []
  let cur = ''
  for (const p of parts) {
    if (cur && cur.length + p.length > size * 1.15 && out.length < want - 1) { out.push(cur.trim()); cur = '' }
    cur += p
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

export function shape(raw: string, o: ShapeOpts): Shaped {
  let text = (raw ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  if (/^SKIP\b/i.test(text) || /^\s*SKIP\s*[:：]/i.test(text)) return { bubbles: [], moodDelta: 0 }

  let mood = 0
  text = text.replace(MOOD_RE, (_, n: string) => { mood += Number(n.replace(/\s/g, '').replace('＋', '+').replace('－', '-')) || 0; return '' }) // i18n-ok: full-width signs
  const moodDelta = Math.max(-3, Math.min(3, mood))

  const p = protect(text)
  const safeText = p.text.includes('DSML')
    ? p.text.replace(DSML_FC_RE, '').replace(DSML_INVOKE_RE, '').replace(DSML_PARAM_RE, '').replace(DSML_TAG_RE, '')
    : p.text
  let parts = safeText.split(SPLIT_RE).map(s => s.trim()).filter(s => s && !/^\/+$/.test(s))
  const bubbles: { text: string; sticker?: string }[] = []
  for (const part of parts) {
    let sticker: string | undefined
    let t = part.replace(STICKER_RE, (_, id: string) => {
      const rawId = id.trim()
      let k: string | undefined = STICKERS[rawId] ? rawId : BY_LABEL[rawId.toLowerCase()]
      if (!k && o.customStickers?.length) {
        const low = rawId.toLowerCase()
        const cs = o.customStickers.find(x => x.id === rawId || x.label.trim().toLowerCase() === low)
        if (cs) k = cs.id
      }
      if (k && !sticker) sticker = k
      return ''
    })
    t = stripMarkdown(t).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    if (!bubbles.length) t = t.replace(OPENERS, m => (t.length > m.length + 1 ? '' : m))
    const closed = t.replace(CLOSERS, '').trim()
    if (closed.length >= 2) t = closed
    if (o.serious) sticker = undefined
    const pieces = breakLong(t)
    pieces.forEach((x, i) => bubbles.push({ text: x, sticker: i === pieces.length - 1 ? sticker : undefined }))
  }
  // a sticker alone is fine; an empty text with no sticker is not
  let out = bubbles.filter(b => b.text || b.sticker)
  if (out.length > MAX_BUBBLES) {
    const tail = out.slice(MAX_BUBBLES - 1)
    out = [...out.slice(0, MAX_BUBBLES - 1), { text: tail.map(b => b.text).filter(Boolean).join('\n'), sticker: tail.findLast(b => b.sticker)?.sticker }]
  }
  return {
    moodDelta,
    bubbles: out.map((b, i) => {
      const text = p.restore(b.text)
      return { text, ...(b.sticker ? { sticker: b.sticker } : {}), delayMs: typingDelay(text, i, o) }
    }),
  }
}

/** How long she "types" before this bubble shows. typingSpeed: characters per second (settings: 2-30, default 9). */
export function typingDelay(text: string, index: number, o: ShapeOpts): number {
  const speed = o.typingSpeed > 0 ? o.typingSpeed : 9
  const code = (text.match(/```[\s\S]*?```/g) ?? []).join('').length
  const chars = text.length - code + code * 0.15
  let ms = 350 + chars * 1000 / speed
  if (index === 0) ms *= 0.6 // the model already took a while to think
  ms *= 0.8 + o.rand() * 0.45
  if (o.drowsy) ms = ms * 1.4 + (index === 0 ? 3000 + o.rand() * 6000 : 0)
  return Math.round(Math.max(400, Math.min(o.drowsy ? 12_000 : 6000, ms)))
}
