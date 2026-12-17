import { randomUUID } from 'node:crypto'
import type { App, ContextStats, LlmMessage, LlmToolDef, Tool } from '../types.ts'
import type { CoreLlm, CoreLlmRequest } from './llm.ts'
import { tx } from './db.ts'
import { t } from '../i18n/index.ts'
import { redactArchive, pendingRedactions } from '../memory/index.ts'

// Request layout, in this exact order (DeepSeek caches by prefix):
//   system: persona | tools (frozen per segment) | system: misc (rules + memory snapshot + summaries) | archived messages | this turn
// 1-3 only change when a new segment starts; messages are append-only and replayed from archive.llm_json byte for byte.

export interface SummarySection { fromSeq: number; toSeq: number; fromTs: number; toTs: number; text: string }
export interface Segment { id: number; startedAt: number; startSeq: number; persona: string; toolsJson: string; misc: string; sections: SummarySection[] }
export interface Row { seq: number; id: string; turnId: string; ts: number; role: string; text: string; json: string; hidden: number }
export interface AppendItem { msg: LlmMessage; text: string; turnId: string; hidden?: boolean; ts?: number }

// i18n-ok: text for the model
export const NOTE_OPEN = '<备注>'
// i18n-ok: text for the model
export const NOTE_CLOSE = '</备注>'

// i18n-ok: text for the model
export const houseRules = (u: string) => `# 聊天规则（系统说明，别对${u}提起）
- 你在聊天软件上和${u}聊天，像真人发消息：一次发几条短的，每条之间用单独一行的 // 隔开，一般 1~4 条。不写长文，不用列表、标题、加粗。
- 不说“作为一个AI”“有什么可以帮你的”这种客服腔，不复述${u}的话。你可以有情绪、可以不知道、可以不想做、可以困。
- ${u}真心问你是不是 AI 的时候，不撒谎。
- ${u}消息末尾 ${NOTE_OPEN}…${NOTE_CLOSE} 里是系统告诉你的情况（现在几点、你在干嘛、想起来的事），${u}看不到，自然地参考，别提“备注”这两个字。
- 要查资料、读写文件就用工具。用之前可以先说一句短的，比如“等我查一下”。工具结果${u}看不到，要用自己的话告诉${u}。
- 想不起以前聊过的细节就用 recall_history 翻聊天记录，不要瞎编。
- 如果备注让你主动找${u}说话，但你觉得现在不合适，就只回 SKIP 四个字母。`

/** What she calls the owner (from onboarding); a neutral word before hatching. */
export function userName(app: App): string {
  try {
    // i18n-ok: text for the model
    return app.life.profile()?.userName?.trim() || '对方'
  } catch {
    // i18n-ok: text for the model
    return '对方'
  }
}

export function noteBlock(parts: string[]): string {
  const body = parts.map((p) => p.trim()).filter(Boolean).join('\n')
  return body ? `\n\n${NOTE_OPEN}\n${body}\n${NOTE_CLOSE}` : ''
}

export function renderSections(sections: SummarySection[]): string {
  if (!sections.length) return ''
  const d = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  // i18n-ok: text for the model
  return `# 之前聊过的事（较早的对话整理成的笔记，越往下越新；原话都还能用 recall_history 翻到）\n` +
    sections.map((s) => `## ${d(s.fromTs)} ~ ${d(s.toTs)}\n${s.text.trim()}`).join('\n\n')
}

