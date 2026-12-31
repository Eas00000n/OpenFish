import type { App, MemoryKind } from '../types.ts'
import type { Row, Store } from './store.ts'
import { rowsByIds } from './archive.ts'
import { episodeReference } from './episodes.ts'
import { makeQuery, scoreDoc, idfFor, type Query } from './search.ts'
import type { Chunk } from './chunks.ts'
import { MIN_SIMILARITY } from './defaults.ts'
import { vectorScores, type VectorIndex, type VectorQuery } from './vectors.ts'
import { fmtDay, relDay, partOfDay, dayStart, textLang } from './time.ts'
import { stem, toSimplified } from './text.ts'
import { tFor, tk, type Lang } from '../i18n/index.ts'

const DAY = 86_400_000
const CANDIDATES = 80
interface Hit {
  m: Row
  chunk: Chunk
  score: number
}

export const reference = (id: string, chunk: Chunk) => `[${id}#${chunk.index}]`

function excerpt(q: Query, chunk: Chunk): Chunk {
  if (!chunk.prefix) return chunk
  const word = chunk.text.match(/^[a-z0-9]+/i)
  const term = word ? stem((chunk.prefix + word[0]).toLowerCase()) : toSimplified(chunk.prefix + chunk.text[0])
  return q.terms.has(term) ? { ...chunk, text: chunk.prefix + chunk.text } : chunk
}

export const RECALL_HEADER = tk('【你想起来的事】（自然地用，用不上就当没想起）')
const HALF_LIFE: Record<MemoryKind, number> = { profile: 720, relationship: 365, preference: 240, skill: 365, self: 365, event: 45, promise: 30 }

/** Importance after gentle decay: never below 40 % of what it was; using a memory keeps it fresh. Nothing is deleted. */
export function effective(m: Row, ref: number): number {
  let half = HALF_LIFE[m.kind] ?? 120
  let age = (ref - Math.max(m.updatedAt, m.lastUsedAt ?? 0)) / DAY
  if ((m.kind === 'event' || m.kind === 'promise') && m.eventAt && m.eventAt < ref - 2 * DAY) { half = 10; age = (ref - m.eventAt) / DAY }
  const decay = 0.4 + 0.6 * Math.pow(0.5, Math.max(0, age) / half)
  return m.importance * decay + Math.min(1.5, 0.3 * Math.log2(1 + m.useCount)) + (m.pinned ? 20 : 0)
}

export class Recaller {
  private app: App
  private store: Store
  cohesion: (g: string) => number
  private userName: () => string
  private lang: () => Lang
  private vectors?: VectorIndex

  constructor(app: App, store: Store, cohesion: (g: string) => number, userName: () => string, lang: () => Lang = () => 'zh-CN', vectors?: VectorIndex) {
    this.vectors = vectors
    this.app = app; this.store = store; this.cohesion = cohesion; this.userName = userName; this.lang = lang
  }

  /** The newest moment the memory DB knows about: snapshot depends on the DB only, never on the wall clock. */
  private refTime(): number {
    const a = Number((this.store.db.prepare('select max(updated_at) t from mem_item').get() as any).t ?? 0)
    const b = Number((this.store.db.prepare('select max(end_ts) t from mem_episode').get() as any).t ?? 0)
    return Math.max(a, b)
  }

