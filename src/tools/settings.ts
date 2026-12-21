// She knows herself: use_skill reads her help pages, openfish_settings tells her the current settings,
// change_setting changes a harmless one after the user clicked 允许 on a card. Keys, addresses and switches that
// reach outside (LAN, computer use, workspace, approvals) are never hers to change: she says where to click.
import fs from 'node:fs'
import { desktopSupported } from '../computer/index.ts'
import { fileURLToPath } from 'node:url'
import { presetOf } from '../core/providers.ts'
import { MIN_CONTEXT, SettingsError, updateSettings } from '../core/settings.ts'
import { CONTEXT_CHOICES, liveInfo } from '../core/info.ts'
import { getLang, LANG_NAMES, setLang, t, tFor, tk, type Lang } from '../i18n/index.ts'
import { BUILTIN_DIR, createSkills } from '../skills/index.ts'
import type { App, Config, DeepPartial, PetProvider, SkillsApi, Tool, ToolResult } from '../types.ts'
import { errText, petLang, short, str } from './util.ts'
import { usageLine } from '../stats/index.ts'

type Llmish = {
  modelInfo?(providerId: string, model: string): { contextTokens?: number; thinking?: string[] } | undefined
  listModels?(p: { providerId: string; baseUrl: string; apiKey: string }): Promise<{ models: { id: string; name?: string }[] }>
}

export function skillsOf(app: App): SkillsApi {
  return (app.skills ??= createSkills(app))
}

const ROOT = new URL('../../', import.meta.url)

const isHakimiApp = (app: App): boolean => {
  try {
    const p = app.life?.profile?.()
    if (!p) return false
    return /^(hakimi|哈基米|ハキミ)$/i.test((p.species ?? '').trim()) || (p.avatar ?? '').startsWith('/art/hakimi/')
  } catch { return false }
}

export function avatarList(character: 'whale' | 'hakimi' = 'whale'): { id: string; name: string }[] {
  const rel = character === 'hakimi' ? 'art/hakimi/avatars/index.json' : 'art/avatars/index.json'
  for (const dir of ['web/dist', 'web/public']) {
    try {
      const list = JSON.parse(fs.readFileSync(fileURLToPath(new URL(`${dir}/${rel}`, ROOT)), 'utf8'))
      if (Array.isArray(list)) return list.filter((x) => x && typeof x.id === 'string' && /^[\w-]+$/.test(x.id)).map((x) => ({ id: x.id, name: String(x.name ?? x.id) }))
    } catch {}
  }
  return []
}

/** 「设置 → 脑容量」 in her language, from the interface's own labels. */
const where = (lang: Lang, ...labels: string[]) => `「${labels.map((l) => tFor(lang, l)).join(' → ')}」` // i18n-ok: punctuation only

