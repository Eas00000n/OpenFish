import { randomUUID } from 'node:crypto'
import type { AgentApi, App, Approval, ChatMessage, ImageRef, LlmMessage, LlmPart, ToolRun } from '../types.ts'
import { createContext, noteBlock, userName, NOTE_OPEN, NOTE_CLOSE, type AppendItem, type Context } from './context.ts'
import { compact as runCompact, budget, type CompactReason } from './compact.ts'
import { LlmError, type CoreLlm } from './llm.ts'
import { fileInfo } from './files.ts'

const MAX_STEPS = 12
const APPROVAL_TIMEOUT = 5 * 60_000
const TOOL_TEXT_LIMIT = 20_000
const TYPING_TTL = 6000
// How often to look for a quiet moment to compact (env override for tests).
const IDLE_CHECK_MS = Number(process.env.OPENFISH_IDLE_CHECK_MS) || 60_000

type Phase = 'thinking' | 'tools' | 'speaking'
interface Turn {
  id: string
  phase: Phase
  stop: AbortController // the owner pressed stop
  call: AbortController | null // the LLM call in flight
  newInput: boolean // the owner wrote while this turn was running
  proactive: boolean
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
const errMsg = (e: unknown) => (e instanceof LlmError ? e.message : `出了点问题：${String((e as Error)?.message ?? e).slice(0, 200)}`)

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
  /** Resolves when nothing is waiting or running (tests, shutdown). */
  idle(): Promise<void>
}

