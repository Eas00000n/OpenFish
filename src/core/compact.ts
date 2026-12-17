import { t } from '../i18n/index.ts'
import type { App, LlmMessage } from '../types.ts'
import type { Context, Row, SummarySection } from './context.ts'
import type { CoreLlm } from './llm.ts'
import { LlmError } from './llm.ts'
import { pendingRedactions } from '../memory/index.ts'

// Compaction in layers, so that practically nothing is lost:
//  a) the raw archive is never deleted (recall_history searches it);
//  b) memory.flush() extracts long-term facts before messages leave the context;
//  c) a structured summary, asked for by appending to the existing prefix (cache hit);
//  d) a second pass that lists facts the summary missed and patches them in;
//  e) the most recent keepRecentTokens stay verbatim, cut only at the start of a user turn.
// Older summary sections are kept as they are and only merged when they grow too long.

export type CompactReason = 'idle' | 'emergency' | 'overflow' | 'manual' | 'rebase'

// i18n-ok: text for the model
const SUMMARY_PROMPT = (until: string) => `【整理记忆】先别回复我，这条是系统消息。上面的对话太长了，要把较早的部分整理成笔记，之后只保留笔记和最近的对话，原话还能用 recall_history 翻到。
请整理${until}。前面「之前聊过的事」里已经有的不用重复。
用第一人称写（我=你自己，主人=和你聊天的人），按下面的标题，每条一行以“- ”开头，越具体越好。原话、名字、数字、日期、时间、地点、链接、文件名都要原样保留；不确定的标“（不确定）”；某一项没有就写“- 无”。
## 关于主人（身份、喜好、近况、身边的人和宠物）
## 约定和没做完的事（谁答应了谁什么、什么时候、做到哪了）
## 聊过的话题、梗和外号
## 心情和关系（主人和我现在的状态，有没有闹别扭、和好了没）
## 做过的决定
## 用过的文件、网页和工具（路径、结果）
## 重要原话（逐字引用，注明是谁说的）
## 时间线（日期时间 + 一句话）`

// i18n-ok: text for the model
const CHECK_PROMPT = `【整理记忆·检查】先别回复我，这条也是系统消息。对照被整理的那部分对话，逐条找出上面笔记里漏掉或写错的具体事实：人名、数字、日期、时间、地点、链接、文件名、承诺、原话、主人的喜好和忌讳、发生过的事。只输出要补充或更正的条目，每条一行以“- ”开头；如果什么都没漏，只输出“无”。`

// i18n-ok: text for the model
const TRANSCRIPT_SYSTEM = `你在帮一个聊天角色整理她和主人的聊天记录。只根据给你的记录写笔记，不要编。`

export interface CompactDeps { app: App; ctx: Context }
export interface CompactResult { done: boolean; dropped: number; kept: number; reason: string }

/** Index of the first row kept verbatim: a user message, keeping about keepRecentTokens at the end. */
export function findCut(rows: Row[], keepTokens: number, tokens: (r: Row) => number): number {
  let acc = 0
  let i = rows.length
  while (i > 0 && acc + tokens(rows[i - 1]) <= keepTokens) acc += tokens(rows[--i])
  // never split a turn (and so never a tool call from its result): move forward to the next user message
  while (i < rows.length && rows[i].role !== 'user') i++
  // the newest turn always stays verbatim, even when it alone is bigger than keepTokens
  if (i === rows.length) {
    const lastUser = rows.findLastIndex((r) => r.role === 'user')
    if (lastUser >= 0) i = lastUser
  }
  return i
}

