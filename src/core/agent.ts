import { randomUUID } from 'node:crypto'
import type { AgentApi, App, Approval, ChatMessage, ImageRef, LlmMessage, LlmPart, ToolRun } from '../types.ts'
import { createContext, noteBlock, userName, NOTE_OPEN, NOTE_CLOSE, type AppendItem, type Context } from './context.ts'
import { compact as runCompact, budget, type CompactReason } from './compact.ts'
import { LlmError, hasLeakedToolMarkup, stripLeakedToolMarkup, type CoreLlm } from './llm.ts'
import { fileInfo } from './files.ts'
import { t } from '../i18n/index.ts'

const MAX_STEPS = 12
const MAX_DUPLICATE_CALLS = 2
const MAX_DENIALS = 2
const APPROVAL_TIMEOUT = 5 * 60_000
const TOOL_TEXT_LIMIT = 20_000
const TYPING_TTL = 6000
// How often to look for a quiet moment to compact (env override for tests).
const IDLE_CHECK_MS = Number(process.env.OPENFISH_IDLE_CHECK_MS) || 60_000
const REMARK_FLUSH_MS = Number(process.env.OPENFISH_REMARK_FLUSH_MS) || 90_000

type Phase = 'thinking' | 'tools' | 'speaking'
interface Turn {
  id: string
  phase: Phase
  stop: AbortController // the owner pressed stop
  call: AbortController | null // the recall or LLM call in flight
  newInput: boolean // the owner wrote while this turn was running
  proactive: boolean
  thinking: string[] // raw reasoning of each model call in this turn, for display only
  firstBubble: ChatMessage | null
}

interface TurnBreaker {
  callCounts: Map<string, number>
  deniedNames: Set<string>
  deniedSigs: Set<string>
  deniedTotal: number
  tripped: boolean
}