export function createContext(app: App) {
  const llm = app.llm as CoreLlm
  const db = app.db
  const tokenCache = new Map<string, number>()
  let dirty = false

  const countStr = (s: string) => {
    const k = 's' + s.length + ':' + s.slice(0, 64) + s.slice(-64)
    let n = tokenCache.get(k)
    if (n === undefined) tokenCache.set(k, (n = llm.countTokens(s)))
    return n
  }
  const msgTokens = new Map<number, number>()
  const rowTokens = (r: Row) => {
    let n = msgTokens.get(r.seq)
    if (n === undefined) msgTokens.set(r.seq, (n = llm.countTokens([JSON.parse(r.json)])))
    return n
  }

  const snapshotBudget = () => Math.max(1500, Math.min(12_000, Math.floor(app.config.get().context.maxTokens * 0.04)))
  const buildMisc = (sections: SummarySection[], budget = snapshotBudget()) => {
    let snap = ''
    try {
      if (budget > 0) snap = app.memory.snapshot(budget).trim()
    } catch (e) {
      app.log('context', '读取长期记忆失败', e)
    }
    let skills = ''
    try {
      skills = app.skills?.index().trim() ?? ''
    } catch (e) {
      app.log('context', '读取技能目录失败', e)
    }
    // i18n-ok: text for the model
    return [houseRules(userName(app)), skills, snap && `# 你记得的事（长期记忆）\n${snap}`, renderSections(sections)].filter(Boolean).join('\n\n')
  }
  /** Room the frozen part may take: the window minus reserve and a minimum for the conversation itself. */
  const frozenRoom = () => {
    const c = app.config.get().context
    return c.maxTokens - c.reserveTokens - Math.min(c.keepRecentTokens, 4000)
  }
  const toolDefs = (): LlmToolDef[] => app.tools.defs()

  const loadSeg = (): Segment | null => {
    const r = db.prepare('SELECT * FROM segments ORDER BY id DESC LIMIT 1').get() as any
    if (!r) return null
    return { id: r.id, startedAt: r.started_at, startSeq: r.start_seq, persona: r.persona, toolsJson: r.tools_json, misc: r.misc, sections: JSON.parse(r.summary_json || '[]') }
  }
  let seg: Segment | null = null

  const ctx = {
    /** The current segment, created on first use (after every module is ready). */
    segment(): Segment {
      if (seg) return seg
      seg = loadSeg()
      if (!seg) {
        const next = (db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM archive').get() as { n: number }).n
        seg = ctx.startSegment({ startSeq: next, sections: [], reason: 'first' })
      }
      return seg
    },

    startSegment(p: { startSeq: number; sections: SummarySection[]; reason: string }): Segment {
      // "Forget this" is applied to the archive only here: changing old messages mid-segment would break the cached prefix.
      try {
        if (redactArchive(app)) msgTokens.clear()
      } catch (e) {
        app.log('context', '清除要忘掉的话失败', e)
      }
      const persona = app.life.persona()
      const toolsJson = JSON.stringify(toolDefs())
      let misc = buildMisc(p.sections)
      // A small window: shrink the memory snapshot until persona + tools + rules fit; say so if even that is not enough.
      const fixed = countStr(persona) + countStr(toolsJson)
      for (let b = snapshotBudget(); fixed + countStr(misc) > frozenRoom() && b > 0; ) {
        b = b > 400 ? Math.floor(b / 2) : 0
        misc = buildMisc(p.sections, b)
      }
      const need = fixed + countStr(misc)
      if (need > frozenRoom()) {
        const min = Math.ceil((need + app.config.get().context.reserveTokens + 4000) / 1000) * 1000
        app.log('context', `上下文太小：固定部分要 ${need} tokens`)
        app.bus.emit({ type: 'error', message: t('上下文长度设得太小了：光是她的人设、规则和工具说明就要 {need} tokens 左右，至少要设到 {min} 左右才能正常聊天', { need, min }) })
      }
      const startedAt = Date.now()
      const r = db.prepare('INSERT INTO segments(started_at, start_seq, persona, tools_json, misc, summary_json, reason) VALUES(?,?,?,?,?,?,?)')
        .run(startedAt, p.startSeq, persona, toolsJson, misc, JSON.stringify(p.sections), p.reason)
      seg = { id: Number(r.lastInsertRowid), startedAt, startSeq: p.startSeq, persona, toolsJson, misc, sections: p.sections }
      dirty = false
      return seg
    },

    rows(): Row[] {
      return (db.prepare('SELECT seq, id, turn_id, ts, role, text, llm_json, hidden FROM archive WHERE seq >= ? ORDER BY seq').all(ctx.segment().startSeq) as any[])
        .map((r) => ({ seq: r.seq, id: r.id, turnId: r.turn_id, ts: r.ts, role: r.role, text: r.text, json: r.llm_json, hidden: r.hidden }))
    },

    messages(): LlmMessage[] {
      return ctx.rows().map((r) => JSON.parse(r.json))
    },

    tools(): LlmToolDef[] {
      return JSON.parse(ctx.segment().toolsJson)
    },

    /** Full chat request: frozen prefix + archived messages + this turn's unarchived messages. */
    request(extra: LlmMessage[], o: Partial<CoreLlmRequest> = {}): CoreLlmRequest {
      const s = ctx.segment()
      const tools = ctx.tools()
      return {
        purpose: 'chat',
        thinking: app.config.get().human.thinking ?? 'low',
        maxTokens: chatMaxTokens(app.config.get().human.thinking ?? 'low'),
        ...o,
        messages: [{ role: 'system', content: s.persona }, { role: 'system', content: s.misc }, ...ctx.messages(), ...extra],
        tools: tools.length ? tools : undefined,
      }
    },

    append(items: AppendItem[]): number[] {
      const segId = ctx.segment().id
      const ins = db.prepare('INSERT INTO archive(id, turn_id, segment, ts, role, text, llm_json, hidden) VALUES(?,?,?,?,?,?,?,?)')
      return tx(db, () =>
        items.map((it) => Number(ins.run(randomUUID(), it.turnId, segId, it.ts ?? Date.now(), it.msg.role, it.text, JSON.stringify(withReasoning(it.msg)), it.hidden ? 1 : 0).lastInsertRowid)),
      )
    },

    markDirty() {
      dirty = true
    },
    /** Persona was edited or the tool set changed: the frozen prefix must be rebuilt (at a turn boundary). */
    needsRebase(): boolean {
      return dirty || JSON.stringify(toolDefs()) !== ctx.segment().toolsJson
    },
    /** The window got smaller than the frozen part: it has to be rebuilt with a smaller memory snapshot. */
    frozenTooBig(): boolean {
      const t = ctx.tokens()
      return t.persona + t.tools + t.misc > frozenRoom()
    },

    tokens(extra: LlmMessage[] = []) {
      const s = ctx.segment()
      const persona = countStr(s.persona)
      const tools = countStr(s.toolsJson)
      const misc = countStr(s.misc)
      const messages = ctx.rows().reduce((a, r) => a + rowTokens(r), 0) + (extra.length ? llm.countTokens(extra) : 0)
      return { persona, tools, misc, messages, total: persona + tools + misc + messages }
    },
    rowTokens,

    stats(): ContextStats {
      const c = app.config.get().context
      const t = ctx.tokens()
      const st = llm.stats()
      const segs = (db.prepare("SELECT COUNT(*) AS n FROM segments WHERE reason NOT IN ('first', 'rebase')").get() as { n: number }).n
      return {
        max: c.maxTokens,
        used: t.total,
        segment: ctx.segment().id,
        parts: { persona: t.persona, tools: t.tools, misc: t.misc, messages: t.messages, reserve: c.reserveTokens },
        cacheHitRate: st.cacheHitRate,
        tokensTotal: st.tokensTotal,
        compactions: segs,
      }
    },

    /** After a crash: answer dangling tool calls and close an unanswered turn, so the history is valid again. */
    repair(): number {
      const rows = ctx.rows()
      if (!rows.length) return 0
      const fixes: AppendItem[] = []
      let i = rows.length - 1
      while (i >= 0 && rows[i].role === 'tool') i--
      const last = rows[i]
      if (last?.role === 'assistant') {
        const m = JSON.parse(last.json) as LlmMessage
        const answered = new Set(rows.slice(i + 1).map((r) => (JSON.parse(r.json) as LlmMessage).tool_call_id))
        for (const c of m.tool_calls ?? [])
          // i18n-ok: text for the model
          if (!answered.has(c.id)) fixes.push({ turnId: last.turnId, hidden: true, text: '', msg: { role: 'tool', tool_call_id: c.id, content: '（程序中途停了，这个工具没跑完，没有结果）' } })
      }
      const tail = fixes.length ? 'tool' : rows[rows.length - 1].role
      if (tail === 'user' || tail === 'tool') {
        const turnId = rows[rows.length - 1].turnId
        const said = (db.prepare("SELECT text FROM bubbles WHERE turn_id = ? AND role = 'pet' ORDER BY ts").all(turnId) as { text: string }[]).map((b) => b.text)
        // i18n-ok: text for the model
        const text = said.length ? said.join('\n//\n') : '（刚才断线了，没来得及回）'
        fixes.push({ turnId, hidden: !said.length, text: said.length ? text : '', msg: { role: 'assistant', content: text } })
      }
      if (fixes.length) {
        ctx.append(fixes)
        app.log('context', `修复了 ${fixes.length} 条中断的历史`)
      }
      return fixes.length
    },

    reset() {
      seg = null
      msgTokens.clear()
    },
  }

  /** Most providers count reasoning against the reply limit, so thinking gets more room. */
  function chatMaxTokens(thinking: string) {
    const reserve = app.config.get().context.reserveTokens
    if (thinking === 'off') return Math.max(512, Math.min(8192, Math.floor(reserve / 2)))
    return Math.max(2048, Math.min(32_000, Math.floor(reserve * 0.75)))
  }
  return ctx
}
export type Context = ReturnType<typeof createContext>

/**
 * With thinking on and tools present, DeepSeek wants reasoning_content passed back on every assistant message.
 * Messages that had none (thinking was off, or written by us) get an empty one when archived, so the
 * history can be replayed byte for byte whatever the setting is later.
 */
export function withReasoning(m: LlmMessage): LlmMessage {
  if (m.role !== 'assistant' || typeof m.reasoning_content === 'string') return m
  return { ...m, reasoning_content: '' }
}

/** Tool: search the never-deleted raw archive, or read the conversation around a hit. */
export function recallHistoryTool(): Tool {
  return {
    name: 'recall_history',
    description: '翻以前的聊天记录（所有原话都存着，就算已经被整理成笔记也能找到）。用 query 搜关键词；看到结果里的 seq 后，可以用 around_seq 读那附近完整的对话。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '要找的关键词，比如人名、东西、事情' },
        around_seq: { type: 'integer', description: '读这条记录前后的对话（seq 来自搜索结果）' },
        limit: { type: 'integer', description: '最多返回几条，默认 8' },
      },
    },
    label: (a) => (a?.around_seq ? t('翻聊天记录') : t('翻聊天记录：{q}', { q: String(a?.query ?? '').slice(0, 20) })),
    async run(a, c) {
      const fmt = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false })
      // i18n-ok: text for the model
      const who = (r: string) => (r === 'user' ? '主人' : r === 'assistant' ? '我' : r === 'tool' ? '工具' : r)
      if (a?.around_seq) {
        const seq = Number(a.around_seq)
        const forgotten = new Set(pendingRedactions(c.app))
        const rows = (c.app.db.prepare("SELECT seq, id, ts, role, text FROM archive WHERE seq BETWEEN ? AND ? AND hidden = 0 AND role != 'system' ORDER BY seq").all(seq - 8, seq + 8) as any[])
          .filter((r) => !forgotten.has(r.id))
        // i18n-ok: text for the model
        if (!rows.length) return { text: '那附近没有记录', summary: t('没找到') }
        // i18n-ok: text for the model
        return { text: rows.map((r) => `[${r.seq}] ${fmt(r.ts)} ${who(r.role)}：${String(r.text).slice(0, 600)}`).join('\n'), summary: t('读了 {n} 条', { n: rows.length }) }
      }
      const q = String(a?.query ?? '').trim()
      // i18n-ok: text for the model
      if (!q) return { text: '要给一个关键词（query）', isError: true }
      const hits = c.app.memory.searchArchive(q, { limit: Math.min(20, Number(a?.limit) || 8) })
      // i18n-ok: text for the model
      if (!hits.length) return { text: `聊天记录里没找到「${q}」`, summary: t('没找到') }
      return {
        // i18n-ok: text for the model
        text: hits.map((h) => `[seq ${h.seq}] ${fmt(h.ts)} ${who(h.role)}：${h.text.slice(0, 400)}${h.context ? `\n  （上下文：${h.context.slice(0, 300)}）` : ''}`).join('\n'),
        summary: t('找到 {n} 条', { n: hits.length }),
      }
    },
  }
}
