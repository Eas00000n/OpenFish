// Who says something, decided without a model call: mentions, names, replies, questions to everybody, topic,
// talkativeness, sleep, how recently someone spoke, and a seeded dice roll. Plus the cheap text checks the room
// needs (near-duplicates, "as X said", summaries) and how a pair of pets slowly gets to know each other.
import type { Relation } from './store.ts'

export type Why = 'mentioned' | 'replied' | 'named' | 'everyone' | 'topic' | 'continuing' | 'woken' | 'react' | 'chatter' | 'resume'
export interface Cand {
  id: string
  names: string[] // display name first, then nicknames
  talk: number // 0..1 how chatty she is
  interests: string[] // words and short phrases she cares about
  asleep: boolean
  energy: number // 0..100
  lastSpokeAt: number // in this room, 0 = never
  kid: boolean
}
export interface Incoming {
  text: string
  mentions: string[] // pet ids
  replyToFrom?: string // author of the message it replies to
  images: number
  continuing?: string // the pet who was just talking with the user
}
export interface Speaker { id: string; why: Why[]; delay: number }
export interface Plan { speakers: Speaker[]; sticker?: { id: string; sticker: string }; stop?: boolean }

const LOW = /^[\s\p{P}\p{S}]*(?:哈+|嘿+|呵+|嗯+|哦+|噢+|喔+|啊+|好的?|行吧?|可以|ok(?:ay)?|k|lol|lmao|haha+|hh+|233+|xs|笑死|草|6+)?[\s\p{P}\p{S}]*$/iu
const EVERYONE = /你们|大家|各位|有没有人|有人(?:知道|吗|在)|谁(?:知道|想|要|有|会|去|来)|都来|一起来|everyone|everybody|you guys|y'?all|anyone|all of you|guys\b/i
const QUESTION = /[?？]|吗\s*$|呢\s*$|怎么|为什么|为啥|咋|啥|什么|哪|几[个点时]|what|how|why|who|where|when|which|should/i
const ROMANCE = /恋爱|谈恋爱|喜欢你|爱你|亲亲|亲一下|么么哒|抱抱我|约会|表白|暧昧|男朋友|女朋友|男友|女友|老公|老婆|结婚|上床|做爱|性感|涩涩|色色|开车|黄段子|sexy|kiss|make out|date me|boyfriend|girlfriend|marry me|\bsex|nsfw|horny|nudes?/i
const STOP = /^\s*(?:你们)?(?:都)?(?:先)?(?:别|不要|不许)(?:聊|说|吵|刷屏)了?|闭嘴|安静点?|停一下|停下|别吵了?|(?:好|太|真)吵|^\s*(?:stop|shut up|be quiet|quiet|enough)\b/i
const JOKE = /哈哈|笑死|233|hhh|xswl|lol|lmao|haha|😂|🤣/i

export const isLow = (s: string) => s.length <= 8 && LOW.test(s)
export const isRomantic = (s: string) => ROMANCE.test(s)
export const asksToStop = (s: string) => s.trim().length <= 14 && STOP.test(s)
export const isQuestion = (s: string) => QUESTION.test(s)
export const toEveryone = (s: string) => EVERYONE.test(s)