  snapshot(maxTokens: number): string {
    const ref = this.refTime()
    const lang = this.lang()
    const active = this.store.active()
    const eps = this.store.db.prepare(`select n, level, key, start_ts, end_ts, text from mem_episode e
      where exists(select 1 from mem_episode_source where episode=e.n) order by start_ts, n`).all() as any[]
    if (!active.length && !eps.length) { this.store.setMeta('snapshot_ids', '[]'); return '' }
    const count = (s: string) => this.app.llm.countTokens(s)
    type Line = { section: number; prio: number; order: number; text: string; id: string }
    const lines: Line[] = []

    for (const m of active) {
      const eff = effective(m, ref)
      let section: number, text = m.text
      if (m.pinned) section = 0
      else if ((m.kind === 'promise' || m.kind === 'event') && m.eventAt && m.eventAt >= dayStart(ref)) section = 5
      else section = { profile: 1, preference: 1, event: 1, relationship: 2, self: 3, skill: 4, promise: 2 }[m.kind]
      if (section === 5 || ((m.kind === 'event' || m.kind === 'promise') && m.eventAt)) {
        if (!text.includes(fmtDay(m.eventAt!, ref, false, textLang(text)))) text = tFor(lang, '{day}：{text}', { day: fmtDay(m.eventAt!, ref, true, lang), text })
      } else if (m.kind === 'event') text += tFor(lang, '（{day}）', { day: fmtDay(m.createdAt, ref, false, lang) })
      const prev = this.store.predecessors(m.id).at(-1)
      if (prev && (m.kind === 'profile' || m.kind === 'relationship') && prev.text.length < 30) text += tFor(lang, '（之前：{text}）', { text: prev.text.replace(/^TA/, '') })
      if (m.eventAt && m.eventAt < ref - 2 * DAY && m.importance <= 2) continue // finished plans
      const prio = section === 0 ? 1000 + eff : section === 5 ? 300 + eff : eff * 10 + (section === 3 ? 15 : 0)
      lines.push({ section, prio, order: section === 5 ? m.eventAt! : -eff, text: '- ' + text, id: m.id })
    }

    // what was talked about lately: chunks of the newest day, days of the last week, weeks of the month before
    const last = eps.length ? Number(eps.at(-1).end_ts) : 0
    const days = eps.filter(e => e.level === 1 && Number(e.start_ts) >= dayStart(last) - 7 * DAY)
    const dayKeys = new Set(days.map(e => e.key))
    const chunks = eps.filter(e => e.level === 0 && !dayKeys.has(e.key) && Number(e.start_ts) >= dayStart(last) - 2 * DAY).slice(-6)
    const weeks = eps.filter(e => e.level === 2 && Number(e.end_ts) >= last - 35 * DAY && Number(e.end_ts) < dayStart(last) - 6 * DAY)
    const epLines = [
      ...weeks.map(e => ({ e, t: tFor(lang, '{day}那周：{text}', { day: fmtDay(Number(e.start_ts), ref, false, lang), text: e.text }) })),
      ...days.map(e => ({ e, t: tFor(lang, '{day}：{text}', { day: fmtDay(Number(e.start_ts), ref, true, lang), text: e.text }) })),
      ...chunks.map(e => ({ e, t: tFor(lang, '{day}{part}：{text}', { day: fmtDay(Number(e.start_ts), ref, true, lang), part: partOfDay(Number(e.start_ts), lang), text: e.text }) })),
    ]
    epLines.forEach(({ e, t }, i) => {
      const refs = episodeReference(this.store, Number(e.n), e.text)
      if (refs) lines.push({ section: 6, prio: 200 + i, order: Number(e.start_ts), text: '- ' + refs + ' ' + t, id: 'e' + e.n })
    })

    const titles = [tFor(lang, 'TA特别交代要记住的：'), tFor(lang, '关于TA（{name}）：', { name: this.userName() }), tFor(lang, 'TA身边的人，和你们之间的事：'),
      tFor(lang, '你自己说过的事（别前后矛盾）：'), tFor(lang, '你学会的：'), tFor(lang, '接下来的事：'), tFor(lang, '最近聊过的：')]
    const header = tFor(lang, '【长期记忆】下面是你一直记得的事。日期都是绝对日期，今天几号看最新消息末尾的时间。聊到了再自然地用，别一次全倒出来，也别说「根据记忆」。')
    let budget = maxTokens - count(header) - 20
    const chosen: Line[] = []
    const usedSections = new Set<number>()
    for (const l of [...lines].sort((a, b) => b.prio - a.prio || a.id.localeCompare(b.id))) {
      const cost = count(l.text) + 1 + (usedSections.has(l.section) ? 0 : count(titles[l.section]) + 1)
      if (cost > budget) continue
      budget -= cost
      usedSections.add(l.section)
      chosen.push(l)
    }
    this.store.setMeta('snapshot_ids', JSON.stringify(chosen.map(l => l.id).sort()))
    if (!chosen.length) return ''
    const out = [header]
    for (let s = 0; s < titles.length; s++) {
      const ls = chosen.filter(l => l.section === s).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      if (ls.length) out.push(titles[s], ...ls.map(l => l.text))
    }
    return out.join('\n')
  }

