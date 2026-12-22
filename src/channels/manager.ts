// The chat-app manager: one adapter per pet and platform, pairing, routing her words both ways, approvals by button.
// Adapters (src/channels/<kind>/) only speak their platform; everything about pets, owners and strangers lives here.
import { randomInt } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import type { App, ChannelInfo, ChannelKind, ChannelPatch, ChannelQr, ChannelState, ChatMessage, Approval, Lang, WireEvent } from '../types.ts'
import type { CoreHub } from '../core/hub.ts'
import type { ChannelAdapter, ChannelContext, ChannelDefinition, InboundEvent, SetupForm, ChannelButton } from './types.ts'
import { ChannelError } from './types.ts'
import { openChannelStore, newRec, type AccountRec, type ChannelStore } from './store.ts'
import { loadDefinitions } from './registry.ts'
import { channelHttp, parseProxy } from './net.ts'
import { getLang, relang, tFor } from '../i18n/index.ts'
import { maskKey, isMasked } from '../core/config.ts'
import { readFileRef, saveFile, sniffImage } from '../core/files.ts'
import { loadCustomStickers } from '../core/custom-stickers.ts'
import { STICKERS } from '../life/presets/index.ts'
import { resolveRoomStyle } from '../weather/wardrobe.ts'

const STICKER_DIR = resolve(fileURLToPath(new URL('../../web/public/art/stickers', import.meta.url)))
const HAKIMI_STICKER_DIR = resolve(fileURLToPath(new URL('../../web/public/art/hakimi/stickers', import.meta.url)))
export const PAIR_MS = 10 * 60_000
export const APP_ACTIVE_MS = 10 * 60_000 // the user wrote in the app this recently: her proactive messages stay in the app
const STRANGER_EVERY_MS = 24 * 3600_000
const STRANGER_PER_HOUR = 20
const WRONG_CODES = 8
const TYPING_EVERY_MS = 4000
const TYPING_MAX_MS = 3 * 60_000

export interface ChannelsApi {
  kinds(): ChannelKind[]
  list(petId: string, lang?: Lang): ChannelInfo[]
  info(petId: string, kind: ChannelKind, lang?: Lang): ChannelInfo
  patch(petId: string, kind: ChannelKind, p: ChannelPatch, lang?: Lang): Promise<ChannelInfo>
  remove(petId: string, kind: ChannelKind): Promise<ChannelInfo>
  pair(petId: string, kind: ChannelKind, lang?: Lang): ChannelInfo
  cancelPair(petId: string, kind: ChannelKind): ChannelInfo
  unpair(petId: string, kind: ChannelKind): ChannelInfo
  login(petId: string, kind: ChannelKind, code?: string): Promise<ChannelInfo>
  logout(petId: string, kind: ChannelKind): Promise<ChannelInfo>
  shutdown(): Promise<void>
}

export class ChannelsError extends Error {
  status: number
  constructor(status: number, msg: string) {
    super(msg)
    this.status = status
  }
}

interface Acc {
  petId: string; kind: ChannelKind; def: ChannelDefinition
  adapter: ChannelAdapter | null; ctl: AbortController | null; gen: number
  state: ChannelState; text: string; name?: string; qr: ChannelQr | null
  pairing: { code: string; expiresAt: number; wrong: number } | null
  chain: Promise<unknown> // inbound, in order
  out: Promise<unknown> // outbound, in order
  typing: { timer: NodeJS.Timeout; until: number } | null
  lastLog: string
  rev: number
}

const registry = new WeakMap<object, ChannelsApi>()
export const channelsOf = (hub: object): ChannelsApi | undefined => registry.get(hub)

const DEFENSIVE_SPLIT_RE = /(?:\r?\n|^)[ \t]*(?:\/\/|／／)[ \t]*|[ \t]+(?:\/\/|／／)(?:[ \t]+|(?=\r?\n|$))/g

