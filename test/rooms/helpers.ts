// A small fake hub for the rooms: real per-pet databases (files, memory), stub life, a scripted llm, a fake clock.
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { App, Hub, HubEvent, KnowledgeLevel, Lang, LlmMessage, LlmRequest, PetSummary, Tool, WireEvent } from '../../src/types.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { rawTextTokens, LlmError } from '../../src/core/llm.ts'
import { createMemory } from '../../src/memory/index.ts'
import type { Clock } from '../../src/rooms/clock.ts'

export const tmpHome = () => mkdtempSync(join(tmpdir(), 'of-rooms-'))

export function fakeClock(start = new Date(2026, 11, 14, 10, 0).getTime()) {
  let now = start
  let seq = 0
  const timers: { at: number; n: number; fn: () => void }[] = []
  const add = (at: number, fn: () => void) => {
    const t = { at, n: seq++, fn }
    timers.push(t)
    return t
  }
  const drop = (t: object) => {
    const i = timers.indexOf(t as any)
    if (i >= 0) timers.splice(i, 1)
  }
  const clock: Clock & { advance(ms: number): Promise<void>; set(ts: number): Promise<void>; settle(): Promise<void>; pending(): number } = {
    now: () => now,
    sleep: (ms, signal) =>
      new Promise<void>((res) => {
        if (signal?.aborted || ms <= 0) return res()
        const t = add(now + ms, () => {
          signal?.removeEventListener('abort', ab)
          res()
        })
        const ab = () => {
          drop(t)
          res()
        }
        signal?.addEventListener('abort', ab, { once: true })
      }),
    every(ms, fn) {
      let stopped = false
      let cur: object | null = null
      const tick = () => {
        if (stopped) return
        fn()
        cur = add(now + ms, tick)
      }
      cur = add(now + ms, tick)
      return () => {
        stopped = true
        if (cur) drop(cur)
      }
    },
    async settle() {
      for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
    },
    async advance(ms) {
      const end = now + ms
      for (;;) {
        await clock.settle()
        timers.sort((a, b) => a.at - b.at || a.n - b.n)
        const t = timers[0]
        if (!t || t.at > end) break
        timers.shift()
        now = Math.max(now, t.at)
        t.fn()
      }
      now = end
      await clock.settle()
    },
    set: (ts) => clock.advance(Math.max(0, ts - now)),
    pending: () => timers.length,
  }
  return clock
}

export interface PetSpec {
  id: string; name: string; userName?: string; species?: string; tagline?: string; persona?: string; lang?: Lang
  knowledge?: KnowledgeLevel; sleep?: [number, number]; realMemory?: boolean; onboarded?: boolean
}
export interface Call { petId: string; req: LlmRequest; at: number; hit: number }
/** What the scripted model answers: a string (content), tool calls, or an Error to throw. */
export type Script = (c: { petId: string; req: LlmRequest; last: string; why: string; purpose: string; n: number }) => string | { tool: string; args: object } | Error | Promise<string | Error>

