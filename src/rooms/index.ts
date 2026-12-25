// Group chats: the user and several pets, like a group of friends on their phones.
// Who speaks is decided without a model call (choose.ts); every speaker is her own pet with her own model,
// persona and context (pctx.ts); at most one model call per speaker and round (plus read-only tool steps).
import { randomUUID } from 'node:crypto'
import type { App, Hub, Lang, LlmMessage, LlmPart, PetSummary, Room, RoomMessage, RoomsApi } from '../types.ts'
import type { CoreLlm, CoreLlmRequest, CoreLlmResult } from '../core/llm.ts'
import { LlmError } from '../core/llm.ts'
import { fileInfo, readFileRef, saveFile } from '../core/files.ts'
import { t, tFor } from '../i18n/index.ts'
import { hash, rng } from '../life/util.ts'
import { resolveRoomStyle } from '../weather/wardrobe.ts'
import { realClock, type Clock } from './clock.ts'
import { createStore, isChatter, openRoomsDb, type MemberRow, type MsgRow, type Relation, type Store } from './store.ts'
import { type Cand, type Why, asksToStop, cleanBubble, growRelation, isRomantic, nearDuplicate, similarity, nicknames, planAnswer, planReaction, talkativeness } from './choose.ts'
import { createPetCtx, compactPetCtx, type Section } from './pctx.ts'
import * as P from './prompt.ts'
import { recallForRoom, safeProfileMemories } from './privacy.ts'
import { roomTools } from './tools.ts'
import { extractFacts } from './facts.ts'

export interface RoomsOptions {
  clock?: Clock
  seed?: number
  dbFile?: string // ':memory:' in tests
  compactAt?: number // tokens of a pet's room context before it is compacted (default 48k, never above her own window)
  keepTokens?: number // verbatim tail kept by compaction
  chatterEveryMs?: number
  factsQuietMs?: number
  autoStart?: boolean
}
export type Rooms = RoomsApi & {
  store: Store
  start(): void
  /** Model calls and cache hits of one room (or all rooms), for the cost estimate. */
  cost(id?: string, since?: number): { calls: number; prompt: number; completion: number; hit: number; miss: number; hitRate: number }
  search(id: string, q: string, limit?: number): RoomMessage[]
  relation(a: string, b: string): Relation
  idle(): Promise<void>
}

const MAX_MEMBERS = 8
const MAX_STEPS = 3 // pet-to-pet steps after the user's last word
const MAX_STEPS_LIVELY = 8 // pet-to-pet banter rounds in spectator ('lively') / sparked mode
const DEBOUNCE = 1500
const TYPING_TTL = 6000
const FAIL_QUIET = 10 * 60_000
const CHATTER: Record<Room['chatter'], { perDay: number; chance: number; budget: number }> = {
  off: { perDay: 0, chance: 0, budget: 0 },
  low: { perDay: 1, chance: 0.05, budget: 0.45 },
  normal: { perDay: 3, chance: 0.12, budget: 0.7 },
  lively: { perDay: 24, chance: 0.45, budget: 1.8 },
}
const CHATTER_TOTAL = 4 // a day, over all non-lively rooms
const DAY = 86_400_000

interface Job {
  petId: string; kind: 'answer' | 'react' | 'chatter'; why: Why[]; at: number; ctl: AbortController
  phase: 'wait' | 'call' | 'speak'; interrupted: boolean; trigger?: MsgRow; sticker?: string; instruction?: string
  round: boolean; done: Promise<void>
}
interface Run {
  jobs: Map<string, Job>; budget: number; steps: number; typingUntil: number; answeredSeq: number
  replanning: boolean; stopped: boolean; chatter: boolean; spark: boolean; romance: boolean; lastFail: number; factsToken: number
  activeTurn: Promise<void> | null
}
interface PetInfo { id: string; app: App; name: string; lang: Lang; kid: boolean; userName: string }

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200)

