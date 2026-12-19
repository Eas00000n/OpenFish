// WeChat "ClawBot" bot interface (Tencent iLink): the HTTP/JSON protocol Tencent documents for its own OpenClaw plugin and
// for "a compatible host". Written from the public description only, no code copied:
//   https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md  (MIT, © Tencent)
// Everything here is wire format and crypto; the login state machine, polling and reply windows live in adapter.ts.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto'
import type { ChannelContext, ChannelHttpResp } from '../types.ts'

export const API_BASE = 'https://ilinkai.weixin.qq.com'
export const CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c'
/** The protocol generation we implement (the plugin's npm `latest` when this was written). Tencent asks other hosts to put that
 *  version first and their own after a slash ("3.0.1/hermes-1.2.0"), so the server knows which protocol it is talking to. */
export const PROTOCOL_VERSION = '2.4.8'
export const CHANNEL_VERSION = `${PROTOCOL_VERSION}/openfish`
export const BOT_AGENT = 'OpenFish'
const CLIENT_VERSION = String(PROTOCOL_VERSION.split('.').reduce((n, x) => (n << 8) | (Number(x) & 0xff), 0)) // 0x00MMNNPP as decimal

/** Thrown for a non-zero business code (`ret` / `errcode`). */
export class IlinkError extends Error {
  code: number
  constructor(code: number, msg?: string) {
    super(`ilink ret=${code}${msg ? ' ' + msg.slice(0, 80) : ''}`)
    this.code = code
  }
}
/** The bot token is no longer valid (ret/errcode -14 or HTTP 401): a new QR scan is needed. */
export const STALE = -14
/** Refused: the context token is used up (about 10 replies per user message), too old (24 h) or the text too long. */
export const REFUSED = -2

// ---------- wire types (the subset we use; field names as in protocol.md) ----------
export interface CdnMedia { encrypt_query_param?: string; aes_key?: string; encrypt_type?: number; full_url?: string }
export interface MessageItem {
  type?: number // 1 text, 2 image, 3 voice, 4 file, 5 video
  msg_id?: string
  text_item?: { text?: string }
  image_item?: { media?: CdnMedia; aeskey?: string; url?: string; mid_size?: number }
  voice_item?: { media?: CdnMedia; text?: string; playtime?: number }
  file_item?: { media?: CdnMedia; file_name?: string; len?: string }
  video_item?: { media?: CdnMedia; video_size?: number }
  ref_msg?: { message_item?: MessageItem; title?: string; svr_id?: string }
}
export interface WeixinMessage {
  seq?: number; message_id?: string | number; from_user_id?: string; to_user_id?: string; client_id?: string
  create_time_ms?: number; session_id?: string; group_id?: string
  message_type?: number // 1 user, 2 bot
  message_state?: number
  item_list?: MessageItem[]
  context_token?: string
}
export interface QrStatus {
  status?: string // wait | scaned | confirmed | expired | scaned_but_redirect | binded_redirect | *need_verifycode* | verify_code_blocked
  bot_token?: string; ilink_bot_id?: string; baseurl?: string; ilink_user_id?: string; redirect_host?: string
}

