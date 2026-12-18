// QQ's rules for when the bot may write to a user in a private (C2C) chat, kept per user, on a clock the tests can move.
// Source: https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html (频率与时效规则, read 2026-12-18)
// and https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html
// - A reply ("passive message", carries the user's msg_id) is allowed for 60 minutes after the user's message, 4 times per message.
// - A message she starts herself ("active message", no msg_id) is allowed by the docs, but the user can switch it off on the
//   bot's profile card (event C2C_MSG_REJECT / C2C_MSG_RECEIVE) and QQ can refuse it (no permission, rate limits).
// - An "interaction recall" message (is_wakeup) may be sent once per period after the user last wrote:
//   the same day, days 1–3, days 3–7, days 7–30. We only use it when a plain active message was refused.
// Everything here is plain data so it can be kept in ctx.state and survive a restart.

export const REPLY_WINDOW_MS = 60 * 60_000
export const REPLY_MARGIN_MS = 2 * 60_000 // don't start a reply in the last two minutes: it may arrive late
export const REPLIES_PER_MESSAGE = 4
const DAY = 24 * 3600_000
const WAKE_PERIODS = [1 * DAY, 3 * DAY, 7 * DAY, 30 * DAY] // ends of the four recall periods after the user's last message

export interface PeerState {
  msgId?: string // the user's latest message
  at?: number // when it arrived
  used?: number // replies (and the typing notice) already spent on it
  seq?: number // msg_seq counter for it (must not repeat)
  lastUserAt?: number // the user's latest message, for the recall periods
  wakeUsed?: number[] // recall periods already used since lastUserAt (0..3)
  userOff?: boolean // the user switched active messages off on the bot's card
  blockedUntil?: number // QQ refused an active message: don't try plain active messages before this
  blockedWhy?: 'permission' | 'rate' | 'refused'
}

export type Route =
  | { kind: 'reply'; msgId: string; seq: number }
  | { kind: 'active' }
  | { kind: 'wakeup'; period: number }
  | { kind: 'none'; why: 'user_off' | 'blocked' | 'no_contact' }

export function noteInbound(p: PeerState, msgId: string, at: number): PeerState {
  if (p.msgId === msgId) return p // the same message pushed again
  return { ...p, msgId, at, used: 0, seq: 0, lastUserAt: at, wakeUsed: [] }
}

export function replyOpen(p: PeerState, now: number): boolean {
  return !!p.msgId && p.at !== undefined && now - p.at < REPLY_WINDOW_MS - REPLY_MARGIN_MS && (p.used ?? 0) < REPLIES_PER_MESSAGE
}

/** Which recall period we are in now (0..3), or -1 when the user never wrote or wrote more than 30 days ago. */
export function wakePeriod(p: PeerState, now: number): number {
  if (p.lastUserAt === undefined) return -1
  const d = now - p.lastUserAt
  if (d < 0) return 0
  return WAKE_PERIODS.findIndex((end) => d < end)
}

export function wakeOpen(p: PeerState, now: number): boolean {
  const k = wakePeriod(p, now)
  return k >= 0 && !(p.wakeUsed ?? []).includes(k)
}

export function activeOpen(p: PeerState, now: number): boolean {
  return !p.userOff && !(p.blockedUntil && p.blockedUntil > now)
}

/** May anything be sent to this user now? (canSendNow) */
export function canSend(p: PeerState, now: number): boolean {
  return replyOpen(p, now) || (!p.userOff && (activeOpen(p, now) || wakeOpen(p, now)))
}

/** The way to send the next message, without spending anything yet. */
export function route(p: PeerState, now: number): Route {
  if (replyOpen(p, now)) return { kind: 'reply', msgId: p.msgId!, seq: (p.seq ?? 0) + 1 }
  if (p.userOff) return { kind: 'none', why: 'user_off' }
  if (activeOpen(p, now)) return { kind: 'active' }
  if (wakeOpen(p, now)) return { kind: 'wakeup', period: wakePeriod(p, now) }
  return { kind: 'none', why: p.lastUserAt === undefined ? 'no_contact' : 'blocked' }
}

/** A reply slot was used (sent, or tried: QQ counts tries with a msg_seq too). */
export function spendReply(p: PeerState): PeerState {
  return { ...p, used: (p.used ?? 0) + 1, seq: (p.seq ?? 0) + 1 }
}
/** QQ said the msg_id is expired or used up: no more replies to it. */
export function closeReply(p: PeerState): PeerState {
  return { ...p, used: REPLIES_PER_MESSAGE }
}
export function spendWake(p: PeerState, period: number): PeerState {
  return { ...p, wakeUsed: [...new Set([...(p.wakeUsed ?? []), period])] }
}
/** QQ refused an active message. Rate limits pass quickly; a missing permission or a refusal is retried after a day. */
export function blockActive(p: PeerState, why: NonNullable<PeerState['blockedWhy']>, now: number): PeerState {
  return { ...p, blockedWhy: why, blockedUntil: now + (why === 'rate' ? 10 * 60_000 : DAY) }
}
export function activeWorked(p: PeerState): PeerState {
  if (!p.blockedUntil && !p.blockedWhy) return p
  const { blockedUntil: _a, blockedWhy: _b, ...rest } = p
  return rest
}