export const fmtK = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(2)}M` : `${Math.round(n / 1000)}k`)
const pct = (v: number) => `${Math.round(v * 100)}%`
const norm = (v: unknown) => str(v).trim().toLowerCase().replace(/\s+/g, '')

const THEME_WORDS: Record<string, string[]> = {
  system: ['system', 'auto', '跟随系统', '自动', '跟系统', 'システム', '自動', 'システムに合わせる'], // i18n-ok: words people type
  light: ['light', 'white', '浅色', '白', '亮', '淺色', '白色', 'ライト', '明るい'], // i18n-ok
  dark: ['dark', 'black', 'grey', 'gray', '深色', '黑', '暗', '夜间', '夜間', '灰', 'ダーク', '暗い', '黒'], // i18n-ok
  navy: ['navy', 'blue', '深海蓝', '深海藍', '蓝', '藍', 'ネイビー', '青', '紺'], // i18n-ok
}
const THEME_LABEL: Record<string, string> = { system: tk('跟随系统'), light: tk('浅色'), dark: tk('深色'), navy: tk('深海蓝') }
const LANG_WORDS: Record<string, string[]> = {
  system: ['system', 'auto', '跟随系统', '自动', 'システム', '自動', 'システムに合わせる'], // i18n-ok
  'zh-CN': ['zh-cn', 'zh', 'zh-hans', '简体', '简体中文', '中文', '簡體', '簡體中文', 'chinese', 'simplifiedchinese', '中国語', '簡体字'], // i18n-ok
  'zh-TW': ['zh-tw', 'zh-hant', 'zh-hk', '繁体', '繁體', '繁体中文', '繁體中文', 'traditionalchinese', '台湾', '台灣', '繁体字'], // i18n-ok
  en: ['en', 'english', '英文', '英语', '英語'], // i18n-ok
  ja: ['ja', 'jp', 'japanese', '日语', '日語', '日文', '日本语', '日本語', 'にほんご'], // i18n-ok
}
const PRO_WORDS: Record<string, string[]> = {
  off: ['off', 'never', 'none', '从不', '從不', '不要', '关', '關', 'オフ', 'なし', 'しない'], // i18n-ok
  low: ['low', 'rarely', 'seldom', '偶尔', '偶爾', '少', 'たまに', '少なめ'], // i18n-ok
  normal: ['normal', 'sometimes', 'default', '平常', '正常', '默认', '預設', 'ふつう', '普通', '標準'], // i18n-ok
  high: ['high', 'often', 'clingy', '粘人', '黏人', '经常', '經常', '多', '甘えん坊', 'よく', '多め'], // i18n-ok
}
const PRO_LABEL: Record<string, string> = { off: tk('从不'), low: tk('偶尔'), normal: tk('平常'), high: tk('粘人') }
const THINK_WORDS: Record<string, string[]> = {
  off: ['off', 'none', 'no', '不想', '不思考', '关', 'オフ', '考えない'], // i18n-ok
  low: ['low', 'little', '想一下', '一点', '一點', 'ちょっと考える', '少し'], // i18n-ok
  medium: ['medium', 'mid', '认真想', '認真想', '中', 'しっかり考える'], // i18n-ok
  high: ['high', 'max', '想很久', '最多', '最久', 'じっくり考える'], // i18n-ok
}
const THINK_LABEL: Record<string, string> = { off: tk('不想'), low: tk('想一下'), medium: tk('认真想'), high: tk('想很久') }
const BIGGER = /^(bigger|larger|more|up|faster|\+|大一点|大一點|大点|大些|更大|调大|調大|加大|快一点|快一點|快点|更快|大きく|もっと大きく|速く|もっと速く)$/ // i18n-ok
const SMALLER = /^(smaller|less|down|slower|-|小一点|小一點|小点|小些|更小|调小|調小|减小|慢一点|慢一點|慢点|更慢|小さく|もっと小さく|遅く|もっと遅く)$/ // i18n-ok
const pickWord = (table: Record<string, string[]>, v: unknown) => {
  const n = norm(v)
  return Object.keys(table).find((k) => k.toLowerCase() === n || table[k].includes(n)) ?? null
}
const ON = /^(true|on|yes|1|开|開|打开|打開|要|是|オン|有効|はい)$/ // i18n-ok
const OFF = /^(false|off|no|0|关|關|关掉|關掉|不要|否|オフ|無効|いいえ)$/ // i18n-ok

/** What one change means, in her language: what, old -> new, the effect, and the patch (or an avatar id). */
interface Plan { what: string; from: string; to: string; effect: string; patch?: DeepPartial<Config> & { petProvider?: PetProvider }; avatar?: string; note?: string }
type Planned = Plan | { refuse: string } | { same: string }

const SETTINGS = ['context_length', 'font_size', 'theme', 'language', 'typing_speed', 'proactive', 'sleep', 'thinking', 'model', 'avatar']
/** What each setting is called on screen (the tool row in the chat shows this, never the id). */
/** The chat row for use_skill: a help topic by its title in the page's language (「查说明：好几条鱼、群聊」), not pets.md. */
function skillLabel(name: string, file: string): string {
  if (!file) return t('查说明书')
  if (name === 'openfish-help' && /^[\w-]+(\.md)?$/.test(file)) {
    const f = file.replace(/\.md$/, '') + '.md'
    const dir = { 'zh-CN': '', 'zh-TW': 'zh-TW/', en: 'en/', ja: 'ja/' }[getLang()]
    for (const p of [dir + f, f]) {
      try {
        const head = fs.readFileSync(BUILTIN_DIR + 'openfish-help/' + p, 'utf8').match(/^# (.+)$/m)?.[1]?.trim()
        if (head) return t('查说明：{name}', { name: short(head, 24) })
      } catch {}
    }
    return t('查说明书')
  }
  return t('查说明：{name}', { name: short(file, 20) })
}
const SETTING_NAME: Record<string, string> = {
  context_length: tk('脑容量'), font_size: tk('字的大小'), theme: tk('颜色'), language: tk('界面语言'), typing_speed: tk('打字速度'),
  proactive: tk('主动找你'), sleep: tk('到点就睡觉'), thinking: tk('回复前想多久'), model: tk('模型'), avatar: tk('头像'),
}

/** Settings she may not touch: where the user clicks instead. */
const ELSEWHERE: [RegExp, string[]][] = [
  [/key|密钥|token/i, [tk('设置'), tk('模型'), tk('把 key 贴到这里')]],
  [/base_?url|address|接口|地址/i, [tk('设置'), tk('模型'), tk('换接口地址（一般不用动）')]],
  [/provider|服务商/i, [tk('设置'), tk('模型'), tk('用哪家的模型')]],
  [/workspace|folder|文件夹/i, [tk('设置'), tk('让她干活'), tk('工作文件夹')]],
  [/approv|ask|问/i, [tk('设置'), tk('让她干活'), tk('动你电脑上的东西之前')]],
  [/lan|phone|pair|手机|配对/i, [tk('设置'), tk('手机配对'), tk('允许手机连接')]],
  [/self_?start|自己去刷/i, [tk('设置'), tk('电脑操作'), tk('闲着的时候可以自己去刷')]],
  [/desktop|screen|屏幕/i, [tk('设置'), tk('电脑操作'), tk('让她用你真正的屏幕')]],
  [/computer|browser|minutes|电脑|浏览器/i, [tk('设置'), tk('电脑操作')]],
  [/knowledge|level|认知|懂/i, [tk('设置'), tk('她'), tk('她懂多少东西')]],
  [/persona|人设/i, [tk('设置'), tk('人设')]],
  [/sound|提示音/i, [tk('设置'), tk('外观'), tk('新消息提示音')]],
  [/notif|通知/i, [tk('设置'), tk('外观'), tk('系统通知')]],
  [/think.*show|show.*think|在想什么/i, [tk('设置'), tk('外观'), tk('显示「她在想什么」')]],
]

async function plan(app: App, setting: string, value: unknown, lang: Lang): Promise<Planned> {
  const c = app.config.get()
  const llm = app.llm as unknown as Llmish
  const v = norm(value)
  switch (setting) {
    case 'context_length': {
      const limit = llm.modelInfo?.(c.provider.id, c.provider.model)?.contextTokens
      const cur = c.context.maxTokens
      const steps = [...new Set([...CONTEXT_CHOICES, ...(limit ? [limit] : [])])].filter((s) => !limit || s <= limit).sort((a, b) => a - b)
      let want: number | null = null
      if (/^(max|maximum|biggest|最大|最大的|拉满)$/.test(v)) { // i18n-ok
        if (!limit) return { refuse: tFor(lang, '这个模型最多能装多少不清楚，没法直接改成「最大」，说个具体的数吧，比如 512k。') }
        want = limit
      } else if (BIGGER.test(v)) want = steps.find((s) => s > cur) ?? null
      else if (SMALLER.test(v)) want = [...steps].reverse().find((s) => s < cur) ?? MIN_CONTEXT
      else {
        const m = v.match(/^(\d+(?:\.\d+)?)(k|千|m|百万|万)?(tokens?)?$/) // i18n-ok
        if (m) {
          const n = Number(m[1])
          want = m[2] === 'm' || m[2] === '百万' ? n * 1_000_000 : m[2] === '万' ? n * 10_000 : m[2] || n < 10_000 ? n * 1000 : n // i18n-ok
        }
      }
      if (want == null) {
        if (BIGGER.test(v)) return { refuse: tFor(lang, '已经是这个模型能装的最大值 {n} 了，不能再大了。', { n: fmtK(cur) }) }
        return { refuse: tFor(lang, '脑容量要说成 128k、256k、512k、「最大」或者一个数，比如 300k。') }
      }
      let note = ''
      if (limit && want > limit) (note = tFor(lang, '这个模型最多只能 {n}，所以改成 {n}。', { n: fmtK(limit) })), (want = limit)
      if (want < MIN_CONTEXT) (note = tFor(lang, '最小是 {n}。', { n: fmtK(MIN_CONTEXT) })), (want = MIN_CONTEXT)
      want = Math.round(want)
      if (want === cur) return { same: tFor(lang, '脑容量本来就是 {n}，不用改。', { n: fmtK(cur) }) + (note ? ' ' + note : '') }
      const effect = want > cur
        ? tFor(lang, '改大以后她更不容易忘了前面聊过的事，但每次回话要多读很多，会慢一点、贵一点。')
        : tFor(lang, '改小以后回得快一点、省钱一点；聊久了，前面的细节会早一点被整理成笔记。')
      return { what: tFor(lang, '脑容量'), from: fmtK(cur), to: fmtK(want), effect, patch: { context: { maxTokens: want } }, note }
    }
    case 'font_size': {
      const cur = c.ui.fontScale || 1
      let want: number | null = null
      if (BIGGER.test(v)) want = cur + 0.1
      else if (SMALLER.test(v)) want = cur - 0.1
      else if (/^(default|reset|normal|默认|預設|恢复默认|正常|デフォルト|標準|リセット)$/.test(v)) want = 1 // i18n-ok
      else {
        const m = v.match(/^(\d+(?:\.\d+)?)(%)?$/)
        if (m) want = m[2] || Number(m[1]) > 3 ? Number(m[1]) / 100 : Number(m[1])
      }
      if (want == null || !Number.isFinite(want)) return { refuse: tFor(lang, '字的大小要说成百分比（80% 到 160%），或者「大一点」「小一点」。') }
      want = Math.round(Math.min(1.6, Math.max(0.8, want)) * 20) / 20
      if (Math.abs(want - cur) < 0.001) return { same: want >= 1.6 ? tFor(lang, '字已经是最大的 160% 了。') : want <= 0.8 ? tFor(lang, '字已经是最小的 80% 了。') : tFor(lang, '字的大小本来就是 {n}。', { n: pct(cur) }) }
      return { what: tFor(lang, '字的大小'), from: pct(cur), to: pct(want), effect: tFor(lang, '马上就变，这台设备上的字会跟着变。'), patch: { ui: { fontScale: want } } }
    }
    case 'theme': {
      const want = pickWord(THEME_WORDS, value)
      if (!want) return { refuse: tFor(lang, '颜色只有这几种：跟随系统、浅色、深色、深海蓝。') }
      const cur = c.ui.theme
      if (want === cur) return { same: tFor(lang, '颜色本来就是「{name}」。', { name: tFor(lang, THEME_LABEL[cur]) }) }
      return { what: tFor(lang, '颜色'), from: tFor(lang, THEME_LABEL[cur] ?? cur), to: tFor(lang, THEME_LABEL[want]), effect: tFor(lang, '马上就变。'), patch: { ui: { theme: want as Config['ui']['theme'] } } }
    }
    case 'language': {
      const want = pickWord(LANG_WORDS, value)
      if (!want) return { refuse: tFor(lang, '界面语言只有简体中文、繁體中文、English，或者跟随系统。') }
      const cur = c.ui.language ?? 'system'
      const name = (l: string) => (l === 'system' ? tFor(lang, '跟随系统') : LANG_NAMES[l as Lang] ?? l)
      if (want === cur) return { same: tFor(lang, '界面本来就是「{name}」。', { name: name(cur) }) }
      return { what: tFor(lang, '界面语言'), from: name(cur), to: name(want), effect: tFor(lang, '界面上的字马上换成这种语言。聊天里她还是跟着你说的话走。'), patch: { ui: { language: want as Lang } } }
    }
    case 'typing_speed': {
      const cur = c.human.typingSpeed
      let want: number | null = null
      if (BIGGER.test(v)) want = cur + 3
      else if (SMALLER.test(v)) want = cur - 3
      else if (/^\d+(\.\d+)?$/.test(v)) want = Number(v)
      if (want == null) return { refuse: tFor(lang, '打字速度要说成每秒几个字（2 到 30），或者「快一点」「慢一点」。') }
      want = Math.round(Math.min(30, Math.max(2, want)))
      if (want === cur) return { same: tFor(lang, '打字速度本来就是每秒 {n} 个字。', { n: cur }) }
      return { what: tFor(lang, '打字速度'), from: tFor(lang, '每秒 {n} 个字', { n: cur }), to: tFor(lang, '每秒 {n} 个字', { n: want }), effect: tFor(lang, '下一条消息开始就按这个速度打字。'), patch: { human: { typingSpeed: want } } }
    }
    case 'proactive': {
      const want = pickWord(PRO_WORDS, value)
      if (!want) return { refuse: tFor(lang, '主动找你只有四档：从不、偶尔、平常、粘人。') }
      const cur = c.human.proactive
      if (want === cur) return { same: tFor(lang, '主动找你本来就是「{name}」。', { name: tFor(lang, PRO_LABEL[cur]) }) }
      return { what: tFor(lang, '主动找你'), from: tFor(lang, PRO_LABEL[cur]), to: tFor(lang, PRO_LABEL[want]), effect: want === 'off' ? tFor(lang, '以后只有你找她，她才说话。') : tFor(lang, '她会按这个频率来找你。'), patch: { human: { proactive: want as Config['human']['proactive'] } } }
    }
    case 'sleep': {
      const on = ON.test(v) ? true : OFF.test(v) ? false : null
      if (on == null) return { refuse: tFor(lang, '「到点就睡觉」只能开或者关。') }
      const cur = c.human.respectSleep
      const name = (b: boolean) => (b ? tFor(lang, '开') : tFor(lang, '关'))
      if (on === cur) return { same: tFor(lang, '「到点就睡觉」本来就是{name}着的。', { name: name(cur) }) }
      return { what: tFor(lang, '到点就睡觉'), from: name(cur), to: name(on), effect: on ? tFor(lang, '她晚上会睡觉，半夜找她会回得慢一点，急事还是马上回。') : tFor(lang, '她不睡觉了，半夜也像白天一样回你。'), patch: { human: { respectSleep: on } } }
    }
    case 'thinking': {
      const want = pickWord(THINK_WORDS, value)
      if (!want) return { refuse: tFor(lang, '回复前想多久只有四档：不想、想一下、认真想、想很久。') }
      const cur = c.human.thinking ?? 'low'
      const info = llm.modelInfo?.(c.provider.id, c.provider.model)
      const ok = info?.thinking ?? presetOf(c.provider.id)?.thinking
      if (ok && !ok.includes(want)) return { refuse: tFor(lang, '现在这个模型不支持「{name}」，能选的是：{list}。', { name: tFor(lang, THINK_LABEL[want]), list: ok.map((x) => tFor(lang, THINK_LABEL[x] ?? x)).join(' / ') }) }
      if (want === cur) return { same: tFor(lang, '回复前想多久本来就是「{name}」。', { name: tFor(lang, THINK_LABEL[cur]) }) }
      return { what: tFor(lang, '回复前想多久'), from: tFor(lang, THINK_LABEL[cur]), to: tFor(lang, THINK_LABEL[want]), effect: tFor(lang, '想得越久回得越慢、越贵，也越不容易说错。'), patch: c.petProvider?.thinking ? { petProvider: { ...c.petProvider, thinking: want as PetProvider['thinking'] } } : { human: { thinking: want as Config['human']['thinking'] } } }
    }
    case 'model': {
      const raw = str(value).trim()
      if (!raw) return { refuse: tFor(lang, '要说清楚换成哪个模型。') }
      const known: { id: string; name?: string }[] = [...(presetOf(c.provider.id)?.models ?? [])]
      try {
        if (llm.listModels && c.provider.apiKey) {
          const live = await Promise.race([llm.listModels({ providerId: c.provider.id, baseUrl: c.provider.baseUrl, apiKey: c.provider.apiKey }), new Promise<null>((r) => setTimeout(() => r(null), 8000).unref())])
          if (live) known.push(...live.models)
        }
      } catch {}
      const hit = known.find((m) => m.id.toLowerCase() === raw.toLowerCase() || (m.name && norm(m.name) === norm(raw)))
      if (!hit) {
        const names = [...new Set(known.map((m) => m.id))].slice(0, 15)
        return { refuse: names.length ? tFor(lang, '这家服务商没有叫「{name}」的模型。能选的有：{list}。要换别家服务商得主人自己去{where}。', { name: raw, list: names.join(', '), where: where(lang, tk('设置'), tk('模型')) }) : tFor(lang, '不知道这家服务商有哪些模型，没法确认「{name}」能不能用。主人可以去{where}自己选。', { name: raw, where: where(lang, tk('设置'), tk('模型')) }) }
      }
      if (hit.id === c.provider.model) return { same: tFor(lang, '现在用的本来就是 {name}。', { name: hit.id }) }
      return { what: tFor(lang, '模型'), from: c.provider.model, to: hit.id, effect: tFor(lang, '下一句话开始用新的模型。不同的模型说话的感觉、速度和价钱都不一样。'), patch: c.petProvider ? { petProvider: { ...c.petProvider, model: hit.id } } : { provider: { model: hit.id } } }
    }
    case 'avatar': {
      const char = isHakimiApp(app) ? 'hakimi' : 'whale'
      const prefix = char === 'hakimi' ? '/art/hakimi/avatars/' : '/art/avatars/'
      const list = avatarList(char)
      const hit = list.find((a) => a.id.toLowerCase() === v || norm(a.name) === v || norm(tFor(lang, a.name)) === v)
      if (!hit) return { refuse: tFor(lang, '现成的头像有：{list}。自己的图要主人点头像去换。', { list: list.map((a) => `${tFor(lang, a.name)} (${a.id})`).join(', ') || '-' }) }
      const curUrl = app.life?.profile?.()?.avatar ?? ''
      const cur = list.find((a) => curUrl === `${prefix}${a.id}.webp`)
      if (cur?.id === hit.id) return { same: tFor(lang, '现在用的本来就是「{name}」这张。', { name: tFor(lang, hit.name) }) }
      return { what: tFor(lang, '头像'), from: cur ? tFor(lang, cur.name) : tFor(lang, '现在这张'), to: tFor(lang, hit.name), effect: tFor(lang, '马上就换。'), avatar: `${prefix}${hit.id}.webp` }
    }
  }
  if (/bed|wake|作息|几点睡|幾點睡|就寝|起床|睡眠|生活リズム/i.test(setting)) return { refuse: tFor(lang, '几点睡、几点起不用这个改：用 set_bedtime（今晚或者以后每天），不用弹卡片。') } // i18n-ok: words of a setting name
  const away = ELSEWHERE.find(([re]) => re.test(setting))
  if (away) return { refuse: tFor(lang, '这个我自己改不了，要主人自己去{where}改。', { where: where(lang, ...away[1]) }) }
  return { refuse: tFor(lang, '我能帮着改的只有：脑容量、字的大小、颜色、界面语言、打字速度、主动找你、到点就睡觉、回复前想多久、模型、头像。') }
}

/** The same steps as PATCH /api/settings (updateSettings), or her own model for a pet that has one. Returns the config after. */
async function apply(app: App, patch: DeepPartial<Config> & { petProvider?: PetProvider }): Promise<Config> {
  const before = app.config.get()
  let next: Config
  if (patch.petProvider) {
    next = app.config.patch({ petProvider: patch.petProvider } as DeepPartial<Config>)
    const agent = app.agent as unknown as { settingsChanged?(): void; kick?(): void }
    agent.settingsChanged?.()
    agent.kick?.()
  } else next = (await updateSettings(app, patch)).next
  if (next.ui.language !== before.ui.language) setLang(next.ui.language ?? 'system')
  app.bus.emit({ type: 'settings', patch })
  return next
}

/** 作息 and the weather place for openfish_settings (round 4). */
function sleepLines(app: App, lang: Lang): string[] {
  const out: string[] = []
  try {
    const sl = app.life?.sleep?.()
    if (sl) {
      const tn = sl.tonight
      out.push(tFor(lang, '作息：每天 {bed} 睡，{wake} 起', { bed: sl.bed, wake: sl.wake }) + (sl.nap ? tFor(lang, '，下午常睡午觉') : '')
        + (sl.exact ? '' : tFor(lang, '（孵化时选的，每天会差几分钟）'))
        + (tn ? tFor(lang, '；只管今晚：{what}', { what: [tn.bed ? tFor(lang, '{t} 睡', { t: tn.bed }) : '', tn.wake ? tFor(lang, '明早 {t} 起', { t: tn.wake }) : ''].filter(Boolean).join(tFor(lang, '，')) }) : ''))
    }
  } catch {}
  try {
    const place = app.weather?.info().place
    out.push(tFor(lang, '天气看的地方：{place}', { place: place ? [place.name, place.admin].filter(Boolean).join(tFor(lang, '，')) : tFor(lang, '还没设（设置里可以搜城市）') }))
  } catch {}
  return out
}

export function selfTools(app: App): Tool[] {
  const useSkill: Tool = {
    name: 'use_skill',
    description: '打开一个技能（说明书）来看。技能目录在系统说明里。别人问起你自己（你是什么、设置在哪、怎么改、记忆、头像、模型、语言、手机连接、刷抖音、几条鱼和群聊、出了问题）先用它查 openfish-help，不要凭印象猜，也不要叫人去问主人。不给 file 就看目录；file 可以是目录里的文件名，也可以是几个关键词。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '技能名，比如 openfish-help' },
        file: { type: 'string', description: '要看的文件，比如 context.md；不知道就不填，先看目录' },
      },
      required: ['name'],
    },
    label: (a) => skillLabel(str(a.name).trim(), str(a.file).trim()),
    async run(a): Promise<ToolResult> {
      try {
        const text = skillsOf(app).read(str(a.name).trim(), a.file == null ? undefined : str(a.file))
        return { text, summary: t('看了说明') }
      } catch (e) {
        return { text: errText(e), isError: true }
      }
    },
  }

  const readSettings: Tool = {
    name: 'openfish_settings',
    description: '看你自己现在的设置：脑容量（上下文长度）和用了多少、模型和服务商、回复前想多久、界面语言、颜色、字的大小、打字速度、主动找人、睡觉、几点睡几点起、天气看的是哪里、今天用了多少 token、认知档位、头像、电脑操作和手机连接的开关、版本号。不会给出任何 key。',
    parameters: { type: 'object', properties: {} },
    label: () => t('看了看自己的设置'),
    async run(): Promise<ToolResult> {
      const lang = petLang(app)
      const i = liveInfo(app)
      const c = app.config.get()
      const onOff = (b: boolean) => (b ? tFor(lang, '开') : tFor(lang, '关'))
      const avatarUrl = app.life?.profile?.()?.avatar ?? ''
      const avChar = isHakimiApp(app) ? 'hakimi' : 'whale'
      const avPrefix = avChar === 'hakimi' ? '/art/hakimi/avatars/' : '/art/avatars/'
      const av = avatarList(avChar).find((a) => avatarUrl === `${avPrefix}${a.id}.webp`)
      let knowledge = ''
      try {
        knowledge = app.life?.knowledge?.() ?? ''
      } catch {}
      const KNOW: Record<string, string> = { kid: tk('傻子（小孩）'), normal: tk('正常人（大学学历）'), ai: tk('AI 助手（不设上限）') }
      const lines = [
        tFor(lang, 'OpenFish {v}（服务版本 {s}）', { v: i.versions.app || '?', s: i.versions.server }),
        tFor(lang, '脑容量（上下文长度）：{n}{limit}，现在用了 {p}%', { n: fmtK(c.context.maxTokens), limit: i.context.modelLimit ? tFor(lang, '（这个模型最多 {n}）', { n: fmtK(i.context.modelLimit) }) : '', p: Math.round((i.context.used / Math.max(1, c.context.maxTokens)) * 100) }),
        tFor(lang, '模型：{provider} 的 {model}', { provider: i.model.providerName, model: i.model.model }) + (i.model.own ? tFor(lang, '（她自己单独用的）') : '') + (i.model.hasKey ? '' : tFor(lang, '（还没填 key）')),
        tFor(lang, '回复前想多久：{v}', { v: tFor(lang, THINK_LABEL[i.model.thinking] ?? i.model.thinking) }),
        tFor(lang, '认知档位：{v}', { v: knowledge ? tFor(lang, KNOW[knowledge] ?? knowledge) : '-' }),
        tFor(lang, '她说的语言：{lang}；界面语言：{ui}', { lang: LANG_NAMES[i.lang] ?? i.lang, ui: i.uiLanguage === 'system' ? tFor(lang, '跟随系统') : LANG_NAMES[i.uiLanguage] }),
        tFor(lang, '颜色：{theme}；字的大小：{size}（颜色和字的大小每台设备可以不一样，这是默认值）', { theme: tFor(lang, THEME_LABEL[i.ui.theme] ?? i.ui.theme), size: pct(i.ui.fontScale || 1) }),
        tFor(lang, '打字速度：每秒 {n} 个字；主动找你：{p}；到点就睡觉：{s}', { n: i.human.typingSpeed, p: tFor(lang, PRO_LABEL[i.human.proactive] ?? i.human.proactive), s: onOff(i.human.respectSleep) }),
        ...sleepLines(app, lang),
        tFor(lang, '头像：{v}', { v: av ? tFor(lang, av.name) : avatarUrl.startsWith('/files/') ? tFor(lang, '主人传的图') : avatarUrl || '-' }),
        tFor(lang, '她自己的浏览器窗口：{a}；让她用你真正的屏幕：{b}；每次最多用 {m} 分钟；闲着的时候可以自己去刷：{c}；在后台刷，不弹出她的浏览器窗口：{d}', { a: onOff(i.computer.enabled), b: desktopSupported() ? onOff(i.computer.desktop) : process.platform === 'win32' ? tFor(lang, '这台电脑（Windows）上还没有这个功能') : tFor(lang, '这台电脑上还用不了屏幕操作'), m: i.computer.maxMinutes, c: onOff(i.computer.selfStart), d: onOff(i.computer.browserHidden) }),
        tFor(lang, '允许手机连接：{v}；动电脑上的东西之前：{a}', { v: onOff(i.server.lan), a: c.tools.approval === 'ask' ? tFor(lang, '先问我') : tFor(lang, '不用问') }),
        tFor(lang, '一共养了 {n} 条，群聊 {m} 个', { n: i.pets, m: i.rooms }),
        usageLine(app, lang),
      ].filter(Boolean)
      return { text: lines.join('\n'), summary: t('看了看自己的设置') }
    },
  }

  const change: Tool = {
    name: 'change_setting',
    description: '帮对方改你自己的一项设置。对方会先看到一张确认卡片（从什么改成什么），点了允许才改，改完马上生效。只能改这几样：context_length 脑容量（128k、256k、512k、max 或数字）、font_size 字的大小（80%~160%、bigger、smaller）、theme 颜色（system、light、dark、navy）、language 界面语言（zh-CN、zh-TW、en、ja、system）、typing_speed 打字速度（每秒几个字、faster、slower）、proactive 主动找人（off、low、normal、high）、sleep 到点就睡觉（on、off）、thinking 回复前想多久（off、low、medium、high）、model 同一家服务商里的模型、avatar 现成的头像。key、接口地址、换服务商、工作文件夹、动电脑前问不问、手机连接、电脑操作开关、认知档位、人设都改不了，告诉对方去哪里点（查 openfish-help）。对方没同意就照实说没改。',
    parameters: {
      type: 'object',
      properties: {
        setting: { type: 'string', enum: SETTINGS, description: '要改哪一项' },
        value: { type: 'string', description: '改成什么，比如 512k、bigger、dark、en、on' },
      },
      required: ['setting', 'value'],
    },
    label: (a) => t('想改设置：{name}', { name: SETTING_NAME[str(a.setting).trim()] ? t(SETTING_NAME[str(a.setting).trim()]) : t('一项设置') }),
    async run(a, c): Promise<ToolResult> {
      const lang = petLang(app)
      const setting = str(a.setting).trim()
      const p = await plan(app, setting, a.value, lang)
      if ('refuse' in p) return { text: p.refuse, summary: t('没改'), isError: true }
      if ('same' in p) return { text: p.same, summary: t('不用改') }
      if (!app.agent?.requestApproval) return { text: tFor(lang, '现在弹不出确认卡片，没有改。'), isError: true }
      const decision = await app.agent.requestApproval({
        tool: 'change_setting',
        title: t('把{what}从 {from} 改成 {to}', { what: p.what, from: p.from, to: p.to }),
        detail: [p.effect, p.note].filter(Boolean).join('\n'),
        risk: 'settings',
      }, c.signal)
      if (decision !== 'allow') return { text: tFor(lang, '主人没有同意，{what}没有改，还是 {from}。', { what: p.what, from: p.from }), summary: t('主人没同意') }
      try {
        if (p.avatar) {
          if (!app.life?.setAvatar) return { text: tFor(lang, '这个版本还不能换头像。'), isError: true }
          app.life.setAvatar(p.avatar.startsWith('/') ? p.avatar : `/art/avatars/${p.avatar}.webp`)
        } else if (p.patch) {
          const next = await apply(app, p.patch)
          if (p.patch.context && next.context.maxTokens !== p.patch.context.maxTokens)
            return { text: tFor(lang, '改好了，不过脑容量实际是 {n}（这个模型最多只能这么大）。', { n: fmtK(next.context.maxTokens) }), summary: t('改好了') }
        }
      } catch (e) {
        const msg = e instanceof SettingsError ? e.message : errText(e)
        app.log('tools', 'change_setting 失败', msg)
        return { text: tFor(lang, '没改成：{msg}。{what}还是 {from}。', { msg, what: p.what, from: p.from }), isError: true }
      }
      return { text: tFor(lang, '改好了：{what}从 {from} 变成了 {to}，已经生效。', { what: p.what, from: p.from, to: p.to }) + (p.note ? ' ' + p.note : ''), summary: t('改好了：{what} {to}', { what: p.what, to: p.to }) }
    },
  }

  return [useSkill, readSettings, change]
}