export function createAgent(app: App): CoreAgent {
  const llm = app.llm as CoreLlm
  const ctx = createContext(app)
  const pending: ChatMessage[] = []
  const approvals = new Map<string, { approval: Approval; finish: (d: 'allow' | 'deny') => void }>()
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
  const insBubble = app.db.prepare('INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id, proactive, client_id, consumed) VALUES(?,?,?,?,?,?,?,?,?,?)')
  const toChat = (r: any): ChatMessage => {
    const m: ChatMessage = { id: r.id, role: r.role, text: r.text, images: JSON.parse(r.images || '[]'), ts: r.ts, turnId: r.turn_id ?? '' }
    if (r.sticker) m.sticker = r.sticker
    if (r.proactive) m.proactive = true
    if (r.client_id) m.clientId = r.client_id
    return m
  }
  const saveBubble = (m: ChatMessage, consumed: boolean) =>
    insBubble.run(m.id, m.role, m.text, JSON.stringify(m.images), m.sticker ?? null, m.ts, m.turnId, m.proactive ? 1 : 0, m.clientId ?? null, consumed ? 1 : 0)

  /** Serializes turns and compactions. */
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(async () => {
      busy = true
      try {
        return await fn()
      } finally {
        busy = false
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
        app.bus.emit({ type: 'error', message: '还没有填 API key，她现在没法回你。去「设置」里填一下就好～' })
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
  async function userMessage(items: ChatMessage[], turnId: string): Promise<AppendItem> {
    const text = items.map((m) => m.text).filter(Boolean).join('\n')
    const images = items.flatMap((m) => m.images)
    const note: string[] = []
    try {
      note.push(app.life.nowNote())
    } catch (e) {
      app.log('agent', 'nowNote 出错', e)
    }
    try {
      const recall = await Promise.race([
        app.memory.recall(text, String(ctx.segment().id), 1500),
        new Promise<string>((r) => setTimeout(() => r(''), 8000)),
      ])
      if (recall) note.push(recall)
    } catch (e) {
      app.log('agent', '回忆出错', e)
    }
    const tail = noteBlock(note)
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

  // ---- one turn: model call -> tools -> ... -> bubbles ----
  async function runTurn(proactive: string | null): Promise<ChatMessage[] | 'error' | 'requeue'> {
    if (ctx.needsRebase()) await tryCompact('rebase')
    const t: Turn = { id: randomUUID(), phase: 'thinking', stop: new AbortController(), call: null, newInput: false, proactive: !!proactive }
    turn = t
    let held: ChatMessage[] = [] // bubbles whose user message is not archived yet
    let unarchived: AppendItem[] = []
    let archivedSome = false
    let overflowRetried = false
    const takeInto = async () => {
      const items = takePending()
      held.push(...items)
      unarchived.push(await userMessage(items, t.id))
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
        unarchived.push({ hidden: true, turnId: t.id, text: '', msg: { role: 'user', content: `${NOTE_OPEN}\n（这条不是${userName(app)}发的，是给你的提示）${proactive}\n${now}\n${NOTE_CLOSE}` } })
      } else {
        await takeInto()
      }
      for (let step = 0; ; step++) {
        if (t.stop.signal.aborted) return finishStopped(t, unarchived)
        const working = unarchived.map((u) => u.msg)
        if (ctx.tokens(working).total > budget(app)) await tryCompact('emergency')
        t.phase = 'thinking'
        t.call = new AbortController()
        const onStop = () => t.call?.abort()
        t.stop.signal.addEventListener('abort', onStop, { once: true })
        app.bus.emit({ type: 'typing', active: true })
        let res
        try {
          res = await llm.chat(ctx.request(working, { signal: t.call.signal, toolChoice: step >= MAX_STEPS - 1 ? 'none' : undefined }))
        } catch (e) {
          app.bus.emit({ type: 'typing', active: false })
          if (t.stop.signal.aborted) return finishStopped(t, unarchived)
          if (e instanceof LlmError && e.code === 'aborted' && t.newInput) {
            // The owner wrote again while she was thinking: read it first, like a person would.
            t.newInput = false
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
        if (msg.tool_calls?.length) {
          const said = String(msg.content ?? '').trim()
          if (said && !proactive) await speak(t, said, false)
          t.phase = 'tools'
          const results = await runTools(t, msg.tool_calls)
          archive([...unarchived, { msg, text: said, turnId: t.id }, ...results])
          if (pending.length && !proactive) {
            await waitSettled(t.stop.signal)
            if (pending.length) await takeInto()
          }
          continue
        }
        app.bus.emit({ type: 'typing', active: false })
        const raw = String(msg.content ?? '')
        if (proactive && (isSkip(raw) || t.newInput || pending.length)) return []
        const out = await speak(t, raw, !!proactive)
        const final: LlmMessage = out.all ? msg : { ...msg, content: out.raw }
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
    if (unarchived.length && !t.proactive) ctx.append([...unarchived, { turnId: t.id, hidden: true, text: '', msg: { role: 'assistant', content: '（被主人叫停了，没说完）' } }])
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
      saveBubble(m, true)
      sent.push(m)
      app.bus.emit({ type: 'typing', active: false })
      app.bus.emit({ type: 'message', message: m })
    }
    app.bus.emit({ type: 'typing', active: false })
    const all = sent.length === shaped.bubbles.length
    return { all, raw: all ? raw : sent.map((m) => m.text).join('\n//\n') || '（话没说出口）', sent }
  }

  // ---- tools ----
  async function runTools(t: Turn, calls: NonNullable<LlmMessage['tool_calls']>): Promise<AppendItem[]> {
    const conf = app.config.get().tools
    return Promise.all(
      calls.map(async (c): Promise<AppendItem> => {
        const reply = (text: string, images: string[] = []): AppendItem => {
          if (text.length > TOOL_TEXT_LIMIT) text = text.slice(0, TOOL_TEXT_LIMIT) + `\n……（太长了，后面 ${text.length - TOOL_TEXT_LIMIT} 个字省略）`
          const content: string | LlmPart[] = images.length ? [{ type: 'text', text }, ...images.map((id): LlmPart => ({ type: 'image_url', image_url: { url: `/files/${id}` } }))] : text
          return { turnId: t.id, text, msg: { role: 'tool', tool_call_id: c.id, content } }
        }
        const tool = app.tools.get(c.function.name)
        if (!tool || conf.disabled.includes(c.function.name)) return reply(`没有叫 ${c.function.name} 的工具（或者被主人关掉了）`)
        let args: any
        try {
          args = c.function.arguments.trim() ? JSON.parse(c.function.arguments) : {}
        } catch {
          return reply('参数不是合法的 JSON，没有执行')
        }
        let label = tool.name
        try {
          label = tool.label(args) || tool.name
        } catch {}
        const run: ToolRun = { id: c.id, turnId: t.id, name: tool.name, label, args, state: 'running', startedAt: Date.now() }
        app.bus.emit({ type: 'tool', run })
        const end = (state: ToolRun['state'], summary?: string) => app.bus.emit({ type: 'tool', run: { ...run, state, summary, endedAt: Date.now() } })
        try {
          const ask = conf.approval === 'ask' ? tool.approval?.(args, app) : null
          if (ask && (await askApproval(t, tool.name, ask)) === 'deny') {
            end('denied', '主人没同意')
            return reply('主人没有同意（或者太久没回应），这个操作没有执行。')
          }
          if (t.stop.signal.aborted) {
            end('denied', '已停止')
            return reply('主人叫停了，没有执行')
          }
          const r = await tool.run(args, { app, turnId: t.id, signal: t.stop.signal })
          end(r.isError ? 'error' : 'ok', r.summary)
          return reply(r.text, r.images ?? [])
        } catch (e) {
          app.log('tool', `${tool.name} 出错`, e)
          end('error', String((e as Error)?.message ?? e).slice(0, 80))
          return reply(`出错了：${String((e as Error)?.message ?? e).slice(0, 500)}`)
        }
      }),
    )
  }

  function askApproval(t: Turn, tool: string, a: Omit<Approval, 'id' | 'turnId' | 'tool'>): Promise<'allow' | 'deny'> {
    return new Promise((resolve) => {
      const approval: Approval = { id: randomUUID(), turnId: t.id, tool, ...a }
      const finish = (d: 'allow' | 'deny') => {
        if (!approvals.has(approval.id)) return
        approvals.delete(approval.id)
        clearTimeout(timeout)
        t.stop.signal.removeEventListener('abort', onStop)
        app.bus.emit({ type: 'approval_done', id: approval.id, decision: d })
        resolve(d)
      }
      const timeout = setTimeout(() => finish('deny'), APPROVAL_TIMEOUT)
      const onStop = () => finish('deny')
      t.stop.signal.addEventListener('abort', onStop, { once: true })
      approvals.set(approval.id, { approval, finish })
      app.bus.emit({ type: 'approval', approval })
    })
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
    send({ text, images, clientId }) {
      const refs: ImageRef[] = []
      for (const id of images ?? []) {
        const f = fileInfo(app, id)
        if (f) refs.push({ id: f.id, url: f.url, ...(f.width ? { width: f.width } : {}), ...(f.height ? { height: f.height } : {}) })
      }
      const m: ChatMessage = { id: randomUUID(), role: 'user', text: String(text ?? '').slice(0, 20_000), images: refs, ts: Date.now(), turnId: '' }
      if (clientId) m.clientId = clientId
      saveBubble(m, false)
      app.bus.emit({ type: 'message', message: m })
      try {
        app.life.onUserMessage(m.text)
      } catch (e) {
        app.log('agent', 'onUserMessage 出错', e)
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
    async proactive(instruction) {
      if (busy || turn || pending.length || closed || !llm.hasKey()) return []
      return exclusive(async () => {
        if (pending.length) return []
        const r = await runTurn(instruction)
        if (pending.length) schedule()
        return Array.isArray(r) ? r : []
      })
    },
    stop() {
      if (turn) turn.stop.abort()
      for (const a of [...approvals.values()]) a.finish('deny')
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
    start() {
      ctx.segment()
      ctx.repair()
      const left = (app.db.prepare("SELECT * FROM bubbles WHERE role = 'user' AND consumed = 0 ORDER BY ts").all() as any[]).map(toChat)
      if (left.length) {
        pending.push(...left)
        lastInputAt = Date.now()
        if (llm.hasKey()) schedule()
      }
      scheduleIdle()
    },
    async shutdown() {
      closed = true
      if (timer) clearTimeout(timer)
      if (idleTimer) clearTimeout(idleTimer)
      agent.stop()
      await Promise.race([chain, sleep(5000)])
    },
    history(before, limit = 50) {
      const rows = app.db.prepare('SELECT * FROM bubbles WHERE ts < ? ORDER BY ts DESC, rowid DESC LIMIT ?').all(before ?? Number.MAX_SAFE_INTEGER, Math.min(200, Math.max(1, limit))) as any[]
      return rows.reverse().map(toChat)
    },
    async greet(text) {
      return exclusive(async () => {
        const t: Turn = { id: randomUUID(), phase: 'speaking', stop: new AbortController(), call: null, newInput: false, proactive: true }
        const out = await speak(t, text, true)
        ctx.append([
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
    async idle() {
      while (busy || timer || turn || (pending.length && !stalled && llm.hasKey())) await sleep(20)
    },
  }
  return agent
}
