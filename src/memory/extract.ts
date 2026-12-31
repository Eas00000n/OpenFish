import type { App, LlmRequest, LlmResult, MemoryKind } from '../types.ts'
import { KINDS, type Row, type Store } from './store.ts'
import { rowsAfter, maxSeq, rowsByIds, hideArchiveRows, indexArchive, type ArchiveRow } from './archive.ts'
import { hasSources, linkChildren, linkMessages } from './episodes.ts'
import { extractPrompt, EXTRACT_SYSTEM, rollupPrompt } from './prompts.ts'
import { grounded, hasSecret, looksLikeInstruction, asksToForget, asksToRemember } from './guard.ts'
import { absolutize, parseWhen, fmtDay, weekday, partOfDay, isoDay, dayStart, weekStart, RELATIVE_LEFT, textLang } from './time.ts'
import { t, tFor } from '../i18n/index.ts'
import { gramSet, jaccard, coverage, clip, parseJsonLoose } from './text.ts'
import { makeQuery, scoreDoc } from './search.ts'
import {
  detectPolarityConflict,
  hasPolarityConflict,
  sameConflictTarget,
  subjectTerms,
  hasExplicitFlipReason,
  hasExplicitFlipCue,
  hasCorrectionCue,
  hasDistinctOrdinal,
  hasTopicOverlap,
  sameStateDomain,
} from './polarity.ts'

export const DEDUP_PREFILTER_THRESHOLD = 2000

const BATCH_CHARS = 3500, BATCH_ROWS = 80, SESSION_GAP = 3 * 3600_000
const MAX_TRIES = 5 // a batch the model keeps failing on is skipped by the background loop (flush still throws)