  private bind(segmentId: string, now: number): { ids: Set<string>; boundAt: number } {
    let r = this.store.db.prepare('select snapshot_ids, bound_at from mem_segment where segment_id=?').get(segmentId) as any
    if (!r) {
      r = { snapshot_ids: this.store.meta('snapshot_ids') ?? '[]', bound_at: now }
      this.store.db.prepare('insert into mem_segment(segment_id, snapshot_ids, bound_at) values(?,?,?)').run(segmentId, r.snapshot_ids, now)
    }
    const ids = new Set<string>(JSON.parse(r.snapshot_ids))
    for (const x of this.store.db.prepare('select item_id from mem_recalled where segment_id=?').all(segmentId) as any[]) ids.add(x.item_id)
    return { ids, boundAt: Number(r.bound_at) }
  }

  private idf(index: Store['items']): (t: string) => number {
    const n = index.count()
    const c = new Map<string, number>()
    return t => { if (!c.has(t)) c.set(t, idfFor(n, index.df(t))); return c.get(t)! }
  }

  /** Strictly lexical, whole-item matching for synchronous callers and destructive forget requests. */
  search(q: Query, opts: { includeOld?: boolean; min?: number } = {}): { m: Row; score: number; coverage: number; strong: number }[] {
    const idf = this.idf(this.store.items)
    const ns = this.store.items.candidates([...q.terms.keys()], 80)
    const rows = ns.map(n => this.store.byN(n)).filter((m): m is Row => !!m)
    if (opts.includeOld) {
      // superseded items are not in the index; find them through their successors
      for (const m of [...rows]) rows.push(...this.store.predecessors(m.id))
    }
    const min = opts.min ?? 0.4
    // one real word (团子, 芒果) is enough; stray two-character pieces across words are not
    return rows.map(m => ({ m, ...scoreDoc(q, m.text, idf) }))
      .filter(x => x.score >= min && (x.strong >= 1 || x.score >= 1.0))
      .sort((a, b) => b.score - a.score)
  }

  /** One best excerpt per memory. Semantic candidates need no common word with the query. */
  async find(query: string, includeOld = false, signal?: AbortSignal): Promise<Hit[]> {
    if (signal?.aborted) return []
    const vector = await this.vectors?.query(query, signal)
    if (signal?.aborted) return []
    return this.rank(makeQuery(query, this.cohesion), vector, includeOld)
  }

  /** Manual recall also searches summaries, without turning them into editable memory items. */
  async manual(query: string, now: number, signal?: AbortSignal) {
    const vector = await this.vectors?.query(query, signal)
    if (signal?.aborted) return { hits: [] as Hit[], episode: undefined }
    const q = makeQuery(query, this.cohesion)
    const scores = new Map<number, number>()
    const hits = this.rank(q, vector, true, false, scores)
    const episode = this.episode(query, q, vector, scores, now)
    return { hits: hits.slice(0, episode ? 7 : 8), episode }
  }