/** Defensive bubble splitter for outbound channel text: splits stray `//` / `／／` outside URLs & code blocks. */
export function splitBubbles(text: string, maxBubbles = 4): string[] {
  if (!/(?:\/\/|／／)/.test(text)) return text.trim() ? [text] : []
  const saved: string[] = []
  const keep = (m: string) => `\u0000${saved.push(m) - 1}\u0000`
  const masked = text
    .replace(/```[\s\S]*?(?:```|$)/g, keep)
    .replace(/`[^`\n]+`/g, keep)
    .replace(/\[[^\]\n]*\]\((?:https?:\/\/|\/|\.)[^)\s]*\)/g, keep)
    .replace(/https?:\/\/[^\s，。！？、）)\]】"'<>]+/g, keep)
  const restore = (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => saved[Number(i)])
  let parts = masked.split(DEFENSIVE_SPLIT_RE).map((s) => s.trim()).filter((s) => s && !/^\/+$/.test(s))
  if (!parts.length) return []
  if (parts.length > maxBubbles) {
    parts = [...parts.slice(0, maxBubbles - 1), parts.slice(maxBubbles - 1).join('\n')]
  }
  return parts.map(restore)
}

/** Splits a long text at sentence ends so every piece fits the platform. */
export function splitText(text: string, max: number): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > max) {
    const win = rest.slice(0, max)
    let cut = Math.max(...['\n', '。', '！', '？', '. ', '! ', '? ', '；', '…'].map((p) => win.lastIndexOf(p))) // i18n-ok: sentence ends
    if (cut < max * 0.5) cut = win.lastIndexOf(' ')
    if (cut < max * 0.3) cut = max - 1
    out.push(rest.slice(0, cut + 1).trimEnd())
    rest = rest.slice(cut + 1).trimStart()
  }
  if (rest.trim()) out.push(rest)
  return out
}

/** o.defs: tests hand in their own adapters instead of the installed ones. */
export async function createChannels(hub: CoreHub, o: { now?: () => number; defs?: ChannelDefinition[] } = {}): Promise<ChannelsApi> {
  const now = o.now ?? Date.now
  const log = (msg: string, extra?: unknown) => hub.log('channels', msg, extra)
  const store: ChannelStore = openChannelStore(hub.home, log)
  const loaded = o.defs ? { defs: o.defs, broken: [] } : await loadDefinitions(log)
  const defs = new Map(loaded.defs.map((d) => [d.kind, d]))
  const accs = new Map<string, Acc>()
  const routes = new Map<string, { kind: ChannelKind; chatId: string }>() // pet -> where the user last wrote from (none = the app)
  const lastAppInput = new Map<string, number>()
  const forced = new Map<string, { kind: ChannelKind; until: number }>() // pet -> send her next proactive words only here (the hello after pairing)
  const sentIds = new Set<string>()
  const approvalMsgs = new Map<string, { acc: Acc; chatId: string; messageId: string; text: string }>()
  const strangers = new Map<string, number>()
  let strangerHour: number[] = []
  let closed = false

  const uiLang = (): Lang => getLang()
  const livePet = (id: string) => hub.pets.ids().includes(id)
  const petLang = (petId: string): Lang => {
    const app = hub.pets.awake(petId) ? hub.pets.get(petId) : null
    return app?.life.lang?.() ?? hub.pets.summary(petId)?.lang ?? 'zh-CN'
  }
  const petName = (petId: string, lang: Lang) => hub.pets.summary(petId)?.profile?.name ?? tFor(lang, '她')
  const key = (petId: string, kind: ChannelKind) => `${petId}:${kind}`
  const platformName = (kind: ChannelKind, lang: Lang) => defs.get(kind)?.describe(lang).title ?? kind

  function getDef(kind: ChannelKind): ChannelDefinition {
    const d = defs.get(kind)
    if (!d) throw new ChannelsError(404, tFor(uiLang(), '没有这个聊天软件'))
    return d
  }
  function acc(petId: string, kind: ChannelKind): Acc {
    const k = key(petId, kind)
    let a = accs.get(k)
    if (!a) {
      a = { petId, kind, def: getDef(kind), adapter: null, ctl: null, gen: 0, state: 'off', text: '', qr: null, pairing: null, chain: Promise.resolve(), out: Promise.resolve(), typing: null, lastLog: '', rev: Date.now() }
      accs.set(k, a)
    }
    return a
  }
  const rec = (a: Acc): AccountRec | null => store.get(a.petId, a.kind)
  const allowGroupsOf = (kind: ChannelKind, r: AccountRec | null): boolean => r?.allowGroups ?? (kind === 'qq')
  const fieldsOf = (def: ChannelDefinition) => def.describe('zh-CN').fields
  const configured = (def: ChannelDefinition, r: AccountRec | null) =>
    !!r && fieldsOf(def).every((f) => !f.required || (typeof r.config[f.key] === 'string' ? !!String(r.config[f.key]).trim() : r.config[f.key] !== undefined))

  // ---------- secrets ----------
  function secretsOf(a: Acc): string[] {
    const r = rec(a)
    if (!r) return []
    const out: string[] = []
    for (const f of fieldsOf(a.def)) if (f.kind === 'secret' && typeof r.config[f.key] === 'string' && (r.config[f.key] as string).length >= 4) out.push(r.config[f.key] as string)
    const walk = (v: unknown) => {
      if (typeof v === 'string' && v.length >= 16) out.push(v)
      else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x)
    }
    walk(r.state)
    return out
  }
  function maskText(a: Acc | null, s: string): string {
    let out = s
    for (const sec of a ? secretsOf(a) : []) out = out.split(sec).join('••••')
    for (const x of accs.values()) if (x !== a) for (const sec of secretsOf(x)) out = out.split(sec).join('••••')
    return out.replace(/bot\d{5,}:[A-Za-z0-9_-]{20,}/g, 'bot••••').replace(/\b\d{5,}:[A-Za-z0-9_-]{30,}\b/g, '••••')
  }
  const safeExtra = (a: Acc | null, extra: unknown) => {
    if (extra === undefined) return undefined
    const s = extra instanceof Error ? `${extra.name}: ${extra.message}` : typeof extra === 'string' ? extra : (() => { try { return JSON.stringify(extra) } catch { return String(extra) } })()
    return maskText(a, s).slice(0, 500)
  }
  const A = { log: (a: Acc, msg: string, extra?: unknown) => log(`${a.kind}/${a.petId} ${maskText(a, msg)}`, safeExtra(a, extra)) }

  // ---------- what the page sees ----------
  function info(petId: string, kind: ChannelKind, lang: Lang = uiLang()): ChannelInfo {
    const def = getDef(kind)
    const a = accs.get(key(petId, kind))
    const r = store.get(petId, kind)
    const setup = def.describe(lang)
    const config: Record<string, string | boolean> = {}
    for (const f of setup.fields) {
      const v = r?.config[f.key]
      if (v === undefined) continue
      config[f.key] = f.kind === 'secret' ? maskKey(String(v)) : v
    }
    const isConf = configured(def, r)
    let state: ChannelState = a?.state ?? 'off'
    let text = relang(a?.text ?? '', lang) // saved in the language of the moment it happened
    if (setup.unavailable) (state = 'unavailable'), (text = setup.unavailable)
    else if (!isConf) (state = 'off'), (text = tFor(lang, '还没设置'))
    else if (r && !r.enabled) (state = 'off'), (text = tFor(lang, '已关掉'))
    else if (!a?.adapter && state !== 'error') (state = 'off'), (text = text || tFor(lang, '没有连接'))
    const pairing = a?.pairing && a.pairing.expiresAt > now() ? a.pairing : null
    const link = pairing && a?.name ? def.pairLink?.(a.name, pairing.code) ?? undefined : undefined
    return {
      kind, setup, configured: isConf, enabled: r?.enabled ?? true, config, state, text,
      ...(a?.name ? { botName: a.name } : {}),
      qr: a?.qr ?? null,
      owner: r?.owner ? { id: r.owner.id, name: r.owner.name, since: r.owner.since } : null,
      pairing: pairing ? { code: pairing.code, expiresAt: pairing.expiresAt, ...(link ? { link } : {}) } : null,
      proactive: r?.proactive ?? true,
      allowGroups: allowGroupsOf(kind, r),
      groups: (r?.groups ?? []).map((g) => ({ ...g, enabled: g.enabled ?? true })),
      rev: a?.rev ?? Date.now(),
    }
  }
  function brokenInfo(kind: ChannelKind, why: string, lang: Lang): ChannelInfo {
    const setup: SetupForm = { title: kind === 'telegram' ? 'Telegram' : kind === 'qq' ? 'QQ' : tFor(lang, '微信'), intro: '', steps: [], fields: [], unavailable: tFor(lang, '这个功能没装好，暂时用不了。') }
    void why
    return { kind, setup, configured: false, enabled: false, config: {}, state: 'unavailable', text: setup.unavailable!, qr: null, owner: null, pairing: null, proactive: false, groups: [] }
  }
  const emitInfo = (a: Acc) => {
    if (closed) return
    a.rev = Math.max(a.rev + 1, Date.now()) // survives a restart of the program while a page stays open
    try {
      hub.emit({ type: 'channel', channel: info(a.petId, a.kind), petId: a.petId } as never)
    } catch (e) {
      log('发 channel 事件出错', safeExtra(a, e))
    }
  }

  // ---------- adapters ----------
  async function stopAcc(a: Acc) {
    a.gen++
    const ad = a.adapter
    a.adapter = null
    a.ctl?.abort()
    a.ctl = null
    stopTyping(a)
    if (ad) await Promise.race([ad.stop().catch((e) => A.log(a, '停止出错', e)), new Promise((r) => setTimeout(r, 3000).unref?.())])
  }
  async function startAcc(a: Acc) {
    await stopAcc(a)
    const r = rec(a)
    if (closed || !r || !r.enabled || !configured(a.def, r) || !livePet(a.petId) || a.def.describe('zh-CN').unavailable) {
      a.state = 'off'
      a.text = ''
      emitInfo(a)
      return
    }
    const gen = ++a.gen
    const ctl = new AbortController()
    a.ctl = ctl
    a.state = 'starting'
    a.text = tFor(uiLang(), '正在连接……')
    const mine = () => a.gen === gen && !closed
    const ctx: ChannelContext = {
      kind: a.kind,
      petId: a.petId,
      config: { ...r.config },
      state: {
        get: <T>(k: string) => (rec(a)?.state[k] as T | undefined),
        set: (k: string, v: unknown) => {
          const cur = rec(a)
          if (!cur || !mine()) return
          if (v === undefined) delete cur.state[k]
          else cur.state[k] = v
          store.touch()
        },
      },
      setStatus: (state, text, extra) => {
        if (!mine()) return
        const changed = a.state !== state || a.text !== (text ?? '') || (extra?.name && extra.name !== a.name)
        a.state = state
        a.text = maskText(a, text ?? '')
        if (extra?.name) a.name = extra.name
        if (state === 'ok') a.qr = null
        if (changed) {
          const line = `${state} ${a.text}`
          if (line !== a.lastLog) A.log(a, `状态：${line}`)
          a.lastLog = line
          emitInfo(a)
        }
      },
      setQr: (qr) => {
        if (!mine()) return
        a.qr = qr
        emitInfo(a)
      },
      emit: (e) => {
        if (!mine()) return
        a.chain = a.chain.then(() => inbound(a, e)).catch((err) => A.log(a, '处理收到的消息出错', err))
      },
      http: (url, opts) => channelHttp(url, { ...opts, signal: opts?.signal ? AbortSignal.any([opts.signal, ctl.signal]) : ctl.signal }, parseProxy(r.config.proxy)),
      proxy: () => parseProxy(r.config.proxy) ?? null,
      log: (msg, extra) => A.log(a, msg, extra),
      lang: uiLang,
      endpoint: process.env[`OPENFISH_${a.kind.toUpperCase()}_API`] || undefined,
      signal: ctl.signal,
      now,
    }
    try {
      a.adapter = a.def.create(ctx)
      await a.adapter.start()
    } catch (e) {
      if (!mine()) return
      a.adapter = null
      a.state = 'error'
      a.text = e instanceof ChannelError ? maskText(a, e.message) : tFor(uiLang(), '启动失败：{msg}', { msg: maskText(a, String((e as Error)?.message ?? e)).slice(0, 160) })
      A.log(a, '启动失败', e)
    }
    emitInfo(a)
  }

  // ---------- inbound ----------
  async function inbound(a: Acc, e: InboundEvent) {
    const r = rec(a)
    const ad = a.adapter
    if (!r || !ad || closed) return
    if (e.type === 'group_added') {
      if (!r.groups.some((g) => g.id === e.chat.id)) {
        r.groups.push({ id: e.chat.id, title: String(e.chat.title ?? '').slice(0, 80), at: now(), enabled: true })
        r.groups = r.groups.slice(-20)
        store.put(a.petId, a.kind, r)
        A.log(a, allowGroupsOf(a.kind, r) ? '被拉进了一个群' : '被拉进了一个群，不说话')
        emitInfo(a)
      }
      return
    }
    if (e.type === 'deleted') return // she already read it; nothing sensible to undo
    if (e.type === 'action') return onAction(a, r, e)
    if (e.type !== 'message') return
    const L = petLang(a.petId)
    const isGroup = e.chat.type === 'group'
    if (isGroup) {
      let grp = r.groups.find((g) => g.id === e.chat.id)
      if (!grp) {
        grp = { id: e.chat.id, title: String(e.chat.title ?? '').slice(0, 80), at: now(), enabled: true }
        r.groups.push(grp)
        r.groups = r.groups.slice(-20)
        store.put(a.petId, a.kind, r)
        A.log(a, allowGroupsOf(a.kind, r) ? '被拉进了一个群' : '被拉进了一个群，不说话')
        emitInfo(a)
      }
      if (!r.owner || !allowGroupsOf(a.kind, r) || grp.enabled === false) return
    } else {
      const isOwner = !!r.owner && r.owner.id === e.from.id
      if (!isOwner) {
        const code = e.text.trim().replace(/^\/start(@\S+)?\s*/i, '').replace(/\s+/g, '')
        const p = a.pairing
        if (p && p.expiresAt > now() && code === p.code) return paired(a, r, e)
        if (p && p.expiresAt > now() && /^\d{6}$/.test(code) && ++p.wrong >= WRONG_CODES) {
          a.pairing = null
          A.log(a, '配对码试错太多，作废了')
          emitInfo(a)
        }
        return stranger(a, e.chat.id, e.from.id, L)
      }
    }
    // the owner (or an allowed group @-message): same path as a message typed in the app
    let app: App
    try {
      app = hub.pet(a.petId)
    } catch {
      return
    }
    const images: string[] = []
    const notes: string[] = []
    const addImage = (img: { data: Buffer; mime: string }) => {
      try {
        const mime = sniffImage(img.data) ?? img.mime
        images.push(saveFile(app, img.data, mime).id)
        return true
      } catch {
        return false
      }
    }
    for (const img of e.images ?? []) if (!addImage(img)) notes.push(tFor(L, '（发来了{what}，这边看不了）', { what: tFor(L, '一张图片') }))
    let text = e.text ?? ''
    if (e.sticker) {
      const pic = e.sticker.image && addImage(e.sticker.image)
      const em = e.sticker.emoji ? ` ${e.sticker.emoji}` : ''
      text = [text, pic ? tFor(L, '（一个表情{emoji}）', { emoji: em }) : e.sticker.emoji || tFor(L, '（一个表情）')].filter(Boolean).join(' ')
    }
    if (e.unsupported) notes.push(tFor(L, '（发来了{what}，这边看不了）', { what: tFor(L, e.unsupported) }))
    const pre: string[] = []
    if (e.edited) pre.push(tFor(L, '（改了刚才那条）'))
    if (e.replyTo?.text) {
      const q = e.replyTo.text.replace(/\s+/g, ' ').trim()
      pre.push(tFor(L, '（回复「{q}」）', { q: q.length > 60 ? q.slice(0, 60) + '…' : q }))
    }
    const full = [pre.join(''), text, ...notes].filter((x) => x && x.trim()).join(pre.length && text ? '' : '\n').trim()
    if (!full && !images.length) return
    if (isGroup) {
      const isOwner = !!r.owner && r.owner.id === e.from.id
      const senderName = isOwner ? (r.owner!.name || e.from.name || tFor(L, '主人')) : (e.from.name || tFor(L, '群友'))
      const tag = tFor(L, '[{app}群消息 · {who}]', { app: platformName(a.kind, L), who: senderName })
      const groupText = full ? `${tag} ${full}` : tag
      routes.set(a.petId, { kind: a.kind, chatId: e.chat.id })
      app.agent.send({ text: groupText, images, via: { channel: a.kind, name: senderName } })
      return
    }
    if (r.owner && (r.owner.chatId !== e.chat.id || (e.from.name && r.owner.name !== e.from.name))) {
      r.owner.chatId = e.chat.id
      if (e.from.name) r.owner.name = e.from.name
      store.put(a.petId, a.kind, r)
    }
    routes.set(a.petId, { kind: a.kind, chatId: e.chat.id })
    app.agent.send({ text: full, images, via: { channel: a.kind, ...(e.from.name ? { name: e.from.name } : {}) } })
  }

  async function paired(a: Acc, r: AccountRec, e: Extract<InboundEvent, { type: 'message' }>) {
    const name = String(e.from.name || e.from.username || e.from.id).slice(0, 64)
    r.owner = { id: e.from.id, name, chatId: e.chat.id, since: now() }
    store.put(a.petId, a.kind, r)
    a.pairing = null
    A.log(a, '配对好了')
    emitInfo(a)
    const L = petLang(a.petId)
    let said = false
    try {
      const app = hub.pet(a.petId)
      routes.set(a.petId, { kind: a.kind, chatId: r.owner.chatId })
      forced.set(a.petId, { kind: a.kind, until: now() + 12 * 60_000 }) // she may first finish what she is saying (up to 10 min)
      const U = app.life.profile()?.userName || tFor(L, '主人')
      // i18n: an instruction for her, in her language
      // wait: right after what she is saying now, and not held back by the spacing of her own proactive messages
      const out = await app.agent.proactive(tFor(L, '{U}刚刚在{app}上加了你，以后在那边也能找你聊天了。用你自己的话跟{U}打个招呼，简短一点。', { U, app: platformName(a.kind, L) }), { wait: true })
      said = out.length > 0
    } catch (err) {
      A.log(a, '配对后打招呼出错', err)
    } finally {
      forced.delete(a.petId)
    }
    if (!said) await sendOut(a, r.owner.chatId, { text: tFor(L, '配对好了！以后在这里也能找我聊天～') })
  }

  function stranger(a: Acc, chatId: string, peer: string, L: Lang) {
    const t = now()
    const k = `${a.kind}:${a.petId}:${peer}`
    if ((strangers.get(k) ?? 0) > t - STRANGER_EVERY_MS) return
    strangerHour = strangerHour.filter((x) => x > t - 3600_000)
    if (strangerHour.length >= STRANGER_PER_HOUR) return
    strangers.set(k, t)
    strangerHour.push(t)
    if (strangers.size > 5000) strangers.clear()
    void sendOut(a, chatId, { text: tFor(L, '这是私人账号，不认识你哦。') })
  }

  async function onAction(a: Acc, r: AccountRec, e: Extract<InboundEvent, { type: 'action' }>) {
    const L = petLang(a.petId)
    const ad = a.adapter!
    const ack = (text?: string) => ad.answerAction?.(e.actionId, text).catch((err) => A.log(a, '回按钮出错', err))
    if (!r.owner || r.owner.id !== e.from.id) return void (await ack(tFor(L, '只有主人能点')))
    const m = /^ap:([0-9a-f-]{8,40}):([yn])$/.exec(e.data)
    if (!m) return void (await ack())
    const app = hub.pets.awake(a.petId) ? hub.pets.get(a.petId) : null
    const pending = app?.agent.pendingApprovals().some((x) => x.id === m[1])
    if (!app || !pending) {
      await ack(tFor(L, '这件事已经过去了'))
      const sent = approvalMsgs.get(m[1])
      if (sent && ad.edit) await ad.edit(sent.chatId, sent.messageId, sent.text, null).catch(() => {})
      return
    }
    app.agent.decide(m[1], m[2] === 'y' ? 'allow' : 'deny')
    await ack(m[2] === 'y' ? tFor(L, '同意了') : tFor(L, '没同意'))
  }

  // ---------- outbound ----------
  type Out = { text?: string; image?: { data: Buffer; mime: string; name: string; sticker?: boolean }; buttons?: ChannelButton[][] }
  function sendOut(a: Acc, chatId: string, m: Out): Promise<string | null> {
    const p = a.out.then(async () => {
      const ad = a.adapter
      if (!ad || closed) return null
      try {
        let last: string | null = null
        if (m.image) {
          if (ad.caps.images) last = (await ad.sendImage(chatId, m.image, m.buttons && !m.text ? { buttons: m.buttons } : undefined)).messageId
        }
        if (m.text) {
          const bubbles = splitBubbles(m.text, 4)
          for (let bi = 0; bi < bubbles.length; bi++) {
            if (bi > 0) await new Promise((r) => setTimeout(r, 250))
            if (closed || !a.adapter) break
            const parts = splitText(bubbles[bi], Math.max(20, ad.caps.maxText))
            for (let i = 0; i < parts.length; i++) {
              const last2 = bi === bubbles.length - 1 && i === parts.length - 1
              last = (await ad.sendText(chatId, parts[i], last2 && m.buttons && ad.caps.buttons ? { buttons: m.buttons } : undefined)).messageId
            }
          }
        }
        return last
      } catch (e) {
        A.log(a, '发送失败', e)
        return null
      }
    })
    a.out = p.catch(() => {})
    return p
  }

  function stickerOut(app: App, id: string, L: Lang): Out {
    if (id.startsWith('cs_')) {
      const cs = loadCustomStickers(app.hub?.home ?? app.home).find((x) => x.id === id)
      if (!cs) return { text: '' }
      let f = readFileRef(app, cs.fileId)
      if (!f) {
        const defId = hub.defaultPet()
        const main = defId ? hub.pets.get(defId) : null
        if (main && main !== app) f = readFileRef(main, cs.fileId)
      }
      if (!f) {
        for (const p of hub.pets.loaded()) {
          if (p === app) continue
          if ((f = readFileRef(p, cs.fileId))) break
        }
      }
      if (f) {
        const ext = f.mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'
        return { image: { data: Buffer.from(f.bytes), mime: f.mime, name: `${cs.id}.${ext}`, sticker: true } }
      }
      return { text: `[${cs.label}]` }
    }
    const label = STICKERS[id]
    const profile = app.life.profile()
    const avatar = profile?.avatar ?? ''
    if (label && /^(\/|https?:)/.test(avatar)) {
      const isHakimiPet = resolveRoomStyle(profile) === 'hakimi'
      const dirs = isHakimiPet ? [HAKIMI_STICKER_DIR, STICKER_DIR] : [STICKER_DIR]
      for (const dir of dirs) {
        const file = resolve(dir, `${id}.webp`)
        if (file.startsWith(dir) && existsSync(file)) {
          try {
            return { image: { data: readFileSync(file), mime: 'image/webp', name: `${id}.webp`, sticker: true } }
          } catch {}
        }
      }
    }
    return { text: label ? `[${tFor(L, label)}]` : '' }
  }

  function targetsFor(petId: string, m: ChatMessage): { acc: Acc; chatId: string }[] {
    if (m.activityId) return []
    const live = [...accs.values()].filter((a) => a.petId === petId && a.adapter && rec(a)?.owner)
    if (!m.proactive) {
      const rt = routes.get(petId)
      if (!rt) return []
      return live.filter((a) => a.kind === rt.kind).map((a) => ({ acc: a, chatId: rt.chatId || rec(a)!.owner!.chatId }))
    }
    const f = forced.get(petId)
    if (f && f.until > now()) return live.filter((a) => a.kind === f.kind).map((a) => ({ acc: a, chatId: rec(a)!.owner!.chatId }))
    if (now() - (lastAppInput.get(petId) ?? 0) < APP_ACTIVE_MS) return []
    return live.filter((a) => {
      const r = rec(a)!
      return r.proactive && a.adapter!.caps.proactive && (a.adapter!.canSendNow?.(r.owner!.chatId) ?? true)
    }).map((a) => ({ acc: a, chatId: rec(a)!.owner!.chatId }))
  }

  async function petMessage(petId: string, m: ChatMessage) {
    if (m.role !== 'pet' || sentIds.has(m.id)) return
    const targets = targetsFor(petId, m)
    if (!targets.length) return
    sentIds.add(m.id)
    if (sentIds.size > 2000) for (const id of [...sentIds].slice(0, 1000)) sentIds.delete(id)
    const app = hub.pets.get(petId)
    if (!app) return
    const L = petLang(petId)
    for (const { acc: a, chatId } of targets) {
      stopTyping(a)
      const pics = a.adapter?.caps.images ?? false // a platform without pictures gets words instead
      if (m.text?.trim()) await sendOut(a, chatId, { text: m.text })
      for (const img of m.images ?? []) {
        const f = pics ? readFileRef(app, img.id) : null
        if (f) await sendOut(a, chatId, { image: { data: Buffer.from(f.bytes), mime: f.mime, name: `${img.id}.${f.mime.split('/')[1] ?? 'png'}` } })
        else await sendOut(a, chatId, { text: tFor(L, '[图片]') })
      }
      if (m.sticker) {
        const st = stickerOut(app, m.sticker, L)
        if (st.image && !pics) {
          let fallback = STICKERS[m.sticker] ? `[${tFor(L, STICKERS[m.sticker])}]` : ''
          if (!fallback && m.sticker.startsWith('cs_')) {
            const cs = loadCustomStickers(app.hub?.home ?? app.home).find((x) => x.id === m.sticker)
            if (cs) fallback = `[${cs.label}]`
          }
          await sendOut(a, chatId, { text: fallback })
        } else {
          await sendOut(a, chatId, st)
        }
      }
    }
  }

  function stopTyping(a: Acc) {
    if (a.typing) clearInterval(a.typing.timer)
    a.typing = null
  }
  function typing(petId: string, active: boolean) {
    const rt = routes.get(petId)
    for (const a of accs.values()) {
      if (a.petId !== petId) continue
      if (!active || !rt || a.kind !== rt.kind || !a.adapter?.sendTyping || !a.adapter.caps.typing) {
        stopTyping(a)
        continue
      }
      const chatId = rt.chatId || rec(a)?.owner?.chatId
      if (!chatId || a.typing) continue
      const tick = () => {
        if (!a.typing || now() > a.typing.until || !a.adapter?.sendTyping) return stopTyping(a)
        a.adapter.sendTyping(chatId).catch(() => {})
      }
      a.typing = { timer: setInterval(tick, TYPING_EVERY_MS), until: now() + TYPING_MAX_MS }
      a.typing.timer.unref?.()
      tick()
    }
  }

  async function approval(petId: string, ap: Approval) {
    const rt = routes.get(petId)
    const a = rt ? accs.get(key(petId, rt.kind)) : undefined
    const chatId = a && rec(a)?.owner?.chatId
    if (!a || !a.adapter || !chatId) return
    const L = petLang(petId)
    const head = `${petName(petId, L)}${ap.title}`
    const detail = ap.detail.length > 600 ? ap.detail.slice(0, 600) + '…' : ap.detail
    if (a.adapter.caps.buttons) {
      const text = `${head}\n${detail}`
      const id = await sendOut(a, chatId, { text, buttons: [[{ text: tFor(L, '同意'), data: `ap:${ap.id}:y` }, { text: tFor(L, '不行'), data: `ap:${ap.id}:n` }]] })
      if (id) approvalMsgs.set(ap.id, { acc: a, chatId, messageId: id, text })
    } else {
      await sendOut(a, chatId, { text: `${head}\n${tFor(L, '这件事要你在 OpenFish 里点一下同意。')}` })
    }
  }
  async function approvalDone(petId: string, id: string, decision: 'allow' | 'deny') {
    const s = approvalMsgs.get(id)
    if (!s) return
    approvalMsgs.delete(id)
    const L = petLang(petId)
    if (s.acc.adapter?.edit && s.acc.adapter.caps.edit) {
      await s.acc.adapter.edit(s.chatId, s.messageId, `${s.text}\n— ${decision === 'allow' ? tFor(L, '已同意') : tFor(L, '没同意')}`, null).catch((e) => A.log(s.acc, '改按钮消息出错', e))
    }
  }

  // ---------- events of all pets ----------
  let knownPets = new Set(hub.pets.ids())
  const off = hub.on((e: WireEvent) => {
    if (closed) return
    if (e.type === 'pets') {
      const ids = new Set(hub.pets.ids())
      for (const a of accs.values()) {
        if (!ids.has(a.petId) && a.adapter) void stopAcc(a).then(() => emitInfo(a))
        else if (ids.has(a.petId) && !knownPets.has(a.petId) && !a.adapter) void startAcc(a)
      }
      knownPets = ids
      return
    }
    const petId = (e as { petId?: string }).petId
    if (!petId) return
    if (e.type === 'message') {
      const m = e.message
      if (m.role === 'user') {
        if (m.via) {
          const cur = routes.get(petId)
          if (!cur || cur.kind !== m.via.channel) {
            const a = accs.get(key(petId, m.via.channel))
            const fallback = a && rec(a)?.owner?.chatId
            if (fallback) routes.set(petId, { kind: m.via.channel, chatId: fallback })
          }
        } else {
          routes.delete(petId)
          lastAppInput.set(petId, now())
        }
        return
      }
      void petMessage(petId, m).catch((err) => log('转发她的话出错', safeExtra(null, err)))
    } else if (e.type === 'typing') typing(petId, e.active)
    else if (e.type === 'approval') void approval(petId, e.approval).catch((err) => log('发同意卡片出错', safeExtra(null, err)))
    else if (e.type === 'approval_done') void approvalDone(petId, e.id, e.decision)
  })

  // ---------- start what was set up ----------
  for (const { petId, kind } of store.all()) if (defs.has(kind) && livePet(petId)) void startAcc(acc(petId, kind))

  const checkKind = (kind: string): ChannelKind => {
    if (!defs.has(kind as ChannelKind)) throw new ChannelsError(404, tFor(uiLang(), '没有这个聊天软件'))
    return kind as ChannelKind
  }
  const checkPet = (petId: string) => {
    if (!livePet(petId)) throw new ChannelsError(404, tFor(uiLang(), '没有这条鱼'))
  }

  const api: ChannelsApi = {
    kinds: () => [...defs.keys()],
    list(petId, lang = uiLang()) {
      checkPet(petId)
      const out = [...defs.keys()].map((k) => info(petId, k, lang))
      for (const b of loaded.broken) out.push(brokenInfo(b.kind, b.why, lang))
      return out
    },
    info: (petId, kind, lang) => (checkPet(petId), info(petId, checkKind(kind), lang)),
    async patch(petId, kind, p, lang = uiLang()) {
      checkPet(petId)
      checkKind(kind)
      const a = acc(petId, kind)
      const setup = a.def.describe(lang)
      if (setup.unavailable) throw new ChannelsError(400, setup.unavailable)
      const old = rec(a)
      const r: AccountRec = old ? { ...old, config: { ...old.config } } : newRec()
      let restart = !old
      let secretChanged = false
      if (p.config && typeof p.config === 'object') {
        for (const f of setup.fields) {
          if (!(f.key in p.config)) continue
          const v = p.config[f.key]
          if (f.kind === 'toggle') {
            if (r.config[f.key] !== !!v) (r.config[f.key] = !!v), (restart = true)
            continue
          }
          const s = typeof v === 'string' ? v.trim().slice(0, 2000) : ''
          if (f.kind === 'secret' && (!s || isMasked(s))) continue
          if (r.config[f.key] !== s) {
            r.config[f.key] = s
            restart = true
            if (f.kind === 'secret') secretChanged = true
          }
        }
      }
      if (typeof p.enabled === 'boolean' && p.enabled !== r.enabled) (r.enabled = p.enabled), (restart = true)
      if (typeof p.proactive === 'boolean') r.proactive = p.proactive
      if (typeof p.allowGroups === 'boolean') r.allowGroups = p.allowGroups
      if (p.groupToggle && typeof p.groupToggle.id === 'string' && typeof p.groupToggle.enabled === 'boolean') {
        r.groups = r.groups.map((g) => (g.id === p.groupToggle!.id ? { ...g, enabled: p.groupToggle!.enabled } : g))
      }
      const bad = a.def.validate?.(r.config, lang)
      if (bad) throw new ChannelsError(400, bad)
      const ak = a.def.accountKey?.(r.config)
      if (ak) {
        for (const x of store.all()) {
          if (x.kind !== kind || x.petId === petId || !livePet(x.petId)) continue
          if (a.def.accountKey?.(x.rec.config) === ak)
            throw new ChannelsError(409, tFor(lang, '这个机器人已经给{name}用了，一条鱼要用自己的机器人。', { name: petName(x.petId, lang) }))
        }
      }
      if (secretChanged) r.state = {}
      store.put(petId, kind, r)
      if (restart) await startAcc(a)
      else emitInfo(a)
      return info(petId, kind, lang)
    },
    async remove(petId, kind) {
      checkPet(petId)
      checkKind(kind)
      const a = acc(petId, kind)
      try {
        await a.adapter?.logout?.()
      } catch (e) {
        A.log(a, '退出登录出错', e)
      }
      await stopAcc(a)
      a.pairing = null
      a.qr = null
      a.name = undefined
      a.state = 'off'
      a.text = ''
      store.put(petId, kind, null)
      if (routes.get(petId)?.kind === kind) routes.delete(petId)
      emitInfo(a)
      return info(petId, kind)
    },
    pair(petId, kind, lang = uiLang()) {
      checkPet(petId)
      checkKind(kind)
      const a = acc(petId, kind)
      if (!configured(a.def, rec(a))) throw new ChannelsError(400, tFor(lang, '先把上面的设置填好、连上，再配对。'))
      let code = ''
      do code = String(randomInt(0, 1_000_000)).padStart(6, '0')
      while ([...accs.values()].some((x) => x.pairing?.code === code))
      a.pairing = { code, expiresAt: now() + PAIR_MS, wrong: 0 }
      emitInfo(a)
      return info(petId, kind, lang)
    },
    cancelPair(petId, kind) {
      checkPet(petId)
      const a = acc(petId, checkKind(kind))
      a.pairing = null
      emitInfo(a)
      return info(petId, kind)
    },
    unpair(petId, kind) {
      checkPet(petId)
      const a = acc(petId, checkKind(kind))
      const r = rec(a)
      if (r?.owner) {
        r.owner = null
        store.put(petId, kind, r)
        A.log(a, '解除配对')
      }
      if (routes.get(petId)?.kind === kind) routes.delete(petId)
      emitInfo(a)
      return info(petId, kind)
    },
    async login(petId, kind, code) {
      checkPet(petId)
      const a = acc(petId, checkKind(kind))
      if (code !== undefined) {
        if (!a.adapter?.submitLoginCode) throw new ChannelsError(400, tFor(uiLang(), '现在不用输数字'))
        await a.adapter.submitLoginCode(String(code).replace(/\s+/g, '').slice(0, 12))
        return info(petId, kind)
      }
      // a platform logged in by scanning may have nothing to fill in: the first 扫码登录 creates its record
      if (!rec(a) && a.def.describe('zh-CN').login === 'qr') store.put(petId, kind, newRec())
      if (!a.adapter) await startAcc(a)
      if (!a.adapter?.startLogin) throw new ChannelsError(400, tFor(uiLang(), '这个聊天软件不用扫码'))
      try {
        await a.adapter.startLogin()
      } catch (e) {
        throw new ChannelsError(502, e instanceof ChannelError ? maskText(a, e.message) : tFor(uiLang(), '拿不到二维码，等一下再试'))
      }
      return info(petId, kind)
    },
    async logout(petId, kind) {
      checkPet(petId)
      const a = acc(petId, checkKind(kind))
      try {
        await a.adapter?.logout?.()
      } catch (e) {
        A.log(a, '退出登录出错', e)
      }
      a.qr = null
      emitInfo(a)
      return info(petId, kind)
    },
    async shutdown() {
      if (closed) return
      off()
      await Promise.all([...accs.values()].map((a) => stopAcc(a)))
      closed = true
      store.flush()
    },
  }
  registry.set(hub, api)
  return api
}
