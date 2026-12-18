// The QQ bot open platform's HTTP API (official, documented at https://bot.q.qq.com/wiki/develop/api-v2/).
// - Access token: POST https://api.bot.qq.com/app/getAppAccessToken {appId, clientSecret} → {access_token, expires_in}
//   (expires_in may be a string; errors come as HTTP 200 with {code, message}). A token lives 7200 s; in its last 60 s
//   the same call returns a new one while the old still works. Source: dev-prepare/access-token.html
// - Every other call: https://api.bot.qq.com + path, header `Authorization: QQBot <token>`; errors as {err_code|code, message, trace_id}.
//   Source: dev-prepare/api-call-guide.html (all API hosts were unified to api.bot.qq.com on 2026-08-10, changelog.html)
// Nothing here logs a URL, a header, a token or the secret.
import type { ChannelContext, ChannelHttpResp } from '../types.ts'

export const OFFICIAL_BASE = 'https://api.bot.qq.com'

/** A failed call, with the platform's own error code when it gave one. */
export class QQApiError extends Error {
  status: number
  code: number
  constructor(status: number, code: number, msg: string) {
    super(msg)
    this.status = status
    this.code = code
  }
}

// Error codes we act on (send.html, access-token.html, api-call-guide.html).
export const ERR = {
  badSecret: [100016], // invalid appid or secret
  badApp: [100007, 10004, 11251, 11261, 11275], // appid unknown, bot banned or deleted
  banned: [11265, 40054016], // bot banned / offline
  replyExpired: [40034005, 304103, 40034128, 40034024, 304027, 304026, 50048], // msg_id expired, used up or invalid
  activeRate: [40034100, 1100100, 304045, 304049, 304050, 22009], // rate limits
  activeNoPerm: [40034105, 304022, 11253], // no permission to send active messages now
  userRefused: [40054013, 304031, 40054004], // the user refuses the bot's messages / is not its friend
  wakeUsed: [40034122, 40034123],
  badFormat: [850019, 22006, 40034006, 304061, 40054007, 40054018, 1100101, 304025],
  tooBig: [850031, 40093002, 304020],
} as const
export const is = (e: unknown, list: readonly number[]) => e instanceof QQApiError && list.includes(e.code)

/** "IP 不在白名单" and the like: the platform's IP allowlist (开发设置 → IP 白名单). Codes vary, so look at the words too. */
export function isIpAllowlist(e: unknown): boolean {
  return e instanceof QQApiError && (e.code === 11298 || /白名单|whitelist|\bIP\b/i.test(e.message))
}

function errorOf(r: ChannelHttpResp): QQApiError | null {
  let j: any = null
  try { j = r.body.length ? r.json() : null } catch {}
  const code = Number(j?.err_code ?? j?.code ?? 0)
  if (r.status >= 200 && r.status < 300 && !code) return null
  const msg = typeof j?.message === 'string' ? j.message.slice(0, 200) : `HTTP ${r.status}`
  return new QQApiError(r.status, code, msg)
}

export interface TokenSource { get(force?: boolean): Promise<string>; clear(): void }

/** Caches the access token; renews it 55 s before it runs out (the platform hands out the new one in the last 60 s). */
export function tokenSource(ctx: ChannelContext, appId: string, secret: string, base: string): TokenSource {
  let token = ''
  let until = 0
  let pending: Promise<string> | null = null
  const fetchToken = async (): Promise<string> => {
    const r = await ctx.http(base + '/app/getAppAccessToken', { method: 'POST', json: { appId, clientSecret: secret }, timeoutMs: 15_000, signal: ctx.signal })
    const err = errorOf(r)
    if (err) throw err
    let j: any
    try { j = r.json() } catch { throw new QQApiError(r.status, 0, 'bad token answer') }
    if (j?.code && !j?.access_token) throw new QQApiError(r.status, Number(j.code), String(j.message ?? '').slice(0, 200))
    const t = typeof j?.access_token === 'string' ? j.access_token : ''
    const ttl = Number(j?.expires_in)
    if (!t) throw new QQApiError(r.status, 0, 'no access_token')
    token = t
    until = ctx.now() + (Number.isFinite(ttl) && ttl > 0 ? ttl : 7200) * 1000
    return token
  }
  return {
    async get(force = false) {
      if (!force && token && ctx.now() < until - 55_000) return token
      pending ??= fetchToken().finally(() => { pending = null })
      return pending
    },
    clear() { token = ''; until = 0 },
  }
}

export interface Api {
  call<T = any>(method: string, path: string, body?: unknown, o?: { timeoutMs?: number }): Promise<T>
  tokens: TokenSource
  base: string
}

export function createApi(ctx: ChannelContext, appId: string, secret: string): Api {
  const base = (ctx.endpoint || OFFICIAL_BASE).replace(/\/+$/, '')
  const tokens = tokenSource(ctx, appId, secret, base)
  async function call<T>(method: string, path: string, body?: unknown, o: { timeoutMs?: number } = {}, retried = false): Promise<T> {
    const tok = await tokens.get()
    const r = await ctx.http(base + path, { method, headers: { authorization: `QQBot ${tok}`, 'x-union-appid': appId }, json: body, timeoutMs: o.timeoutMs ?? 20_000, signal: ctx.signal })
    if (r.status === 401 && !retried) {
      tokens.clear() // revoked or expired early: one fresh token, one more try
      return call<T>(method, path, body, o, true)
    }
    const err = errorOf(r)
    if (err) throw err
    if (r.status === 204 || !r.body.length) return {} as T
    try { return r.json() as T } catch { throw new QQApiError(r.status, 0, 'bad answer') }
  }
  return { call, tokens, base }
}
