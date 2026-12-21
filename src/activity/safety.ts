// What she may do on her own, what needs the owner's yes each time (others can see it), and what never.
// Two independent checks: what the model says it is doing, and what is really under the pointer. Unknown = ask.
import type { Lang, ScreenDriver } from '../types.ts'
import { getLang, tFor, tk, type Vars } from '../i18n/index.ts'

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

// Verdict texts go to whoever reads them: her own language in an activity, the UI language in a single tool step.
const L = (l?: Lang) => (zh: string, v?: Vars) => tFor(l ?? getLang(), zh, v)

const short = (s?: string) => (s ?? '').replace(/\s+/g, ' ').trim()

// Bare icons say nothing about what they do (on douyin the like heart is an unlabeled svg); the video itself is fine to click.
const ICONISH = /^(svg|path|use|g|img|i|span|button|a|input|axbutton|axlink|axcheckbox|axmenuitem|axradiobutton|axgroup|axunknown)$/i
const PLAIN = /^(video|canvas|axwebarea|axscrollarea)$/i
export const POPUP_TEXT = /默认首页设置|cookie|隐私政策|下载客户端|打开App|开启通知|我知道了|跳过广告|not now|accept all|reject all|turn on notifications|open in app|skip ad/i

/**
 * Judges the element under a click. null = the driver could not tell: fail closed.
 * closingPopup: she says she is closing a popup and one is on the page; only then may an unlabeled icon (the X) be clicked freely.
 */
export function judgeTarget(t: Target | null | undefined, closingPopup = false, lang?: Lang): Verdict {
  const tl = L(lang)
  if (!t) return { kind: 'public', what: tl('点一个看不清是什么的地方') }
  const label = short(t.label), role = short(t.role), href = short(t.href)
  const text = short(t.text).length <= 40 ? short(t.text) : '' // long text = a big container, its words say nothing about the button
  const words = [label, text, role].filter(Boolean).join(' | ')
  if (href && localHref(href)) return { kind: 'never', why: tl('这个链接指向本机或者家里局域网') }
  if (role === 'password' || NEVER_ZH.test(words) || NEVER_EN.test(label + ' ' + role) || NEVER_URL.test(href)) return { kind: 'never', why: tl('「{w}」是付款、密码或者账号设置一类的东西', { w: words || href }) }
  if (PUBLIC_ZH.test(words) || PUBLIC_EN.test(label + ' ' + role)) return { kind: 'public', what: tl('点「{w}」', { w: words }) }
  const unlabeled = !label && !short(t.text)
  if (unlabeled && !PLAIN.test(t.tag) && (ICONISH.test(t.tag) || (role && !PLAIN.test(role))) && !closingPopup)
    return { kind: 'public', what: tl('点一个没有文字说明的按钮（可能是点赞、关注之类）') }
  return { kind: 'free' }
}

// Her own window must never reach this machine or the home network (e.g. OpenFish's own page, where approvals are clicked).
function isLocal(u: URL): boolean {
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return /^(localhost|0\.0\.0\.0|::1?|.*\.local|.*\.localhost|.*\.internal)$/.test(h) || /^(127|10)\./.test(h) || /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)
}
const localHref = (href: string) => {
  try {
    const u = new URL(href)
    return (u.protocol === 'http:' || u.protocol === 'https:') && isLocal(u)
  } catch {
    return false
  }
}

export function judgeUrl(url: string, lang?: Lang): Verdict {
  const tl = L(lang)
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { kind: 'never', why: tl('网址不对') }
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { kind: 'never', why: tl('只能打开 http/https 网页') }
  if (isLocal(u)) return { kind: 'never', why: tl('这是本机或者家里局域网的地址') }
  if (NEVER_URL.test(u.pathname) || /(^|\.)(pay|cashier|checkout)\./i.test(u.hostname)) return { kind: 'never', why: tl('这像是付款或者账号设置的页面') }
  return { kind: 'free' }
}

const FREE_KEYS = new Set([
  'arrowdown', 'arrowup', 'arrowleft', 'arrowright', 'pagedown', 'pageup', 'home', 'end', 'escape', 'esc', 'space', ' ', 'tab', 'shift+tab',
  'cmd+l', 'ctrl+l', 'alt+arrowleft', 'alt+arrowright', 'cmd+[', 'cmd+]', 'cmd+r', 'ctrl+r', 'f5',
  'ctrl+a', 'control+a', 'cmd+a', 'meta+a', 'ctrl+c', 'control+c', 'cmd+c', 'meta+c', 'backspace', 'delete',
  'f', 'm', 'k', 'j', 'l', '[', ']', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
])
export const ADDRESS_KEYS = new Set(['cmd+l', 'ctrl+l'])

// Douyin's own tooltips (checked on www.douyin.com): 点赞 Z, 评论 X, 关注 G. B站 Q/W/E from its player (not rechecked).
// Any other letter may be a shortcut too, so every letter asks.
const SHORTCUTS: Record<string, string> = { z: tk('抖音的点赞快捷键'), x: tk('抖音的评论快捷键'), g: tk('抖音的关注快捷键'), q: tk('B站的点赞快捷键'), w: tk('B站的投币快捷键'), e: tk('B站的收藏快捷键') }

/** Keys: navigation/player keys are free; Enter asks only in a non-search editable field; unknown letters may be site shortcuts. */
export function judgeKey(keys: string, afterFreeTyping: boolean, lang?: Lang, focus?: Target | null): Verdict {
  const tl = L(lang)
  const k = keys.trim().toLowerCase().replace(/\s+/g, '')
  if (SHORTCUTS[k]) return { kind: 'public', what: tl('按 {k}（{what}）', { k: keys.toUpperCase(), what: tl(SHORTCUTS[k]) }) }
  if (FREE_KEYS.has(k)) return { kind: 'free' }
  if (k === 'enter' || k === 'return') {
    if (afterFreeTyping) return { kind: 'free' }
    const isSearch = !!focus && SEARCHY.test([focus.label, focus.role, short(focus.text).slice(0, 40)].join(' '))
    if (!focus?.editable || isSearch) return { kind: 'free' }
    return { kind: 'public', what: tl('按回车（可能会把东西发出去）') }
  }
  return { kind: 'public', what: tl('按 {k}（可能是网站的快捷键，比如点赞）', { k: keys }) }
}

/** Typing: free into a search box or the address bar, never into a password field, otherwise others may see it. */
export function judgeTyping(text: string, focus: Target | null | undefined, addressBar: boolean, lang?: Lang): Verdict {
  const tl = L(lang)
  if (focus && (short(focus.role) === 'password' || /密码|password/i.test(short(focus.label)))) return { kind: 'never', why: tl('这是密码框') }
  if (addressBar) return { kind: 'free' }
  if (focus && focus.editable && SEARCHY.test([focus.label, focus.role, short(focus.text).slice(0, 40)].join(' '))) return { kind: 'free' }
  return { kind: 'public', what: tl('打字：「{text}」', { text }) }
}