export async function compact(d: CompactDeps, reason: CompactReason, signal?: AbortSignal): Promise<CompactResult> {
  const { app, ctx } = d
  const llm = app.llm as CoreLlm
  const conf = app.config.get().context
  const rows = ctx.rows()
  const seg = ctx.segment()
  // A rebase only rebuilds the frozen prefix; it drops messages only when they would not fit anyway.
  const keep = reason === 'rebase' ? Math.max(conf.keepRecentTokens, budget(app) - ctx.tokens().persona - ctx.tokens().misc - 4000) : conf.keepRecentTokens
  const cut = findCut(rows, keep, ctx.rowTokens)
  if (cut === 0) {
    // i18n-ok: text for the model
    if (reason !== 'rebase') return { done: false, dropped: 0, kept: rows.length, reason: '没有可以整理的旧消息' }
    ctx.startSegment({ startSeq: seg.startSeq, sections: seg.sections, reason: 'rebase' })
    return { done: true, dropped: 0, kept: rows.length, reason }
  }
  const dropped = rows.slice(0, cut)
  const last = dropped[dropped.length - 1]
  const nextSeq = cut < rows.length ? rows[cut].seq : last.seq + 1

  app.bus.emit({ type: 'compaction', phase: 'start' })
  try {
    try {
      await app.memory.flush(last.seq)
    } catch (e) {
      if (reason !== 'emergency' && reason !== 'overflow') throw e
      app.log('compact', '记忆提取没完成，先继续压缩（原话都还在档案里）', e)
    }
    const forget = forgottenNote(app)
    // i18n-ok: text for the model
    const until = cut < rows.length ? `从这一段开头，到主人说「${firstLine(rows[cut].text)}」之前的内容（这句和它后面的不用写）` : '上面这一段全部的对话'
    let text: string
    let check = ''
    const full = ctx.tokens()
    const fits = full.total + 9000 < conf.maxTokens
    if (fits) {
      // Appended to the exact prefix of the chat requests, so almost all of it is a cache hit.
      const ask: LlmMessage = { role: 'user', content: SUMMARY_PROMPT(until) + forget }
      const r1 = await llm.chat(ctx.request([ask], { purpose: 'compact.summary', toolChoice: 'none', maxTokens: 6000, signal }))
      text = String(r1.message.content ?? '').trim()
      if (!text) throw new Error(t('总结是空的'))
      try {
        const said: LlmMessage = { ...r1.message, content: text, reasoning_content: r1.message.reasoning_content ?? '' }
        const r2 = await llm.chat(ctx.request([ask, said, { role: 'user', content: CHECK_PROMPT }], { purpose: 'compact.check', toolChoice: 'none', maxTokens: 3000, signal }))
        check = String(r2.message.content ?? '').trim()
      } catch (e) {
        if (signal?.aborted) throw e
        app.log('compact', '检查遗漏那一步失败了，先用总结', e)
      }
    } else {
      ;({ text, check } = await summarizeTranscript(app, dropped, forget, signal))
    }
    // i18n-ok: text for the model
    if (check && !/^[-\s]*无[。.]?$/.test(check)) text += `\n## 补充和更正\n${check}`
    let sections: SummarySection[] = [...seg.sections, { fromSeq: dropped[0].seq, toSeq: last.seq, fromTs: dropped[0].ts, toTs: last.ts, text }]
    sections = await condense(app, sections, signal)
    ctx.startSegment({ startSeq: nextSeq, sections, reason })
    app.log('compact', `压缩完成（${reason}）：整理了 ${dropped.length} 条，保留 ${rows.length - cut} 条原话`)
    app.bus.emit({ type: 'compaction', phase: 'done', detail: t('整理了 {n} 条旧消息', { n: dropped.length }) })
    return { done: true, dropped: dropped.length, kept: rows.length - cut, reason }
  } catch (e) {
    const msg = e instanceof LlmError ? e.message : String((e as Error)?.message ?? e)
    app.log('compact', `压缩失败，保留原来的上下文：${msg}`, e)
    app.bus.emit({ type: 'compaction', phase: 'error', detail: t('整理旧消息失败，稍后再试（{msg}）', { msg }) })
    throw e
  }
}

export const budget = (app: App) => {
  const c = app.config.get().context
  return c.maxTokens - c.reserveTokens
}

const firstLine = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 30 ? t.slice(0, 30) + '…' : t
}

/** What the owner asked to forget must not survive in the notes. */
function forgottenNote(app: App): string {
  let ids: string[] = []
  try {
    ids = pendingRedactions(app)
  } catch {}
  if (!ids.length) return ''
  const q = app.db.prepare('SELECT text FROM archive WHERE id = ?')
  const said = ids.map((id) => (q.get(id) as { text: string } | undefined)?.text?.trim()).filter(Boolean).slice(0, 30)
  // i18n-ok: text for the model
  return `\n注意：主人要求忘掉一些话${said.length ? '（下面这些）' : ''}，它们的内容一个字都不要写进笔记。${said.map((t) => `\n- 「${t!.slice(0, 200)}」`).join('')}`
}

function transcript(rows: Row[]): string {
  const fmt = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false })
  return rows
    .map((r) => {
      // i18n-ok: text for the model
      const who = r.role === 'user' ? (r.hidden ? '（系统提示）' : '主人') : r.role === 'assistant' ? '我' : '工具'
      let t = r.text
      if (r.role === 'assistant' && !t) {
        const m = JSON.parse(r.json) as LlmMessage
        // i18n-ok: text for the model
        t = (m.tool_calls ?? []).map((c) => `（用了工具 ${c.function.name} ${c.function.arguments.slice(0, 200)}）`).join(' ')
      }
      // i18n-ok: text for the model
      return `[${fmt(r.ts)}] ${who}：${r.role === 'tool' ? t.slice(0, 1500) : t}`
    })
    .join('\n')
}