/** uint64 ids (message_id, svr_id…) do not fit a JS number: read every integer of 16+ digits as a string. */
export function parseJson<T = any>(text: string): T {
  return JSON.parse(text.replace(/([:\[,]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"'))
}

export const newUin = () => Buffer.from(String(randomInt(0, 2 ** 32))).toString('base64')
/** Stable per-session X-WECHAT-UIN derived from the bot token (uint32 decimal, base64-encoded). */
export function uinForToken(token: string): string {
  const n = createHash('sha256').update(token).digest().readUInt32BE(0)
  return Buffer.from(String(n)).toString('base64')
}

export interface Session { base: string; token: string; uin?: string }

export function headers(token?: string, uin?: string): Record<string, string> {
  const h: Record<string, string> = {
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': uin ?? (token ? uinForToken(token) : newUin()),
    'iLink-App-Id': 'bot',
    'iLink-App-ClientVersion': CLIENT_VERSION,
  }
  if (token) h.Authorization = `Bearer ${token}`
  return h
}
export const baseInfo = () => ({ channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT })

/** Hosts the server may send us to (login redirect, per-account API host). Our bearer token must never leave Tencent. */
export function trustedHost(url: string, testBase?: string): boolean {
  try {
    const u = new URL(url)
    if (testBase && u.origin === new URL(testBase).origin) return true
    return u.protocol === 'https:' && (u.hostname === 'weixin.qq.com' || u.hostname.endsWith('.weixin.qq.com') || u.hostname.endsWith('.qq.com'))
  } catch {
    return false
  }
}

/** POST a bot API call; throws IlinkError on a business error, HttpFailure on network trouble, IlinkError(STALE) on 401. */
export async function call<T = any>(ctx: ChannelContext, s: Session, path: string, body: Record<string, unknown>, timeoutMs = 15_000, check = true): Promise<T> {
  const r = await ctx.http(s.base.replace(/\/$/, '') + path, { method: 'POST', headers: headers(s.token, s.uin), json: { ...body, base_info: baseInfo() }, timeoutMs, signal: ctx.signal })
  return answer<T>(r, check)
}
export function answer<T>(r: ChannelHttpResp, check = true): T {
  if (r.status === 401 || r.status === 403) throw new IlinkError(STALE, 'http ' + r.status)
  if (r.status < 200 || r.status >= 300) throw new IlinkError(-1000 - r.status, 'http ' + r.status)
  let j: any
  try {
    j = r.body.length ? parseJson(r.text()) : {}
  } catch {
    throw new IlinkError(-999, 'not json')
  }
  if (check) {
    const code = Number(j?.ret || 0) || Number(j?.errcode || 0)
    if (code) throw new IlinkError(code, typeof j?.errmsg === 'string' ? j.errmsg : '')
  }
  return j as T
}

// ---------- CDN media: AES-128-ECB with PKCS#7 padding ----------
export function encrypt(plain: Buffer, key: Buffer): Buffer {
  const c = createCipheriv('aes-128-ecb', key, null)
  return Buffer.concat([c.update(plain), c.final()])
}
export function decrypt(data: Buffer, key: Buffer): Buffer {
  const d = createDecipheriv('aes-128-ecb', key, null)
  return Buffer.concat([d.update(data), d.final()])
}
export const paddedSize = (n: number) => (Math.floor(n / 16) + 1) * 16
/** An inbound key is hex (image_item.aeskey) or base64 of either 16 raw bytes or of the 32-char hex string. */
export function readKey(hex?: string, b64?: string): Buffer | null {
  if (hex && /^[0-9a-f]{32}$/i.test(hex)) return Buffer.from(hex, 'hex')
  if (!b64) return null
  const raw = Buffer.from(b64, 'base64')
  if (raw.length === 16) return raw
  const s = raw.toString('latin1')
  return /^[0-9a-f]{32}$/i.test(s) ? Buffer.from(s, 'hex') : null
}
export const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex')
export const newKey = () => randomBytes(16)
export const newFileKey = () => randomBytes(16).toString('hex')
export const newClientId = () => 'openfish-' + randomBytes(8).toString('hex')

export function downloadUrl(m: CdnMedia, cdnBase: string): string | null {
  if (m.full_url && /^https?:\/\//.test(m.full_url)) return m.full_url
  if (m.encrypt_query_param) return `${cdnBase}/download?encrypted_query_param=${encodeURIComponent(m.encrypt_query_param)}`
  return null
}
export const uploadUrl = (cdnBase: string, uploadParam: string, filekey: string) =>
  `${cdnBase}/upload?encrypted_query_param=${encodeURIComponent(uploadParam)}&filekey=${encodeURIComponent(filekey)}`

export function sniffImage(b: Buffer): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'image/png'
  if (b.length > 6 && b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif'
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}