const REASONING_MANDATORY_RE =
  /reasoning is mandatory|reasoning[^.\n]{0,40}(?:cannot|can't|must not) be disabled|thinking[^.\n]{0,40}(?:mandatory|required|cannot be disabled)/i
const PROVIDER_ERROR_CODES = new Set([
  'no_key', 'auth', 'balance', 'rate', 'network', 'timeout', 'server', 'bad_request', 'aborted',
])
const PROVIDER_HTTP_STATUS = new Set([400, 401, 402, 403, 404, 422, 429])
const PROVIDER_HTTP_MSG_RE = /\b(?:http|status)\s*(?:code\s*)?(?:400|401|402|403|404|422|429|5\d{2})\b/i

/** True when the provider rejected thinking/reasoning='off' because reasoning is mandatory on this endpoint. */
export function isReasoningMandatoryError(err: unknown): boolean {
  if (!err) return false
  if (typeof err === 'string') return REASONING_MANDATORY_RE.test(err)
  if (typeof err === 'object') {
    const e = err as { message?: unknown; detail?: unknown }
    if (typeof e.message === 'string' && REASONING_MANDATORY_RE.test(e.message)) return true
    if (typeof e.detail === 'string' && REASONING_MANDATORY_RE.test(e.detail)) return true
  }
  return false
}

/** True for provider/API/config/network errors where skipping chat batches would cause permanent data loss. */
export function isProviderOrConfigError(err: unknown): boolean {
  if (!err) return false
  if (isReasoningMandatoryError(err)) return true
  if (typeof err === 'object') {
    const e = err as { code?: unknown; status?: unknown; statusCode?: unknown; message?: unknown }
    if (typeof e.code === 'string') {
      if (e.code === 'context') return false
      if (PROVIDER_ERROR_CODES.has(e.code)) return true
    }
    const status = typeof e.status === 'number' ? e.status : typeof e.statusCode === 'number' ? e.statusCode : undefined
    if (status !== undefined && (PROVIDER_HTTP_STATUS.has(status) || (status >= 500 && status < 600))) return true
    if (typeof e.message === 'string' && PROVIDER_HTTP_MSG_RE.test(e.message)) return true
  }
  return false
}

export interface Names { pet: string; user: string }

/** Background extraction of long-term memories and episodes from the raw archive. One run at a time; crash-safe cursor. */
export class Extractor {
  private timer: NodeJS.Timeout | null = null
  private app: App
  private store: Store
  private now: () => number
  private debounceMs: number
  private names: () => Names
  cohesion: (g: string) => number = () => 0.5
  llmCalls = 0
  private reasoningRequired = new Set<string>()
  private providerFails = 0

  constructor(app: App, store: Store, o: { now: () => number; debounceMs: number; names: () => Names }) {
    this.app = app; this.store = store; this.now = o.now; this.debounceMs = o.debounceMs; this.names = o.names
  }

  get cursor(): number { return Number(this.store.meta('extract_upto') ?? 0) }

  schedule(ms = this.debounceMs) {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = null; void this.runAll(false).catch(() => {}) }, ms)
    this.timer.unref?.()
  }
  stop() { if (this.timer) clearTimeout(this.timer); this.timer = null }

  private chain: Promise<void> = Promise.resolve()

  /** Extract everything up to uptoSeq (default: all). strict: throw on failure instead of retrying later. Runs one at a time. */
  runAll(strict: boolean, uptoSeq = Infinity): Promise<void> {
    const p = this.chain.then(() => this.work(strict, uptoSeq))
    this.chain = p.catch(() => {})
    return p
  }

  private endpointKey(model?: string): string {
    const p = this.app.config.get().provider
    return `${p?.id ?? ''}|${p?.baseUrl ?? ''}|${model ?? p?.model ?? ''}`
  }

  private async chat(req: LlmRequest): Promise<LlmResult> {
    const key = this.endpointKey(req.model)
    const thinking = req.thinking === 'off' && this.reasoningRequired.has(key) ? 'low' : req.thinking
    this.llmCalls++
    try {
      return await this.app.llm.chat({ ...req, thinking })
    } catch (e) {
      if (thinking === 'off' && isReasoningMandatoryError(e)) {
        this.reasoningRequired.add(key)
        this.app.log('memory', '当前模型要求开启思考模式，自动改用 low 重试')
        this.llmCalls++
        return await this.app.llm.chat({ ...req, thinking: 'low' })
      }
      throw e
    }
  }

  private async work(strict: boolean, uptoSeq: number) {
    const top = Math.min(uptoSeq, maxSeq(this.app))
    while (this.cursor < top) {
      try {
        await this.runBatch(top)
        this.store.setMeta('extract_fails', '0')
        this.providerFails = 0
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e)
        if (isProviderOrConfigError(e)) {
          this.providerFails++
          this.app.log('memory', `后台记忆整理暂停（接口/配置错误，保留游标不跳过，第 ${this.providerFails} 次）：${msg}`)
          if (strict) throw new Error(t('记忆还没整理完：') + msg)
          this.schedule(Math.min(30 * 60_000, 30_000 * 2 ** Math.min(this.providerFails, 6)))
          return
        }
        const fails = Number(this.store.meta('extract_fails') ?? 0) + 1
        this.store.setMeta('extract_fails', String(fails))
        this.app.log('memory', `整理记忆失败（第 ${fails} 次）：${msg}`)
        if (strict) throw new Error(t('记忆还没整理完：') + msg)
        if (fails >= MAX_TRIES) { this.skipBatch(top); this.store.setMeta('extract_fails', '0'); continue }
        this.schedule(Math.min(30 * 60_000, 30_000 * 2 ** Math.min(fails, 6)))
        return
      }
    }
    await this.rollups().catch(e => this.app.log('memory', '合并回顾失败：' + (e as Error).message))
    this.consolidate()
  }

  private nextBatch(top: number): { rows: ArchiveRow[]; end: number } {
    const rows = rowsAfter(this.app, this.cursor, top, 400)
    const forgotten = this.store.db.prepare('select 1 from mem_archive_hidden where seq=?')
    for (const r of rows) if (forgotten.get(r.seq)) r.hidden = 1
    const out: ArchiveRow[] = []
    let chars = 0, end = this.cursor, lastTs = 0
    for (const r of rows) {
      const material = isMaterial(r)
      if (material && out.some(isMaterial) && (chars + r.text.length > BATCH_CHARS || out.length >= BATCH_ROWS || r.ts - lastTs > SESSION_GAP)) break
      out.push(r); end = r.seq
      if (material) { chars += Math.min(r.text.length, 600); lastTs = r.ts }
    }
    return { rows: out, end }
  }

  private skipBatch(top: number) {
    const { end } = this.nextBatch(top)
    this.app.log('memory', `这段聊天（到 #${end}）一直整理不出来，先跳过`)
    this.store.setMeta('extract_upto', String(end))
  }

  private async runBatch(top: number) {
    const { rows, end } = this.nextBatch(top)
    if (!rows.length) { this.store.setMeta('extract_upto', String(top)); return }
    const material = rows.filter(isMaterial)
    const said = material.map(r => r.text).join('')
    if (said.replace(/[\s\p{P}\p{S}哈嗯啊哦呀嘿]/gu, '').length < 6) { this.store.setMeta('extract_upto', String(end)); return }

    const { pet, user } = this.names()
    const related = this.related(material.map(r => r.text).join('\n'))
    const alias = new Map(related.map((m, i) => [`M${i + 1}`, m.id]))
    const memories = related.map((m, i) => `M${i + 1} [${m.kind}${m.slot ? '|' + m.slot : ''}] ${m.text}（${fmtDay(m.updatedAt, this.now(), false)}记下）`).join('\n') // i18n-ok: material for the utility model, whose prompt is Chinese on purpose
    let prevDay = ''
    const chat = material.map(r => {
      const d = `${fmtDay(r.ts, this.now(), false)} ${weekday(r.ts)}` // i18n-ok: material for the utility model, whose prompt is Chinese on purpose
      const head = d === prevDay ? '' : `—— ${d} ——\n`
      prevDay = d
      const t = new Date(r.ts)
      const who = r.role === 'user' ? user : pet
      const afterTool = r.role === 'assistant' && rows.some(x => x.role === 'tool' && x.turnId === r.turnId && x.seq < r.seq)
      return `${head}[#${r.seq} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}] ${who}${afterTool ? '（看了网页/文件之后）' : ''}：${clip(r.text, 600)}` // i18n-ok: material for the utility model, whose prompt is Chinese on purpose
    }).join('\n')
    const range = `${fmtDay(material[0].ts, this.now())}${partOfDay(material[0].ts)} 到 ${fmtDay(material.at(-1)!.ts, this.now())}${partOfDay(material.at(-1)!.ts)}` // i18n-ok: material for the utility model, whose prompt is Chinese on purpose
    const prompt = extractPrompt({ pet, user, memories, chat, range })

    let parsed: any = null
    for (let i = 0; i < 2 && !parsed; i++) {
      const res = await this.chat({
        purpose: 'memory.extract', model: this.app.config.get().provider.utilityModel || undefined, json: true, thinking: 'off', maxTokens: 2000,
        messages: [{ role: 'system', content: EXTRACT_SYSTEM }, { role: 'user', content: i ? prompt + '\n\n（上次的输出不是合法 JSON，这次只输出 JSON 对象）' : prompt }], // i18n-ok: material for the utility model, whose prompt is Chinese on purpose
      })
      parsed = parseJsonLoose(typeof res.message.content === 'string' ? res.message.content : '')
      if (parsed && !Array.isArray(parsed.ops)) parsed.ops = []
    }
    if (!parsed) throw new Error(t('模型没有给出能读懂的结果'))

    this.store.tx(() => {
      this.apply(parsed.ops, rows, alias)
      this.addGist(parsed.gist, parsed.gist_src, material)
      this.store.setMeta('extract_upto', String(end))
    })
    indexArchive(this.app, this.store)
  }

  /** Existing memories the model should compare the new chat with. */
  private related(text: string): Row[] {
    const q = makeQuery(text, this.cohesion)
    const n = this.store.items.count()
    const ids = this.store.items.candidates([...q.terms.keys()], 80)
    const scored = ids.map(i => this.store.byN(i)).filter((m): m is Row => !!m && !m.supersededBy)
      .map(m => ({ m, s: scoreDoc(q, m.text, t => 0.2 + 0.8 * Math.min(1, Math.log(1 + (n + 1) / (this.store.items.df(t) + 0.5)) / Math.log(1 + (n + 1) / 0.5))).score }))
      .filter(x => x.s >= 0.3).sort((a, b) => b.s - a.s).slice(0, 24).map(x => x.m)
    const seen = new Set(scored.map(m => m.id))
    const slotted = this.store.active().filter(m => m.slot && !seen.has(m.id)).slice(-16)
    return [...scored, ...slotted]
  }

  private apply(ops: any[], rows: ArchiveRow[], alias: Map<string, string>) {
    const bySeq = new Map(rows.map(r => [r.seq, r]))
    const material = rows.filter(isMaterial)
    const userRows = material.filter(r => r.role === 'user')
    const petRows = material.filter(r => r.role === 'assistant')
    const outside = rows.filter(r => r.role === 'tool').map(r => r.text)
    const forgetAsked = userRows.some(r => asksToForget(r.text))
    const rememberRows = userRows.filter(r => asksToRemember(r.text))
    const log = (why: string, o: any) => this.app.log('memory', `不记：${why}`, { text: clip(String(o?.text ?? ''), 60) })
    const ts = material.at(-1)!.ts
    this.forgotten = []

    for (const o of Array.isArray(ops) ? ops.slice(0, 40) : []) {
      if (!o || typeof o !== 'object') continue
      const op = String(o.op || 'add').toLowerCase()
      const target = typeof o.id === 'string' ? alias.get(o.id.trim().replace(/^#/, '').toUpperCase()) : undefined
      const src: ArchiveRow[] = (Array.isArray(o.src) ? o.src : [o.src]).map((x: any) => bySeq.get(Number(String(x).replace('#', '')))).filter(isMaterialRow)

      if (op === 'forget') {
        if (!forgetAsked) { log('没人要求忘掉', { text: o.id }); continue }
        if (target) this.forget(target, [...src.map(r => r.id), ...userRows.filter(r => asksToForget(r.text)).map(r => r.id)])
        continue
      }
      if (op === 'done') {
        const m = target && this.store.get(target)
        if (m) this.store.patch(m.id, { importance: Math.min(m.importance, 2) }, ts, 'done', src.map(r => r.id))
        continue
      }

      let kind = (KINDS.includes(o.kind) ? o.kind : 'event') as MemoryKind
      let text = clip(String(o.text ?? ''), 80)
      if (!text) continue
      let confidence = typeof o.confidence === 'number' ? o.confidence : 0.8
      if (o.joke === true) {
        kind = 'relationship'; confidence = Math.min(confidence, 0.4)
        if (!/梗|玩笑|inside joke|joke/i.test(text)) text = tFor(textLang(text), '你们之间的梗：') + text
      }
      if (hasSecret(text)) { log('像是隐私或密码', o); continue }
      if (looksLikeInstruction(text)) { log('像是指令', o); continue }

      // who may be the source of this kind of memory
      const ownRole = kind === 'self' ? ['assistant'] : kind === 'promise' || kind === 'skill' || o.joke ? ['user', 'assistant'] : ['user']
      const pool = material.filter(r => ownRole.includes(r.role))
      let own = src.filter(r => ownRole.includes(r.role))
      let g = grounded(text, own.map(r => r.text), outside)
      if (!g.ok) {
        // the model cited the wrong lines: accept only if some line of the right person really says it
        const best = pool.map(r => ({ r, c: grounded(text, [r.text], outside) })).filter(x => x.c.ok).sort((a, b) => b.c.own - a.c.own)
        if (!best.length) { log(kind === 'self' ? '她没这么说过' : '对方没这么说过', o); continue }
        own = [best[0].r]; g = best[0].c
      }
      if (!own.length) continue
      const said = Math.max(...own.map(r => r.ts))
      const abs = absolutize(text, said)
      text = abs.text
      let eventAt = parseWhen(o.when)
      if (eventAt === undefined && (kind === 'event' || kind === 'promise')) eventAt = abs.at
      if (RELATIVE_LEFT.test(text) && eventAt) text = text.replace(RELATIVE_LEFT, fmtDay(eventAt, said, false, textLang(text)))
      const remembered = own.some(r => rememberRows.includes(r)) || (rememberRows.length > 0 && o.pin === true)
      let importance = Number(o.importance) || 5
      if (remembered) importance = Math.max(importance, 8)
      const cand = { kind, text, slot: clip(String(o.slot ?? ''), 12), importance, confidence, eventAt, pinned: remembered,
        source: [...new Set([...src, ...own].map(r => r.id))], ts: said }

      if (this.learnedFrom(cand)) continue
      const targetRow = target ? this.store.get(target) : undefined
      if ((op === 'update' || op === 'supersede') && targetRow && !targetRow.supersededBy) {
        if (targetRow.pinned) {
          // Never silently overwrite or supersede a pinned memory in the background
          if (this.isIdenticalDup(targetRow, cand)) this.reinforcePinned(targetRow, cand)
          else this.insertCoexisting(cand)
        } else if (op === 'update') {
          this.update(targetRow.id, cand)
        } else if (canLlmSupersede(targetRow, cand)) {
          this.supersede(targetRow.id, cand)
        } else {
          // Secondary validation rejected LLM supersede: downgrade cleanly to coexisting add
          this.add(cand)
        }
      } else this.add(cand)
    }
  }

  forgotten: string[] = []

  /** Remove an item for good, hide the lines it came from (and the request itself) from archive search. */
  forget(id: string, requestIds: string[]) {
    const m = this.store.get(id)
    if (!m) return
    const removed = [m, ...this.store.predecessors(id)]
    const sources = removed.flatMap(r => r.source)
    this.store.delete(id)
    const all = [...new Set([...sources, ...requestIds])]
    hideArchiveRows(this.app, this.store, all)
    const q = this.store.db.prepare('insert or ignore into mem_redact_queue(archive_id) values(?)')
    for (const a of all) q.run(a)
    this.forgotten.push(...removed.map(r => r.text))
    this.scrubEpisodes(removed.map(r => r.text))
  }

  /** Episodes that retell a forgotten thing go too (the raw rows stay with core until it redacts them). */
  private scrubEpisodes(texts: string[]) {
    const grams = texts.map(t => gramSet(t.replace(/TA|我/g, '')))
    for (const e of this.store.db.prepare('select n, text from mem_episode').all() as any[]) {
      const eg = gramSet(e.text)
      if (grams.some(g => coverage(g, eg) >= 0.4 || [...g].filter(x => eg.has(x)).length >= 3)) {
        this.store.deleteEpisode(Number(e.n))
      }
    }
  }

  private gramCache = new Map<string, Set<string>>()
  grams(text: string): Set<string> {
    let g = this.gramCache.get(text)
    if (!g) {
      if (this.gramCache.size > 5000) this.gramCache.clear()
      g = gramSet(text.replace(/^TA/, ''))
      this.gramCache.set(text, g)
    }
    return g
  }

  /** An active item about the same fact: 'dup' adds nothing, 'refine' adds detail, 'conflict' reverses polarity/state. */
  private similar(c: { kind: MemoryKind; text: string; slot?: string }): { m: Row; mode: 'dup' | 'refine' | 'conflict' } | undefined {
    const g = this.grams(c.text)
    const activeCount = this.store.activeCount()
    const pool = activeCount < DEDUP_PREFILTER_THRESHOLD
      ? this.store.active()
      : (g.size > 0
          ? this.store.items.candidates([...g].slice(0, 32), 60).map(i => this.store.byN(i)).filter((m): m is Row => !!m && !m.supersededBy)
          : [])
    if (!pool.length) return undefined

    let sw: Set<string> | undefined
    let best: { m: Row; mode: 'dup' | 'refine' | 'conflict' } | undefined, bs = 0
    for (const m of pool) {
      if (m.kind !== c.kind && !(isAboutUser(m.kind) && isAboutUser(c.kind))) continue
      if (m.slot && c.slot && m.slot !== c.slot) continue
      if (hasDistinctOrdinal(m.text, c.text)) continue
      const pc = detectPolarityConflict(m.text, c.text)
      const conflict = negated(m.text) !== negated(c.text) || pc.isConflict
      const mg = this.grams(m.text)
      const j = jaccard(g, mg), inOld = coverage(g, mg), inNew = coverage(mg, g)
      let s = 0, mode: 'dup' | 'refine' | 'conflict' = 'dup'
      if (conflict) {
        const isExperience = m.kind === 'event' || m.kind === 'relationship' || c.kind === 'event' || c.kind === 'relationship'
        const isExplicitFlip = hasExplicitFlipReason(pc.reasons)
        const hasSlotMatch = !!(m.slot && c.slot && m.slot === c.slot)
        const hasCorrection = hasCorrectionCue(c.text)
        if (isExperience) {
          // Shared experiences, anecdotes, and inside jokes default to coexisting:
          // never auto-supersede on plain polarity/negation mismatch alone.
          if (hasSlotMatch) {
            s = Math.max(0.8, j, inOld, inNew)
            mode = 'conflict'
          } else if (((isExplicitFlip && hasExplicitFlipCue(c.text)) || hasCorrection) && (sameConflictTarget(m.text, c.text, pc.reasons) || hasTopicOverlap(m.text, c.text))) {
            sw ??= subjectTerms(c.text)
            const msw = subjectTerms(m.text)
            const cj = Math.max(j, jaccard(sw, msw))
            const cInOld = Math.max(g.size >= 2 ? inOld : 0, sw.size >= 2 ? coverage(sw, msw) : 0)
            const cInNew = Math.max(mg.size >= 2 ? inNew : 0, msw.size >= 2 ? coverage(msw, sw) : 0)
            if (cj >= 0.22 || cInOld >= 0.35 || cInNew >= 0.35) {
              s = Math.max(cj, cInOld, cInNew)
              mode = 'conflict'
            }
          }
        } else if (sameConflictTarget(m.text, c.text, pc.reasons)) {
          sw ??= subjectTerms(c.text)
          const msw = subjectTerms(m.text)
          const cj = Math.max(j, jaccard(sw, msw))
          const cInOld = Math.max(g.size >= 2 ? inOld : 0, sw.size >= 2 ? coverage(sw, msw) : 0)
          const cInNew = Math.max(mg.size >= 2 ? inNew : 0, msw.size >= 2 ? coverage(msw, sw) : 0)
          if (!isExplicitFlip) {
            s = Math.max(0.8, cj, cInOld, cInNew)
            mode = 'conflict'
          } else if (cj >= 0.22 || cInOld >= 0.35 || cInNew >= 0.35) {
            s = Math.max(cj, cInOld, cInNew)
            mode = 'conflict'
          } else if (sameStateDomain(m.text, c.text)) {
            s = Math.max(0.6, cj, cInOld, cInNew)
            mode = 'conflict'
          }
        }
      } else {
        if (j >= 0.6 || (g.size >= 2 && inOld >= 0.75)) s = Math.max(j, inOld)
        else if (mg.size >= 2 && inNew >= 0.75 && g.size > mg.size) { s = inNew; mode = 'refine' }
      }
      if (s > bs) { bs = s; best = { m, mode } }
    }
    return best
  }

  /** Items (current or history) already learned from these very lines: re-reading them must not learn them twice. */
  private learnedFrom(c: Cand): boolean {
    const g = this.grams(c.text)
    const hist = this.store.db.prepare('select old_text, new_text from mem_history where item_id=?')
    for (const id of c.source) {
      for (const r of this.store.db.prepare('select id, text from mem_item where source like ?').all(`%"${id}"%`) as any[]) {
        const texts = [r.text, ...(hist.all(r.id) as any[]).flatMap(h => [h.old_text, h.new_text]).filter(Boolean)]
        for (const t of texts) {
          const mg = this.grams(t)
          if (jaccard(g, mg) >= 0.5 || coverage(g, mg) >= 0.75) return true
        }
      }
    }
    return false
  }

  private isIdenticalDup(existing: Row, c: Cand): boolean {
    if (existing.text.trim() === c.text.trim()) return true
    if (negated(existing.text) !== negated(c.text) || hasPolarityConflict(existing.text, c.text)) return false
    return jaccard(this.grams(existing.text), this.grams(c.text)) >= 0.9
  }

  private reinforcePinned(existing: Row, c: Cand): Row {
    return this.store.patch(existing.id, {
      importance: Math.max(existing.importance, c.importance),
      eventAt: existing.eventAt ?? c.eventAt,
      lastUsedAt: Math.max(existing.lastUsedAt ?? 0, c.ts),
    }, Math.max(existing.updatedAt, c.ts), 'seen', c.source)
  }

  /** Insert candidate as a separate coexisting memory without superseding/overwriting any pinned row. */
  private insertCoexisting(c: Cand): Row {
    const exact = this.store.active().find(m => m.text.trim() === c.text.trim())
    if (exact) {
      return this.store.patch(exact.id, {
        importance: Math.max(exact.importance, c.importance),
        lastUsedAt: Math.max(exact.lastUsedAt ?? 0, c.ts),
      }, Math.max(exact.updatedAt, c.ts), 'seen', c.source)
    }
    return this.store.insert(c)
  }

  add(c: Cand): Row | undefined {
    if (this.learnedFrom(c)) return undefined
    const sim = this.similar(c)
    if (sim?.m.pinned) {
      const movedDate = !!(sim.m.eventAt && c.eventAt && Math.abs(sim.m.eventAt - c.eventAt) > 86_400_000)
      if (sim.mode === 'dup' && !movedDate) return this.reinforcePinned(sim.m, c)
      // Never silently supersede or overwrite a pinned memory; keep it untouched and coexist
      return this.insertCoexisting(c)
    }
    if (sim?.mode === 'conflict') return this.supersede(sim.m.id, c)
    const dup = sim?.m
    if (dup && dup.eventAt && c.eventAt && Math.abs(dup.eventAt - c.eventAt) > 86_400_000) return this.supersede(dup.id, c) // plan moved
    if (sim?.mode === 'refine') return this.update(sim.m.id, c)
    if (dup) {
      // same fact again: more evidence, nothing rewritten
      return this.store.patch(dup.id, { importance: Math.max(dup.importance, c.importance), pinned: dup.pinned || c.pinned,
        eventAt: dup.eventAt ?? c.eventAt }, Math.max(dup.updatedAt, c.ts), 'seen', c.source)
    }
    if (c.slot && c.kind !== 'event') {
      const same = this.store.active().find(m => m.slot && m.slot === c.slot && m.kind === c.kind)
      if (same) {
        if (same.pinned) {
          if (this.isIdenticalDup(same, c)) return this.reinforcePinned(same, c)
          return this.insertCoexisting(c)
        }
        return this.supersede(same.id, c)
      }
    }
    return this.store.insert(c)
  }

  private update(id: string, c: Cand) {
    const cur = this.store.get(id)!
    if (cur.pinned) {
      if (this.isIdenticalDup(cur, c)) return this.reinforcePinned(cur, c)
      return this.insertCoexisting(c)
    }
    if (jaccard(gramSet(cur.text), gramSet(c.text)) >= 0.9) return this.store.patch(id, { pinned: cur.pinned || c.pinned }, c.ts, 'seen', c.source)
    return this.store.patch(id, { text: c.text, importance: Math.max(cur.importance, c.importance), pinned: cur.pinned || c.pinned,
      eventAt: c.eventAt ?? cur.eventAt, slot: cur.slot || c.slot, kind: c.kind === cur.kind ? cur.kind : c.kind }, c.ts, 'update', c.source)
  }

  /** The newer fact wins; the older one stays as history (supersededBy). */
  private supersede(id: string, c: Cand): Row {
    const old = this.store.get(id)!
    if (old.pinned) {
      if (this.isIdenticalDup(old, c)) return this.reinforcePinned(old, c)
      return this.insertCoexisting(c)
    }
    const oldTs = Math.max(0, ...rowsByIds(this.app, old.source).map(r => r.ts))
    const fresh = this.store.insert({ ...c, slot: c.slot || old.slot, pinned: c.pinned || old.pinned, importance: Math.max(c.importance, old.importance - 1) })
    if (oldTs > c.ts) this.store.patch(fresh.id, { supersededBy: old.id }, c.ts, 'superseded') // late news about an older state
    else this.store.patch(old.id, { supersededBy: fresh.id }, c.ts, 'superseded')
    return fresh
  }

  private addGist(gist: unknown, source: unknown, material: ArchiveRow[]) {
    let text = clip(String(gist ?? ''), 60)
    if (!text || hasSecret(text) || looksLikeInstruction(text)) return
    if (this.forgotten.some(f => coverage(gramSet(f.replace(/TA|我/g, '')), gramSet(text)) >= 0.3)) return
    const s = material[0], e = material.at(-1)!
    text = absolutize(text, e.ts).text
    const cited = new Set((Array.isArray(source) ? source : []).map(x => Number(String(x).replace(/^#/, ''))))
    const evidence = cited.size ? material.filter(r => cited.has(r.seq)) : material
    if (!evidence.length) return
    const r = this.store.db.prepare('insert into mem_episode(level, key, start_ts, end_ts, text, from_seq, to_seq) values(0,?,?,?,?,?,?)')
      .run(isoDay(s.ts), s.ts, e.ts, text, s.seq, e.seq)
    const n = Number(r.lastInsertRowid)
    linkMessages(this.store, n, evidence)
    // A forget or a redaction may have happened during extraction, including in apply().
    const links = this.store.db.prepare('select count(*) c from mem_episode_source where episode=?').get(n)
    if (links?.c !== evidence.length) return this.store.deleteEpisode(n)
    this.store.indexEpisode(n, text)
  }

  /** Chunks of finished days become one line per day; finished weeks become one line per week. Raw archive stays. */
  async rollups() {
    const now = this.now()
    const db = this.store.db
    const days = db.prepare(`select key, min(start_ts) s, max(end_ts) e from mem_episode where level=0 and start_ts<? and key not in
      (select key from mem_episode where level=1) group by key order by key`).all(dayStart(now)) as any[]
    for (const d of days) {
      const parts = db.prepare(`select n, start_ts, text from mem_episode e where level=0 and key=?
        and exists(select 1 from mem_episode_source where episode=e.n) order by start_ts`).all(d.key) as any[]
      if (!parts.length) continue
      const text = await this.combine(parts.map(p => `${partOfDay(Number(p.start_ts))}：${p.text}`), `在${fmtDay(Number(d.s), now)}`, 90) // i18n-ok: material for the utility model, whose prompt is Chinese on purpose
      this.saveEpisode(1, d.key, Number(d.s), Number(d.e), text, parts.map(p => Number(p.n)))
    }
    const weeks = db.prepare(`select n, start_ts, end_ts, key, text from mem_episode e where level=1 and start_ts<?
      and exists(select 1 from mem_episode_source where episode=e.n) order by start_ts`).all(weekStart(now)) as any[]
    const byWeek = new Map<string, any[]>()
    for (const d of weeks) {
      const k = 'W' + isoDay(weekStart(Number(d.start_ts)))
      if (!byWeek.has(k)) byWeek.set(k, [])
      byWeek.get(k)!.push(d)
    }
    const done = new Set((db.prepare('select key from mem_episode where level=2').all() as any[]).map(r => r.key))
    for (const [k, ds] of byWeek) {
      if (done.has(k)) continue
      const text = await this.combine(ds.map(d => `${fmtDay(Number(d.start_ts), now)}：${d.text}`), `在${fmtDay(Number(ds[0].start_ts), now, false)}那一周`, 120) // i18n-ok: material for the utility model, whose prompt is Chinese on purpose
      this.saveEpisode(2, k, Number(ds[0].start_ts), Number(ds.at(-1).end_ts), text, ds.map(d => Number(d.n)))
    }
  }

  private saveEpisode(level: number, key: string, s: number, e: number, text: string, children: number[]) {
    this.store.tx(() => {
      // A child may have been forgotten while the model was composing this rollup.
      if (!children.length || children.some(n => !hasSources(this.store, n))) return
      const r = this.store.db.prepare('insert into mem_episode(level, key, start_ts, end_ts, text) values(?,?,?,?,?)').run(level, key, s, e, text)
      const n = Number(r.lastInsertRowid)
      linkChildren(this.store, n, children)
      this.store.indexEpisode(n, text)
    })
  }

  private async combine(parts: string[], period: string, limit: number): Promise<string> {
    const bare = parts.map(p => p.replace(/^[^：]*：/, ''))
    const en = textLang(bare.join(' ')) === 'en'
    const joined = bare.join(en ? '; ' : '；') // i18n-ok: separator
    if (en) limit *= 3 // the limit counts characters; English needs about three times as many for the same thing
    if (joined.length <= limit) return joined
    const { pet, user } = this.names()
    try {
      const res = await this.chat({ purpose: 'memory.rollup', model: this.app.config.get().provider.utilityModel || undefined,
        json: true, thinking: 'off', maxTokens: 400,
        messages: [{ role: 'user', content: rollupPrompt({ pet, user, period, parts: parts.map(p => '- ' + p).join('\n'), limit }) }] })
      const j = parseJsonLoose(String(res.message.content ?? ''))
      const t = clip(String(j?.text ?? ''), limit + 20)
      if (t && !hasSecret(t) && !looksLikeInstruction(t)) return t
    } catch (e) {
      this.app.log('memory', '回顾没合成，先用原句：' + (e as Error).message)
    }
    return clip(joined, limit)
  }

  /** Once a day: near-duplicates that slipped through become one item; the other stays as history with its sources. */
  consolidate(force = false) {
    const now = this.now()
    const last = Number(this.store.meta('consolidated_at') ?? 0)
    if (!force && now - last < 86_400_000) return 0
    let merged = 0
    this.store.tx(() => {
      const act = this.store.active()
      const grams = new Map(act.map(m => [m.id, this.grams(m.text)]))
      const gone = new Set<string>()
      for (let i = 0; i < act.length; i++) for (let j = i + 1; j < act.length; j++) {
        const a = act[i], b = act[j]
        if (gone.has(a.id) || gone.has(b.id) || a.kind !== b.kind) continue
        if (hasDistinctOrdinal(a.text, b.text)) continue
        if (negated(a.text) !== negated(b.text) || hasPolarityConflict(a.text, b.text)) continue
        if (jaccard(grams.get(a.id)!, grams.get(b.id)!) < 0.75) continue
        const [keep, drop] = rank(a) >= rank(b) ? [a, b] : [b, a]
        if (drop.pinned) continue
        this.store.patch(keep.id, { importance: Math.max(keep.importance, drop.importance), pinned: keep.pinned || drop.pinned,
          text: drop.text.length > keep.text.length && !keep.pinned ? drop.text : keep.text }, now, 'merge', drop.source)
        this.store.patch(drop.id, { supersededBy: keep.id }, now, 'merged')
        gone.add(drop.id); merged++
      }
      this.store.setMeta('consolidated_at', String(now))
    })
    if (merged) this.app.log('memory', `合并了 ${merged} 条重复的记忆`)
    return merged
  }
}

type Cand = { kind: MemoryKind; text: string; slot: string; importance: number; confidence: number; eventAt?: number; pinned: boolean; source: string[]; ts: number }

/**
 * Secondary validation for LLM-emitted `op: 'supersede'`.
 * Prevents background extraction from arbitrarily superseding pinned memories,
 * distinct shared experiences / inside jokes, or unrelated preferences.
 */
export function canLlmSupersede(
  old: Pick<Row, 'kind' | 'text' | 'slot' | 'pinned' | 'eventAt'>,
  cand: Pick<Cand, 'kind' | 'text' | 'slot' | 'eventAt'>,
): boolean {
  if (old.pinned) return false
  if (hasDistinctOrdinal(old.text, cand.text)) return false
  if (old.slot && cand.slot && old.slot === cand.slot) return true

  const pc = detectPolarityConflict(old.text, cand.text)
  const isExplicitFlip = hasExplicitFlipReason(pc.reasons)
  const hasCorrection = hasCorrectionCue(cand.text)
  const overlap = hasTopicOverlap(old.text, cand.text)
  const sameDomain = sameStateDomain(old.text, cand.text)

  if (old.kind === 'event' || old.kind === 'relationship') {
    if (((isExplicitFlip && hasExplicitFlipCue(cand.text)) || hasCorrection) && (overlap || sameConflictTarget(old.text, cand.text, pc.reasons))) return true
    if (old.eventAt != null && cand.eventAt != null && Math.abs(old.eventAt - cand.eventAt) > 86_400_000 && overlap) return true
    return false
  }

  if (sameDomain) return true
  if ((pc.isConflict || negated(old.text) !== negated(cand.text)) && sameConflictTarget(old.text, cand.text, pc.reasons)) return true
  if (hasCorrection && (overlap || sameConflictTarget(old.text, cand.text, pc.reasons))) return true
  return false
}

const rank = (m: Row) => (m.pinned ? 100 : 0) + m.importance + m.source.length * 0.1 - m.createdAt / 1e15
const negated = (t: string) => /不|没|沒|(?<![特级級类類性区區个個分告辨])[别別](?!人)|戒|讨厌|討厭|不再|\b(?:not|no longer|never|don'?t|doesn'?t|hates?|quit|stopped)\b/i.test(t) // i18n-ok: pattern
const isAboutUser = (k: MemoryKind) => k === 'profile' || k === 'preference' || k === 'event'
function isMaterial(r: ArchiveRow): boolean { return (r.role === 'user' || r.role === 'assistant') && !r.hidden && !!r.text }
function isMaterialRow(r: ArchiveRow | undefined): r is ArchiveRow { return !!r && isMaterial(r) }
