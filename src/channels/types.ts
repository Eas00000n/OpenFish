// Contract of the chat-app channels (Telegram, QQ, WeChat). Package I owns the core (manager, storage, routes, page);
// each platform is one folder src/channels/<kind>/ whose index.ts default-exports a ChannelDefinition.
// The manager finds the folders by itself (a missing one is skipped), so an adapter never edits core files.
//
// Rules every adapter keeps (SPEC4 §10):
// - Only official or openly documented bot interfaces. The user types tokens / scans QR codes himself.
// - Secrets (fields of kind 'secret' and anything in ctx.state marked secret) never go to logs, errors, events or the page.
//   Use ctx.log (it masks every known secret) and throw ChannelError with plain words for the page.
// - All network goes through ctx.http (system proxy + the user's proxy field) or, for sockets, ctx.proxy().
// - The adapter knows nothing about pets, pairing, the model or approvals: it turns platform messages into
//   InboundEvent and sends what the manager asks for. Strangers, groups, pairing codes: all manager business.
import type { Lang } from '../types.ts'
import type { ChannelKind, ChannelQr, ChannelState } from '../types.ts'
export type { ChannelKind, ChannelQr, ChannelState }

// ---------- setup form (data; the settings page renders any adapter from it) ----------
/** Texts are zh-CN source strings: write them with tFor(lang, '…') inside describe(lang) and give en/zh-TW in your area file. */
export interface SetupField {
  key: string // stored under this key in the channel's config
  label: string
  kind: 'text' | 'secret' | 'toggle' | 'select'
  placeholder?: string
  help?: string // one plain line under the field
  required?: boolean
  options?: { value: string; label: string }[] // kind 'select'
  default?: string | boolean
  advanced?: boolean // folded under 「高级」 (e.g. the proxy field)
}
export interface SetupStep { text: string; link?: { url: string; label: string } } // numbered steps a non-programmer can follow
export interface SetupForm {
  title: string // 「Telegram」 「QQ」 「微信」
  intro: string // one or two plain lines: what this gives you
  steps: SetupStep[]
  fields: SetupField[] // the manager adds nothing here; the proxy field is the adapter's own (key 'proxy', advanced)
  login?: 'qr' // the adapter has a QR login step (startLogin); the page shows a 「扫码登录」 button and ctx.setQr pictures
  unavailable?: string // set when this platform cannot be offered (only forbidden routes exist): the page shows only this, plain words why
  pairHint?: string // how the user sends the pairing code on this platform, e.g. 「在 Telegram 里打开你的机器人，把这串数字发给它」
}

// ---------- what an adapter receives from the platform ----------
export interface ChannelPeer { id: string; name?: string; username?: string } // the platform user (stable id on that platform)
export interface ChannelChat { id: string; type: 'direct' | 'group'; title?: string } // id: where to send replies
export interface InboundImage { data: Buffer; mime: string } // downloaded by the adapter, ≤ 10 MB each (larger: skip and say so in `unsupported`)
export type InboundEvent =
  | {
      type: 'message'
      chat: ChannelChat; from: ChannelPeer; messageId: string; ts: number
      text: string // '' when there is only a picture
      images?: InboundImage[]
      sticker?: { emoji?: string; image?: InboundImage } // a platform sticker: emoji and/or a still picture of it
      replyTo?: { messageId: string; text?: string; fromBot?: boolean } // the user replied to (quoted) a message
      edited?: boolean // the user edited an earlier message; text is the new version
      unsupported?: string // what could not be passed on, plain zh-CN words for her, e.g. 「一段语音」「一个文件」
    }
  | { type: 'action'; chat: ChannelChat; from: ChannelPeer; actionId: string; data: string; messageId?: string } // a button press (data = ChannelButton.data)
  | { type: 'group_added'; chat: ChannelChat; by?: ChannelPeer } // the bot was put into a group chat
  | { type: 'deleted'; chat: ChannelChat; messageIds: string[] } // only if the platform reports it

// ---------- what the manager asks an adapter to send ----------
export interface ChannelButton { text: string; data: string } // data ≤ 60 ASCII chars, comes back in an 'action' event
export interface OutImage { data: Buffer; mime: string; name: string; sticker?: boolean } // sticker: one of her stickers (webp); platforms with stickers may send it as one
export interface SendOpts { replyTo?: string; buttons?: ChannelButton[][] }
export interface Sent { messageId: string }

export interface ChannelCaps {
  buttons: boolean // inline buttons under a message (Telegram yes); without them approvals are done in the app
  typing: boolean // a "typing…" indicator exists
  images: boolean // can send pictures
  edit: boolean // can edit a sent message (used to mark an approval as done)
  maxText: number // longest text in one message; the manager splits longer ones at sentence ends
  proactive: boolean // may the bot write first (some platforms only allow replies within a time window: then false or see canSendNow)
}

