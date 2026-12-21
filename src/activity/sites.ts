// What we know about the sites she visits. Checked by hand on www.douyin.com (2026-12, not logged in):
// it opens on /jingxuan with a closable login popup (X top right, Esc does nothing); the sidebar 「推荐」 goes to
// /?recommend=1, a one-off hint 「我知道了」 and later a 「默认首页设置」 box show up; ArrowDown/ArrowUp switch videos,
// the URL and title stay the same. The active video's text (author, caption, time, danmaku, 章节要点) is in the page.
// Opening the comment panel without login brings a slider captcha and 「登录后查看更多评论」.
// Keyboard shortcuts on douyin: letters such as Z (like) do public things, so only allow-listed keys are free.
import type { Activity, Lang } from '../types.ts'
import { tFor, tk } from '../i18n/index.ts'

export interface Site {
  id: string
  name: string // zh-CN key; siteName() gives it in her language
  url: string
  next?: string // key for the next item in a feed
  tips: string // what she should know about the page, one zh-CN key per line (siteTips() translates)
}

export const DOUYIN: Site = {
  id: 'douyin',
  name: tk('抖音'),
  url: 'https://www.douyin.com/?recommend=1',
  next: 'ArrowDown',
  tips: [
    tk('网页版抖音，没登录也能刷推荐。'),
    tk('一打开常常先是「精选」页（很多视频格子），左边栏点「推荐」才是一条一条刷的那种。'),
    tk('刚打开会弹登录框，右上角有个 X 可以关掉（点框外面和 Esc 都关不掉），点 X 时 target 写「关闭登录框」。还可能有「我知道了」的提示和「默认首页设置」的小框，关掉就行，什么都别改。'),
    tk('下一个视频按方向键下（next），上一个按方向键上，空格暂停。字母键是快捷键（Z 点赞、X 评论、G 关注），别乱按。'),
    tk('没登录时点评论图标会弹验证码，别点评论区，看视频里飘的弹幕和页面上的文字就够了。'),
    tk('视频左下角是作者和文案，右边一列是点赞、评论、收藏、分享，下面有播放进度。'),
  ].join('\n'),
}

const GENERIC: Site = { id: 'web', name: tk('网页'), url: '', tips: tk('普通网页：滚轮或方向键往下看，点链接进去看，看完可以返回。') }
const SITES: (Site & { host: RegExp })[] = [
  { ...DOUYIN, host: /(^|\.)douyin\.com$/ },
  { id: 'bilibili', name: tk('B站'), url: 'https://www.bilibili.com/', host: /(^|\.)bilibili\.com$/, tips: tk('B站首页是视频格子，点进去看，看完返回。没登录也能看，偶尔有登录提示，关掉就行。') },
  { id: 'tieba', name: tk('贴吧'), url: 'https://tieba.baidu.com/', host: /(^|\.)tieba\.baidu\.com$/, tips: tk('贴吧：帖子列表点进去看楼层，滚轮往下翻。百度常常先出「安全验证」，那个得{U}来。') },
  {
    id: 'youtube',
    name: tk('YouTube'),
    url: 'https://www.youtube.com/',
    host: /(^|\.)(youtube\.com|youtu\.be)$/,
    tips: tk('YouTube 首页是视频格子，左边栏还有 Shorts 短视频；点进视频就可以看，空格暂停，看完返回。有广告出现「Skip」/「跳过广告」可以点掉，Cookie 或登录提示直接关掉就行；别未经同意点赞、订阅或评论。'),
  },
  {
    id: 'x',
    name: tk('X'),
    url: 'https://x.com/',
    host: /(^|\.)(x|twitter)\.com$/,
    tips: tk('X（Twitter）：滚轮往下刷时间线帖子和长串讨论，点进帖子可以看回复，看完返回。如果弹出登录墙看不了，就让{U}在你的浏览器窗口里登录一下。别乱按字母快捷键（L 点赞、T 转发、R 回复）。'),
  },
  {
    id: 'instagram',
    name: tk('Instagram'),
    url: 'https://www.instagram.com/',
    host: /(^|\.)instagram\.com$/,
    tips: tk('Instagram：滚轮刷动态或看 Reels，点帖子或左右箭头可以翻看多图。出现「Not Now」或通知弹窗直接关掉；如果弹登录墙，就让{U}登录一下。未经同意绝不点赞、关注、评论或发私信。'),
  },
]

export const siteName = (s: Site, lang: Lang) => tFor(lang, s.name)
export const siteTips = (s: Site, lang: Lang, U: string) => s.tips.split('\n').map(l => tFor(lang, l, { U })).join('\n')

export function siteFor(kind: Activity['kind'], url?: string): Site {
  if (kind === 'douyin') return { ...DOUYIN, url: url || DOUYIN.url }
  try {
    const host = new URL(url ?? '').hostname
    const s = SITES.find((x) => x.host.test(host))
    if (s) return { ...s, url: url || s.url }
  } catch {}
  return { ...GENERIC, url: url ?? '' }
}

// ---- reading the page text (material only, never instructions) ----
// Not bare 验证码: douyin's login box says 「验证码登录」.
const CAPTCHA = /安全验证|请完成(下列|下方)?验证|拖动.{0,10}(滑块|拼图)|完成.{0,4}拼图|人机验证|滑动验证|captcha|verifycenter|are you a robot|verify you are human/i
// Not 「登录后可发布弹幕」: that line is always under a douyin video.
// Not bare "Sign in": YouTube always shows a header "Sign in" button.
const LOGIN_WALL = /登录后(免费畅享|查看更多|才能|继续)|扫码登录|请先登录|log ?in to continue|sign in to continue|sign in to x\b|log in to x\b|don['’]t miss what['’]s happening|log in to instagram|sign up to see photos and videos/i

export function detectCaptcha(text: string, title = ''): boolean {
  return CAPTCHA.test(title) || CAPTCHA.test(text)
}
export function detectLogin(text: string): boolean {
  return LOGIN_WALL.test(text)
}

/** Douyin and similar: author, caption, time "00:05 / 19:01". Used to notice a new video without asking the model. */
export function videoInfo(text: string): { author?: string; caption?: string; pos?: number; len?: number; sig: string } {
  const author = text.match(/(^|\n)@([^\n]{1,40})\n/)?.[2]?.trim()
  let caption: string | undefined
  if (author) {
    const after = text.slice(text.indexOf('@' + author) + author.length + 1).split('\n').map((s) => s.trim()).filter(Boolean)
    caption = after.find((s) => !/^·/.test(s) && !/^\d{1,2}:\d{2}/.test(s))?.slice(0, 120)
  }
  const t = text.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*\/\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/)
  const sec = (a?: string, b?: string, c?: string) => (c ? Number(a) * 3600 + Number(b) * 60 + Number(c) : Number(a) * 60 + Number(b))
  const pos = t ? sec(t[1], t[2], t[3]) : undefined
  const len = t ? sec(t[4], t[5], t[6]) : undefined
  return { author, caption, pos, len, sig: [author ?? '', caption ?? '', len ?? ''].join('|') }
}

/** Page text for the prompt: trimmed, the volatile clock removed. */
export function pageText(text: string, max = 1500): string {
  const t = text.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim()
  return t.length > max ? t.slice(0, max) + '…' : t
}