export function createRooms(hub: Hub, opts: RoomsOptions = {}): Rooms {
  const clock = opts.clock ?? realClock
  const rand = rng(opts.seed ?? (Date.now() ^ 0x5eed))
  const store = createStore(openRoomsDb(hub.home, opts.dbFile))
  const compactAt = opts.compactAt ?? 48_000
  const keepTokens = opts.keepTokens ?? 12_000
  const runs = new Map<string, Run>()
  const log = (msg: string, extra?: unknown) => hub.log('rooms', msg, extra)
  let closed = false
  const closing = new AbortController() // ends the quiet waits (facts) at shutdown, so nothing keeps the process alive
  let stopChatter: (() => void) | null = null
  const pending = new Set<Promise<unknown>>()
  const track = <T>(p: Promise<T>) => {
    pending.add(p)
    p.finally(() => pending.delete(p)).catch(() => {})
    return p
  }

  const runOf = (id: string): Run => {
    let r = runs.get(id)
    if (!r) runs.set(id, (r = { jobs: new Map(), budget: 1, steps: 0, typingUntil: 0, answeredSeq: 0, replanning: false, stopped: false, chatter: false, spark: false, romance: false, lastFail: 0, factsToken: 0, activeTurn: null }))
    return r
  }
  const isLively = (id: string): boolean => store.room(id)?.chatter === 'lively'

  // ---------- pets ----------
  const exists = (id: string) => {
    try {
      return hub.pets.ids().includes(id)
    } catch {
      return false
    }
  }
  function info(id: string): PetInfo | null {
    let app: App | null = null
    try {
      app = exists(id) ? hub.pets.get(id) : null
    } catch (e) {
      log(`打不开 ${id}`, e)
    }
    if (!app) return null
    const conf = app.config.get()
    const lang: Lang = conf.lang ?? 'zh-CN'
    let profile = null
    try {
      profile = app.life.profile()
    } catch {}
    let kid = false
    try {
      kid = app.life.knowledge?.() === 'kid'
    } catch {}
    return { id, app, lang, kid, name: profile?.name || tFor(lang, '大肥鱼'), userName: profile?.userName || tFor(lang, '主人') }
  }
  // Summaries don't wake a sleeping pet: names and descriptions come from them, only a speaker gets loaded.
  let sumCache: { at: number; list: PetSummary[] } | null = null
  const summary = (id: string): PetSummary | undefined => {
    if (!sumCache || clock.now() - sumCache.at > 2000) {
      try {
        sumCache = { at: clock.now(), list: hub.pets.list() }
      } catch {
        sumCache = { at: clock.now(), list: [] }
      }
    }
    return sumCache.list.find((p) => p.id === id)
  }
  /** Names as shown in this room: two pets with the same name get a number. */
  function names(roomId: string): Map<string, string> {
    const out = new Map<string, string>()
    const seen = new Map<string, number>()
    const ids = [...new Set([...store.stays(roomId).map((s) => s.petId)])]
    for (const id of ids) {
      const n = summary(id)?.profile?.name || lastKnownName(roomId, id)
      const k = (seen.get(n) ?? 0) + 1
      seen.set(n, k)
      out.set(id, k > 1 ? `${n}${k}` : n)
    }
    return out
  }
  const traits = new Map<string, { talk: number; interests: string[]; at: number }>()
  function traitsOf(p: PetInfo) {
    const hit = traits.get(p.id)
    if (hit && clock.now() - hit.at < 3_600_000) return hit
    let persona = ''
    try {
      persona = p.app.life.persona()
    } catch {}
    const words = new Set<string>()
    for (const m of persona.matchAll(/(?:最爱吃|爱吃|喜欢吃|平时喜欢|爱好是?|喜欢|一番好きなのは|好きなもの：|ふだん好きなこと：|loves?|likes?|into|favou?rite food is)\s*([^。.\n]{1,40})/gi))
      for (const w of m[1].split(/[、，,・和与及と\s]|and|or/)) if (w.trim().length >= 2 && w.trim().length <= 10) words.add(w.trim())
    const v = { talk: talkativeness(hash(p.id), persona), interests: [...words].slice(0, 12), at: clock.now() }
    traits.set(p.id, v)
    return v
  }
  function cand(roomId: string, p: PetInfo, nm: Map<string, string>): Cand {
    let st = null
    try {
      st = p.app.life.status()
    } catch {}
    const tr = traitsOf(p)
    const last = (store.db.prepare('SELECT MAX(ts) AS t FROM msgs WHERE room_id = ? AND from_id = ?').get(roomId, p.id) as any)?.t
    const display = nm.get(p.id) ?? p.name
    return { id: p.id, names: [...new Set([display, ...nicknames(p.name)])], talk: tr.talk, interests: tr.interests, asleep: !!st?.asleep, energy: st?.energy ?? 60, lastSpokeAt: Number(last ?? 0), kid: p.kid }
  }

  /** Members that still exist; pets removed from the hub leave the room with a note. */
  function members(roomId: string): string[] {
    const ms = store.members(roomId)
    for (const m of ms)
      if (!exists(m.petId)) {
        store.leave(roomId, m.petId, clock.now(), store.maxSeq())
        post(roomId, { from: 'system', text: '' }, { sys: 'gone', name: lastKnownName(roomId, m.petId) })
      }
    return store.members(roomId).map((m) => m.petId)
  }
  function lastKnownName(roomId: string, petId: string): string {
    const r = store.kvGet(`name:${roomId}:${petId}`)
    return r || petId
  }

  // ---------- messages ----------
  function sysText(meta: Record<string, any>, lang?: Lang): string {
    const L = lang
    const v = { name: String(meta.name ?? ''), reason: String(meta.reason ?? ''), names: String(meta.names ?? '') }
    switch (meta.sys) {
      case 'joined': return L ? tFor(L, '{name} 加入了群聊', v) : t('{name} 加入了群聊', v)
      case 'left': return L ? tFor(L, '{name} 离开了群聊', v) : t('{name} 离开了群聊', v)
      case 'gone': return L ? tFor(L, '{name} 已经不在了，自动退出了群聊', v) : t('{name} 已经不在了，自动退出了群聊', v)
      case 'failed': return L ? tFor(L, '{name} 没能回复：{reason}', v) : t('{name} 没能回复：{reason}', v)
      case 'created': return L ? tFor(L, '群聊建好了：{names}', v) : t('群聊建好了：{names}', v)
      default: return ''
    }
  }
  function pub(m: MsgRow): RoomMessage {
    const out: RoomMessage = { id: m.id, roomId: m.roomId, from: m.from, text: m.from === 'system' ? sysText(m.meta) : m.text, images: m.images, ts: m.ts }
    for (const k of ['sticker', 'replyTo', 'mentions', 'thinking', 'clientId'] as const) if (m[k] !== undefined) (out as any)[k] = m[k]
    return out
  }
  function post(roomId: string, m: Partial<RoomMessage> & { from: string; text: string }, meta: Record<string, unknown> = {}, logged = false): MsgRow {
    const row = store.insertMsg({ id: randomUUID(), roomId, images: [], ts: clock.now(), ...m, meta, logged })
    hub.emit({ type: 'room_message', message: pub(row) })
    if (m.from !== 'user' && m.from !== 'system') scheduleFacts(roomId)
    emitRooms()
    return row
  }
  let roomsTimer: Promise<void> | null = null
  function emitRooms() {
    if (roomsTimer) return
    roomsTimer = Promise.resolve().then(() => {
      roomsTimer = null
      if (!closed) hub.emit({ type: 'rooms', rooms: api.list() })
    })
  }
  const typing = (roomId: string, petId: string, active: boolean) => hub.emit({ type: 'room_typing', roomId, petId, active })

  function toRoom(id: string): Room | null {
    const r = store.room(id)
    if (!r) return null
    const last = store.lastMsgs(id, 1)[0]
    const room: Room = { id: r.id, name: r.name, members: members(id), createdAt: r.createdAt, muted: r.muted, chatter: r.chatter, unread: store.countSince(id, r.lastReadTs) }
    if (last) room.lastMessage = { text: last.from === 'system' ? sysText(last.meta) : last.text || (last.sticker ? `[${t('表情包')}]` : last.images.length ? `[${t('图片')}]` : ''), ts: last.ts, from: last.from }
    return room
  }

  function resolveImages(ids: string[]) {
    const out: RoomMessage['images'] = []
    for (const id of ids ?? []) {
      for (const pid of hub.pets.ids()) {
        const app = hub.pets.get(pid)
        const f = app ? fileInfo(app, id) : null
        if (f) {
          out.push({ id: f.id, url: f.url, ...(f.width ? { width: f.width } : {}), ...(f.height ? { height: f.height } : {}) })
          break
        }
      }
    }
    return out
  }
  /** Images live in each pet's own files; copy one over the first time she needs to see it. */
  function ensureImage(pet: App, id: string): boolean {
    try {
      if (fileInfo(pet, id)) return true
      for (const pid of hub.pets.ids()) {
        const src = hub.pets.get(pid)
        const f = src && src !== pet ? readFileRef(src, id) : null
        if (f) return saveFile(pet, f.bytes, f.mime).id === id
      }
    } catch (e) {
      log('复制图片失败', e)
    }
    return false
  }
  function mentionsIn(roomId: string, text: string): string[] {
    const nm = names(roomId)
    const cur = new Set(store.members(roomId).map((m) => m.petId))
    const out: string[] = []
    for (const [id, n] of nm) if (cur.has(id) && [n, ...nicknames(n)].some((x) => text.includes('@' + x))) out.push(id)
    return out
  }

  // ---------- each pet's context ----------
  function frozen(roomId: string, p: PetInfo, sections: Section[]) {
    const room = store.room(roomId)
    const nm = names(roomId)
    const ids = store.members(roomId).map((m) => m.petId)
    const memberInfo = (id: string): P.RoomMemberInfo => {
      const prof = summary(id)?.profile
      const roomStyle = prof ? resolveRoomStyle(prof) : undefined
      return {
        name: nm.get(id) ?? id,
        species: prof?.species?.trim() || undefined,
        desc: prof?.tagline?.trim().slice(0, 120) || undefined,
        roomStyle: roomStyle && roomStyle !== 'none' ? roomStyle : undefined,
        self: id === p.id,
      }
    }
    return P.roomPrompt(p.lang, {
      room: room?.name ?? '',
      user: p.userName,
      me: nm.get(p.id) ?? p.name,
      kid: p.kid,
      members: ids.map(memberInfo),
      notes: sections.map((s) => s.text),
    })
  }
  const toolsFor = (roomId: string, p: PetInfo) => {
    const nm = names(roomId)
    return roomTools({ pet: p.app, store, roomId, joinedSeq: () => store.members(roomId).find((m) => m.petId === p.id)?.joinedSeq ?? Number.MAX_SAFE_INTEGER,
      nameOf: (f) => (f === 'user' ? p.userName : f === 'system' ? '-' : nm.get(f) ?? f) })
  }
  function segOf(roomId: string, p: PetInfo) {
    const ctx = createPetCtx(store, roomId, p.id)
    let seg = ctx.seg()
    if (!seg) {
      let persona = ''
      try {
        persona = p.app.life.persona()
      } catch {}
      seg = ctx.startSeg({ persona, misc: frozen(roomId, p, []), tools: [...toolsFor(roomId, p).values()].map((x) => x.def), sections: [], startN: ctx.nextN(), reason: 'first', ts: clock.now() })
    }
    return { ctx, seg }
  }

  async function call(roomId: string, pet: App, req: CoreLlmRequest): Promise<CoreLlmResult> {
    const res = await (pet.llm as CoreLlm).chat(req)
    try {
      const u = res.usage ?? { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 }
      store.logUsage({ ts: clock.now(), roomId, petId: pet.petId ?? '', purpose: req.purpose, prompt: u.prompt, completion: u.completion, hit: u.cacheHit, miss: u.cacheMiss })
    } catch {}
    return res
  }

  /** The new part of the room as she reads it, with a note at the end (time, why it's her turn, relations, memories). */
  function chunk(roomId: string, p: PetInfo, job: Job, seen: number): { msg: LlmMessage; upto: number; text: string } {
    const nm = names(roomId)
    const me = store.members(roomId).find((m) => m.petId === p.id)
    const from = Math.max(seen, (me?.joinedSeq ?? 1) - 1)
    const rows = store.msgsAfter(roomId, from, 400).filter((m) => !(m.from === p.id && m.logged))
    const who = (f: string) => (f === 'user' ? p.userName : f === p.id ? P.selfName(p.lang) : nm.get(f) ?? lastKnownName(roomId, f))
    const lines: string[] = []
    if (seen > 0 && me && seen < me.joinedSeq - 1) lines.push(P.gapNote(p.lang))
    const images: LlmPart[] = []
    for (const m of rows) {
      if (m.from === 'system') {
        lines.push(P.line(p.lang, '', sysText(m.meta, p.lang), { system: true }))
        continue
      }
      const reply = m.replyTo ? store.msg(m.replyTo) : null
      const body = m.from === p.id ? m.text : P.escapeBody(m.text)
      lines.push(P.line(p.lang, who(m.from), body, { sticker: m.sticker, images: m.images.length, replyTo: reply ? { who: who(reply.from), text: reply.text || (reply.sticker ?? '') } : undefined }))
      if (m.from !== p.id) for (const im of m.images.slice(0, 4)) if (ensureImage(p.app, im.id)) images.push({ type: 'image_url', image_url: { url: `/files/${im.id}` } })
    }
    const recent = rows.filter((m) => m.from !== 'system').map((m) => m.text).join('\n')
    const others = [...new Set(rows.map((m) => m.from).filter((f) => f !== 'user' && f !== 'system' && f !== p.id))]
    const curPets = store.members(roomId).map((m) => info(m.petId)).filter((x): x is PetInfo => !!x)
    const kids = curPets.filter((x) => x.kid && x.id !== p.id).map((x) => nm.get(x.id) ?? x.name)
    let st = null
    try {
      st = p.app.life.status()
    } catch {}
    const lively = isLively(roomId) || runOf(roomId).spark
    const triggerFrom = job.trigger && job.trigger.from !== 'user' ? who(job.trigger.from) : undefined
    const note = [
      P.nowLine(p.lang, clock.now(), st),
      P.whyNote(p.lang, job.why, { user: p.userName, from: triggerFrom }),
      images.length ? P.imageNote(p.lang) : '',
      job.instruction ?? (lively && (job.kind === 'react' || job.kind === 'chatter') ? P.livelyNote(p.lang, p.userName, triggerFrom) : ''),
      ...others.map((o) => P.relationNote(p.lang, nm.get(o) ?? o, store.relation(p.id, o))),
      kids.length ? P.kidNote(p.lang, kids) : '',
      P.recallNote(p.lang, [...new Set([...recallForRoom(p.app, roomId, recent.slice(-400), 6), ...safeProfileMemories(p.app, roomId, 4)])].slice(0, 8)),
    ].filter(Boolean).join('\n')
    const [open, close] = P.noteTags(p.lang)
    const text = `${lines.join('\n')}\n\n${open}\n${note}\n${close}`.trimStart()
    const content: string | LlmPart[] = images.length ? [{ type: 'text', text: lines.join('\n') }, ...images, { type: 'text', text: `${open}\n${note}\n${close}` }] : text
    return { msg: { role: 'user', content }, upto: Math.max(seen, rows.at(-1)?.seq ?? 0), text: recent }
  }

  // ---------- one pet speaking ----------
  function schedule(roomId: string, job: Omit<Job, 'ctl' | 'phase' | 'interrupted' | 'done'>): Job | null {
    const run = runOf(roomId)
    if (closed || run.jobs.has(job.petId)) return null
    const j = job as Job
    j.ctl = new AbortController()
    j.phase = 'wait'
    j.interrupted = false
    run.jobs.set(j.petId, j)
    j.done = track(runJob(roomId, j)).then((finished) => {
      if (run.jobs.get(j.petId) === j) run.jobs.delete(j.petId)
      if (finished && j.round && !closed) markDone(roomId, j.petId)
    })
    return j
  }

  /** true when she is done with it (spoke, skipped or gave up); false when it was cut off and may be redone. */
  async function runJob(roomId: string, job: Job): Promise<boolean> {
    const run = runOf(roomId)
    const sig = job.ctl.signal
    await clock.sleep(job.at - clock.now(), sig)
    for (let i = 0; i < 30 && run.typingUntil > clock.now() && !sig.aborted; i++) await clock.sleep(1000, sig)
    // Wait for any active speaker in this room so each subsequent speaker sees earlier replies before generating theirs.
    while (run.activeTurn && !sig.aborted && !closed && !run.stopped) {
      let onAbort: (() => void) | undefined
      await Promise.race([
        run.activeTurn,
        new Promise<void>((res) => {
          onAbort = () => res()
          sig.addEventListener('abort', onAbort, { once: true })
        }),
      ])
      if (onAbort) sig.removeEventListener('abort', onAbort)
    }
    if (sig.aborted || closed) return false
    if (run.stopped) return true
    const p = info(job.petId)
    if (!p || !store.members(roomId).some((m) => m.petId === p.id)) return true
    let releaseTurn!: () => void
    const myTurn = new Promise<void>((res) => { releaseTurn = res })
    run.activeTurn = myTurn
    try {
      if (job.sticker) {
        const row = post(roomId, { from: p.id, text: '', sticker: job.sticker }, { kind: job.kind, step: run.steps })
        afterPost(roomId, p, job, [row], '')
        return true
      }
      if (job.trigger?.from === 'user') {
        try {
          p.app.life.onUserMessage(job.trigger.text)
        } catch {}
      }
      job.phase = 'call'
      typing(roomId, p.id, true)
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            await speak(roomId, p, job)
            return !sig.aborted || (job.phase as Job['phase']) === 'speak'
          } catch (e) {
            if (sig.aborted || (e instanceof LlmError && e.code === 'aborted')) return false
            const retry = attempt === 0 && (!(e instanceof LlmError) || e.retryable)
            log(`${p.id} 在群里回复失败${retry ? '，再试一次' : ''}`, e)
            if (!retry) throw e
            await clock.sleep(4000, sig)
            if (sig.aborted) return false
          }
        }
      } catch (e) {
        if (clock.now() - run.lastFail > FAIL_QUIET && !closed) {
          run.lastFail = clock.now()
          post(roomId, { from: 'system', text: '' }, { sys: 'failed', name: names(roomId).get(p.id) ?? p.name, reason: errText(e) })
        }
        return true
      } finally {
        typing(roomId, p.id, false)
      }
    } finally {
      if (run.activeTurn === myTurn) run.activeTurn = null
      releaseTurn()
    }
  }

  async function speak(roomId: string, p: PetInfo, job: Job) {
    const run = runOf(roomId)
    const sig = job.ctl.signal
    let { ctx, seg } = segOf(roomId, p)
    const conf = p.app.config.get()
    const limit = Math.min(compactAt, Math.max(8000, (conf.context?.maxTokens ?? 128_000) - (conf.context?.reserveTokens ?? 8000)))
    let c = chunk(roomId, p, job, ctx.seen())
    if (ctx.tokens(p.app, seg, [c.msg]) > limit) {
      try {
        const done = await compactPetCtx({
          pet: p.app, ctx, seg, keepTokens: Math.min(keepTokens, Math.floor(limit / 3)), now: clock.now(),
          prompts: { summary: P.summaryPrompt(p.lang, p.userName), check: P.checkPrompt(p.lang) },
          flush: () => factsNow(roomId),
          call: (req) => call(roomId, p.app, { ...req, signal: sig }),
          misc: (s) => frozen(roomId, p, s),
          persona: () => p.app.life.persona(),
          tools: () => [...toolsFor(roomId, p).values()].map((x) => x.def),
        })
        if (done) {
          ;({ ctx, seg } = segOf(roomId, p))
          c = chunk(roomId, p, job, ctx.seen())
        }
      } catch (e) {
        if (sig.aborted) throw e
        log('群聊上下文压缩失败，先照常聊', e)
      }
    }
    const lvl = conf.petProvider?.thinking ?? conf.human?.thinking ?? 'low'
    const thinking = lvl === 'off' ? 'off' : 'low'
    const tools = toolsFor(roomId, p)
    const allowed = new Set((JSON.parse(seg.toolsJson) as { function: { name: string } }[]).map((d) => d.function.name))
    const working: LlmMessage[] = [c.msg]
    const thoughts: string[] = []
    let raw = ''
    for (let step = 0; ; step++) {
      const res = await call(roomId, p.app, ctx.request(seg, working, { purpose: 'room', thinking, maxTokens: thinking === 'off' ? 800 : 4000, signal: sig, toolChoice: step >= 2 ? 'none' : undefined }))
      if (res.thinking) thoughts.push(res.thinking.trim())
      const msg = res.message
      if (msg.tool_calls?.length && step < 2) {
        working.push(msg)
        for (const tc of msg.tool_calls) {
          const tool = allowed.has(tc.function.name) ? tools.get(tc.function.name) : undefined
          let out: string | { text: string; images?: string[] } = ''
          try {
            out = tool ? await tool.run(JSON.parse(tc.function.arguments || '{}'), sig) : `no tool ${tc.function.name}`
          } catch (e) {
            out = `error: ${errText(e)}`
          }
          const text = (typeof out === 'string' ? out : out.text).slice(0, 8000)
          const imgs = typeof out === 'string' ? [] : (out.images ?? []).slice(0, 4)
          const content: string | LlmPart[] = imgs.length
            ? [{ type: 'text', text }, ...imgs.map((id): LlmPart => ({ type: 'image_url', image_url: { url: `/files/${id}` } }))]
            : text
          working.push({ role: 'tool', tool_call_id: tc.id, content })
        }
        if (sig.aborted) return
        continue
      }
      raw = String(msg.content ?? '').trim()
      working.push({ ...msg, content: raw })
      break
    }
    if (sig.aborted) return
    const nm = names(roomId)
    const allNames = [...nm.values(), p.userName]
    let shaped: { text: string; sticker?: string; delayMs: number }[] = []
    if (!P.SKIP_RE.test(raw)) {
      try {
        shaped = p.app.life.shapeReply(raw).bubbles
      } catch {
        shaped = raw.split(/\n\s*\/\/\s*\n?/).map((s) => ({ text: s.trim(), delayMs: 800 }))
      }
    }
    // what others said just now: hers must not repeat it
    const recent = store.lastMsgs(roomId, 10).filter((m) => m.from !== p.id && m.from !== 'system' && m.text).map((m) => m.text)
    const bubbles: typeof shaped = []
    for (const b0 of shaped) {
      const b = { ...b0, text: cleanBubble(b0.text, allNames) }
      if (!b.text && !b.sticker) continue
      // not what someone else just said, and not the same line twice herself
      if (b.text && (nearDuplicate(b.text, recent) || bubbles.some((x) => x.text && similarity(x.text, b.text) >= 0.8))) continue
      bubbles.push(b)
    }
    if (bubbles.length < shaped.length) log(`${p.id} 的话和别人重复或者是复述，去掉了 ${shaped.length - bubbles.length} 条`)
    job.phase = 'speak'
    const posted: MsgRow[] = []
    for (let i = 0; i < bubbles.length; i++) {
      if (run.stopped || closed || (i > 0 && job.interrupted)) break
      const b = bubbles[i]
      if (i > 0 || !posted.length) {
        typing(roomId, p.id, true)
        await clock.sleep(Math.min(i === 0 ? b.delayMs / 2 : b.delayMs, 8000))
      }
      if (run.stopped || closed) break
      const m: Partial<RoomMessage> & { from: string; text: string } = { from: p.id, text: b.text }
      if (b.sticker) m.sticker = b.sticker
      const mentions = mentionsIn(roomId, b.text)
      if (mentions.length) m.mentions = mentions
      if (i === 0) {
        if (thoughts.length) m.thinking = thoughts.join('\n\n')
        const latest = store.lastMsgs(roomId, 1)[0]
        if (job.trigger && latest && latest.id !== job.trigger.id && job.trigger.from !== 'system') m.replyTo = job.trigger.id
      }
      posted.push(post(roomId, m, { kind: job.kind, step: run.steps, ...(run.chatter ? { chatter: true } : {}) }, true))
      typing(roomId, p.id, false)
    }
    // i18n-ok: the sticker tag she was taught in her own persona
    const said = posted.length ? posted.map((m) => m.text + (m.sticker ? (p.lang === 'en' || p.lang === 'ja' ? ` [sticker:${m.sticker}]` : p.lang === 'zh-TW' ? ` [貼圖:${m.sticker}]` : ` [表情包:${m.sticker}]`) : '')).join('\n//\n') : 'SKIP'
    const final = working.at(-1)!
    working[working.length - 1] = { ...final, content: posted.length < bubbles.length ? said + '\n' + P.stoppedNote(p.lang) : said }
    ctx.append(working, c.upto, clock.now())
    store.setLogged(posted.map((m) => m.id))
    if (posted.length) afterPost(roomId, p, job, posted, said)
  }

  /** Relations grow, and maybe someone reacts to what she said. */
  function afterPost(roomId: string, p: PetInfo, job: Job, posted: MsgRow[], said: string) {
    const run = runOf(roomId)
    store.kvSet(`name:${roomId}:${p.id}`, names(roomId).get(p.id) ?? p.name)
    if (job.trigger && job.trigger.from !== 'user' && job.trigger.from !== 'system' && job.trigger.from !== p.id && said)
      store.saveRelation(growRelation(store.relation(p.id, job.trigger.from), said, job.trigger.text, clock.now()))
    const lively = isLively(roomId) || run.spark
    const maxSteps = lively ? MAX_STEPS_LIVELY : MAX_STEPS
    if (run.stopped || closed || run.typingUntil > clock.now() || run.steps >= maxSteps) return
    const last = posted.at(-1)!
    const nm = names(roomId)
    const busy = new Set(run.jobs.keys())
    // a kid stays out of the whole thread when the user started on love or sex, not only out of the romantic lines
    const pets = store.members(roomId).map((m) => info(m.petId)).filter((x): x is PetInfo => !!x && x.id !== p.id && !busy.has(x.id) && !(x.kid && run.romance))
    if (!pets.length) return
    const text = posted.map((m) => m.text).join('\n')
    const mentions = [...new Set(posted.flatMap((m) => m.mentions ?? []))]
    const kidHere = store.members(roomId).some((m) => info(m.petId)?.kid)
    const r = planReaction({ from: p.id, text, mentions, sticker: last.sticker && !text ? last.sticker : undefined }, pets.map((x) => cand(roomId, x, nm)),
      (a, b) => store.relation(a, b), run.budget, rand, kidHere, lively ? { lively: true } : undefined)
    if (!r) return
    run.steps++
    run.budget *= lively ? 0.82 : 0.5
    schedule(roomId, { petId: r.id, kind: 'react', why: r.why, at: clock.now() + r.delay, trigger: { ...last, text }, sticker: r.sticker, round: false })
  }

  // ---------- the user speaks ----------
  function onUser(roomId: string) {
    const run = runOf(roomId)
    run.budget = isLively(roomId) ? CHATTER.lively.budget : 1
    run.steps = 0
    run.stopped = false
    run.chatter = false
    run.spark = false
    for (const j of run.jobs.values()) {
      if (j.phase === 'speak') j.interrupted = true
      else j.ctl.abort()
    }
    if (!run.replanning) {
      run.replanning = true
      track(replan(roomId)).finally(() => (run.replanning = false))
    }
  }
  async function replan(roomId: string) {
    const run = runOf(roomId)
    // wait until the user has finished (several quick messages are answered together)
    for (;;) {
      const lastUser = store.db.prepare("SELECT MAX(ts) AS t FROM msgs WHERE room_id = ? AND from_id = 'user'").get(roomId) as any
      const wait = Math.max(Number(lastUser?.t ?? 0) + DEBOUNCE, run.typingUntil) - clock.now()
      if (wait <= 0 || closed) break
      await clock.sleep(Math.min(wait, 1000))
    }
    if (closed || !store.room(roomId)) return
    // speakers still finishing their bubbles go first
    await Promise.all([...run.jobs.values()].filter((j) => j.phase === 'speak').map((j) => j.done))
    const triggers = store.msgsAfter(roomId, run.answeredSeq).filter((m) => m.from === 'user')
    if (!triggers.length) return
    const last = triggers.at(-1)!
    run.answeredSeq = last.seq
    const text = triggers.map((m) => m.text).join('\n')
    run.romance = isRomantic(text)
    if (asksToStop(last.text)) {
      run.stopped = true
      store.kvSet(`quiet:${roomId}`, String(clock.now() + 3 * 3_600_000))
      store.saveRound(roomId, null)
      return
    }
    const nm = names(roomId)
    const pets = members(roomId).map((id) => info(id)).filter((x): x is PetInfo => !!x)
    if (!pets.length) return
    const replyTo = triggers.findLast((m) => m.replyTo)?.replyTo
    const before = store.lastMsgs(roomId, 1, triggers[0].seq)[0]
    const continuing = before && before.from !== 'user' && before.from !== 'system' && triggers[0].ts - before.ts < 5 * 60_000 ? before.from : undefined
    const plan = planAnswer({ text, mentions: [...new Set(triggers.flatMap((m) => m.mentions ?? []))], replyToFrom: replyTo ? store.msg(replyTo)?.from : undefined,
      images: triggers.reduce((a, m) => a + m.images.length, 0), continuing }, pets.map((x) => cand(roomId, x, nm)), rand, clock.now())
    const trigger = { ...last, text }
    if (plan.sticker) schedule(roomId, { petId: plan.sticker.id, kind: 'answer', why: ['topic'], at: clock.now() + 1500 + rand() * 3000, trigger, sticker: plan.sticker.sticker, round: false })
    store.saveRound(roomId, plan.speakers.length ? { triggerSeq: last.seq, createdAt: clock.now(), plan: plan.speakers.map((s) => ({ petId: s.id, done: false })) } : null)
    for (const s of plan.speakers) schedule(roomId, { petId: s.id, kind: 'answer', why: s.why, at: clock.now() + s.delay, trigger, round: true })
  }
  function markDone(roomId: string, petId: string) {
    const r = store.round(roomId)
    if (!r) return
    for (const x of r.plan) if (x.petId === petId) x.done = true
    store.saveRound(roomId, r.plan.every((x) => x.done) ? null : r)
  }

  // ---------- chatter while the user is away ----------
  function chatterTick() {
    if (closed) return
    const now = clock.now()
    const day = new Date(now).toDateString()
    const counts = JSON.parse(store.kvGet(`chatter:${day}`) ?? '{}') as Record<string, number>
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    const hour = new Date(now).getHours()
    if (hour < 9 || hour >= 23) return
    for (const r of store.rooms()) {
      const lim = CHATTER[r.chatter] ?? CHATTER.off
      if (!lim.perDay || (counts[r.id] ?? 0) >= lim.perDay) continue
      if (r.chatter !== 'lively' && total >= CHATTER_TOTAL) continue
      const run = runOf(r.id)
      if (run.jobs.size || run.replanning) continue
      if (!r.lastUserTs || now - r.lastUserTs > 3 * DAY) continue // nobody looks here any more: no background calls
      if (Number(store.kvGet(`quiet:${r.id}`) ?? 0) > now) continue
      const last = store.lastMsgs(r.id, 1)[0]
      const quietGap = r.chatter === 'lively' ? 10 * 60_000 : 45 * 60_000
      if (last && now - last.ts < quietGap) continue
      const unseen = store.db.prepare("SELECT 1 FROM msgs WHERE room_id = ? AND ts > ? AND meta LIKE '%\"chatter\":true%' LIMIT 1").get(r.id, r.lastReadTs)
      if (unseen) continue // the user didn't look at the last ones
      if (rand() >= lim.chance) continue
      const nm = names(r.id)
      const pets = members(r.id).map((id) => info(id)).filter((x): x is PetInfo => !!x)
      const awake = pets.map((p) => ({ p, c: cand(r.id, p, nm) })).filter((x) => !x.c.asleep && x.c.energy >= 25)
      if (!awake.length) continue
      const weights = awake.map((x) => x.c.talk + 0.05)
      let pick = rand() * weights.reduce((a, b) => a + b, 0)
      const who = awake.find((_, i) => (pick -= weights[i]) <= 0) ?? awake[0]
      const others = pets.filter((x) => x.id !== who.p.id)
      const joke = others.map((o) => store.relation(who.p.id, o.id).jokes.find((j) => j.c >= 2)?.w).find(Boolean)
      let today = ''
      try {
        today = who.p.app.life.today().at(-1)?.text ?? ''
      } catch {}
      const topic = P.chatterTopic(who.p.lang, rand() < 0.3 && joke ? { joke } : rand() < 0.6 && today ? { today } : { interest: who.c.interests[Math.floor(rand() * who.c.interests.length)] })
      counts[r.id] = (counts[r.id] ?? 0) + 1
      store.kvSet(`chatter:${day}`, JSON.stringify(counts))
      run.budget = lim.budget
      run.steps = 0
      run.stopped = false
      run.chatter = true
      run.spark = false
      run.romance = false
      const instruction = r.chatter === 'lively'
        ? `${P.chatterNote(who.p.lang, who.p.userName, topic)}\n${P.livelyNote(who.p.lang, who.p.userName)}`
        : P.chatterNote(who.p.lang, who.p.userName, topic)
      schedule(r.id, { petId: who.p.id, kind: 'chatter', why: ['chatter'], at: now + 1000, instruction, round: false })
      return // one room at a time
    }
  }

  // ---------- memory ----------
  function scheduleFacts(roomId: string) {
    const run = runOf(roomId)
    const token = ++run.factsToken
    track(clock.sleep(opts.factsQuietMs ?? 3 * 60_000, closing.signal).then(() => (token === run.factsToken && !closed ? factsNow(roomId) : undefined)))
  }
  const factsRunning = new Map<string, Promise<void>>()
  function factsNow(roomId: string): Promise<void> {
    const prev = factsRunning.get(roomId) ?? Promise.resolve()
    const next = prev.then(async () => {
      const n = await extractFacts({
        store, roomId, log,
        pets: () => [...new Set(store.stays(roomId).map((s) => s.petId))].map((id) => info(id)).filter((x): x is PetInfo => !!x).map((x) => ({ id: x.id, app: x.app, name: names(roomId).get(x.id) ?? x.name })),
        call: (pet, req) => call(roomId, pet, req),
      })
      if (n) log(`群里记下了 ${n} 条记忆`)
    }).catch((e) => log('群聊记忆提取出错', e))
    factsRunning.set(roomId, next)
    return next
  }

  // ---------- startup: finish what a restart interrupted ----------
  function resume() {
    for (const r of store.rooms()) {
      const run = runOf(r.id)
      const round = store.round(r.id)
      const lastUser = (store.db.prepare("SELECT MAX(seq) AS s FROM msgs WHERE room_id = ? AND from_id = 'user'").get(r.id) as any)?.s ?? 0
      if (round && clock.now() - round.createdAt < 6 * 3_600_000) {
        run.answeredSeq = round.triggerSeq
        const trigger = store.msgsAfter(r.id, round.triggerSeq - 1, 1)[0]
        let delay = 2000
        for (const x of round.plan.filter((x) => !x.done)) schedule(r.id, { petId: x.petId, kind: 'answer', why: ['resume'], at: clock.now() + (delay += 1500 + rand() * 3000), trigger, round: true })
        continue
      }
      if (round) store.saveRound(r.id, null)
      const after = store.msgsAfter(r.id, Number(lastUser), 50).some((m) => m.from !== 'user' && m.from !== 'system')
      const lastMsg = store.lastMsgs(r.id, 1)[0]
      if (lastUser && !after && lastMsg && clock.now() - lastMsg.ts < 6 * 3_600_000) {
        run.answeredSeq = Math.max(0, ...store.msgsAfter(r.id, 0, 100000).filter((m) => m.from !== 'user' && m.from !== 'system').map((m) => m.seq))
        onUser(r.id)
      } else run.answeredSeq = Number(lastUser)
    }
  }

  // ---------- public ----------
  const roomOrThrow = (id: string) => {
    const r = store.room(id)
    if (!r) throw new Error(t('没有这个群'))
    return r
  }
  function checkMembers(ids: unknown, allowEmpty = false): string[] {
    if (!Array.isArray(ids)) throw new Error(t('群里至少要有一条鱼'))
    const out = [...new Set(ids.map(String))]
    if (!out.length && !allowEmpty) throw new Error(t('群里至少要有一条鱼'))
    if (out.length > MAX_MEMBERS) throw new Error(t('一个群最多 {n} 条鱼', { n: MAX_MEMBERS }))
    const list = hub.pets.list()
    for (const id of out) {
      const s = list.find((p) => p.id === id)
      if (!s) throw new Error(t('没有这条鱼：{id}', { id }))
      if (!s.onboarded) throw new Error(t('{name} 还没孵出来，不能进群', { name: s.profile?.name ?? id }))
    }
    return out
  }

  const visibleTo = (stays: MemberRow[], seq: number) =>
    stays.some((s) => s.joinedSeq <= seq && (s.leftSeq === null || seq <= s.leftSeq))
  const speakerLabel = (roomId: string, from: string, viewerId: string, userName: string, lang: Lang) =>
    from === 'user' ? userName : from === viewerId ? P.selfName(lang) : names(roomId).get(from) ?? lastKnownName(roomId, from)
  const msgPreview = (m: MsgRow, lang: Lang) =>
    m.text || (m.sticker ? `[${tFor(lang, '表情包')}:${m.sticker}]` : m.images.length ? `[${tFor(lang, '图片')}]` : '')
  const groupStaysByRoom = (petId: string) => {
    const byRoom = new Map<string, MemberRow[]>()
    for (const s of store.staysByPet(petId)) {
      const list = byRoom.get(s.roomId) ?? []
      list.push(s)
      byRoom.set(s.roomId, list)
    }
    return byRoom
  }
  const fmtBriefTime = (ts: number, now: number) => {
    const d = new Date(ts), n = new Date(now)
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
    return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
  }

  const api: Rooms = {
    store,
    list: () => store.rooms().map((r) => toRoom(r.id)!).filter(Boolean),
    get: (id) => toRoom(id),
    create(a) {
      const ids = checkMembers(a.members)
      const id = randomUUID().slice(0, 8)
      const nm = ids.map((x) => summary(x)?.profile?.name || x)
      const name = String(a.name ?? '').trim().slice(0, 40) || nm.join(t('、'))
      store.insertRoom({ id, name, createdAt: clock.now(), chatter: 'low' })
      const seq = store.maxSeq() + 1
      for (const p of ids) store.join(id, p, clock.now(), seq)
      post(id, { from: 'system', text: '' }, { sys: 'created', names: nm.join(t('、')) })
      for (const p of ids) store.kvSet(`name:${id}:${p}`, names(id).get(p) ?? p)
      emitRooms()
      return toRoom(id)!
    },
    patch(id, p) {
      roomOrThrow(id)
      if (p.name !== undefined) {
        const n = String(p.name).trim().slice(0, 40)
        if (!n) throw new Error(t('群名不能是空的'))
        store.patchRoom(id, { name: n })
      }
      if (p.muted !== undefined) store.patchRoom(id, { muted: !!p.muted })
      if (p.chatter !== undefined) {
        if (!isChatter(p.chatter)) throw new Error(t('「闲聊」只能是关、少、正常或围观互聊'))
        store.patchRoom(id, { chatter: p.chatter })
      }
      if (p.members !== undefined) {
        const want = checkMembers(p.members, true)
        const cur = store.members(id).map((m) => m.petId)
        const run = runOf(id)
        for (const gone of cur.filter((x) => !want.includes(x))) {
          run.jobs.get(gone)?.ctl.abort()
          store.leave(id, gone, clock.now(), store.maxSeq())
          post(id, { from: 'system', text: '' }, { sys: 'left', name: names(id).get(gone) ?? gone })
        }
        for (const add of want.filter((x) => !cur.includes(x))) {
          store.join(id, add, clock.now(), store.maxSeq() + 1)
          store.kvSet(`name:${id}:${add}`, names(id).get(add) ?? add)
          post(id, { from: 'system', text: '' }, { sys: 'joined', name: names(id).get(add) ?? add })
        }
      }
      emitRooms()
      return toRoom(id)!
    },
    remove(id) {
      roomOrThrow(id)
      api.stop(id)
      store.patchRoom(id, { deleted: true })
      store.saveRound(id, null)
      emitRooms()
    },
    messages(id, o) {
      roomOrThrow(id)
      const before = o?.before ? store.msg(o.before)?.seq ?? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER
      return store.lastMsgs(id, Math.min(200, Math.max(1, Number(o?.limit) || 50)), before).map(pub)
    },
    send(id, m) {
      roomOrThrow(id)
      const text = String(m.text ?? '').slice(0, 20_000)
      const images = resolveImages(m.images ?? [])
      if (!text.trim() && !images.length) throw new Error(t('消息是空的'))
      const replyTo = m.replyTo && store.msg(m.replyTo)?.roomId === id ? m.replyTo : undefined
      const mentions = mentionsIn(id, text)
      const row = post(id, { from: 'user', text, images, ...(m.sticker ? { sticker: m.sticker } : {}), ...(m.clientId ? { clientId: String(m.clientId).slice(0, 80) } : {}), ...(replyTo ? { replyTo } : {}), ...(mentions.length ? { mentions } : {}) })
      store.patchRoom(id, { lastUserTs: row.ts, lastReadTs: row.ts })
      runOf(id).typingUntil = 0
      onUser(id)
      return pub(row)
    },
    async spark(id, topic) {
      roomOrThrow(id)
      if (closed) return
      const cleanTopic = typeof topic === 'string' ? topic.trim().slice(0, 200) : ''
      const run = runOf(id)
      if (!cleanTopic && run.jobs.size > 0) return
      if (cleanTopic && run.jobs.size > 0) {
        for (const j of run.jobs.values()) {
          j.interrupted = true
          j.ctl.abort()
        }
        run.jobs.clear()
      }
      const nm = names(id)
      const pets = members(id).map((pid) => info(pid)).filter((x): x is PetInfo => !!x)
      if (!pets.length) throw new Error(t('群里至少要有一条鱼'))
      const romance = cleanTopic ? isRomantic(cleanTopic) : false
      const eligible = pets.map((p) => ({ p, c: cand(id, p, nm) })).filter((x) => !(x.p.kid && romance))
      if (!eligible.length) return
      const awake = eligible.filter((x) => !x.c.asleep)
      let pool = awake.length ? awake : eligible
      const lastMsg = store.lastMsgs(id, 1)[0]
      if (pool.length > 1 && lastMsg && pool.some((x) => x.p.id !== lastMsg.from)) {
        pool = pool.filter((x) => x.p.id !== lastMsg.from)
      }
      const weights = pool.map((x) => x.c.talk + 0.15)
      let pick = rand() * weights.reduce((a, b) => a + b, 0)
      const who = pool.find((_, i) => (pick -= weights[i]) <= 0) ?? pool[0]
      const otherNames = pets.filter((x) => x.id !== who.p.id).map((x) => nm.get(x.id) ?? x.name)
      const continuing = !!lastMsg && lastMsg.from !== 'system'
      const instruction = P.sparkNote(who.p.lang, who.p.userName, { topic: cleanTopic || undefined, otherNames, continuing })
      const now = clock.now()
      store.kvSet(`quiet:${id}`, '0')
      store.patchRoom(id, { lastUserTs: now, lastReadTs: now })
      run.stopped = false
      run.steps = 0
      run.budget = CHATTER.lively.budget
      run.chatter = true
      run.spark = true
      run.romance = romance
      run.typingUntil = 0
      schedule(id, { petId: who.p.id, kind: 'chatter', why: ['chatter'], at: now + 200, instruction, round: false })
    },
    stop(id) {
      const run = runOf(id)
      run.stopped = true
      run.spark = false
      run.budget = 0
      for (const j of run.jobs.values()) {
        j.interrupted = true
        j.ctl.abort()
      }
      store.saveRound(id, null)
      for (const pid of store.members(id).map((m) => m.petId)) typing(id, pid, false)
    },
    userTyping(id, active) {
      runOf(id).typingUntil = active ? clock.now() + TYPING_TTL : 0
    },
    read(id) {
      roomOrThrow(id)
      store.patchRoom(id, { lastReadTs: clock.now() })
      emitRooms()
    },
    async shutdown() {
      closed = true
      closing.abort()
      stopChatter?.()
      for (const id of runs.keys()) api.stop(id)
      const giveUp = new AbortController()
      await Promise.race([Promise.allSettled([...pending]).finally(() => giveUp.abort()), realClock.sleep(5000, giveUp.signal)])
      try {
        store.db.close()
      } catch {}
    },
    start() {
      if (stopChatter || closed) return
      stopChatter = clock.every(opts.chatterEveryMs ?? 10 * 60_000, chatterTick)
      resume()
    },
    cost(id, since = 0) {
      const ids = id ? [id] : store.rooms().map((r) => r.id)
      const sum = { calls: 0, prompt: 0, completion: 0, hit: 0, miss: 0 }
      for (const r of ids) {
        const u = store.usage(r, since)
        for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += u[k]
      }
      return { ...sum, hitRate: sum.prompt ? sum.hit / sum.prompt : 0 }
    },
    search(id, q, limit = 20) {
      roomOrThrow(id)
      return q.trim() ? store.search(id, q.trim(), 0, Math.min(100, limit)).map(pub) : []
    },
    roomName(roomId) {
      return store.roomAny(roomId)?.name
    },
    roomsFor(petId) {
      const byRoom = groupStaysByRoom(petId)
      const out: Array<{ id: string; name: string; members: string[]; active: boolean; lastMessageAt?: number; _sort: number }> = []
      for (const [roomId, stays] of byRoom) {
        const r = store.room(roomId)
        if (!r) continue
        const last = store.lastMsgs(roomId, 1)[0]
        const active = stays.some((s) => s.leftAt === null)
        const lastMessageAt = last?.ts
        out.push({ id: r.id, name: r.name, members: members(roomId), active, ...(lastMessageAt ? { lastMessageAt } : {}), _sort: lastMessageAt ?? r.createdAt })
      }
      return out
        .sort((a, b) => Number(b.active) - Number(a.active) || b._sort - a._sort)
        .map(({ _sort: _, ...rest }) => rest)
    },
    historyFor(petId, o = {}) {
      const byRoom = groupStaysByRoom(petId)
      const viewer = info(petId)
      const lang: Lang = viewer?.lang ?? 'zh-CN'
      const userName = viewer?.userName ?? tFor(lang, '主人')
      const roomFilter = String(o.room ?? '').trim()
      const roomLow = roomFilter.toLowerCase()
      const query = String(o.query ?? '').trim().slice(0, 80)
      const limit = Math.max(1, Math.min(40, Number(o.limit) || 15))
      const candidates: Array<{ roomId: string; roomName: string; stays: MemberRow[] }> = []
      for (const [roomId, stays] of byRoom) {
        const r = store.room(roomId)
        if (!r) continue
        if (roomFilter && r.id !== roomFilter && r.name !== roomFilter && !r.name.toLowerCase().includes(roomLow)) continue
        candidates.push({ roomId, roomName: r.name, stays })
      }
      if (!candidates.length) return []
      const hits: Array<{ roomId: string; roomName: string; seq: number; ts: number; from: string; text: string; sticker?: string }> = []
      for (const c of candidates) {
        const rows = query ? store.search(c.roomId, query, 0, limit * 2) : store.lastMsgs(c.roomId, limit * 3)
        for (const m of rows) {
          if (m.from === 'system' || !visibleTo(c.stays, m.seq)) continue
          const text = msgPreview(m, lang)
          if (!text.trim()) continue
          hits.push({
            roomId: c.roomId,
            roomName: c.roomName,
            seq: m.seq,
            ts: m.ts,
            from: speakerLabel(c.roomId, m.from, petId, userName, lang),
            text,
            ...(m.sticker ? { sticker: m.sticker } : {}),
          })
        }
      }
      return hits
        .sort((a, b) => b.ts - a.ts || b.seq - a.seq)
        .slice(0, limit)
        .sort((a, b) => a.ts - b.ts || a.seq - b.seq)
    },
    briefFor(petId) {
      const joined = api.roomsFor!(petId).filter((r) => r.active)
      if (!joined.length) return ''
      const viewer = info(petId)
      const lang: Lang = viewer?.lang ?? 'zh-CN'
      const userName = viewer?.userName ?? tFor(lang, '主人')
      const now = clock.now()
      const sep = lang === 'en' ? ', ' : '、' // i18n-ok: model note separator
      const head = lang === 'en'
        ? '[Group chats you are in]'
        : lang === 'ja'
          ? '【参加しているグループチャット】' // i18n-ok: text for the model
          : lang === 'zh-TW'
            ? '【你加入的群組】' // i18n-ok: text for the model
            : '【你加入的群聊】' // i18n-ok: text for the model
      const lines: string[] = [head]
      for (const r of joined.slice(0, 8)) {
        const nm = names(r.id)
        const people = [userName, ...r.members.map((mid) => (mid === petId ? P.selfName(lang) : nm.get(mid) ?? lastKnownName(r.id, mid)))]
        if (lang === 'en') lines.push(`- "${r.name}" (id: ${r.id}): ${people.join(sep)}`)
        else if (lang === 'ja') lines.push(`- 「${r.name}」(id: ${r.id})：${people.join(sep)}`) // i18n-ok: text for the model
        else lines.push(`- 「${r.name}」(id: ${r.id})：${people.join(sep)}`) // i18n-ok: text for the model
      }
      const recentHead = lang === 'en'
        ? 'Recent visible messages:'
        : lang === 'ja'
          ? '最近の会話（自分が見えた範囲）：' // i18n-ok: text for the model
          : lang === 'zh-TW'
            ? '最近群組裡看到的對話：' // i18n-ok: text for the model
            : '最近群里看到的对话：' // i18n-ok: text for the model
      const msgLines: string[] = []
      for (const r of joined.slice(0, 3)) {
        const hist = api.historyFor!(petId, { room: r.id, limit: 6 })
        if (!hist.length) continue
        const in24h = hist.filter((m) => now - m.ts <= DAY)
        const picked = in24h.length ? in24h : hist.slice(-3)
        for (const m of picked) {
          const body = m.text.replace(/\s+/g, ' ').trim().slice(0, 100)
          msgLines.push(`  [${r.name} ${fmtBriefTime(m.ts, now)}] ${m.from}: ${body}`)
        }
      }
      if (msgLines.length) lines.push(recentHead, ...msgLines)
      const hint = lang === 'en'
        ? '(These are real group chats you belong to. Use room_history to check earlier messages or list_rooms to see all groups.)'
        : lang === 'ja'
          ? '（これは実際に入っているグループチャットの内容です。前の会話は room_history、グループ一覧は list_rooms で確認できます。）' // i18n-ok: text for the model
          : lang === 'zh-TW'
            ? '（以上是你真實待過的群組與對話；想翻更早的群組紀錄可用 room_history，看群組列表可用 list_rooms。）' // i18n-ok: text for the model
            : '（以上是你真实待过的群聊和对话；想翻更早的群里记录可用 room_history，查看群列表可用 list_rooms。）' // i18n-ok: text for the model
      lines.push(hint)
      const out = lines.join('\n')
      return out.length > 1500 ? out.slice(0, 1490) + '…' : out
    },
    relation: (a, b) => store.relation(a, b),
    async idle() {
      for (let i = 0; i < 10_000; i++) {
        const busy = [...runs.values()].some((r) => r.jobs.size || r.replanning)
        if (!busy) return
        await Promise.race([Promise.allSettled([...pending]), realClock.sleep(5)])
      }
    },
  }
  hub.on((e) => {
    if (e.type === 'pets') for (const r of store.rooms()) members(r.id)
  })
  if (opts.autoStart !== false) setTimeout(() => api.start(), 0).unref?.()
  return api
}

export { isRomantic }