  private rank(q: Query, vector: VectorQuery | undefined, includeOld: boolean, automatic = false, episodes?: Map<number, number>): Hit[] {
    const ranked = this.store.chunks.ranked([...q.terms.keys()], CANDIDATES)
    const lexical = new Map(ranked.map(r => [r.n, r.bm25]))
    const floor = vector?.minSimilarity ?? MIN_SIMILARITY
    const semantic = vector && vectorScores(this.store, vector.vector, lexical, CANDIDATES, floor, episodes)
    const ids = new Set([...lexical.keys(), ...(semantic?.keys() ?? [])])
    const idf = this.idf(this.store.items)
    const min = includeOld ? 0.3 : 0.4
    const best = new Map<string, Hit & { local: number }>()
    const get = this.store.db.prepare('select item_id, idx, group_no, text, prefix from mem_chunk where n=?')
    for (const n of ids) {
      const row = get.get(n)
      if (!row) continue
      const id = String(row.item_id)
      const chunk = excerpt(q, { index: Number(row.idx), group: Number(row.group_no), text: String(row.text), prefix: String(row.prefix) })
      const v = semantic?.get(n)
      const similarity = v?.similarity ?? 0
      const local = v?.local ?? 0
      const match = lexical.has(n) ? scoreDoc(q, chunk.text, idf, chunk.text.length) : undefined
      if (similarity < floor && (!match || match.score < min || (!match.strong && match.score < 1))) continue
      // BM25 is relative: a single shared word can score 1 even when about someone else.
      // Keep exact keyword lookups and lexical fallback for an incomplete index.
      if (automatic && v && vector && similarity < vector.minRecallSimilarity && match?.coverage !== 1) continue
      // Normalize against the strongest BM25 hit for this query. LIKE has no BM25, use coverage there.
      const coverage = match?.coverage ?? 0
      const bm25 = ranked[0]?.bm25 ? (lexical.get(n) ?? 0) / ranked[0].bm25 : coverage
      // An incomplete paragraph has no vector score, even if other paragraphs are ready.
      const weight = v && vector ? vector.weight : 0
      const score = (1 - weight) * bm25 + weight * similarity
      const prev = best.get(id)
      if (!score || (prev && (prev.score > score || (prev.score === score && prev.local >= local)))) continue
      const m = prev?.m ?? this.store.get(id)
      if (m && !m.supersededBy) best.set(id, { m, chunk, score, local })
    }
    const hits: Hit[] = [...best.values()]
    if (includeOld) {
      for (const n of this.store.old.candidates([...q.terms.keys()], CANDIDATES)) {
        const m = this.store.byN(n)
        if (!m?.supersededBy) continue
        const old = this.store.split(m.text).map(c => excerpt(q, c))
          .map(chunk => ({ chunk, ...scoreDoc(q, chunk.text, idf, chunk.text.length) }))
          .filter(x => x.score >= min && (x.strong || x.score >= 1 || x.coverage === 1)).sort((a, b) => b.score - a.score)[0]
        if (old) hits.push({ m, chunk: old.chunk, score: old.coverage })
      }
    }
    return hits.sort((a, b) => b.score - a.score || a.m.n - b.m.n)
  }

  private episode(query: string, q: Query, vector: VectorQuery | undefined, scores: Map<number, number>, now: number,
    auto?: { seen: Set<string>; pointsBack: boolean; hasFacts: boolean }) {
    if (auto?.hasFacts && !auto.pointsBack && !scores.size) return
    const index = this.store.episodes
    const lexical = new Set(index.candidates([...q.terms.keys()], 30))
    const candidates = new Set(lexical)
    const floor = vector?.minSimilarity ?? MIN_SIMILARITY
    for (const [n, score] of scores) if (score >= floor) candidates.add(n)
    if (!candidates.size) return
    const db = this.store.db
    const linked = 'exists(select 1 from mem_episode_source where episode=e.n)'
    const get = db.prepare('select level, key, start_ts, text from mem_episode e where n=? and ' + linked)
    const rolled = db.prepare('select 1 from mem_episode e where level=1 and key=? and ' + linked)
    const seen = new Set<number>()
    if (auto) {
      // A weekly, daily and session summary may all cite the very same chat.
      const related = db.prepare(`select distinct b.episode from mem_episode_source a
        join mem_episode_source b on a.archive_id=b.archive_id where a.episode=?`)
      for (const id of auto.seen) if (id.startsWith('e')) {
        for (const r of related.all(Number(id.slice(1)))) seen.add(Number(r.episode))
      }
    }
    const idf = this.idf(index)
    let best: { n: number; text: string; rank: number; ts: number; level: number } | undefined
    for (const n of candidates) {
      if (seen.has(n) || auto?.seen.has('e' + n)) continue
      const e = get.get(n)
      if (!e || (auto && Number(e.start_ts) >= now - 2 * 3600_000)) continue
      const sim = scores.get(n)
      const semantic = sim !== undefined && sim >= floor
      if (auto && !semantic) {
        if ((!auto.pointsBack && auto.hasFacts) || e.level === 2 || (e.level === 0 && rolled.get(e.key))) continue
      }
      const match = lexical.has(n) ? scoreDoc(q, String(e.text), idf) : undefined
      const threshold = !auto ? 0.3 : auto.pointsBack ? 0.9 : 1.6
      if (!semantic && (!match || match.score < threshold || !match.strong)) continue
      if (auto && sim !== undefined && vector && sim < vector.minRecallSimilarity && match?.coverage !== 1) continue
      const weight = sim === undefined ? 0 : vector!.weight
      const rank = (1 - weight) * (match?.score ?? 0) * 0.5 + weight * (sim ?? 0)
      if (rank > (best?.rank ?? 0)) best = { n, rank, text: String(e.text), ts: Number(e.start_ts), level: Number(e.level) }
    }
    if (!best) return
    const refs = episodeReference(this.store, best.n, query + ' ' + best.text)
    if (refs) return { id: 'e' + best.n, text: refs + ' ' + this.talked(best.ts, now, best.level, best.text), rank: best.rank }
  }

