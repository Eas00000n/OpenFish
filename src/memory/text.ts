// i18n-prompts: word lists for search (Chinese and English stop words), not user-visible text.
// Chinese-friendly tokens without native modules: Intl.Segmenter words + CJK bigrams + single CJK chars.
// Bigrams make search independent of how well the segmenter knows a word (names like 团子 are split by it).
// Traditional characters are folded to Simplified first, so 「記得」 finds 「记得」; English words are lightly stemmed.
import { T_CHARS, S_CHARS } from './t2s.ts'

const seg = new Intl.Segmenter('zh', { granularity: 'word' })
const CJK = /[㐀-鿿豈-﫿]/
const CJK_RUN = /[㐀-鿿豈-﫿]+/g
const LATIN = /[a-z0-9]+/g

// Grams that say nothing about the topic. Kept short on purpose: idf and cohesion do the rest.
export const STOP = new Set((
  '我们 你们 他们 她们 它们 什么 怎么 这个 那个 一个 没有 不是 就是 还是 可以 觉得 知道 今天 明天 昨天 现在 时候 哈哈 嘿嘿 呜呜 ' +
  '嗯嗯 好的 真的 有点 一下 然后 因为 所以 但是 而且 如果 已经 还有 自己 我的 你的 他的 她的 的时 是不 不要 不会 好像 感觉 ' +
  '一点 么样 怎样 这样 那样 这么 那么 为什么 一样 一直 一起 还好 好吗 好啊 好吧 是吗 对吧 吗吗 啊啊 呢呢 吧吧 了吧 了吗 ' +
  '的话 起来 出来 过来 东西 事情 最近 刚才 刚刚 一会 等等 大家 别人 人家 有没 没事 不过 其实 可能 应该 还在 在吗 ' +
  '说过 说了 记得 记住 想起 告诉 问问 知道 ta 一天 这周 上周 下周 这次 上次 下次 那天 那次 哪天 ' +
  '晚上 早上 上午 下午 中午 凌晨 周末 每天 天天 今年 明年 去年 一杯 一只 一个 一家 一次 喜欢 还是 不是 我们 了一 了个 个人'
).split(/\s+/))

// English words that say nothing about the topic (single letters never count).
const STOP_EN = ('the and you your yours are was were but not with this that these those have has had for from what when where who ' +
  'how why which will would can could should just very really too also then than there here they them their she her his him ' +
  'its our ours out about into onto over some any all much many more most only even still yet again been being does did doing ' +
  'done get got gets going gonna wanna want like know think said say says tell told today tomorrow yesterday tonight morning ' +
  'evening night week weekend month year time day days now lol haha yeah yes okay ok well oh hey hmm let lets don dont didn ' +
  'isn wasn aren won can cant ill ive im youre thats whats remember forget something anything thing things ta user ' +
  'to of in on at is it me my we us so do be an or if as by up no go am oh')
  .split(/\s+/)
for (const w of STOP_EN) { STOP.add(w); STOP.add(stem(w)) }

const T2S = new Map<string, string>()
{ const t = [...T_CHARS], s = [...S_CHARS]; t.forEach((c, i) => T2S.set(c, s[i])) }
const HAS_T = new RegExp('[' + T_CHARS + ']')
/** Traditional characters folded to Simplified; Simplified text comes back unchanged. */
export function toSimplified(text: string): string {
  if (!text || !HAS_T.test(text)) return text
  let o = ''
  for (const ch of text) o += T2S.get(ch) ?? ch
  return o
}
/** Very light English stemming so cat/cats, bake/baking/baked, study/studies meet. */
export function stem(w: string): string {
  if (w.length <= 3 || !/^[a-z]+$/.test(w)) return w
  let x = w
  if (x.endsWith('ies')) x = x.slice(0, -3) + 'i'
  else if (x.endsWith('ing') && x.length > 5) x = x.slice(0, -3).replace(/([^aeiouls])\1$/, '$1')
  else if (x.endsWith('ed') && x.length > 4) x = x.slice(0, -2).replace(/([^aeiouls])\1$/, '$1')
  else if (/(?:ch|sh|x|ss)es$/.test(x)) x = x.slice(0, -2)
  else if (x.endsWith('s') && !/(?:ss|us)$/.test(x) && !/^(?:this|basis|crisis|analysis|tennis|series|always|perhaps)$/.test(x)) x = x.slice(0, -1)
  if (x.length > 3) x = x.replace(/e$/, '').replace(/y$/, 'i')
  return x
}
const englishWord = (w: string) => /^[a-z]+$/.test(w)

export interface Tokens { w: string[]; g: string[]; u: string[] }

/** Unique terms for overlap scoring. The BM25 chunk index also needs term frequencies. */
export function tokenize(text: string, maxChars = 4000, frequencies = false): Tokens {
  const t = toSimplified((text || '').slice(0, maxChars).toLowerCase()).replace(/[’']s\b/g, '').replace(/[’']/g, '')
  const w: string[] = [], g: string[] = [], u: string[] = []
  for (const s of seg.segment(t)) {
    if (!s.isWordLike) continue
    const x = s.segment
    if (x.length >= 2 && CJK.test(x) && !/[^\u3400-\u9fff\uf900-\ufaff]/.test(x)) w.push(x)
  }
  for (const m of t.match(LATIN) || []) if (m.length >= 2) w.push(englishWord(m) ? stem(m) : m)
  for (const run of t.match(CJK_RUN) || []) {
    for (const ch of run) u.push(ch)
    for (let i = 0; i + 1 < run.length; i++) g.push(run.slice(i, i + 2))
  }
  return frequencies ? { w, g, u } : { w: [...new Set(w)], g: [...new Set(g)], u: [...new Set(u)] }
}

/** Terms used to compare two short texts: bigrams + latin/number words, minus stop grams. */
export function gramSet(text: string): Set<string> {
  const t = tokenize(text)
  const out = new Set<string>()
  for (const x of t.g) if (!STOP.has(x)) out.add(x)
  for (const x of t.w) if (!CJK.test(x) && !STOP.has(x)) out.add(x)
  return out
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let n = 0
  for (const x of a) if (b.has(x)) n++
  return n / (a.size + b.size - n)
}

/** Share of a's terms that also occur in b. */
export function coverage(a: Set<string>, b: Set<string>): number {
  if (!a.size) return 0
  let n = 0
  for (const x of a) if (b.has(x)) n++
  return n / a.size
}

export function clip(s: string, n: number): string {
  const t = (s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

/** Tolerant JSON: code fences, text around it, trailing commas, full-width quotes/colons outside strings. */
export function parseJsonLoose(raw: string): any {
  if (!raw) return null
  let s = raw.replace(/```(?:json)?/gi, '').trim()
  const a = s.indexOf('{'), b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  s = s.slice(a, b + 1)
  try { return JSON.parse(s) } catch {}
  const fixed = s.replace(/[“”]/g, '"').replace(/：(?=\s*["\[{\d-])/g, ':').replace(/，(?=\s*")/g, ',')
    .replace(/,\s*([}\]])/g, '$1').replace(/\/\/[^\n"]*\n/g, '\n')
  try { return JSON.parse(fixed) } catch { return null }
}

/** FTS5 MATCH expression: OR of quoted terms (each term is already a single unicode61 token). */
export function ftsQuery(terms: string[]): string {
  return terms.filter(t => /^[\p{L}\p{N}_]+$/u.test(t)).map(t => `"${t}"`).join(' OR ')
}