export function fakeHub(clock: ReturnType<typeof fakeClock>, specs: PetSpec[], script: Script) {
  const home = tmpHome()
  const events: WireEvent[] = []
  const listeners = new Set<(e: WireEvent) => void>()
  const calls: Call[] = []
  const pets = new Map<string, { app: App; spec: PetSpec; added: { kind: string; text: string; source: string[] }[]; onUser: string[] }>()
  const lastReq = new Map<string, string>()
  let n = 0

  function makePet(spec: PetSpec) {
    const dir = join(home, 'pets', spec.id)
    mkdirSync(dir, { recursive: true })
    const app = createBaseApp(dir, { quiet: true }) as App
    const base = app.config
    app.config = { get: () => ({ ...base.get(), lang: spec.lang ?? 'zh-CN' }), patch: (p) => base.patch(p) }
    app.petId = spec.id
    const added: { kind: string; text: string; source: string[] }[] = []
    const onUser: string[] = []
    const tools = new Map<string, Tool>()
    app.tools = {
      register: (t) => void tools.set(t.name, t),
      defs: () => [...tools.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
      get: (x) => tools.get(x),
    }
    const asleep = () => {
      const h = new Date(clock.now()).getHours()
      const [s, e] = spec.sleep ?? [1, 8]
      return s < e ? h >= s && h < e : h >= s || h < e
    }
    app.life = {
      questions: () => [], hatch: async () => { throw new Error('no') },
      profile: () => ({ name: spec.name, species: spec.species ?? '鱼', avatar: '', tagline: spec.tagline ?? '', userName: spec.userName ?? '阿星', bornAt: 0 }),
      persona: () => spec.persona ?? `你是「${spec.name}」，一条${spec.species ?? '鱼'}。最爱吃鱼干，平时喜欢睡觉、发呆。`,
      editPersona: () => {},
      status: () => ({ activity: asleep() ? 'sleep' : 'chat', text: asleep() ? '在睡觉' : '在发呆', mood: '还行', moodEmoji: '🙂', energy: asleep() ? 10 : 70, hunger: 40, affection: 60, asleep: asleep(), since: 0 }),
      today: () => [{ ts: clock.now() - 3_600_000, text: '去楼下晒了会儿太阳', activity: 'walk' }],
      nowNote: () => '',
      shapeReply: (raw: string) => ({
        bubbles: raw.split(/\n\s*\/\/\s*\n?/).map((s) => s.trim()).filter(Boolean).map((text) => {
          const st = text.match(/\[(?:表情包|sticker):(\w+)\]/)
          const t = text.replace(/\[(?:表情包|sticker):\w+\]/, '').trim()
          return { text: t, ...(st ? { sticker: st[1] } : {}), delayMs: 600 + t.length * 120 }
        }),
        moodDelta: 0,
      }),
      onUserMessage: (t: string) => void onUser.push(t),
      start: () => {}, stop: () => {},
      knowledge: () => spec.knowledge ?? 'normal',
    }
    app.llm = {
      countTokens: (m: LlmMessage[] | string) => (typeof m === 'string' ? rawTextTokens(m) : m.reduce((a, x) => a + 4 + rawTextTokens(typeof x.content === 'string' ? x.content : JSON.stringify(x.content ?? '')) + rawTextTokens(JSON.stringify(x.tool_calls ?? '')), 0)),
      async chat(req: LlmRequest) {
        if (req.signal?.aborted) throw new LlmError('aborted')
        const purpose = req.purpose
        // a prefix cache like DeepSeek's: whatever the previous request of this pet shared at the start is a hit
        const body = JSON.stringify([req.tools ?? null, req.messages])
        const key = spec.id + ':' + (purpose.startsWith('room') ? 'room' : purpose)
        const prev = lastReq.get(key) ?? ''
        let i = 0
        while (i < prev.length && i < body.length && prev[i] === body[i]) i++
        lastReq.set(key, body)
        const prompt = rawTextTokens(body)
        const hit = Math.min(prompt, rawTextTokens(body.slice(0, i)))
        const lastMsg = req.messages.at(-1)
        const lastText = typeof lastMsg?.content === 'string' ? lastMsg.content : Array.isArray(lastMsg?.content) ? lastMsg!.content.map((p: any) => p.text ?? '[img]').join('\n') : ''
        const why = lastText.split(/<备注>|<note>/)[1] ?? ''
        const call = { petId: spec.id, req, at: clock.now(), hit }
        calls.push(call)
        const out = await script({ petId: spec.id, req, last: lastText, why, purpose, n: n++ })
        if (req.signal?.aborted) throw new LlmError('aborted')
        if (out instanceof Error) throw out
        const usage = { prompt, completion: 20, cacheHit: hit, cacheMiss: prompt - hit }
        if (typeof out === 'object') return { message: { role: 'assistant', content: '', tool_calls: [{ id: 'c' + n, type: 'function', function: { name: out.tool, arguments: JSON.stringify(out.args) } }] }, usage, finish: 'tool_calls' }
        return { message: { role: 'assistant', content: out }, usage, finish: 'stop' }
      },
    } as any
    if (spec.realMemory) {
      app.memory = createMemory(app, { now: () => clock.now(), debounceMs: 10 ** 9 })
    } else {
      const items: any[] = []
      app.memory = {
        snapshot: () => '', recall: async () => '', searchArchive: () => [], afterTurn: () => {}, flush: async () => {},
        list: (q?: string) => (q ? items.filter((m) => [...m.text].some((ch: string) => q.includes(ch) && /[一-鿿]/.test(ch))) : items),
        add: (m: any) => {
          const it = { id: 'm' + items.length, confidence: 1, createdAt: clock.now(), updatedAt: clock.now(), pinned: false, importance: 5, source: [], ...m }
          items.push(it)
          added.push({ kind: m.kind, text: m.text, source: m.source })
          return it
        },
        update: () => { throw new Error('no') }, remove: () => {},
      }
    }
    pets.set(spec.id, { app, spec, added, onUser })
    return app
  }
  for (const s of specs) makePet(s)

  const summary = (id: string): PetSummary | null => {
    const p = pets.get(id)
    if (!p) return null
    return { id, profile: p.app.life.profile(), status: null, onboarded: p.spec.onboarded !== false, createdAt: 0, order: 0, muted: false, unread: 0, lang: p.spec.lang ?? 'zh-CN' }
  }
  const hub: Hub = {
    home,
    config: { get: () => ({}) as any, patch: () => ({}) as any },
    pets: {
      list: () => [...pets.keys()].map((id) => summary(id)!),
      get: (id) => pets.get(id)?.app ?? null,
      ids: () => [...pets.keys()],
      create: async () => { throw new Error('no') },
      remove: async (id) => {
        pets.delete(id)
        emit({ type: 'pets', pets: hub.pets.list() })
      },
      patch: () => { throw new Error('no') },
    },
    emit: (e: HubEvent) => emit(e),
    on: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    log: () => {},
  }
  function emit(e: WireEvent) {
    events.push(e)
    for (const f of listeners) f(e)
  }
  return { hub, home, events, calls, pets, addPet: makePet }
}