  async recall(query: string, segmentId: string, maxTokens: number, now: number, signal?: AbortSignal): Promise<string> {
    if (!query?.trim() || maxTokens <= 0) return ''
    const vector = await this.vectors?.query(query, signal)
    if (signal?.aborted) return ''
    // Bind the segment, record the actual citations and touch facts in a single
    // commit. Never hold a database transaction while waiting on the encoder.
    return this.store.tx(() => this.recallForSegment(query, segmentId, maxTokens, now, vector))
  }

  private recallForSegment(query: string, segmentId: string, maxTokens: number, now: number, vector?: VectorQuery): string {
    const q = makeQuery(query, this.cohesion)
    const scores = new Map<number, number>()
    const found = this.rank(q, vector, false, true, scores)
    const seg = this.bind(segmentId, now)
    const lines: { id: string; text: string; rank: number; chunk?: Chunk }[] = []

    const inThisSegment = (m: Row) => {
      const src = rowsByIds(this.app, m.source)
      return src.length > 0 && src.every(r => String(r.segment) === segmentId || r.ts >= now - 2 * 3600_000)
    }
    const best = found.length ? found[0].score : 0
    for (const x of found) {
      const m = x.m
      if (x.score < best * 0.6) break
      if (seg.ids.has(m.id) || inThisSegment(m)) continue
      const rank = x.score * (0.7 + 0.03 * Math.min(10, effective(m, now)))
      lines.push({ id: m.id, text: this.say(m, now, x.chunk), rank, chunk: x.chunk })
    }

    // a plan or date that is due now comes to mind by itself
    for (const m of this.store.active()) {
      if (!m.eventAt || (m.kind !== 'event' && m.kind !== 'promise') || seg.ids.has(m.id) || lines.some(l => l.id === m.id)) continue
      if (m.eventAt >= dayStart(now) - DAY && m.eventAt < dayStart(now) + 2 * DAY && m.importance > 2) lines.push({ id: m.id, text: this.say(m, now, this.store.split(m.text)[0]), rank: 0.5 })
    }

    // At most one episode. Strong semantic matches can accompany a fact even without a time cue.
    const pointsBack = /昨天|前天|上次|那天|那次|之前|以前|前几天|上周|上个月|还记得|记得吗|聊过|说过|提过|讲过/.test(toSimplified(query)) || // i18n-ok: pattern
      /\b(?:yesterday|last (?:time|week|month|night)|that (?:day|time)|before|earlier|the other day|remember|we talked|you said|i told you|i said)\b/i.test(query)
    const episode = this.episode(query, q, vector, scores, now, { seen: seg.ids, pointsBack, hasFacts: !!lines.length })
    if (episode) lines.push(episode)

    if (!lines.length) return ''
    lines.sort((a, b) => b.rank - a.rank)
    const header = tFor(this.lang(), RECALL_HEADER)
    let budget = maxTokens - this.app.llm.countTokens(header)
    const out: typeof lines = []
    for (const l of lines.slice(0, 4)) {
      let c = this.app.llm.countTokens(l.text) + 1
      // A 2400-character window can exceed the entire chat recall budget. Keep the
      // reference and surrounding context of the match, without changing the stored window.
      if (c > budget && !out.length && l.chunk && budget > 0) {
        const source = l.chunk.text
        const normalized = toSimplified(source).toLowerCase()
        const term = [toSimplified(query.trim()).toLowerCase(), ...q.terms.keys()].find(t => normalized.includes(t))
        const center = term ? normalized.indexOf(term) + Math.floor(term.length / 2) : 0
        for (let size = Math.floor(source.length * budget / c); size >= 80; size = Math.floor(size * 0.8)) {
          let start = Math.max(0, Math.min(center - Math.floor(size / 2), source.length - size))
          let end = start + size
          if (/[\uDC00-\uDFFF]/.test(source[start])) start--
          if (/[\uDC00-\uDFFF]/.test(source[end])) end++
          const excerpt = (start ? '…' : '') + source.slice(start, end) + (end < source.length ? '…' : '')
          const text = l.text.replace(source, () => excerpt)
          c = this.app.llm.countTokens(text) + 1
          if (c <= budget) { l.text = text; break }
        }
      }
      if (c > budget) continue
      budget -= c; out.push(l)
    }
    if (!out.length) return ''
    const st = this.store.db.prepare('insert or ignore into mem_recalled(segment_id, item_id, ts) values(?,?,?)')
    for (const l of out) st.run(segmentId, l.id, now)
    this.store.touch(out.filter(l => !l.id.startsWith('e')).map(l => l.id), now)
    return [header, ...out.map(l => '- ' + l.text)].join('\n')
  }

