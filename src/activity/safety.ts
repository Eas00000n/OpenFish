// What she may do on her own, what needs the owner's yes each time (others can see it), and what never.
// Two independent checks: what the model says it is doing, and what is really under the pointer. Unknown = ask.
import type { ScreenDriver } from '../types.ts'

export type Target = Awaited<ReturnType<NonNullable<ScreenDriver['at']>>>
export type Verdict = { kind: 'free' } | { kind: 'public'; what: string } | { kind: 'never'; why: string }

const NEVER_ZH = /支付|付款|购买|下单|立即抢购|购物车|结算|充值|钱包|提现|密码|账号设置|账户设置|帐号设置|账号与安全|帐号与安全|安全中心|实名认证|绑定手机|注销|退出登录|收银台/
const NEVER_EN = /(^|[^a-z])(pay|payment|checkout|cart|wallet|billing|password|passwd|logout|log out|sign out|account settings|cashier)([^a-z]|$)/i
const NEVER_URL = /[/.](pay|cashier|checkout|cart|wallet|billing)([/.?#]|$)|\/(settings|security|account)\b/i
const PUBLIC_ZH = /点赞|赞|关注|收藏|分享|转发|发送|发布|发表|投币|三连|私信|评论发送|提交|上传|投稿|举报|拉黑|不感兴趣/
const PUBLIC_EN = /(^|[^a-z])(like|digg|follow|subscribe|collect|favou?rite|share|repost|retweet|send|submit|post|publish|upvote|coin|report|block|dm)([^a-z]|$)/i
const SEARCHY = /搜索|search|查找|地址|url|address/i

/** The model's own declaration ("public":"点赞") is enough to ask. */
export function declared(p: unknown): string | null {
  return typeof p === 'string' && p.trim() ? p.trim().slice(0, 40) : null
}

const short = (s?: string) => (s ?? '').replace(/\s+/g, ' ').trim()

/** Judges the element under a click. null = the driver could not tell: fail closed. */
export function judgeTarget(t: Target | null | undefined): Verdict {
  if (!t) return { kind: 'public', what: '点一个看不清是什么的地方' }
  const label = short(t.label), role = short(t.role), href = short(t.href)
  const text = short(t.text).length <= 40 ? short(t.text) : '' // long text = a big container, its words say nothing about the button
  const words = [label, text, role].filter(Boolean).join(' | ')
  if (role === 'password' || NEVER_ZH.test(words) || NEVER_EN.test(label + ' ' + role) || NEVER_URL.test(href)) return { kind: 'never', why: `「${words || href}」是付款、密码或者账号设置一类的东西` }
  if (PUBLIC_ZH.test(words) || PUBLIC_EN.test(label + ' ' + role)) return { kind: 'public', what: `点「${words}」` }
  return { kind: 'free' }
}

export function judgeUrl(url: string): Verdict {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { kind: 'never', why: '网址不对' }
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { kind: 'never', why: '只能打开 http/https 网页' }
  if (NEVER_URL.test(u.pathname) || /(^|\.)(pay|cashier|checkout)\./i.test(u.hostname)) return { kind: 'never', why: '这像是付款或者账号设置的页面' }
  return { kind: 'free' }
}

const FREE_KEYS = new Set([
  'arrowdown', 'arrowup', 'arrowleft', 'arrowright', 'pagedown', 'pageup', 'home', 'end', 'escape', 'esc', 'space', ' ', 'tab', 'shift+tab',
  'cmd+l', 'ctrl+l', 'alt+arrowleft', 'alt+arrowright', 'cmd+[', 'cmd+]', 'cmd+r', 'ctrl+r', 'f5',
])
export const ADDRESS_KEYS = new Set(['cmd+l', 'ctrl+l'])

/** Keys: arrows and friends are free; Enter only right after free typing (search); letters may be site shortcuts (douyin: Z = like). */
export function judgeKey(keys: string, afterFreeTyping: boolean): Verdict {
  const k = keys.trim().toLowerCase().replace(/\s+/g, '')
  if (FREE_KEYS.has(k)) return { kind: 'free' }
  if ((k === 'enter' || k === 'return') && afterFreeTyping) return { kind: 'free' }
  if (k === 'enter' || k === 'return') return { kind: 'public', what: '按回车（可能会把东西发出去）' }
  return { kind: 'public', what: `按 ${keys}（可能是网站的快捷键，比如点赞）` }
}

/** Typing: free into a search box or the address bar, never into a password field, otherwise others may see it. */
export function judgeTyping(text: string, focus: Target | null | undefined, addressBar: boolean): Verdict {
  if (focus && (short(focus.role) === 'password' || /密码|password/i.test(short(focus.label)))) return { kind: 'never', why: '这是密码框' }
  if (addressBar) return { kind: 'free' }
  if (focus && focus.editable && SEARCHY.test([focus.label, focus.role, short(focus.text).slice(0, 40)].join(' '))) return { kind: 'free' }
  return { kind: 'public', what: `打字：「${text}」` }
}
