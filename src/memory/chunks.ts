/**
 * Leave room for two special tokens. In the absence of a model tokenizer, budget
 * one token per UTF-16 code unit (conservative for Latin and common CJK).
 * If a tokenizer still overflows, the HTTP adapter splits again and pools the results.
 */
export const INPUT_LIMIT = 512 - 2
export const PREFIX_LIMIT = 2000 // UTF-16 code units per user-supplied prefix
export const QUERY_LIMIT = 1200 // maximum searchable word length, also bounds lexical overlap

/** Prefer a sentence or word boundary near halfway. Never bisect a surrogate pair. */
export function bisect(text: string): [string, string] {
  const mid = Math.floor(text.length / 2)
  let cut = mid
  outer: for (let d = 0; d <= Math.min(64, Math.floor(text.length / 10)); d++) {
    for (const i of [mid + d, mid - d]) {
      if (/[\s。！？；，、.!?;,]/u.test(text[i - 1])) { cut = i; break outer }
    }
  }
  if (/[\uDC00-\uDFFF]/.test(text[cut])) cut++
  return [text.slice(0, cut), text.slice(cut)]
}

export interface Chunk {
  index: number // 1-based within the parent memory
  group: number // first index of a split paragraph
  text: string
  prefix?: string // leading part of a split word or bigram, for lexical matches only
}

/** Pack complete paragraphs. Only the pieces of an oversized paragraph share a mean vector. */
export function chunkMemory(text: string, count: (text: string) => number = s => s.length): Chunk[] {
  const chunks: Chunk[] = []
  const fits = (s: string) => s.length <= 4000 && count(s) <= INPUT_LIMIT // same upper bound as the lexical tokenizer
  let pending = ''
  const add = (s: string, group = chunks.length + 1, prefix = '') => {
    if (s.trim()) chunks.push({ index: chunks.length + 1, group, text: s.trim(), ...(prefix && { prefix }) })
  }
  const split = (s: string, group: number, prefix = '') => {
    if (fits(s)) return add(s, group, prefix)
    const [left, right] = bisect(s)
    if (!left || !right) throw new Error('One character exceeds the embedding context')
    // Check adjacency before trimming. Never join terms across whitespace or punctuation.
    const boundary = left.slice(-1) + right[0]
    split(left, group, prefix)
    let overlap = ''
    if (/^[㐀-鿿豈-﫿]{2}$/.test(boundary)) overlap = boundary[0]
    else if (/^[a-z0-9]{2}$/i.test(boundary)) {
      // A tokenizer can split the same word more than once. Carry its entire start.
      const prev = chunks.at(-1)!
      const tail = (prev.prefix ?? '') + prev.text
      let start = tail.length
      while (start && /[a-z0-9]/i.test(tail[start - 1])) start--
      if (tail.length - start < QUERY_LIMIT) overlap = tail.slice(start)
    }
    split(right, group, overlap)
  }
  for (const paragraph of text.trim().match(/[^\r\n]+[\r\n]*/g) ?? []) {
    if (pending && !fits((pending + paragraph).trimEnd())) {
      add(pending)
      pending = ''
    }
    if (!fits(paragraph.trimEnd())) split(paragraph.trimEnd(), chunks.length + 1)
    else pending += paragraph
  }
  add(pending)
  return chunks
}