/** Fallback when the context is too big to append to: summarize the dropped part as plain text, chunk by chunk. */
async function summarizeTranscript(app: App, rows: Row[], forget: string, signal?: AbortSignal) {
  const llm = app.llm as CoreLlm
  const conf = app.config.get()
  const chunkTokens = Math.max(2000, Math.floor(conf.context.maxTokens / 2))
  const chunks: Row[][] = [[]]
  let acc = 0
  let gone = new Set<string>()
  try {
    gone = new Set(pendingRedactions(app))
  } catch {}
  for (const r of rows.filter((x) => !gone.has(x.id))) {
    const n = llm.countTokens(transcript([r]))
    if (acc + n > chunkTokens && chunks[chunks.length - 1].length) chunks.push([]), (acc = 0)
    chunks[chunks.length - 1].push(r)
    acc += n
  }
  const parts: string[] = []
  const checks: string[] = []
  for (const c of chunks) {
    if (!c.length) continue
    const log = transcript(c)
    // i18n-ok: text for the model
    const ask = SUMMARY_PROMPT('下面这段聊天记录').replace('上面的对话太长了', '这段对话太长了') + forget
    const msgs: LlmMessage[] = [{ role: 'system', content: TRANSCRIPT_SYSTEM }, { role: 'user', content: `${log}\n\n${ask}` }]
    const r = await llm.chat({ purpose: 'compact.summary', model: conf.provider.utilityModel, messages: msgs, maxTokens: 6000, signal })
    const text = String(r.message.content ?? '').trim()
    if (!text) throw new Error(t('总结是空的'))
    parts.push(text)
    try {
      const r2 = await llm.chat({ purpose: 'compact.check', model: conf.provider.utilityModel, messages: [...msgs, { role: 'assistant', content: text }, { role: 'user', content: CHECK_PROMPT }], maxTokens: 3000, signal })
      const ck = String(r2.message.content ?? '').trim()
      if (ck && !/^[-\s]*无[。.]?$/.test(ck)) checks.push(ck)
    } catch (e) {
      if (signal?.aborted) throw e
    }
  }
  // i18n-ok: text for the model
  return { text: parts.join('\n\n') || '- 无', check: checks.join('\n') }
}

/** Keeps sections as written; when they take too much room, merges the oldest half into one (facts kept). */
async function condense(app: App, sections: SummarySection[], signal?: AbortSignal): Promise<SummarySection[]> {
  const llm = app.llm as CoreLlm
  const conf = app.config.get()
  const limit = Math.max(1500, Math.min(24_000, Math.floor(conf.context.maxTokens * 0.08)))
  const size = (s: SummarySection[]) => s.reduce((a, x) => a + llm.countTokens(x.text), 0)
  if (sections.length < 3 || size(sections) <= limit) return sections
  const n = Math.max(2, Math.floor(sections.length / 2))
  const old = sections.slice(0, n)
  // i18n-ok: text for the model
  const ask = `下面是我（一个聊天角色）和主人之前聊天整理出来的几段笔记，按时间从早到晚。请把它们合并成一份更短的笔记，用同样的标题。规则：所有具体事实（名字、数字、日期、地点、链接、文件名、约定、原话、主人的喜好）一个都不能丢；已经过时或被后来推翻的事写成“以前……后来……”；重复的合并；只删客套和废话。\n\n` +
    // i18n-ok: text for the model
    old.map((s, i) => `=== 第 ${i + 1} 段 ===\n${s.text}`).join('\n\n')
  try {
    const r = await llm.chat({ purpose: 'compact.condense', model: conf.provider.utilityModel, messages: [{ role: 'system', content: TRANSCRIPT_SYSTEM }, { role: 'user', content: ask }], maxTokens: 8000, signal })
    const text = String(r.message.content ?? '').trim()
    if (!text) return sections
    return [{ fromSeq: old[0].fromSeq, toSeq: old[n - 1].toSeq, fromTs: old[0].fromTs, toTs: old[n - 1].toTs, text }, ...sections.slice(n)]
  } catch (e) {
    if (signal?.aborted) throw e
    app.log('compact', '合并旧笔记失败，先原样保留', e)
    return sections
  }
}