export interface ChannelAdapter {
  readonly caps: ChannelCaps
  /** Connect and keep the connection (long polling, websocket…) with back-off retries. Resolves once started, not once connected. */
  start(): Promise<void>
  /** Disconnect and stop every timer; must resolve within 3 s. */
  stop(): Promise<void>
  sendText(chatId: string, text: string, o?: SendOpts): Promise<Sent>
  sendImage(chatId: string, img: OutImage, o?: SendOpts & { caption?: string }): Promise<Sent>
  /** Show "typing…" once; the manager calls it again every 4 s while she types. */
  sendTyping?(chatId: string): Promise<void>
  /** Replace text and buttons of a sent message (buttons null = remove them). */
  edit?(chatId: string, messageId: string, text: string, buttons?: ChannelButton[][] | null): Promise<void>
  /** Acknowledge a button press (Telegram shows a small toast). */
  answerAction?(actionId: string, text?: string): Promise<void>
  /** QR login (SetupForm.login 'qr'): get a fresh code and report it through ctx.setQr until done or expired. */
  startLogin?(): Promise<void>
  /** The digits the phone showed during a QR login (the page shows a box while ChannelQr.askCode is true). */
  submitLoginCode?(code: string): void | Promise<void>
  /** Forget the login (QR platforms): the next start needs a new scan. */
  logout?(): Promise<void>
  /** Platforms that may only answer within a window after the user's last message (proactive messages): false = don't try now. */
  canSendNow?(chatId: string): boolean
}

/** Everything an adapter gets from the manager. One adapter instance = one pet's account on one platform. */
export interface ChannelContext {
  kind: ChannelKind
  petId: string
  /** The values the user typed (secrets in clear text, only here). Changing them restarts the adapter. */
  config: Record<string, string | boolean>
  /** Small persistent state of this account (update offset, login session, per-peer tokens). Stored with the secrets, never shown. */
  state: { get<T = unknown>(key: string): T | undefined; set(key: string, value: unknown): void }
  /** Report connection state in plain words, e.g. setStatus('error', tFor(lang,'连不上 Telegram，可能需要代理')). `name` = the bot's own name/handle once known. */
  setStatus(state: ChannelState, text?: string, extra?: { name?: string }): void
  setQr(qr: ChannelQr | null): void
  /** Deliver an event to the manager (never throws). */
  emit(e: InboundEvent): void
  /** HTTP through the user's proxy field or the system proxy. Allows any host (bot APIs only). Never logs the URL (tokens live in URLs). */
  http(url: string, o?: ChannelHttpOpts): Promise<ChannelHttpResp>
  /** The proxy to use for raw sockets (websockets), or null. */
  proxy(): URL | null
  /** Logging with every secret of this account masked. */
  log(msg: string, extra?: unknown): void
  /** The UI language for status texts (tFor(lang, …)). */
  lang(): Lang
  /** Test hook: base URL replacing the platform's official one (env OPENFISH_<KIND>_API, e.g. OPENFISH_TELEGRAM_API). Undefined in real use. */
  endpoint?: string
  /** Abort signal that fires on stop(). */
  signal: AbortSignal
  now(): number
}
export interface ChannelHttpOpts {
  method?: string; headers?: Record<string, string>
  body?: string | Buffer
  json?: unknown // sets body + content-type
  form?: Record<string, string | { data: Buffer; mime: string; name: string }> // multipart/form-data
  timeoutMs?: number // default 15 s (long polling: set it above the poll timeout)
  maxBytes?: number // default 20 MB
  signal?: AbortSignal
}
export interface ChannelHttpResp { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; json<T = any>(): T; text(): string }

/** default export of src/channels/<kind>/index.ts */
export interface ChannelDefinition {
  kind: ChannelKind
  order: number // position in the settings list (telegram 1, qq 2, wechat 3)
  describe(lang: Lang): SetupForm
  /** Check the typed config before saving; return a plain-words error (UI language) or null. Secrets may be '' = keep the stored one. */
  validate?(config: Record<string, string | boolean>, lang: Lang): string | null
  /** Short fingerprint of the account (e.g. bot id from the token) so the manager can refuse the same bot on two pets. */
  accountKey?(config: Record<string, string | boolean>): string | null
  /** A link that sends the pairing code by itself (Telegram: https://t.me/<bot>?start=<code>); botName as given to ctx.setStatus. */
  pairLink?(botName: string, code: string): string | null
  create(ctx: ChannelContext): ChannelAdapter
}

/** Thrown by adapters for things the user can fix; message in plain words (UI language), no secrets. */
export class ChannelError extends Error {
  code?: 'auth' | 'network' | 'rate' | 'blocked' | 'too_big' | 'other'
  retryAfterMs?: number
  constructor(message: string, code?: ChannelError['code'], retryAfterMs?: number) {
    super(message)
    this.code = code
    this.retryAfterMs = retryAfterMs
  }
}