  /** One memory in words for now: 「上周三聊到的：TA……（之前：……）」. */
  say(m: Row, now: number, chunk?: Chunk): string {
    const prefix = chunk ? reference(m.id, chunk) + ' ' : ''
    return prefix + this.describe(m, now, chunk?.text ?? m.text)
  }

  private describe(m: Row, now: number, t: string): string {
    const lang = this.lang()
    const src = rowsByIds(this.app, m.source).sort((a, b) => a.ts - b.ts)
    const when = src.length ? src.at(-1)!.ts : m.updatedAt
    if (m.eventAt) {
      const rel = relDay(m.eventAt, now, lang)
      if (!t.includes(rel) && !t.includes(relDay(m.eventAt, now, textLang(t)))) t += tFor(lang, m.eventAt < dayStart(now) ? tk('（那是{rel}）') : tk('（就是{rel}）'), { rel })
    }
    const prev = this.store.predecessors(m.id).at(-1)
    if (prev && prev.text.length < 30) t += tFor(lang, '（之前：{text}）', { text: prev.text.replace(/^TA/, '') })
    if (m.kind === 'self') {
      if (!src.length) {
        const roomSrc = m.source.find((s) => typeof s === 'string' && s.startsWith('room:'))
        if (roomSrc) {
          const roomId = roomSrc.match(/^room:([^:]+):/)?.[1]
          const roomName = roomId ? this.app.hub?.rooms?.roomName?.(roomId) : undefined
          return roomName
            ? tFor(lang, '你{when}在群聊「{room}」说过自己：{text}', { when: relDay(when, now, lang), room: roomName, text: t })
            : tFor(lang, '你{when}在群聊里说过自己：{text}', { when: relDay(when, now, lang), text: t })
        }
      }
      return tFor(lang, '你{when}说过自己：{text}', { when: relDay(when, now, lang), text: t })
    }
    if (!src.length) {
      const roomSrc = m.source.find((s) => typeof s === 'string' && s.startsWith('room:'))
      if (roomSrc) {
        const roomId = roomSrc.match(/^room:([^:]+):/)?.[1]
        const roomName = roomId ? this.app.hub?.rooms?.roomName?.(roomId) : undefined
        return roomName
          ? tFor(lang, '{when}在群聊「{room}」聊到的：{text}', { when: relDay(when, now, lang), room: roomName, text: t })
          : tFor(lang, '{when}在群聊里聊到的：{text}', { when: relDay(when, now, lang), text: t })
      }
      return t
    }
    return tFor(lang, '{when}聊到的：{text}', { when: relDay(when, now, lang), text: t })
  }

  /** 「上周三晚上聊过：……」 */
  private talked(ts: number, now: number, level: number, text: string): string {
    const lang = this.lang()
    if (level === 2) return tFor(lang, '{day}那周：{text}', { day: fmtDay(ts, now, false, lang), text })
    const when = relDay(ts, now, lang)
    return level === 0 ? tFor(lang, '{when}{part}聊过：{text}', { when, part: partOfDay(ts, lang), text }) : tFor(lang, '{when}聊过：{text}', { when, text })
  }
}