function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']'
  const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return '{' + entries.map(([k, val]) => JSON.stringify(k) + ':' + stableJson(val)).join(',') + '}'
}
function toolSignature(name: string, rawArgs: string): string {
  const trimmed = rawArgs.trim()
  if (!trimmed) return `${name}\0{}`
  try {
    return `${name}\0${stableJson(JSON.parse(trimmed))}`
  } catch {
    return `${name}\0${trimmed}`
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res) => {
    if (signal?.aborted || ms <= 0) return res()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener('abort', done)
      res()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
const isSkip = (s: string) => /^\W*SKIP\W*$/i.test(s.trim())
const errMsg = (e: unknown) => (e instanceof LlmError ? e.message : t('出了点问题：{msg}', { msg: String((e as Error)?.message ?? e).slice(0, 200) }))

export type CoreAgent = AgentApi & {
  ctx: Context
  start(): void
  shutdown(): Promise<void>
  history(before?: number, limit?: number): ChatMessage[]
  /** First words after hatching: kept in the history like a normal reply. */
  greet(text: string): Promise<ChatMessage[]>
  /** Persona edited / pet re-hatched: rebuild the frozen prefix before the next turn. */
  personaChanged(): void
  /** Settings changed (e.g. a key was added): answer what is still waiting. */
  kick(): void
  /** Provider, model or context size changed: adapt the context at the next quiet moment. */
  settingsChanged(): void
  /** Resolves when nothing is waiting or running (tests, shutdown). */
  idle(): Promise<void>
}

export function createAgent(app: App): CoreAgent {
  const llm = app.llm as CoreLlm
  const ctx = createContext(app)
  const pending: ChatMessage[] = []
  type Decision = 'allow' | 'deny' | 'closed' // closed: the program shut down before the owner answered
  const approvals = new Map<string, { approval: Approval; finish: (d: Decision) => void }>()
  let lastInputAt = 0
  let typingUntil = 0
  let timer: NodeJS.Timeout | null = null
  let idleTimer: NodeJS.Timeout | null = null
  let turn: Turn | null = null
  let chain: Promise<unknown> = Promise.resolve()
  let busy = false
  let compactRetryAt = 0
  let closed = false
  let stalled = false // the last turn failed; what is left waits for the next message

  // ---- bubbles (what the chat UI shows) ----
  const insBubble = app.db.prepare('INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id, proactive, client_id, consumed, thinking, activity_id, care, via, reply_to) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  const toChat = (r: any): ChatMessage => {
    const m: ChatMessage = { id: r.id, role: r.role, text: r.text, images: JSON.parse(r.images || '[]'), ts: r.ts, turnId: r.turn_id ?? '' }
    if (r.sticker) m.sticker = r.sticker
    if (r.proactive) m.proactive = true
    if (r.client_id) m.clientId = r.client_id
    if (r.thinking) m.thinking = r.thinking
    if (r.activity_id) m.activityId = r.activity_id
    if (r.care) try { m.care = JSON.parse(r.care) } catch { /* a broken card stays a plain bubble */ }
    if (r.via) try { m.via = JSON.parse(r.via) } catch { /* unknown origin: shown as typed in the app */ }
    if (r.reply_to) m.replyTo = r.reply_to
    return m
  }
  // For pet bubbles `consumed` = already part of the model context (0 only for activity remarks not yet recorded).
  const saveBubble = (m: ChatMessage, consumed: boolean) =>
    insBubble.run(m.id, m.role, m.text, JSON.stringify(m.images), m.sticker ?? null, m.ts, m.turnId, m.proactive ? 1 : 0, m.clientId ?? null, consumed ? 1 : 0, m.thinking ?? null, m.activityId ?? null, m.care ? JSON.stringify(m.care) : null, m.via ? JSON.stringify(m.via) : null, m.replyTo ?? null)
  const selReply = app.db.prepare('SELECT role, text, sticker, images, care FROM bubbles WHERE id = ?')
  const formatUserLines = (items: ChatMessage[]): string => items.map((m) => {
    let line = m.text
    if (m.replyTo) {
      const ref = selReply.get(m.replyTo) as any
      if (ref) {
        let snippet = String(ref.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
        if (!snippet && ref.care) {
          try { snippet = String(JSON.parse(ref.care)?.name ?? '').trim() } catch {}
        }
        if (!snippet && ref.sticker) snippet = '[表情]' // i18n-ok: text for the model
        if (!snippet) {
          try { if (JSON.parse(ref.images || '[]').length) snippet = '[图片]' } catch {} // i18n-ok: text for the model
        }
        if (snippet) {
          const who = ref.role === 'pet' ? '你' : userName(app) // i18n-ok: text for the model
          const prefix = `（回复 ${who}「${snippet}」）` // i18n-ok: text for the model
          line = m.text ? `${prefix} ${m.text}` : prefix
        }
      }
    }
    return line
  }).filter(Boolean).join('\n')
  const thinkingOf = (t: Turn) => t.thinking.map((x) => x.trim()).filter(Boolean).join('\n\n')
  /** The thinking grew after the first bubble was shown (tool steps): update it in place. */
  function updateThinking(t: Turn) {
    const b = t.firstBubble
    const text = thinkingOf(t)
    if (!b || !text || b.thinking === text) return
    b.thinking = text
    app.db.prepare('UPDATE bubbles SET thinking = ? WHERE id = ?').run(text, b.id)
    app.bus.emit({ type: 'message', message: { ...b } })
  }

  /** Serializes turns and compactions. */
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(async () => {
      busy = true
      try {
        return await fn()
      } finally {
        busy = false
        // a message that came while she was busy (greeting, compacting) found the queue taken: answer it now
        // (not after a failed turn: that waits for the next message or a settings change, as before)
        if (pending.length && !closed && !timer && !stalled && llm.hasKey()) schedule()
      }
    })
    chain = run.catch(() => {})
    return run
  }

  const settledIn = () => Math.max(lastInputAt + app.config.get().human.debounceMs, typingUntil) - Date.now()
  async function waitSettled(signal?: AbortSignal) {
    for (let w = settledIn(); w > 0 && !signal?.aborted; w = settledIn()) await sleep(Math.min(w, 1000), signal)
  }

  function schedule() {
    if (closed) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (settledIn() > 0) return schedule()
      if (busy || !pending.length) return
      if (!llm.hasKey()) {
        app.bus.emit({ type: 'error', message: t('还没有填 API key，她现在没法回你。去「设置」里填一下就好～') })
        return
      }
      exclusive(drainLoop).catch((e) => app.log('agent', '回合出错', e))
    }, Math.max(50, settledIn()))
  }

  async function drainLoop() {
    while (pending.length && !closed) {
      await waitSettled()
      if (!pending.length) break
      const r = await runTurn(null)
      if (r === 'error') {
        stalled = true
        break
      }
    }
    scheduleIdle()
  }

  // ---- building this turn's user message ----
  async function userMessage(items: ChatMessage[], turnId: string, signal: AbortSignal): Promise<AppendItem> {
    const text = formatUserLines(items)
    const images = items.flatMap((m) => m.images)
    const note: string[] = []
    try {
      note.push(app.life.nowNote())
    } catch (e) {
      app.log('agent', 'nowNote 出错', e)
    }
    try {
      const brief = app.activity?.brief?.()
      if (brief) note.push(brief)
    } catch (e) {
      app.log('agent', 'activity.brief 出错', e)
    }
    try {
      const roomBrief = app.hub?.rooms?.briefFor?.(app.petId ?? 'main')
      if (roomBrief) note.push(roomBrief)
    } catch (e) {
      app.log('agent', 'rooms.briefFor 出错', e)
    }
    try {
      const recall = await Promise.race([
        app.memory.recall(text, String(ctx.segment().id), 1500, signal),
        new Promise<string>(resolve => {
          if (signal.aborted) resolve('')
          else signal.addEventListener('abort', () => resolve(''), { once: true })
        }),
      ])
      if (recall) note.push(recall)
    } catch (e) {
      app.log('agent', '回忆出错', e)
    }
    const tail = noteBlock(note)
    // i18n-ok: text for the model
    const body = text || (images.length ? '（发了图片）' : '')
    const content: string | LlmPart[] = images.length
      ? [{ type: 'text', text: body }, ...images.map((i): LlmPart => ({ type: 'image_url', image_url: { url: i.url } })), ...(tail ? [{ type: 'text' as const, text: tail.trimStart() }] : [])]
      : body + tail
    app.db.prepare(`UPDATE bubbles SET turn_id = ?, consumed = 1 WHERE id IN (${items.map(() => '?').join(',')})`).run(turnId, ...items.map((m) => m.id))
    return { msg: { role: 'user', content }, text, turnId }
  }
  function takePending(): ChatMessage[] {
    return pending.splice(0, pending.length)
  }
  function giveBack(items: ChatMessage[]) {
    pending.unshift(...items)
    if (items.length) app.db.prepare(`UPDATE bubbles SET consumed = 0 WHERE id IN (${items.map(() => '?').join(',')})`).run(...items.map((m) => m.id))
  }

  /**
   * Stop pressed while messages still wait (debounce, or queued behind a running turn): she does not answer them.
   * They stay in the chat, and the model sees them next time together with a note that she was stopped.
   */
  function dropPending() {
    if (!pending.length) return
    const items = takePending()
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    const turnId = randomUUID()
    app.db.prepare(`UPDATE bubbles SET turn_id = ?, consumed = 1 WHERE id IN (${items.map(() => '?').join(',')})`).run(turnId, ...items.map((m) => m.id))
    const text = formatUserLines(items)
    const images = items.flatMap((m) => m.images)
    // i18n-ok: text for the model
    const body = text || (images.length ? '（发了图片）' : '')
    const content: string | LlmPart[] = images.length ? [{ type: 'text', text: body }, ...images.map((i): LlmPart => ({ type: 'image_url', image_url: { url: i.url } }))] : body
    exclusive(async () => {
      ctx.append([
        { turnId, text, msg: { role: 'user', content } },
        // i18n-ok: text for the model
        { turnId, hidden: true, text: '', msg: { role: 'assistant', content: '（主人刚发完就叫停了，这次没有回）' } },
      ])
    }).catch((e) => app.log('agent', '记录叫停的消息失败', e))
  }

  // ---- one turn: model call -> tools -> ... -> bubbles ----
  async function runTurn(proactive: string | null): Promise<ChatMessage[] | 'error' | 'requeue'> {
    if (ctx.needsRebase()) await tryCompact('rebase')
    await recordRemarks()
    const t: Turn = { id: randomUUID(), phase: 'thinking', stop: new AbortController(), call: null, newInput: false, proactive: !!proactive, thinking: [], firstBubble: null }
    turn = t
    let held: ChatMessage[] = [] // bubbles whose user message is not archived yet
    let unarchived: AppendItem[] = []
    let archivedSome = false
    let overflowRetried = false
    let dsmlRetried = false
    let transientCorrection: LlmMessage | null = null
    let forceNoTools = false
    const breaker: TurnBreaker = { callCounts: new Map(), deniedNames: new Set(), deniedSigs: new Set(), deniedTotal: 0, tripped: false }
    const takeInto = async () => {
      held.push(...takePending())
      t.phase = 'thinking'
      t.newInput = false
      t.call = new AbortController()
      try {
        const signal = AbortSignal.any([t.call.signal, t.stop.signal, AbortSignal.timeout(8000)])
        unarchived = [await userMessage(held, t.id, signal)]
      } finally {
        t.call = null
      }
    }
    const archive = (items: AppendItem[]) => {
      ctx.append(items)
      unarchived = []
      held = []
      archivedSome = true
    }
    try {
      if (proactive) {
        let now = ''
        try {
          now = app.life.nowNote()
        } catch {}
        // i18n-ok: text for the model
        unarchived.push({ hidden: true, turnId: t.id, text: '', msg: { role: 'user', content: `${NOTE_OPEN}\n（这条不是${userName(app)}发的，是给你的提示）${proactive}\n${now}\n${NOTE_CLOSE}` } })
      } else {
        await takeInto()
      }
      for (let step = 0; ; step++) {
        if (t.stop.signal.aborted) return finishStopped(t, unarchived)
        const working = transientCorrection ? [...unarchived.map((u) => u.msg), transientCorrection] : unarchived.map((u) => u.msg)
        if (ctx.tokens(working).total > budget(app)) await tryCompact('emergency')
        // A correction may have arrived during recall or compaction, before a chat request existed.
        if (!proactive && pending.length) {
          await waitSettled(t.stop.signal)
          if (pending.length && !t.stop.signal.aborted) await takeInto()
          step--
          continue
        }
        if (t.stop.signal.aborted) return finishStopped(t, unarchived)
        const noTools = forceNoTools || step >= MAX_STEPS - 1
        t.phase = 'thinking'
        t.call = new AbortController()
        const onStop = () => t.call?.abort()
        t.stop.signal.addEventListener('abort', onStop, { once: true })
        app.bus.emit({ type: 'typing', active: true })
        let res
        try {
          res = await llm.chat(ctx.request(working, { signal: t.call.signal, ...(noTools ? { tools: [], toolChoice: 'none' } : {}) }))
        } catch (e) {
          app.bus.emit({ type: 'typing', active: false })
          if (t.stop.signal.aborted) return finishStopped(t, unarchived)
          if (e instanceof LlmError && e.code === 'aborted' && t.newInput) {
            // The owner wrote again while she was thinking: read it first, like a person would.
            t.newInput = false
            transientCorrection = null
            if (proactive) return 'requeue'
            // Unanswered user messages are rebuilt together with the new ones into one message.
            giveBack(held)
            held = []
            unarchived = []
            if (!archivedSome) return 'requeue'
            await waitSettled(t.stop.signal)
            if (pending.length) await takeInto()
            step--
            continue
          }
          if (e instanceof LlmError && e.code === 'context' && !overflowRetried) {
            overflowRetried = true
            await tryCompact('overflow')
            step--
            continue
          }
          throw e
        } finally {
          t.stop.signal.removeEventListener('abort', onStop)
          t.call = null
        }
        const msg = res.message
        transientCorrection = null
        if (typeof res.thinking === 'string') t.thinking.push(res.thinking)
        if (msg.tool_calls?.length) {
          if (noTools) {
            // Hard ceiling: never run tools when tools were disabled (e.g. provider ignored toolChoice/omitted tools).
            app.log('agent', `模型在禁用工具后仍返回了 ${msg.tool_calls.length} 个工具调用，强制结束本回合`)
            app.bus.emit({ type: 'typing', active: false })
            const raw = stripLeakedToolMarkup(String(msg.content ?? '')).trim()
            if (proactive && (!raw || isSkip(raw) || t.newInput || pending.length)) {
              if (unarchived.length) ctx.repair()
              return []
            }
            if (raw) {
              const out = await speak(t, raw, !!proactive)
              updateThinking(t)
              const cleanMsg: LlmMessage = {
                role: 'assistant',
                content: out.all ? raw : out.raw,
                ...(typeof msg.reasoning_content === 'string' ? { reasoning_content: msg.reasoning_content } : {}),
              }
              archive([...unarchived, { msg: cleanMsg, text: out.raw, turnId: t.id }])
              try {
                app.memory.afterTurn(t.id)
              } catch (e) {
                app.log('agent', 'afterTurn 出错', e)
              }
              app.bus.emit({ type: 'context', context: ctx.stats() })
              return out.sent
            }
            // i18n-ok: text for the model
            archive([...unarchived, { hidden: true, msg: { role: 'assistant', content: '（工具调用已达上限，这次没有继续执行）' }, text: '', turnId: t.id }])
            app.bus.emit({ type: 'context', context: ctx.stats() })
            return []
          }
          const said = stripLeakedToolMarkup(String(msg.content ?? '')).trim()
          if (said && !proactive) await speak(t, said, false)
          t.phase = 'tools'
          // Archive the current turn's user input and assistant tool_calls before executing tools,
          // so tools inspecting rowsOfTurn (e.g. remember / forget_memory) see what the user just said.
          archive([...unarchived, { msg, text: said, turnId: t.id }])
          const results = await runTools(t, msg.tool_calls, breaker)
          archive(results)
          if (breaker.tripped) forceNoTools = true
          if (pending.length && !proactive) {
            await waitSettled(t.stop.signal)
            if (pending.length) await takeInto()
          }
          continue
        }
        let raw = String(msg.content ?? '')
        if (hasLeakedToolMarkup(raw)) {
          if (!dsmlRetried) {
            dsmlRetried = true
            app.log('agent', '模型正文混入了未解析的 DSML 工具标记，自动重试一次')
            // i18n-ok: text for the model
            transientCorrection = { role: 'user', content: `${NOTE_OPEN}\n（系统提示）你刚才的回复混入了未解析的 DSML 工具标记，请不要在正文输出原始 <||DSML||...> 标签；如需调用工具请使用标准工具调用接口，否则直接用正常文字回复。\n${NOTE_CLOSE}` }
            step--
            continue
          }
          raw = stripLeakedToolMarkup(raw)
        }
        app.bus.emit({ type: 'typing', active: false })
        if (proactive && (!raw.trim() || isSkip(raw) || t.newInput || pending.length)) return []
        if (!raw.trim()) {
          // i18n-ok: text for the model
          archive([...unarchived, { hidden: true, msg: { role: 'assistant', content: '（回复格式异常，这次没有发出）' }, text: '', turnId: t.id }])
          app.bus.emit({ type: 'context', context: ctx.stats() })
          return []
        }
        const out = await speak(t, raw, !!proactive)
        updateThinking(t)
        const final: LlmMessage = out.all ? (raw === msg.content ? msg : { ...msg, content: raw }) : { ...msg, content: out.raw }
        archive([...unarchived, { msg: final, text: out.raw, turnId: t.id }])
        try {
          app.memory.afterTurn(t.id)
        } catch (e) {
          app.log('agent', 'afterTurn 出错', e)
        }
        app.bus.emit({ type: 'context', context: ctx.stats() })
        return out.sent
      }
    } catch (e) {
      app.bus.emit({ type: 'typing', active: false })
      app.log('agent', '回合失败', e)
      app.bus.emit({ type: 'error', message: errMsg(e) })
      // Nothing half-done stays in the history: an unarchived first message goes back to the queue,
      // a turn that already archived tool steps gets closed by repair().
      // A message the model rejects as such (too long, malformed) is not retried forever: it stays only in the chat.
      const poison = e instanceof LlmError && (e.code === 'context' || e.code === 'bad_request')
      if (!poison) giveBack(held)
      ctx.repair()
      return 'error'
    } finally {
      if (turn === t) turn = null
    }
  }

  function finishStopped(t: Turn, unarchived: AppendItem[]): ChatMessage[] {
    app.bus.emit({ type: 'typing', active: false })
    // i18n-ok: text for the model
    if (unarchived.length && !t.proactive) ctx.append([...unarchived, { turnId: t.id, hidden: true, text: '', msg: { role: 'assistant', content: closed ? '（程序关掉了，没说完）' : '（被主人叫停了，没说完）' } }])
    ctx.repair()
    return []
  }

  /** Sends the reply as bubbles with typing pauses. If the owner writes meanwhile, finishes the current bubble and stops. */
  async function speak(t: Turn, raw: string, proactive: boolean): Promise<{ all: boolean; raw: string; sent: ChatMessage[] }> {
    t.phase = 'speaking'
    let shaped: ReturnType<App['life']['shapeReply']>
    try {
      shaped = app.life.shapeReply(raw)
    } catch (e) {
      app.log('agent', 'shapeReply 出错', e)
      shaped = { bubbles: raw.split(/\n\s*\/\/\s*\n?/).map((s) => s.trim()).filter(Boolean).map((text) => ({ text, delayMs: 600 })), moodDelta: 0 }
    }
    const sent: ChatMessage[] = []
    for (let i = 0; i < shaped.bubbles.length; i++) {
      if (t.stop.signal.aborted || (i > 0 && t.newInput)) break
      const b = shaped.bubbles[i]
      app.bus.emit({ type: 'typing', active: true })
      await sleep(Math.min(b.delayMs, 10_000), t.stop.signal)
      if (t.stop.signal.aborted) break
      const m: ChatMessage = { id: randomUUID(), role: 'pet', text: b.text, images: [], ts: Date.now(), turnId: t.id }
      if (b.sticker) m.sticker = b.sticker
      if (proactive) m.proactive = true
      if (!t.firstBubble) {
        const th = thinkingOf(t)
        if (th) m.thinking = th
        t.firstBubble = m
      }
      saveBubble(m, true)
      sent.push(m)
      app.bus.emit({ type: 'typing', active: false })
      app.bus.emit({ type: 'message', message: m })
    }
    app.bus.emit({ type: 'typing', active: false })
    const all = sent.length === shaped.bubbles.length
    // i18n-ok: text for the model
    return { all, raw: all ? raw : sent.map((m) => m.text).join('\n//\n') || '（话没说出口）', sent }
  }

  // ---- tools ----
  async function runTools(tn: Turn, calls: NonNullable<LlmMessage['tool_calls']>, breaker: TurnBreaker): Promise<AppendItem[]> {
    const conf = app.config.get().tools
    const plan = calls.map((c) => {
      const name = c.function.name
      const sig = toolSignature(name, c.function.arguments)
      if (breaker.deniedSigs.has(sig) || breaker.deniedNames.has(name) || breaker.deniedTotal >= MAX_DENIALS) {
        breaker.tripped = true
        return { c, sig, blocked: 'denied' as const }
      }
      const count = breaker.callCounts.get(sig) ?? 0
      if (count >= MAX_DUPLICATE_CALLS) {
        breaker.tripped = true
        return { c, sig, blocked: 'duplicate' as const }
      }
      breaker.callCounts.set(sig, count + 1)
      return { c, sig, blocked: null }
    })
    return Promise.all(
      plan.map(async ({ c, sig, blocked }): Promise<AppendItem> => {
        const reply = (text: string, images: string[] = []): AppendItem => {
          // i18n-ok: text for the model
          if (text.length > TOOL_TEXT_LIMIT) text = text.slice(0, TOOL_TEXT_LIMIT) + `\n……（太长了，后面 ${text.length - TOOL_TEXT_LIMIT} 个字省略）`
          const content: string | LlmPart[] = images.length ? [{ type: 'text', text }, ...images.map((id): LlmPart => ({ type: 'image_url', image_url: { url: `/files/${id}` } }))] : text
          return { turnId: tn.id, text, msg: { role: 'tool', tool_call_id: c.id, content } }
        }
        if (blocked === 'denied') {
          // i18n-ok: text for the model
          return reply('对方已经拒绝了这个操作，不要再重试，直接回应对方即可。')
        }
        if (blocked === 'duplicate') {
          // i18n-ok: text for the model
          return reply(`已停止重复调用相同工具（${c.function.name}），请不要再重试，直接用文字回复对方。`)
        }
        const tool = app.tools.get(c.function.name)
        // i18n-ok: text for the model
        if (!tool || conf.disabled.includes(c.function.name)) return reply(`没有叫 ${c.function.name} 的工具（或者被主人关掉了）`)
        let args: any
        try {
          args = c.function.arguments.trim() ? JSON.parse(c.function.arguments) : {}
        } catch {
          // i18n-ok: text for the model
          return reply('参数不是合法的 JSON，没有执行')
        }
        let label = tool.name
        try {
          label = tool.label(args) || tool.name
        } catch {}
        const run: ToolRun = { id: c.id, turnId: tn.id, name: tool.name, label, args, state: 'running', startedAt: Date.now() }
        app.bus.emit({ type: 'tool', run })
        const end = (state: ToolRun['state'], summary?: string) => app.bus.emit({ type: 'tool', run: { ...run, state, summary, endedAt: Date.now() } })
        try {
          // 'auto' skips the questions, except for what other people can see
          const asked = tool.approval?.(args, app) ?? null
          const ask = asked && (conf.approval === 'ask' || asked.risk === 'public') ? asked : null
          const d = ask ? await askApproval({ tool: tool.name, ...ask }, tn.id, tn.stop.signal) : 'allow'
          if (d === 'closed') {
            end('denied', t('程序关掉了'))
            // i18n-ok: text for the model
            return reply('主人还没回答，程序就关掉了，这个操作没有执行（主人没有拒绝，只是没来得及回答）。')
          }
          if (d === 'deny') {
            if (!tn.stop.signal.aborted) {
              breaker.deniedNames.add(tool.name)
              breaker.deniedSigs.add(sig)
              breaker.deniedTotal++
            }
            end('denied', t('主人没同意'))
            // i18n-ok: text for the model
            return reply('主人没有同意（或者太久没回应），这个操作没有执行。')
          }
          if (tn.stop.signal.aborted) {
            end('denied', t('已停止'))
            // i18n-ok: text for the model
            return reply('主人叫停了，没有执行')
          }
          const r = await tool.run(args, { app, turnId: tn.id, signal: tn.stop.signal })
          end(r.isError ? 'error' : 'ok', r.summary)
          return reply(r.text, r.images ?? [])
        } catch (e) {
          app.log('tool', `${tool.name} 出错`, e)
          end('error', String((e as Error)?.message ?? e).slice(0, 80))
          // i18n-ok: text for the model
          return reply(`出错了：${String((e as Error)?.message ?? e).slice(0, 500)}`)
        }
      }),
    )
  }

  function askApproval(a: Omit<Approval, 'id' | 'turnId'>, turnId: string, signal?: AbortSignal): Promise<Decision> {
    return new Promise((resolve) => {
      if (closed) return resolve('closed')
      if (signal?.aborted) return resolve('deny')
      const approval: Approval = { id: randomUUID(), turnId, ...a }
      const finish = (d: Decision) => {
        if (!approvals.has(approval.id)) return
        approvals.delete(approval.id)
        clearTimeout(timeout)
        signal?.removeEventListener('abort', onStop)
        app.bus.emit({ type: 'approval_done', id: approval.id, decision: d === 'allow' ? 'allow' : 'deny' })
        resolve(d)
      }
      const timeout = setTimeout(() => finish('deny'), APPROVAL_TIMEOUT)
      const onStop = () => finish('deny')
      signal?.addEventListener('abort', onStop, { once: true })
      approvals.set(approval.id, { approval, finish })
      app.bus.emit({ type: 'approval', approval })
    })
  }

  // ---- remarks she makes during an activity ----
  // Shown at once; recorded in the main context (append-only, as a hidden note + her words) at the next turn boundary.
  let remarkTimer: NodeJS.Timeout | null = null
  async function recordRemarks() {
    const rows = app.db.prepare("SELECT * FROM bubbles WHERE role = 'pet' AND consumed = 0 ORDER BY ts, rowid").all() as any[]
    if (!rows.length) return
    // i18n-ok: text for the model
    const said = rows.map((r) => String(r.text) + (JSON.parse(r.images || '[]').length ? '（配了一张截图）' : '')).join('\n//\n')
    const ids = [...new Set(rows.map((r) => r.activity_id).filter(Boolean))]
    const titles = ids.map((id) => app.activity?.recent?.(20).find((a) => a.id === id)?.title ?? (app.activity?.current()?.id === id ? app.activity!.current()!.title : '')).filter(Boolean)
    const turnId = String(rows[0].turn_id || randomUUID())
    // i18n-ok: text for the model
    const note = `${NOTE_OPEN}\n（系统记录，不是${userName(app)}发的）你${titles.length ? `在「${titles.join('、')}」的时候` : '刚才'}自己发给${userName(app)}的话：\n${NOTE_CLOSE}`
    ctx.append([
      { turnId, hidden: true, text: '', msg: { role: 'user', content: note } },
      { turnId, text: said, msg: { role: 'assistant', content: said } },
    ])
    app.db.prepare(`UPDATE bubbles SET consumed = 1 WHERE id IN (${rows.map(() => '?').join(',')})`).run(...rows.map((r) => r.id))
  }
  function scheduleRemarks() {
    if (remarkTimer || closed) return
    remarkTimer = setTimeout(() => {
      remarkTimer = null
      if (busy || turn) return scheduleRemarks()
      exclusive(recordRemarks).catch((e) => app.log('agent', '记录活动里说的话失败', e))
    }, REMARK_FLUSH_MS)
    remarkTimer.unref?.()
  }
  async function say(text: string, o: { activityId: string; images?: string[] }): Promise<ChatMessage[]> {
    let shaped: ReturnType<App['life']['shapeReply']>
    try {
      shaped = app.life.shapeReply(text)
    } catch {
      shaped = { bubbles: text.split(/\n\s*\/\/\s*\n?/).map((s) => s.trim()).filter(Boolean).map((t) => ({ text: t, delayMs: 600 })), moodDelta: 0 }
    }
    const refs: ImageRef[] = []
    for (const id of o.images ?? []) {
      const f = fileInfo(app, id)
      if (f) refs.push({ id: f.id, url: f.url, ...(f.width ? { width: f.width } : {}), ...(f.height ? { height: f.height } : {}) })
    }
    const turnId = 'act_' + o.activityId
    const sent: ChatMessage[] = []
    for (let i = 0; i < shaped.bubbles.length && !closed; i++) {
      const b = shaped.bubbles[i]
      app.bus.emit({ type: 'typing', active: true })
      await sleep(Math.min(b.delayMs, 6000))
      const m: ChatMessage = { id: randomUUID(), role: 'pet', text: b.text, images: i === shaped.bubbles.length - 1 ? refs : [], ts: Date.now(), turnId, activityId: o.activityId }
      if (b.sticker) m.sticker = b.sticker
      saveBubble(m, false)
      sent.push(m)
      if (!turn) app.bus.emit({ type: 'typing', active: false })
      app.bus.emit({ type: 'message', message: m })
    }
    if (!turn) app.bus.emit({ type: 'typing', active: false })
    if (sent.length) scheduleRemarks()
    return sent
  }

  // ---- compaction ----
  async function tryCompact(reason: CompactReason): Promise<boolean> {
    try {
      const r = await runCompact({ app, ctx }, reason, turn?.stop.signal)
      app.bus.emit({ type: 'context', context: ctx.stats() })
      return r.done
    } catch {
      compactRetryAt = Date.now() + 5 * 60_000
      return false
    }
  }
  function scheduleIdle() {
    if (idleTimer) clearTimeout(idleTimer)
    if (closed) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (busy || pending.length || Date.now() < compactRetryAt || Date.now() - lastInputAt < Math.min(30_000, IDLE_CHECK_MS / 2) || typingUntil > Date.now()) return scheduleIdle()
      if (!llm.hasKey()) return scheduleIdle()
      if (ctx.tokens().total > budget(app) * 0.75) exclusive(() => tryCompact('idle')).finally(scheduleIdle)
      else scheduleIdle()
    }, IDLE_CHECK_MS)
    idleTimer.unref?.()
  }

  // ---- public ----
  const agent: CoreAgent = {
    ctx,
    send({ text, images, clientId, sticker, care, via, replyTo }) {
      const refs: ImageRef[] = []
      for (const id of images ?? []) {
        const f = fileInfo(app, id)
        if (f) refs.push({ id: f.id, url: f.url, ...(f.width ? { width: f.width } : {}), ...(f.height ? { height: f.height } : {}) })
      }
      const m: ChatMessage = { id: randomUUID(), role: 'user', text: String(text ?? '').slice(0, 20_000), images: refs, ts: Date.now(), turnId: '' }
      if (clientId) m.clientId = clientId
      if (sticker) m.sticker = sticker
      const refId = typeof replyTo === 'string' ? replyTo.trim().slice(0, 80) : ''
      if (refId && app.db.prepare('SELECT 1 FROM bubbles WHERE id = ?').get(refId)) m.replyTo = refId
      if (care) {
        const d = care.delta ?? {}
        const delta = Object.fromEntries((['fullness', 'energy', 'closeness'] as const).filter((k) => Number.isFinite(d[k]) && d[k] !== 0).map((k) => [k, Math.round(d[k]!)]))
        m.care = {
          kind: care.kind, item: String(care.item), name: String(care.name), emoji: String(care.emoji), ...(care.icon ? { icon: String(care.icon) } : {}),
          ...(care.outcome ? { outcome: care.outcome, delta } : {}),
        }
      }
      if (via) m.via = { channel: via.channel, ...(via.name ? { name: String(via.name).slice(0, 64) } : {}) }
      saveBubble(m, false)
      app.bus.emit({ type: 'message', message: m })
      try {
        app.life.onUserMessage(m.text)
      } catch (e) {
        app.log('agent', 'onUserMessage 出错', e)
      }
      try {
        const cur = app.activity?.current()
        if (cur && (cur.state === 'starting' || cur.state === 'running' || cur.state === 'waiting_user')) app.activity!.onUserMessage(m.text)
      } catch (e) {
        app.log('agent', 'activity.onUserMessage 出错', e)
      }
      pending.push(m)
      stalled = false
      lastInputAt = Date.now()
      typingUntil = 0
      if (turn) {
        turn.newInput = true
        if (turn.phase === 'thinking') turn.call?.abort()
      }
      schedule()
      return m
    },
    userTyping(active) {
      typingUntil = active ? Date.now() + TYPING_TTL : 0
      if (pending.length) schedule()
    },
    async proactive(instruction, o) {
      if (o?.wait) {
        // a reminder due while she is answering: right after that answer (at most 10 minutes later), not dropped
        const end = Date.now() + 10 * 60_000
        while ((busy || turn || timer || (pending.length && !stalled)) && !closed && Date.now() < end) await sleep(200)
      }
      if (closed || !llm.hasKey()) return []
      if (!o?.wait && (busy || turn || pending.length)) return []
      return exclusive(async () => {
        if (pending.length && !o?.wait) return []
        const r = await runTurn(instruction)
        if (pending.length) schedule()
        return Array.isArray(r) ? r : []
      })
    },
    stop() {
      if (turn) turn.stop.abort()
      for (const a of [...approvals.values()]) a.finish('deny')
      dropPending()
    },
    decide(id, decision) {
      approvals.get(id)?.finish(decision === 'allow' ? 'allow' : 'deny')
    },
    pendingApprovals: () => [...approvals.values()].map((a) => a.approval),
    async compact() {
      await exclusive(async () => {
        const r = await runCompact({ app, ctx }, 'manual')
        app.bus.emit({ type: 'context', context: ctx.stats() })
        return r
      })
    },
    context: () => ctx.stats(),
    say,
    requestApproval: async (a, signal) => ((await askApproval(a, '', signal)) === 'allow' ? 'allow' : 'deny'),
    start() {
      ctx.segment()
      ctx.repair()
      const left = (app.db.prepare("SELECT * FROM bubbles WHERE role = 'user' AND consumed = 0 ORDER BY ts").all() as any[]).map(toChat)
      if (left.length) {
        pending.push(...left)
        lastInputAt = Date.now()
        if (llm.hasKey()) schedule()
      }
      if (app.db.prepare("SELECT 1 FROM bubbles WHERE role = 'pet' AND consumed = 0 LIMIT 1").get()) scheduleRemarks()
      scheduleIdle()
    },
    async shutdown() {
      closed = true
      if (timer) clearTimeout(timer)
      if (idleTimer) clearTimeout(idleTimer)
      if (remarkTimer) clearTimeout(remarkTimer)
      // what is waiting stays unanswered for the next start; an open question is not a "no"
      for (const a of [...approvals.values()]) a.finish('closed')
      if (turn) turn.stop.abort()
      // at most 5 s, and the wait itself must not keep the process alive once the turn is done
      const giveUp = new AbortController()
      await Promise.race([chain.catch(() => {}).finally(() => giveUp.abort()), sleep(5000, giveUp.signal)])
    },
    history(before, limit = 50) {
      const rows = app.db.prepare('SELECT * FROM bubbles WHERE ts < ? ORDER BY ts DESC, rowid DESC LIMIT ?').all(before ?? Number.MAX_SAFE_INTEGER, Math.min(200, Math.max(1, limit))) as any[]
      return rows.reverse().map(toChat)
    },
    async greet(text) {
      return exclusive(async () => {
        const t: Turn = { id: randomUUID(), phase: 'speaking', stop: new AbortController(), call: null, newInput: false, proactive: true, thinking: [], firstBubble: null }
        const out = await speak(t, text, true)
        ctx.append([
          // i18n-ok: text for the model
          { turnId: t.id, hidden: true, text: '', msg: { role: 'user', content: `${NOTE_OPEN}\n（这条不是${userName(app)}发的）你刚刚来到${userName(app)}身边，这是你们第一次见面，先打个招呼吧。\n${NOTE_CLOSE}` } },
          { turnId: t.id, text: out.raw, msg: { role: 'assistant', content: out.raw } },
        ])
        return out.sent
      })
    },
    personaChanged() {
      ctx.markDirty()
    },
    kick() {
      if (pending.length) schedule()
    },
    settingsChanged() {
      // A smaller window: compact in the background (not an error); a bigger one needs nothing.
      if (ctx.frozenTooBig()) ctx.markDirty()
      if (ctx.frozenTooBig() || ctx.tokens().total > budget(app))
        exclusive(async () => {
          if (ctx.tokens().total > budget(app)) await tryCompact('overflow')
          else if (ctx.needsRebase()) await tryCompact('rebase')
        }).catch((e) => app.log('agent', '调小上下文后整理失败', e))
      app.bus.emit({ type: 'context', context: ctx.stats() })
    },
    async idle() {
      while (busy || timer || turn || (pending.length && !stalled && llm.hasKey())) await sleep(20)
    },
  }
  return agent
}
