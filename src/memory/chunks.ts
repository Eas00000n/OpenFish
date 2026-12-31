// Character budget for a 2K context. An available tokenizer enforces the exact limit too.
export const INPUT_LIMIT = 2400
const TOKEN_LIMIT = 2048 - 2 // leave room for special tokens
const OVERLAP = 80 // context on each side of an internal cut
export const PREFIX_LIMIT = 2000 // UTF-16 code units per user-supplied prefix
export const QUERY_LIMIT = 1200 // maximum searchable word length, also bounds lexical overlap

/** HTTP overflow fallback. Newlines separate independent passages without overlap. */
export function bisect(text: string): [string, string] {
  const mid = Math.floor(text.length / 2)
  let newline = -1
  for (const m of text.matchAll(/[\r\n]+/g)) {
    if (m.index && m.index + m[0].length < text.length &&
      (newline < 0 || Math.abs(m.index - mid) < Math.abs(newline - mid))) newline = m.index
  }
  if (newline >= 0) return [text.slice(0, newline), text.slice(newline)]
  let cut = mid
  outer: for (let d = 0; d <= Math.min(64, Math.floor(text.length / 10)); d++) {
    for (const i of [mid + d, mid - d]) {
      if (/[\s。！？；，、.!?;,]/u.test(text[i - 1])) { cut = i; break outer }
    }
  }
  // Very small retries must keep shrinking even if a prefix exhausted the context.
  const radius = text.length >= 4 * OVERLAP ? OVERLAP : 0
  return [text.slice(0, boundary(text, cut + radius)), text.slice(boundary(text, cut - radius))]
}

export interface Chunk {
  index: number // 1-based within the parent memory
  group: number // first index of a split paragraph
  text: string
  prefix?: string // leading part of a split word or bigram, for lexical matches only
}

/** Move an offset off the low surrogate of a split code point. */
function boundary(text: string, at: number): number {
  return /[\uDC00-\uDFFF]/.test(text[at]) ? at - 1 : at
}

// Even the overlap can be shorter than a long identifier or a tokenizer-limited word.
function lexicalPrefix(text: string, start: number, previousEnd: number): string {
  if (!start) return ''
  const pair = text.slice(start - 1, start + 1)
  if (start === previousEnd && /^[㐀-鿿豈-﫿]{2}$/.test(pair)) return pair[0]
  if (!/^[a-z0-9]{2}$/i.test(pair)) return ''
  let i = start
  while (i && start - i < QUERY_LIMIT && /[a-z0-9]/i.test(text[i - 1])) i--
  return start - i < QUERY_LIMIT ? text.slice(i, start) : ''
}

/** Pack complete lines. Only the pieces of an oversized line share a mean vector. */
export function chunkMemory(text: string, count?: (text: string) => number): Chunk[] {
  const chunks: Chunk[] = []
  const fits = (s: string) => s.length <= INPUT_LIMIT && (!count || count(s) <= TOKEN_LIMIT)
  const add = (s: string, group = chunks.length + 1, prefix = '') => {
    const text = s.trim()
    if (text) chunks.push({ index: chunks.length + 1, group, text, ...(prefix && { prefix }) })
  }
  const split = (s: string) => {
    const group = chunks.length + 1
    let start = 0, previousEnd = 0
    while (start < s.length) {
      let end = boundary(s, Math.min(start + INPUT_LIMIT, s.length))
      if (count && !fits(s.slice(start, end))) {
        // Fit the entire window, including any left context, to the model's budget.
        let lo = start, hi = end
        while (lo + 1 < hi) {
          const mid = Math.floor((lo + hi) / 2)
          if (fits(s.slice(start, boundary(s, mid)))) lo = mid
          else hi = mid
        }
        end = boundary(s, lo)
      }
      if (end <= previousEnd) {
        // A token-dense overlap must never prevent the next character from advancing.
        if (start === previousEnd) throw new Error('One character exceeds the embedding context')
        start = previousEnd
        continue
      }
      const radius = Math.min(OVERLAP, Math.floor((end - start) / 4))
      if (end < s.length && radius) {
        // Prefer a nearby sentence/word break, leaving space for right context.
        const cut = end - radius
        for (let i = cut; i > cut - Math.min(64, radius); i--) {
          if (!/[\s。！？；，、.!?;,]/u.test(s[i - 1])) continue
          const candidate = boundary(s, i + radius)
          if (candidate > previousEnd && (!count || fits(s.slice(start, candidate)))) end = candidate
          break
        }
      }
      add(s.slice(start, end), group, lexicalPrefix(s, start, previousEnd))
      if (end === s.length) break
      previousEnd = end
      start = boundary(s, end - 2 * radius)
    }
  }
  let pending = ''
  for (const paragraph of text.trim().match(/[^\r\n]+[\r\n]*/g) ?? []) {
    if (pending && !fits((pending + paragraph).trimEnd())) {
      add(pending)
      pending = ''
    }
    if (!fits(paragraph.trimEnd())) split(paragraph.trimEnd())
    else pending += paragraph
  }
  add(pending)
  return chunks
}