const latin = (s: string) => /^[\x00-\x7f]+$/.test(s)
/** Is one of her names in the text? Latin names only as whole words; one-character names never count. */
export function named(text: string, names: string[]): boolean {
  const low = text.toLowerCase()
  return names.some((n) => {
    if (!n || [...n].length < 2) return false
    if (!latin(n)) return text.includes(n)
    return new RegExp(`(^|[^a-z])${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(low)
  })
}

/** Nicknames people actually use: 大肥鱼 -> 肥鱼, 鱼鱼; "Big Fat Fish" -> fish. */
export function nicknames(name: string): string[] {
  const n = name.trim()
  if (!n) return []
  const out = [n]
  if (latin(n)) {
    const words = n.split(/\s+/)
    if (words.length > 1 && words.at(-1)!.length >= 3) out.push(words.at(-1)!)
  } else {
    const chars = [...n]
    if (chars.length >= 3 && /^[大小阿老]/.test(n)) out.push(chars.slice(1).join(''))
    if (chars.length >= 2) out.push(chars.at(-1)! + chars.at(-1)!)
  }
  return [...new Set(out)]
}

const bigrams = (s: string) => {
  const t = s.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
  const out = new Set<string>()
  for (let i = 0; i + 1 < t.length; i++) out.add(t.slice(i, i + 2))
  return out
}
/** 0..1: how much the text touches what she cares about. */
export function topicScore(text: string, interests: string[]): number {
  if (!interests.length || !text) return 0
  const low = text.toLowerCase()
  let hits = 0
  for (const w of interests) if (w.length >= 2 && low.includes(w.toLowerCase())) hits++
  return Math.min(1, hits * 0.5)
}

/** Talkativeness: a stable per-pet base, nudged by what her persona says about her. */
export function talkativeness(seed: number, persona: string): number {
  let t = 0.35 + (seed % 1000) / 1000 * 0.4
  if (/话多|话痨|外向|活泼|热情|爱聊|叽叽喳喳|吵|chatty|talkative|outgoing/i.test(persona)) t += 0.15
  if (/安静|内向|高冷|话少|社恐|慢热|懒得说|quiet|shy|reserved/i.test(persona)) t -= 0.15
  return Math.max(0.1, Math.min(0.95, t))
}

/** Human pause before she starts typing. */
function readDelay(c: Cand, rand: () => number, i: number): number {
  let d = 1200 + rand() * 2800
  if (rand() < 0.15) d += 5000 + rand() * 20_000 // phone was in her pocket
  if (c.energy < 25) d *= 1.5
  if (c.asleep) d = 30_000 + rand() * 90_000
  if (i > 0) d += 1500 + rand() * 6000 * i
  return Math.round(d)
}

export function stickerFor(text: string, rand: () => number): string {
  if (JOKE.test(text) || /^[哈h]+$/i.test(text.trim())) return rand() < 0.6 ? 'haha' : 'giggle'
  if (/晚安|good ?night|gn\b/i.test(text)) return 'night'
  if (/早安|早上好|^早|morning/i.test(text)) return 'morning'
  if (/谢|thank|thx/i.test(text)) return 'thanks'
  if (/[?？]/.test(text)) return 'huh'
  if (/好的|ok|行|收到|可以/i.test(text)) return rand() < 0.5 ? 'roger' : 'thumbsup'
  return ['thumbsup', 'peek', 'giggle'][Math.floor(rand() * 3)]
}

/** The user said something: who answers, after how long. */
export function planAnswer(inc: Incoming, cands: Cand[], rand: () => number, now: number): Plan {
  if (asksToStop(inc.text) && !inc.images) return { speakers: [], stop: true }
  const romance = isRomantic(inc.text)
  const ok = cands.filter((c) => !(c.kid && romance))
  if (!ok.length) return { speakers: [] }
  const addressedWhy = (c: Cand): Why[] => {
    const w: Why[] = []
    if (inc.mentions.includes(c.id)) w.push('mentioned')
    if (inc.replyToFrom === c.id) w.push('replied')
    if (!w.length && named(inc.text, c.names)) w.push('named')
    return w
  }
  const score = (c: Cand) => {
    let s = 0.25 + 0.45 * c.talk + 0.6 * topicScore(inc.text, c.interests) + (inc.continuing === c.id ? 0.5 : 0) + (inc.images ? 0.1 : 0) + rand() * 0.35
    if (c.asleep) s *= 0.12
    if (c.energy < 25) s *= 0.6
    if (c.lastSpokeAt && now - c.lastSpokeAt < 90_000 && inc.continuing !== c.id) s *= 0.85
    return s
  }
  const make = (list: { c: Cand; why: Why[] }[]): Speaker[] =>
    list.map(({ c, why }, i) => ({ id: c.id, why: c.asleep ? [...why, 'woken'] : why, delay: readDelay(c, rand, i) }))

  const addressed = ok.map((c) => ({ c, why: addressedWhy(c) })).filter((x) => x.why.length)
  if (addressed.length) {
    const extra = ok.filter((c) => !addressed.some((a) => a.c.id === c.id) && !c.asleep)
      .find((c) => rand() < 0.08 + 0.17 * c.talk + 0.2 * topicScore(inc.text, c.interests))
    return { speakers: make([...addressed, ...(extra ? [{ c: extra, why: ['topic' as Why] }] : [])]) }
  }

  const ranked = ok.map((c) => ({ c, s: score(c) })).sort((a, b) => b.s - a.s)
  if (isLow(inc.text) && !inc.images) {
    const r = rand()
    const top = ranked.find((x) => !x.c.asleep)
    if (!top || r < 0.3) return { speakers: [] }
    if (r < 0.7) return { speakers: [], sticker: { id: top.c.id, sticker: stickerFor(inc.text, rand) } }
    return { speakers: make([{ c: top.c, why: [inc.continuing === top.c.id ? 'continuing' : 'topic'] }]) }
  }

  if (toEveryone(inc.text)) {
    const picked = ranked.filter(({ c }) => rand() < (c.asleep ? 0.05 : 0.3 + 0.5 * c.talk + 0.3 * topicScore(inc.text, c.interests)))
    if (!picked.length) picked.push(ranked[0])
    return { speakers: make(picked.map(({ c }) => ({ c, why: ['everyone'] }))) }
  }

  const out = [ranked[0]]
  const q = isQuestion(inc.text)
  if (ranked[1] && !ranked[1].c.asleep && rand() < 0.5 * (ranked[1].s / ranked[0].s) * (q ? 1 : 0.75)) out.push(ranked[1])
  if (out.length === 2 && ranked[2] && !ranked[2].c.asleep && rand() < 0.1) out.push(ranked[2])
  return { speakers: make(out.map(({ c }) => ({ c, why: [inc.continuing === c.id ? 'continuing' : 'topic'] as Why[] }))) }
}

/**
 * A pet just said something: does another one react? budget (0..1, or higher in lively spectator mode) shrinks
 * with every pet-to-pet step and is reset when the user speaks, so chains die out by themselves.
 */
export function planReaction(m: { from: string; text: string; mentions: string[]; sticker?: string }, cands: Cand[], rel: (a: string, b: string) => Relation,
  budget: number, rand: () => number, kidHere: boolean, opts?: { lively?: boolean }): { id: string; why: Why[]; delay: number; sticker?: string } | null {
  if (budget <= 0.05) return null
  const lively = !!opts?.lively
  const romance = isRomantic(m.text)
  const order = cands.filter((c) => c.id !== m.from && !(c.kid && romance))
    .map((c) => ({ c, r: rand() + (lively && c.lastSpokeAt ? 0.15 : 0) }))
    .sort((a, b) => a.r - b.r).map((x) => x.c)
  for (const c of order) {
    const addressed = m.mentions.includes(c.id) || named(m.text, c.names)
    if (c.asleep && !addressed) continue
    const r = rel(m.from, c.id)
    const p = lively
      ? (addressed ? Math.min(0.98, 0.75 + 0.25 * budget)
          : Math.min(0.95, budget * (0.42 + 0.28 * c.talk + 0.25 * r.banter + 0.1 * Math.max(0, r.warmth) + 0.25 * topicScore(m.text, c.interests) + (isQuestion(m.text) ? 0.12 : 0))))
      : (addressed ? 0.55 + 0.4 * budget
          : budget * (0.06 + 0.22 * c.talk + 0.25 * r.banter + 0.1 * Math.max(0, r.warmth) + 0.3 * topicScore(m.text, c.interests) + (isQuestion(m.text) ? 0.08 : 0)))
    if (rand() >= p) continue
    const delay = lively ? Math.round(1200 + rand() * 2600) : readDelay(c, rand, 0) + 800
    if (!addressed && !m.sticker && JOKE.test(m.text) && rand() < (lively ? 0.12 : 0.35)) return { id: c.id, why: ['react'], delay, sticker: stickerFor(m.text, rand) }
    if (romance && kidHere && !addressed) continue
    return { id: c.id, why: addressed ? ['mentioned'] : ['react'], delay }
  }
  return null
}

// ---- text checks ----
const norm = (s: string) => s.toLowerCase().replace(/\[(?:表情包|表情|sticker)[:：][^\]]*\]/gi, '').replace(/[\s\p{P}\p{S}]/gu, '')
/** 0..1 similarity of two chat lines (character bigrams). */
export function similarity(a: string, b: string): number {
  const x = norm(a), y = norm(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const A = bigrams(x), B = bigrams(y)
  let inter = 0
  for (const g of A) if (B.has(g)) inter++
  return inter / (A.size + B.size - inter || 1)
}
const LAUGH = /^(?:哈+|嘿+|嘻+|h+|233+|lol|lmao|haha+|xs|笑死)$/i
/** Says the same as one of the others just did. Laughing together is fine; two 「嗯嗯」 in a row is an echo. */
export function nearDuplicate(text: string, others: string[]): boolean {
  const x = norm(text)
  if (!x || LAUGH.test(x)) return false
  return others.some((o) => {
    const y = norm(o)
    if (!y) return false
    if (x.length <= 3 || y.length <= 3) return x === y
    return similarity(x, y) >= 0.55 || (x.length >= 6 && (y.includes(x) || (x.includes(y) && y.length >= x.length * 0.7)))
  })
}

const ECHO_LEAD = /^(?:(?:我也?|me too[,!.]?\s*)?(?:同意|赞同|附议|认同|同上|\+1)(?:楼上)?(?:[^，,。！!？?\n]{0,12}(?:说的|的看法|的话|的观点))?[，,。！!~～\s]*|(?:就像|正如|如同|跟)[^，,。\n]{1,12}(?:说的|所说|讲的)(?:那样|一样)?[，,\s]*|楼上(?:说得对|说的对|\+1)[，,。！!\s]*|as \w+ (?:said|mentioned)[,.]?\s*|(?:i )?agree with \w+[,.!]?\s*|like \w+ said[,.]?\s*|what \w+ said[,.!]?\s*)/i
const SUMMARY = /^(?:总结一下|综上|总的来说|总而言之|所以大家|大家说的都|大家的意思|to sum up|in summary|so to summari[sz]e|overall,)/i

/** Drops "as X said" openers, summaries and speaker tags the model may have copied from the transcript. '' = drop the bubble. */
export function cleanBubble(text: string, names: string[]): string {
  let t = text.trim()
  const tag = t.match(/^\s*[\[【［]([^\]】］:：]{1,16})[\]】］]\s*[:：]?\s*/)
  if (tag && (names.includes(tag[1].trim()) || /^(?:你自己|我|me|you)$/i.test(tag[1].trim()))) t = t.slice(tag[0].length)
  if (SUMMARY.test(t)) return ''
  const stripped = t.replace(ECHO_LEAD, '')
  if (stripped !== t && !norm(stripped)) return ''
  return stripped.trim()
}

// ---- relations ----
const TEASE = /才不|笨|傻|切[，,。！!～~\s]|就你|你才|哼|略略|呵呵|菜|不服|有本事|你行你上|dumb|silly|whatever|nerd|loser|as if|you wish/i
const WARM = /哈哈|笑死|对对|好耶|可爱|抱抱|太好了|么么|厉害|佩服|懂你|haha|lol|love|cute|yay|nice|same/i
const COLD = /烦|讨厌|无聊|闭嘴|滚|懒得理|annoying|shut up|boring|go away/i
const BORING = /^(?:(.)\1+|什么|怎么|这个|那个|就是|还是|一下|可以|不是|没有|我们|你们|他们|知道|觉得|today|really|about|there|their|would|could|think)$/i

/** Words both said in one exchange, 3+ characters (or a 5+ letter word): candidates for an inside joke. */
export function sharedBits(a: string, b: string): string[] {
  const out = new Set<string>()
  for (const w of a.toLowerCase().match(/[a-z]{5,}/g) ?? []) if (b.toLowerCase().includes(w) && !BORING.test(w)) out.add(w)
  const runs = a.match(/[㐀-鿿]{3,}/g) ?? []
  for (const r of runs)
    for (let len = Math.min(6, r.length); len >= 3; len--)
      for (let i = 0; i + len <= r.length; i++) {
        const piece = r.slice(i, i + len)
        if (b.includes(piece) && !BORING.test(piece) && ![...out].some((o) => o.includes(piece))) out.add(piece)
      }
  return [...out].slice(0, 3)
}

/** One pet answered another: they get to know each other a little (warmth, banter, inside jokes). */
export function growRelation(r: Relation, said: string, to: string, now: number): Relation {
  const tease = TEASE.test(said), warm = WARM.test(said), cold = COLD.test(said)
  const jokes = r.jokes.map((j) => ({ ...j }))
  for (const w of sharedBits(said, to)) {
    const j = jokes.find((x) => x.w === w)
    if (j) j.c++
    else jokes.push({ w, c: 1 })
  }
  jokes.sort((a, b) => b.c - a.c)
  return {
    ...r,
    n: r.n + 1,
    banter: Math.max(0, Math.min(1, r.banter * 0.98 + (tease ? 0.08 : 0) + (warm ? 0.02 : 0))),
    warmth: Math.max(-1, Math.min(1, r.warmth * 0.99 + (warm ? 0.05 : 0) - (cold ? 0.1 : 0) + 0.01)),
    jokes: jokes.slice(0, 8),
    updatedAt: now,
  }
}
