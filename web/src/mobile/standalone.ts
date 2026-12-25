// Standalone mobile engine: runs OpenFish 100% locally on the phone using localStorage + direct LLM API calls.
// Uses externalFetch from bridge.ts (CapacitorHttp when native on Android to bypass CORS, falling back to fetch).
import type {
  Activity, Approval, ArchiveHit, BackupImportResult, Body, BodyBand, CareEvent, CareItem, CareKind, CareOutcome,
  CareRef, CareRequest, ChannelInfo, ChannelKind, ChatMessage, Config, ContextStats, CustomSticker, DeepPartial, DiaryEntry, ImageRef,
  KnowledgeLevel, Lang, LifeEvent, MemoryItem, MemoryKind, ModelInfo, MomentComment, MomentPost, OnboardingQuestion,
  OpenFishPetBackup, Outfit, OutfitNow, PetProfile, PetProvider, PetStatus, PetSummary, Place, PokeReport,
  ProviderPreset, ProviderProfile, Room, RoomMessage, SkillInfo, SleepPatch, SleepSettings, ThinkingLevel, TokenCounts,
  TokenDay, TokenKind, TokenPetStats, TokenStats, UpdateInfo, WardrobeState, WeatherCond, WeatherInfo, WeatherNow,
  WireEvent,
} from '../../../src/types.ts'
import type { AvatarOption, Boot, ComputerStatus } from '../api.ts'
import rootPkg from '../../../package.json' with { type: 'json' }
import { resolveLang } from '../../../src/i18n/index.ts'
import { t, tk, uiLang } from '../i18n.ts'
import { externalFetch, getMobileMode, isMobileApp, sendMobileNotification } from './bridge.ts'

const STATE_KEY = 'openfish:sa:state:v1'
const FILES_KEY = 'openfish:sa:files:v1'
const UPDATE_CACHE_KEY = 'openfish_update_cache_v1'
const UPDATE_DISMISSED_KEY = 'openfish_update_dismissed_v1'
const MOMENTS_KEY = 'openfish_standalone_moments_v1'
const DIARY_KEY = 'openfish_standalone_diary_v1'
const MAX_STORED_FILES = 24
const MAX_PETS = 12
const MAX_MOMENTS = 80
const MAX_DIARIES_PER_PET = 90
const MAX_CUSTOM_STICKERS = 200
declare const __OPENFISH_APP_VERSION__: string | undefined

const STANDALONE_APP_VERSION =
  typeof __OPENFISH_APP_VERSION__ === 'string' && __OPENFISH_APP_VERSION__
    ? __OPENFISH_APP_VERSION__
    : rootPkg.version
const SERVER_VERSION = '0.6.0-mobile'
const UPDATE_TTL_MS = 6 * 60 * 60 * 1000
const UPDATE_TIMEOUT_MS = 4_000
const UPDATE_API_URL = 'https://api.github.com/repos/Eas00000n/OpenFish/releases/latest'
const UPDATE_RELEASE_URL = 'https://github.com/Eas00000n/OpenFish/releases/latest'

// ---------- IDs, dates & small pure helpers ----------
const uid = (prefix = '') =>
  prefix + (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`)

function dayKey(ts = Date.now()): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function shiftDay(baseDay: string, deltaDays: number): string {
  const [y, m, d] = baseDay.split('-').map(Number)
  const dt = new Date(y, m - 1, d + deltaDays, 12)
  return dayKey(dt.getTime())
}

function rng(seed: number): () => number {
  let s = seed >>> 0 || 0x9e3779b9
  return () => {
    s ^= s << 13; s >>>= 0
    s ^= s >>> 17; s >>>= 0
    s ^= s << 5; s >>>= 0
    return (s >>> 0) / 4294967296
  }
}
const pick = <T>(r: () => number, arr: readonly T[]): T => arr[Math.floor(r() * arr.length)]
function sample<T>(r: () => number, arr: readonly T[], count: number): T[] {
  const copy = [...arr]
  const out: T[] = []
  while (copy.length && out.length < count) {
    const idx = Math.floor(r() * copy.length)
    out.push(copy.splice(idx, 1)[0])
  }
  return out
}

const CJK_RE = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\u3000-\u30FF]/g
function estimateTokens(s: string): number {
  if (!s) return 0
  const cjk = s.match(CJK_RE)?.length ?? 0
  return Math.ceil(cjk * 0.65 + (s.length - cjk) / 3.6)
}

function contextShape(max: number) {
  return {
    reserveTokens: Math.round(Math.min(24_000, Math.max(3_000, max * 0.094))),
    keepRecentTokens: Math.round(Math.min(32_000, Math.max(2_500, max * 0.125))),
  }
}

export function maskKey(k: string): string {
  if (!k) return ''
  return k.length <= 8 ? '••••' : `${k.slice(0, 3)}••••${k.slice(-4)}`
}
const isMasked = (k: unknown): boolean => typeof k === 'string' && k.includes('•')

// ---------- In-memory Event Bus & EventSource ----------
const wireListeners = new Set<(e: WireEvent) => void>()

export function emitStandaloneEvent(e: WireEvent): void {
  for (const fn of [...wireListeners]) {
    try { fn(e) } catch { /* listener error */ }
  }
}

export function createStandaloneEventSource(): EventSource {
  let closed = false
  let readyState = 0
  const msgListeners = new Set<(ev: MessageEvent) => void>()
  const openListeners = new Set<(ev: Event) => void>()

  const target: any = {
    url: '/api/events',
    withCredentials: false,
    CONNECTING: 0,
    OPEN: 1,
    CLOSED: 2,
    get readyState() { return readyState },
    onopen: null as ((this: EventSource, ev: Event) => any) | null,
    onmessage: null as ((this: EventSource, ev: MessageEvent) => any) | null,
    onerror: null as ((this: EventSource, ev: Event) => any) | null,
    addEventListener(type: string, listener: any) {
      if (type === 'message' && typeof listener === 'function') msgListeners.add(listener)
      if (type === 'open' && typeof listener === 'function') openListeners.add(listener)
    },
    removeEventListener(type: string, listener: any) {
      if (type === 'message') msgListeners.delete(listener)
      if (type === 'open') openListeners.delete(listener)
    },
    dispatchEvent() { return true },
    close() {
      if (closed) return
      closed = true
      readyState = 2
      off()
    },
  }

  const off = wireListeners.add ? (() => {
    const handler = (e: WireEvent) => {
      if (closed) return
      const ev = new MessageEvent('message', { data: JSON.stringify(e) })
      try { target.onmessage?.call(target, ev) } catch { /* ignore */ }
      for (const fn of msgListeners) { try { fn(ev) } catch { /* ignore */ } }
    }
    wireListeners.add(handler)
    return () => wireListeners.delete(handler)
  })() : () => {}

  queueMicrotask(() => {
    if (closed) return
    readyState = 1
    const ev = new Event('open')
    try { target.onopen?.call(target, ev) } catch { /* ignore */ }
    for (const fn of openListeners) { try { fn(ev) } catch { /* ignore */ } }
  })

  ensureStandaloneProactiveTimer()
  return target as EventSource
}

// ---------- Provider Presets (incl. StepFun Pay-as-you-go & Step Plan, Custom Headers, Multi-Profiles) ----------
const ALL_THINK: ThinkingLevel[] = ['off', 'low', 'medium', 'high']
const ON_THINK: ThinkingLevel[] = ['low', 'medium', 'high']
const mdl = (id: string, contextTokens?: number, vision?: boolean, thinking?: ThinkingLevel[], name?: string): ModelInfo => ({
  id,
  ...(name ? { name } : {}),
  ...(contextTokens ? { contextTokens } : {}),
  ...(vision !== undefined ? { vision } : {}),
  ...(thinking ? { thinking } : {}),
})

const PRESETS: Record<string, ProviderPreset> = {
  deepseek: {
    id: 'deepseek', name: tk('DeepSeek（默认）'), baseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys', keyHint: tk('sk- 开头的一串'),
    models: [
      mdl('deepseek-chat', 128_000, false, ['off']),
      mdl('deepseek-reasoner', 128_000, false, ['low', 'high']),
      mdl('deepseek-flash', 1_000_000, true, ['off', 'low', 'high']),
      mdl('deepseek-v4-pro', 1_000_000, false, ['off', 'low', 'high']),
    ],
    thinking: ['off', 'low', 'high'], needsKey: true,
  },
  stepfun: {
    id: 'stepfun', name: tk('阶跃星辰（按量付费）'), baseUrl: 'https://api.stepfun.com/v1',
    keyUrl: 'https://platform.stepfun.com/interface-key', keyHint: tk('阶跃开放平台按量 API Key'),
    models: [
      mdl('step-3.5-flash', 256_000, true, ALL_THINK),
      mdl('step-2-16k', 16_000, false, ['off']),
      mdl('step-1o-turbo-vision', 32_000, true, ['off']),
    ],
    thinking: ALL_THINK, needsKey: true,
  },
  'stepfun-plan': {
    id: 'stepfun-plan', name: tk('阶跃星辰（Step Plan 套餐）'), baseUrl: 'https://api.stepfun.com/step_plan/v1',
    keyUrl: 'https://platform.stepfun.com/step-plan', keyHint: tk('Step Plan 专属套餐 Key'),
    models: [
      mdl('step-3.5-flash', 256_000, true, ALL_THINK),
    ],
    thinking: ALL_THINK, needsKey: true,
  },
  openai: {
    id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys', keyHint: tk('sk- 开头'),
    models: [
      mdl('gpt-6.1-terra', 1_050_000, true, ALL_THINK),
      mdl('gpt-6-luna', 1_050_000, true, ALL_THINK),
      mdl('gpt-4o', 128_000, true, ['off']),
    ],
    thinking: ALL_THINK, needsKey: true,
  },
  anthropic: {
    id: 'anthropic', name: tk('Anthropic（Claude）'), baseUrl: 'https://api.anthropic.com',
    keyUrl: 'https://platform.claude.com/settings/keys', keyHint: tk('sk-ant- 开头'),
    models: [
      mdl('claude-sonnet-5-5', 1_000_000, true, ALL_THINK),
      mdl('claude-opus-5-5', 1_000_000, true, ALL_THINK),
      mdl('claude-haiku-5-5', 1_000_000, true, ALL_THINK),
    ],
    thinking: ALL_THINK, needsKey: true,
  },
  gemini: {
    id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey', keyHint: tk('AIza 开头'),
    models: [
      mdl('gemini-4-hydrogen', 1_048_576, true, ON_THINK),
      mdl('gemini-4-neon', 1_048_576, true, ON_THINK),
      mdl('gemini-2.5-flash', 1_048_576, true, ALL_THINK),
    ],
    thinking: ON_THINK, needsKey: true,
  },
  openrouter: {
    id: 'openrouter', name: tk('OpenRouter（很多家模型）'), baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys', keyHint: tk('sk-or- 开头'),
    models: [
      mdl('deepseek/deepseek-flash'),
      mdl('anthropic/claude-sonnet-5-5'),
      mdl('google/gemini-4-hydrogen'),
    ],
    thinking: ALL_THINK, needsKey: true,
  },
  moonshot: {
    id: 'moonshot', name: tk('Kimi（月之暗面）'), baseUrl: 'https://api.moonshot.ai/v1',
    keyUrl: 'https://platform.kimi.ai/console/api-keys', keyHint: tk('sk- 开头'),
    models: [
      mdl('kimi-k3.1-pro', 1_000_000, true, ['low', 'high']),
      mdl('kimi-k3', 1_000_000, true, ['low', 'high']),
      mdl('kimi-k2.5', 256_000, true, ['off', 'low', 'high']),
    ],
    thinking: ['low', 'high'], needsKey: true,
  },
  qwen: {
    id: 'qwen', name: tk('通义千问（阿里云百炼）'), baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key', keyHint: tk('sk- 开头；百炼控制台里创建'),
    models: [
      mdl('qwen3.8-flash', 256_000, true, ALL_THINK),
      mdl('qwen3.8-max', 256_000, true, ALL_THINK),
      mdl('qwen-plus', 131_072, false, ALL_THINK),
    ],
    thinking: ALL_THINK, needsKey: true,
  },
  zhipu: {
    id: 'zhipu', name: tk('智谱 GLM'), baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys', keyHint: tk('智谱开放平台的 API Key'),
    models: [
      mdl('glm-4.7-flash', 200_000, false, ['off', 'high'], tk('GLM-4.7-Flash（免费）')),
      mdl('glm-5.1', 200_000, false, ['off', 'high']),
      mdl('glm-4.6v-flash', 128_000, true, ['off', 'high'], tk('GLM-4.6V-Flash（免费，能看图）')),
    ],
    thinking: ['off', 'high'], needsKey: true,
  },
  siliconflow: {
    id: 'siliconflow', name: tk('硅基流动'), baseUrl: 'https://api.siliconflow.cn/v1',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak', keyHint: tk('sk- 开头'),
    models: [mdl('deepseek-ai/DeepSeek-V4-Flash'), mdl('deepseek-ai/DeepSeek-V3')],
    thinking: ALL_THINK, needsKey: true,
  },
  ark: {
    id: 'ark', name: tk('火山方舟（豆包）'), baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    keyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey', keyHint: tk('方舟控制台里创建的 API Key'),
    models: [mdl('doubao-seed-2-2-turbo-261215'), mdl('doubao-seed-2-1-pro-260915')],
    thinking: ALL_THINK, needsKey: true,
  },
  minimax: {
    id: 'minimax', name: 'MiniMax', baseUrl: 'https://api.minimax.cn/v1',
    keyUrl: 'https://platform.minimax.cn/user-center/basic-information/interface-key', keyHint: tk('MiniMax 开放平台的 API Key'),
    models: [mdl('MiniMax-M4', 1_000_000, true, ON_THINK), mdl('MiniMax-M3.1-Flash', 1_000_000, true, ON_THINK)],
    thinking: ON_THINK, needsKey: true,
  },
  xai: {
    id: 'xai', name: tk('xAI（Grok）'), baseUrl: 'https://api.x.ai/v1',
    keyUrl: 'https://console.x.ai', keyHint: tk('xai- 开头'),
    models: [mdl('grok-4.7', 500_000, true, ON_THINK), mdl('grok-4.3', 1_000_000, true, ALL_THINK)],
    thinking: ALL_THINK, needsKey: true,
  },
  custom: {
    id: 'custom', name: tk('自定义（OpenAI 兼容接口）'), baseUrl: '',
    keyUrl: '', keyHint: tk('填服务商给的 key；本机模型可以不填'),
    models: [], thinking: ALL_THINK, needsKey: false,
  },
}

const presetOf = (id: string): ProviderPreset | undefined => (Object.hasOwn(PRESETS, id) ? PRESETS[id] : undefined)
const originOf = (u: string) => { try { return new URL(u.trim()).origin.toLowerCase() } catch { return '' } }
function keySlot(id: string, baseUrl: string): string {
  const p = presetOf(id)
  if (p?.baseUrl && originOf(baseUrl) && originOf(baseUrl) === originOf(p.baseUrl)) return id
  const o = originOf(baseUrl)
  return o ? `${id}@${o.replace(/^https?:\/\//, '')}` : id
}

// ---------- Bundled Avatars ----------
const AVATARS: { id: string; zh: string; tw: string; en: string; ja: string }[] = [
  { id: 'classic', zh: '初见', tw: '初見', en: 'Classic', ja: 'はじめて' },
  { id: 'rice', zh: '干饭', tw: '吃飯', en: 'Rice bowl', ja: 'ごはん' },
  { id: 'sleepy', zh: '困困', tw: '睏睏', en: 'Sleepy', ja: 'ねむい' },
  { id: 'smug', zh: '得意', tw: '得意', en: 'Smug', ja: 'ドヤ顔' },
  { id: 'shy', zh: '害羞', tw: '害羞', en: 'Shy', ja: '照れ' },
  { id: 'gamer', zh: '打游戏', tw: '打遊戲', en: 'Gamer', ja: 'ゲーム' },
  { id: 'summer', zh: '夏天', tw: '夏天', en: 'Summer', ja: '夏ワンピ' },
  { id: 'pout', zh: '鼓脸', tw: '鼓臉', en: 'Pout', ja: 'ぷく顔' },
  { id: 'reading', zh: '看书', tw: '看書', en: 'Reading', ja: '読書' },
  { id: 'plush', zh: '抱鲸鱼', tw: '抱鯨魚', en: 'Whale plush', ja: 'クジラ抱っこ' },
  { id: 'scarf', zh: '围巾', tw: '圍巾', en: 'Red scarf', ja: 'マフラー' },
]

const HAKIMI_AVATARS: { id: string; zh: string; tw: string; en: string; ja: string }[] = AVATARS.map(a =>
  a.id === 'plush'
    ? { id: 'plush', zh: '抱小猫', tw: '抱小貓', en: 'Cat plush', ja: 'ねこ抱っこ' }
    : a,
)

// ---------- 4-Language Text Helper ----------
type L4 = Record<Lang, string>
const L = (zh: string, tw: string, en: string, ja: string): L4 => ({ 'zh-CN': zh, 'zh-TW': tw, en, ja })

// ---------- Stickers ----------
const STICKER_LABELS: Record<string, L4> = {
  hi: L('打招呼', '打招呼', 'hi', 'やっほー'),
  morning: L('早安', '早安', 'good morning', 'おはよう'),
  night: L('晚安', '晚安', 'good night', 'おやすみ'),
  hug: L('抱抱', '抱抱', 'hug', 'ぎゅっ'),
  love: L('喜欢', '喜歡', 'love', 'だいすき'),
  bixin: L('比心', '比心', 'heart', 'キュン'),
  haha: L('笑死', '笑死', 'haha', '爆笑'),
  giggle: L('偷笑', '偷笑', 'giggle', 'くすっ'),
  smug: L('得意', '得意', 'smug', 'えっへん'),
  shy: L('害羞', '害羞', 'shy', '照れ'),
  pout: L('撅嘴', '噘嘴', 'pout', 'むー'),
  angry: L('生气', '生氣', 'angry', 'ぷんぷん'),
  cry: L('大哭', '大哭', 'crying', '号泣'),
  wronged: L('委屈', '委屈', 'wronged', 'しょんぼり'),
  huh: L('疑惑', '疑惑', 'huh', 'はて？'),
  shock: L('震惊', '震驚', 'shocked', 'びっくり'),
  meh: L('无语', '無言', 'meh', '呆然'),
  sleepy: L('困', '睏', 'sleepy', 'ねむい'),
  hungry: L('饿', '餓', 'hungry', 'おなかすいた'),
  cold: L('好冷', '好冷', 'cold', 'さむい'),
  sick: L('不舒服', '不舒服', 'unwell', 'しんどい'),
  please: L('拜托', '拜託', 'please', 'おねがい'),
  thanks: L('谢谢', '謝謝', 'thanks', 'ありがとう'),
  thumbsup: L('点赞', '按讚', 'thumbs up', 'いいね'),
  roger: L('收到', '收到', 'got it', '了解'),
  cheer: L('加油', '加油', 'cheer', 'ファイト'),
  peek: L('偷看', '偷看', 'peek', 'ちらっ'),
  runaway: L('溜了', '溜了', 'bye', '逃走'),
  slack: L('摸鱼', '摸魚', 'slacking', 'サボり中'),
  missyou: L('想你', '想你', 'miss you', '会いたい'),
}

const STICKER_BY_LABEL: Record<string, string> = {}
for (const [id, names] of Object.entries(STICKER_LABELS)) {
  STICKER_BY_LABEL[id] = id
  for (const v of Object.values(names)) STICKER_BY_LABEL[v.toLowerCase()] = id
}

function sanitizeCustomStickerLabel(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\[\]【】:：\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20)
    .trim()
}

function resolveCustomSticker(raw: string, customStickers?: CustomSticker[]): CustomSticker | undefined {
  if (!customStickers?.length) return undefined
  const needle = raw.trim()
  if (!needle) return undefined
  const lower = needle.toLowerCase()
  return customStickers.find(cs => cs.id === needle || cs.id.toLowerCase() === lower)
    ?? customStickers.find(cs => cs.label.trim().toLowerCase() === lower)
}

function userSticker(text: string, sticker?: unknown, customStickers?: CustomSticker[]): { text: string; sticker?: string } {
  if (typeof sticker === 'string') {
    if (STICKER_LABELS[sticker]) return { text, sticker }
    const cs = resolveCustomSticker(sticker, customStickers)
    if (cs) {
      const fallbackText = `[表情：${cs.label}]` // i18n-ok: text for the model
      return { text: text.trim() ? text : fallbackText, sticker: cs.id }
    }
  }
  if (customStickers?.length && text) {
    const m = text.match(/[\[【]\s*(?:表情包|表情|貼圖|贴图|スタンプ|sticker)\s*[:：]\s*([^\]】]{1,24}?)\s*[\]】]/i)
    if (m) {
      const cs = resolveCustomSticker(m[1], customStickers)
      if (cs) {
        const fallbackText = `[表情：${cs.label}]` // i18n-ok: text for the model
        return { text: text.trim() ? text : fallbackText, sticker: cs.id }
      }
    }
  }
  return { text }
}

// ---------- All 10 Hatch Questions in All 4 Languages (zh-CN / zh-TW / en / ja) ----------
const FOOD_CHOICES: { id: string; emoji: string; name: L4 }[] = [
  { id: 'rice', emoji: '🍚', name: L('大白饭', '大白飯', 'White rice', '白いごはん') },
  { id: 'hotpot', emoji: '🍲', name: L('火锅', '火鍋', 'Hot pot', '火鍋・お鍋') },
  { id: 'dumplings', emoji: '🥟', name: L('饺子', '水餃', 'Dumplings', '餃子') },
  { id: 'ramen', emoji: '🍜', name: L('拉面', '拉麵', 'Ramen', 'ラーメン') },
  { id: 'friedchicken', emoji: '🍗', name: L('炸鸡', '炸雞', 'Fried chicken', 'フライドチキン') },
  { id: 'yam', emoji: '🍠', name: L('烤红薯', '烤地瓜', 'Baked sweet potato', '焼き芋') },
  { id: 'sushi', emoji: '🍣', name: L('寿司', '壽司', 'Sushi', 'お寿司') },
  { id: 'malatang', emoji: '🌶️', name: L('麻辣烫', '麻辣燙', 'Mala tang', 'マーラータン') },
  { id: 'crayfish', emoji: '🦞', name: L('小龙虾', '小龍蝦', 'Spicy crayfish', 'ザリガニ料理') },
  { id: 'tomatoegg', emoji: '🍅', name: L('番茄炒蛋', '番茄炒蛋', 'Tomato & scrambled eggs', 'トマトと卵炒め') },
  { id: 'burger', emoji: '🍔', name: L('汉堡', '漢堡', 'Burger', 'ハンバーガー') },
  { id: 'cake', emoji: '🍰', name: L('草莓蛋糕', '草莓蛋糕', 'Strawberry cake', 'いちごショートケーキ') },
  { id: 'milktea', emoji: '🧋', name: L('奶茶', '奶茶', 'Bubble tea', 'タピオカミルクティー') },
  { id: 'watermelon', emoji: '🍉', name: L('西瓜', '西瓜', 'Watermelon', 'スイカ') },
  { id: 'chocolate', emoji: '🍫', name: L('巧克力', '巧克力', 'Chocolate', 'チョコレート') },
  { id: 'jianbing', emoji: '🫓', name: L('煎饼果子', '煎餅果子', 'Jianbing crepe', '中華クレープ') },
]

const HOBBY_CHOICES: { key: string; emoji: string; scene: string; name: L4; doing: L4 }[] = [
  { key: 'anime', emoji: '📺', scene: 'anime', name: L('看番', '看番', 'Watching anime', 'アニメ鑑賞'), doing: L('窝在沙发上看番', '窩在沙發上看番', 'curled up watching anime', 'ソファでアニメを見ている') },
  { key: 'game', emoji: '🎮', scene: 'game_tv', name: L('打游戏', '打遊戲', 'Console games', 'ゲーム'), doing: L('拿着手柄打游戏', '拿著手把打遊戲', 'playing video games', 'コントローラーでゲーム中') },
  { key: 'pcgame', emoji: '🖥️', scene: 'game_pc', name: L('电脑游戏', '電腦遊戲', 'PC games', 'PCゲーム'), doing: L('在电脑前玩游戏', '在電腦前玩遊戲', 'gaming on her PC', 'パソコンの前でゲーム中') },
  { key: 'cook', emoji: '🍳', scene: 'cook', name: L('做饭', '做菜', 'Cooking', '料理'), doing: L('在厨房研究好吃的', '在廚房研究好吃的', 'trying a recipe in the kitchen', 'キッチンで料理の研究中') },
  { key: 'plant', emoji: '🪴', scene: 'plant', name: L('种花', '種花', 'Gardening', '植物の世話'), doing: L('给阳台的小植物浇水', '給陽台的小植物澆水', 'watering her balcony plants', 'ベランダの鉢植えに水やり中') },
  { key: 'music', emoji: '🎧', scene: 'music', name: L('听歌', '聽歌', 'Listening to music', '音楽を聴く'), doing: L('戴着耳机听歌发呆', '戴著耳機聽歌發呆', 'listening to music with headphones', 'ヘッドホンで音楽を聴いている') },
  { key: 'journal', emoji: '📒', scene: 'sticker', name: L('手账', '手帳', 'Journaling', '手帳デコ'), doing: L('在手账上贴贴纸', '在手帳上貼貼紙', 'decorating her journal with stickers', '手帳にシールを貼っている') },
  { key: 'knit', emoji: '🧶', scene: 'window', name: L('织毛线', '織毛線', 'Knitting', '編み物'), doing: L('坐在窗边织围巾', '坐在窗邊織圍巾', 'knitting by the window', '窓辺でマフラーを編んでいる') },
  { key: 'read', emoji: '📖', scene: 'window', name: L('看书', '看書', 'Reading', '読書'), doing: L('靠在窗边看小说', '靠在窗邊看小說', 'reading a novel by the window', '窓辺にもたれて読書中') },
  { key: 'draw', emoji: '🎨', scene: 'sticker', name: L('画画', '畫畫', 'Drawing', 'お絵かき'), doing: L('趴在桌上画小插画', '趴在桌上畫小插畫', 'doodling at her desk', '机でイラストを描いている') },
  { key: 'drama', emoji: '🍿', scene: 'anime', name: L('追剧', '追劇', 'Binge-watching shows', 'ドラマ鑑賞'), doing: L('抱着抱枕追剧', '抱著抱枕追劇', 'binge-watching a show', 'クッションを抱えてドラマ鑑賞中') },
  { key: 'tidy', emoji: '🧹', scene: 'tidy', name: L('收拾屋子', '整理房間', 'Tidying up', 'お部屋の片付け'), doing: L('慢悠悠地收拾房间', '慢悠悠地整理房間', 'tidying up her room', 'のんびりお部屋を片付けている') },
]

const SLEEP_PRESETS = [
  { value: 'early', emoji: '🌅', bed: '22:30', wake: '06:30', nap: false, label: L('早睡早起', '早睡早起', 'Early bird', '早寝早起き'), desc: L('22:30 睡，6:30 起', '22:30 睡，6:30 起', '22:30 bed, 6:30 wake', '22:30就寝・6:30起床') },
  { value: 'normal', emoji: '🌙', bed: '00:15', wake: '07:40', nap: false, label: L('正常作息', '正常作息', 'Regular schedule', 'ふつうの生活リズム'), desc: L('0 点多睡，7 点半起', '0 點多睡，7 點半起', 'Around midnight to 7:40', '0時すぎ就寝・7時半すぎ起床') },
  { value: 'owl', emoji: '🦉', bed: '01:30', wake: '09:30', nap: false, label: L('夜猫子', '夜貓子', 'Night owl', '夜更かし派'), desc: L('1 点半睡，9 点半起', '1 點半睡，9 點半起', '1:30 AM bed, 9:30 wake', '1:30就寝・9:30起床') },
  { value: 'sleepy', emoji: '😪', bed: '00:30', wake: '10:30', nap: true, label: L('睡不醒', '睡不醒', 'Sleepyhead', 'ねぼすけ'), desc: L('0 点半睡，10 点半才起，还要睡午觉', '0 點半睡，10 點半才起，還要睡午覺', '0:30 bed, 10:30 wake + afternoon nap', '0:30就寝・10:30起床＋お昼寝つき') },
]

export function getQuestions(lang: Lang): OnboardingQuestion[] {
  return [
    {
      id: 'userName',
      title: L('她该怎么叫你？', '她該怎麼叫你？', 'What should she call you?', 'あなたの呼び方は？')[lang],
      type: 'text',
      placeholder: L('比如：小明、老板、主人', '例如：小明、老闆、主人', 'e.g. Alex, Boss', '例：たろう、マスター')[lang],
      optional: true,
      default: '',
      hint: L('不填的话她就直接叫你「你」', '不填的話她就直接叫你「你」', 'Leave blank and she will just say "you"', '空欄なら自然に話しかけてくれます')[lang],
    },
    {
      id: 'species',
      title: L('她是什么样的伙伴？', '她是什麼樣的夥伴？', 'Who would you like to meet?', 'どんなパートナーがいい？')[lang],
      type: 'single',
      optional: true,
      default: 'dafeifish',
      hint: L('选「自己写」的话，写你想要的角色或伙伴类型就行', '選「自己寫」的話，寫你想要的角色或夥伴類型就行', 'Pick "Write your own" to describe any character or companion archetype you like', '「自分で書く」を選ぶと好きなキャラ設定やタイプを自由に書けます')[lang],
      placeholder: L('比如：猫娘、傲娇青梅竹马、温柔学姐、毒舌女仆', '例如：貓娘、傲嬌青梅竹馬、溫柔學姊、毒舌女僕', 'e.g. catgirl, tsundere childhood friend, gentle senpai, sharp-tongued maid', '例：猫耳メイド、ツンデレ幼なじみ、優しい先輩、毒舌メイド')[lang],
      options: [
        {
          value: 'dafeifish',
          emoji: '🐳',
          label: L('大肥鱼', '大肥魚', 'Chubby Whale Girl', '大肥魚（クジラの女の子）')[lang],
          desc: L('有点懒、爱吃饭的鲸鱼女孩（默认）', '有點懶、愛吃飯的鯨魚女孩（預設）', 'A slightly lazy whale girl who loves good food (default)', 'ちょっと怠け者でごはん大好きなクジラの女の子（デフォルト）')[lang],
        },
        {
          value: 'hakimi',
          emoji: '🐱',
          label: L('哈基米', '哈基米', 'Hakimi', 'ハキミ')[lang],
          desc: L('软软黏人、紫发星夜猫娘，偶尔轻喵一声', '軟軟黏人、紫髮星夜貓娘，偶爾輕喵一聲', 'A soft, affectionate starry-haired catgirl with an occasional gentle meow', 'ふわっと甘えん坊な紫髪の星夜猫耳っ子、たまに小さくにゃっと鳴く')[lang],
        },
        {
          value: 'custom',
          emoji: '✏️',
          label: L('自己写', '自己寫', 'Write your own', '自分で書く')[lang],
          desc: L('比如：猫娘、傲娇青梅竹马、温柔学姐、毒舌女仆', '例如：貓娘、傲嬌青梅竹馬、溫柔學姊、毒舌女僕', 'e.g. catgirl, tsundere childhood friend, gentle senpai, sharp-tongued maid', '例：猫耳メイド、ツンデレ幼なじみ、優しい先輩、毒舌メイド')[lang],
        },
      ],
    },
    {
      id: 'name',
      title: L('给她起个名字', '幫她取個名字', 'Give her a name', '名前をつけてあげよう')[lang],
      type: 'text',
      optional: true,
      default: '',
      placeholder: L('不填就用默认名字', '不填就用預設名字', 'Leave blank for her default name', '空欄ならデフォルトの名前になります')[lang],
    },
    {
      id: 'relation',
      title: L('你们是什么关系？', '你們是什麼關係？', 'What are you two to each other?', 'ふたりの関係は？')[lang],
      type: 'single',
      optional: true,
      default: 'friend',
      options: [
        { value: 'friend', emoji: '🤝', label: L('好朋友', '好朋友', 'Close friends', '仲良しの友だち')[lang] },
        { value: 'roommate', emoji: '🏠', label: L('住在一起的室友', '住在一起的室友', 'Roommates', '一緒に暮らすルームメイト')[lang] },
        { value: 'childhood', emoji: '🌱', label: L('青梅竹马', '青梅竹馬', 'Childhood friends', '幼なじみ')[lang] },
        { value: 'pet', emoji: '🐾', label: L('主人和小宠物', '主人和小寵物', 'Owner & little pet', '飼い主とちいさなペット')[lang], desc: L('她管你叫主人也行', '她叫你主人也行', 'She can call you master/owner too', 'ご主人様って呼んでくれるかも')[lang] },
        { value: 'lover', emoji: '💗', label: L('恋人', '戀人', 'Partners / Lovers', '恋人')[lang], desc: L('不能和「傻子（小孩）」一起选', '不能和「傻子（小孩）」一起選', 'Cannot be combined with Kid knowledge level', '「こども」知識レベルとは一緒に選べません')[lang], excludes: { knowledge: ['kid'] } },
      ],
    },
    {
      id: 'personality',
      title: L('她的性格', '她的性格', 'Her personality', '性格のバランス')[lang],
      type: 'slider',
      optional: true,
      min: 0,
      max: 100,
      hint: L('每一条拖一拖，不动就是中间', '每一條拖一拖，不動就是中間', 'Drag any slider, or leave in the middle', 'スライダーを動かして調整（そのままなら中間）')[lang],
      labels: [L('一点也不', '一點也不', 'Not at all', 'ぜんぜん')[lang], L('非常', '非常', 'Very', 'とっても')[lang]],
      options: [
        { value: 'stubborn', label: L('嘴硬', '嘴硬', 'Tsundere / Stubborn', '素直じゃない（ツンデレ）')[lang], desc: `${L('有话直说', '有話直說', 'Straightforward', '素直')[lang]} ↔ ${L('死不承认', '死不承認', 'Never admits it', '意地っ張り')[lang]}` },
        { value: 'clingy', label: L('粘人', '黏人', 'Clingy', '甘えん坊')[lang], desc: `${L('独来独往', '獨來獨往', 'Independent', 'マイペース')[lang]} ↔ ${L('超级粘人', '超級黏人', 'Super clingy', 'べったり')[lang]}` },
        { value: 'lazy', label: L('懒', '懶', 'Lazy', 'のんびり・怠け者')[lang], desc: `${L('勤快', '勤快', 'Energetic', 'まめ')[lang]} ↔ ${L('能躺绝不坐', '能躺絕不坐', 'Horizontal for life', 'ゴロゴロ大好き')[lang]}` },
        { value: 'chatty', label: L('话多', '話多', 'Chatty', 'おしゃべり')[lang], desc: `${L('惜字如金', '惜字如金', 'Few words', '口数少なめ')[lang]} ↔ ${L('话痨', '話癆', 'Nonstop talker', 'おしゃべり好き')[lang]}` },
      ],
      default: { stubborn: 50, clingy: 50, lazy: 50, chatty: 50 },
    },
    {
      id: 'knowledge',
      title: L('她懂多少东西？', '她懂多少東西？', 'How much does she know?', 'どれくらい物知り？')[lang],
      type: 'single',
      optional: true,
      default: 'normal',
      hint: L('以后在设置里也能改', '以後在設定裡也能改', 'You can change this anytime in Settings', 'あとから設定でいつでも変えられます')[lang],
      options: [
        { value: 'kid', emoji: '🍼', label: L('傻子（小孩）', '傻呼呼（小孩）', 'Kid (innocent & simple)', 'こども（無邪気でシンプル）')[lang], desc: L('懂得很少，像个小孩子，说话简单；不能和「恋人」一起选', '懂得很少，像個小孩子，說話簡單；不能和「戀人」一起選', 'Simple, childlike thoughts; cannot combine with Lovers', '難しいことは知らない子どもっぽい話し方。「恋人」とは併用不可')[lang], excludes: { relation: ['lover'] } },
        { value: 'normal', emoji: '🎓', label: L('正常人（大学学历）', '一般人（大學學歷）', 'Everyday grad (college level)', 'ふつうの大卒レベル')[lang], desc: L('日常的事和自己那一行懂，别的只知道个大概', '日常的事和自己那一行懂，別的只知道個大概', 'Knows everyday life & her major, rough idea of the rest', '日常や得意分野は詳しいけれど、専門外はざっくり')[lang] },
        { value: 'ai', emoji: '🧠', label: L('AI 助手（不设上限）', 'AI 助手（不設上限）', 'Full AI brain (no cap)', 'フル知識（制限なし）')[lang], desc: L('模型懂多少她就懂多少，说话还是她自己', '模型懂多少她就懂多少，說話還是她自己', 'Knows everything the model knows, still speaks in her own voice', 'モデルの知識をフル活用しつつ、口調はいつもの彼女のまま')[lang] },
      ],
    },
    {
      id: 'food',
      title: L('她最喜欢吃什么？', '她最喜歡吃什麼？', 'What is her favorite food?', '一番好きな食べものは？')[lang],
      type: 'single',
      optional: true,
      default: '',
      hint: L('不选的话大肥鱼爱吃大白饭；选「自己写」可以写别的', '不選的話大肥魚愛吃大白飯；選「自己寫」可以寫別的', 'Default is white rice; pick "Write your own" for anything else', '未選択なら白いごはん。「自分で書く」で好きな料理にもできます')[lang],
      placeholder: L('比如：螺蛳粉、芒果糯米饭', '例如：牛肉麵、芒果糯米飯', 'e.g. mango sticky rice, tacos', '例：オムライス、抹茶パフェ')[lang],
      options: [
        ...FOOD_CHOICES.map(f => ({ value: f.id, emoji: f.emoji, label: f.name[lang] })),
        { value: 'custom', emoji: '✏️', label: L('自己写', '自己寫', 'Write your own', '自分で書く')[lang], desc: L('写一样她最爱吃的', '寫一樣她最愛吃的', 'Type her #1 favorite dish', '大好物を自由に入力')[lang] },
      ],
    },
    {
      id: 'hobbies',
      title: L('她平时喜欢干嘛？', '她平時喜歡做什麼？', 'What does she like doing?', '普段なにをするのが好き？')[lang],
      type: 'multi',
      optional: true,
      default: [],
      hint: L('可以多选，不选就随缘', '可以多選，不選就隨緣', 'Pick as many as you want, or skip for a surprise', '複数選択OK。スキップするとランダムに決まります')[lang],
      options: HOBBY_CHOICES.map(h => ({ value: h.key, emoji: h.emoji, label: h.name[lang] })),
    },
    {
      id: 'sleep',
      title: L('她的作息', '她的作息', 'Her sleep schedule', '寝る時間・起きる時間')[lang],
      type: 'single',
      optional: true,
      default: 'normal',
      options: SLEEP_PRESETS.map(s => ({ value: s.value, emoji: s.emoji, label: s.label[lang], desc: s.desc[lang] })),
    },
    {
      id: 'extra',
      title: L('还有什么想加的？', '還有什麼想加的？', 'Anything else to add?', 'ほかに追加したい設定は？')[lang],
      type: 'text',
      optional: true,
      default: '',
      placeholder: L('比如：怕黑、喜欢下雨天、说话带点关西腔', '例如：怕黑、喜歡下雨天、講話溫柔', 'e.g. afraid of thunder, loves rainy days', '例：雷が苦手、雨の日が好き、関西弁で話す')[lang],
    },
  ]
}

// ---------- Care Menu (19 items + custom fav, all 4 languages) ----------
interface CareDef {
  id: string; kind: CareKind; emoji: string; name: L4; love: -1 | 0 | 1; fullness: number; energy: number
  aliases?: string[]; refuse?: boolean
}
const CARE_DEFS: CareDef[] = [
  { id: 'rice', kind: 'food', emoji: '🍚', name: L('大白饭', '大白飯', 'White rice', '白いごはん'), love: 1, fullness: 25, energy: 0, aliases: ['白饭', '米饭', '大白饭', '白いごはん'] },
  { id: 'egg', kind: 'food', emoji: '🥚', name: L('溏心蛋', '溏心蛋', 'Jammy egg', '味玉'), love: 1, fullness: 12, energy: 0 },
  { id: 'yam', kind: 'food', emoji: '🍠', name: L('烤红薯', '烤地瓜', 'Baked sweet potato', '焼き芋'), love: 1, fullness: 18, energy: 0, aliases: ['红薯', '地瓜', '烤红薯'] },
  { id: 'cookie', kind: 'food', emoji: '🍪', name: L('黄油曲奇', '奶油餅乾', 'Butter cookie', 'バタークッキー'), love: 1, fullness: 8, energy: 0 },
  { id: 'chestnut', kind: 'food', emoji: '🌰', name: L('糖炒栗子', '糖炒栗子', 'Roasted chestnuts', '甘栗'), love: 0, fullness: 10, energy: 0 },
  { id: 'coriander', kind: 'food', emoji: '🌿', name: L('香菜', '香菜', 'Cilantro', 'パクチー'), love: -1, fullness: 2, energy: 0 },
  { id: 'melon', kind: 'food', emoji: '🥒', name: L('苦瓜', '苦瓜', 'Bitter melon', 'ゴーヤ'), love: -1, fullness: 4, energy: 0 },
  { id: 'milk', kind: 'drink', emoji: '🥛', name: L('草莓牛奶', '草莓牛奶', 'Strawberry milk', 'いちごミルク'), love: 1, fullness: 8, energy: 5 },
  { id: 'cola', kind: 'drink', emoji: '🥤', name: L('可乐', '可樂', 'Cola', 'コーラ'), love: 1, fullness: 3, energy: 12 },
  { id: 'coffee', kind: 'drink', emoji: '☕', name: L('咖啡', '咖啡', 'Coffee', 'コーヒー'), love: 0, fullness: 2, energy: 20 },
  { id: 'monster', kind: 'drink', emoji: '🥫', name: L('魔爪', '魔爪', 'Monster Energy', 'エナジードリンク'), love: 0, fullness: 2, energy: 40 },
  { id: 'token', kind: 'gift', emoji: '🪙', name: L('Token', 'Token', 'Token', 'Token'), love: 1, fullness: 0, energy: 0 },
  { id: 'sticker', kind: 'gift', emoji: '🐋', name: L('鲸鱼贴纸', '鯨魚貼紙', 'Whale sticker', 'クジラシール'), love: 1, fullness: 0, energy: 0 },
  { id: 'pen', kind: 'gift', emoji: '🖋️', name: L('钢笔', '鋼筆', 'Fountain pen', '万年筆'), love: 1, fullness: 0, energy: 0 },
  { id: 'game', kind: 'gift', emoji: '🎮', name: L('游戏卡带', '遊戲卡帶', 'Game cartridge', 'ゲームソフト'), love: 1, fullness: 0, energy: 0 },
  { id: 'tape', kind: 'gift', emoji: '📼', name: L('磁带', '錄音帶', 'Cassette tape', 'カセットテープ'), love: 1, fullness: 0, energy: 0 },
  { id: 'cat', kind: 'gift', emoji: '🧸', name: L('猫咪玩偶', '貓咪玩偶', 'Cat plushie', '猫のぬいぐるみ'), love: 1, fullness: 0, energy: 0 },
  { id: 'flower', kind: 'gift', emoji: '💐', name: L('一束花', '一束花', 'Bouquet of flowers', '花束'), love: 1, fullness: 0, energy: 0 },
  { id: 'clock', kind: 'gift', emoji: '⏰', name: L('闹钟', '鬧鐘', 'Alarm clock', '目覚まし時計'), love: -1, fullness: 0, energy: 0, refuse: true },
]

// ---------- Outfits & Wardrobe ----------
const WHALE_OUTFITS: (Outfit & { label: L4 })[] = [
  { id: 'whalehood', name: tk('鲸鱼帽斗篷'), label: L('鲸鱼帽斗篷', '鯨魚帽斗篷', 'Whale-hood cape', 'クジラフードケープ'), emoji: '🐳', for: 'whale', maxC: 3, art: 'snowcape', avatar: '/art/avatars/classic.webp' },
  { id: 'snowcape', name: tk('鲸鱼斗篷'), label: L('鲸鱼斗篷', '鯨魚斗篷', 'Snow cape', 'クジラケープ'), emoji: '❄️', for: 'whale', minC: 4, maxC: 12, art: 'snowcape', avatar: '/art/avatars/shy.webp' },
  { id: 'tophat', name: tk('小礼帽洋装'), label: L('小礼帽洋装', '小禮帽洋裝', 'Top-hat dress', 'ミニハット洋装'), emoji: '🎩', for: 'whale', minC: 13, maxC: 22, art: 'tophat', avatar: '/art/avatars/smug.webp' },
  { id: 'summer', name: tk('夏天的白裙子'), label: L('夏天的白裙子', '夏天的白洋裝', 'White summer dress', '夏の白いワンピース'), emoji: '👒', for: 'whale', minC: 23, art: 'summer', avatar: '/art/avatars/summer.webp' },
  { id: 'hoodie', name: tk('灰色卫衣'), label: L('灰色卫衣', '灰色帽 T', 'Grey hoodie', 'グレーのパーカー'), emoji: '🎧', for: 'whale', art: 'hoodie', avatar: '/art/avatars/gamer.webp' },
  { id: 'cardigan', name: tk('针织开衫'), label: L('针织开衫', '針織開襟衫', 'Knit cardigan', 'ニットカーディガン'), emoji: '📖', for: 'whale', art: 'cardigan', avatar: '/art/avatars/reading.webp' },
  { id: 'scarf', name: tk('白大衣和红围巾'), label: L('白大衣和红围巾', '白大衣與紅圍巾', 'White coat & red scarf', '白いコートと赤いマフラー'), emoji: '🧣', for: 'whale', art: 'scarf', avatar: '/art/avatars/scarf.webp' },
]

const HAKIMI_OUTFITS: (Outfit & { label: L4 })[] = [
  { id: 'starry_winter', name: tk('星夜毛绒斗篷'), label: L('星夜毛绒斗篷', '星夜毛絨斗篷', 'Starry plush cape', '星夜のふわもこケープ'), emoji: '❄️', for: 'hakimi', maxC: 12, art: 'starry', avatar: '/art/hakimi/avatars/classic.webp' },
  { id: 'starry', name: tk('星空猫娘裙'), label: L('星空猫娘裙', '星空貓娘裙', 'Starry catgirl dress', '星空の猫耳ワンピース'), emoji: '✨', for: 'hakimi', minC: 13, maxC: 22, art: 'starry', avatar: '/art/hakimi/avatars/smug.webp' },
  { id: 'starry_summer', name: tk('星光夏裙'), label: L('星光夏裙', '星光夏裙', 'Starlight summer dress', '星あかりの夏ワンピ'), emoji: '🌟', for: 'hakimi', minC: 23, art: 'starry', avatar: '/art/hakimi/avatars/summer.webp' },
  { id: 'starry_hoodie', name: tk('紫星连帽卫衣'), label: L('紫星连帽卫衣', '紫星連帽帽 T', 'Violet star hoodie', '紫星のパーカー'), emoji: '🎧', for: 'hakimi', art: 'starry', avatar: '/art/hakimi/avatars/gamer.webp' },
  { id: 'starry_cardigan', name: tk('淡紫针织开衫'), label: L('淡紫针织开衫', '淡紫針織開襟衫', 'Lavender knit cardigan', 'ラベンダーのニットカーディガン'), emoji: '📖', for: 'hakimi', art: 'starry', avatar: '/art/hakimi/avatars/reading.webp' },
  { id: 'starry_scarf', name: tk('星夜围巾大衣'), label: L('星夜围巾大衣', '星夜圍巾大衣', 'Starry scarf coat', '星夜のマフラーコート'), emoji: '🧣', for: 'hakimi', art: 'starry', avatar: '/art/hakimi/avatars/scarf.webp' },
]

const OTHER_OUTFITS: (Outfit & { label: L4 })[] = [
  { id: 'down', name: tk('羽绒服'), label: L('羽绒服', '羽絨衣', 'Puffer jacket', 'ダウンジャケット'), emoji: '🧥', for: 'any', maxC: 3 },
  { id: 'sweater', name: tk('毛衣和围巾'), label: L('毛衣和围巾', '毛衣與圍巾', 'Sweater & scarf', 'セーターとマフラー'), emoji: '🧣', for: 'any', minC: 4, maxC: 11 },
  { id: 'hoodie', name: tk('卫衣'), label: L('卫衣', '帽 T', 'Hoodie', 'パーカー'), emoji: '👚', for: 'any', minC: 12, maxC: 18 },
  { id: 'shirt', name: tk('长袖衬衫'), label: L('长袖衬衫', '長袖襯衫', 'Long-sleeve shirt', '長袖シャツ'), emoji: '👔', for: 'any', minC: 19, maxC: 24 },
  { id: 'tee', name: tk('T 恤短裤'), label: L('T 恤短裤', 'T 恤短褲', 'Tee & shorts', 'Tシャツとショートパンツ'), emoji: '👕', for: 'any', minC: 25 },
  { id: 'dress', name: tk('连衣裙'), label: L('连衣裙', '洋裝', 'Dress', 'ワンピース'), emoji: '👗', for: 'any' },
  { id: 'raincoat', name: tk('雨衣'), label: L('雨衣', '雨衣', 'Raincoat', 'レインコート'), emoji: '☔', for: 'any' },
]

const SEASON_TEMPS = [2, 3, 9, 15, 20, 25, 28, 28, 24, 17, 9, 3]

function outfitBandText(o: Outfit): string {
  if (o.minC === undefined && o.maxC === undefined) return ''
  if (o.minC === undefined) return `≤${o.maxC}°C`
  if (o.maxC === undefined) return `≥${o.minC}°C`
  return `${o.minC}–${o.maxC}°C`
}

function pickOutfitByTemp<T extends Outfit>(list: T[], feelsC: number): T {
  const tVal = Math.round(feelsC)
  const banded = list.filter(o => o.minC !== undefined || o.maxC !== undefined)
  const dist = (o: Outfit) => (o.minC !== undefined && tVal < o.minC ? o.minC - tVal : o.maxC !== undefined && tVal > o.maxC ? tVal - o.maxC : 0)
  let best = banded[0] ?? list[0]
  for (const o of banded) if (dist(o) < dist(best)) best = o
  return best
}

// ---------- Body Bands ----------
const BAND_EDGES = {
  fullness: [16, 31, 70, 92] as const,
  energy: [13, 26, 60, 85] as const,
  closeness: [25, 45, 65, 85] as const,
}
function bandOf(kind: keyof typeof BAND_EDGES, val: number): BodyBand {
  const e = BAND_EDGES[kind]
  const x = Math.round(val)
  return x >= e[3] ? 'very_high' : x >= e[2] ? 'high' : x >= e[1] ? 'mid' : x >= e[0] ? 'low' : 'very_low'
}
function makeBody(energy: number, fullness: number, closeness: number): Body {
  const e = Math.max(0, Math.min(100, Math.round(energy)))
  const f = Math.max(0, Math.min(100, Math.round(fullness)))
  const c = Math.max(0, Math.min(100, Math.round(closeness)))
  return {
    energy: e,
    fullness: f,
    closeness: c,
    bands: { energy: bandOf('energy', e), fullness: bandOf('fullness', f), closeness: bandOf('closeness', c) },
  }
}

type ExplicitRoomStyle = 'dafeifish' | 'hakimi' | 'none'
type PetProfileWithRoom = PetProfile & { roomStyle?: ExplicitRoomStyle }

function normalizeExplicitRoomStyle(v: unknown): ExplicitRoomStyle | undefined {
  return v === 'dafeifish' || v === 'hakimi' || v === 'none' ? v : undefined
}

// ---------- Stored Data Shapes ----------
interface StoredPet {
  id: string
  syncId?: string
  createdAt: number
  order: number
  muted: boolean
  unread: number
  onboarded: boolean
  lang: Lang
  langChosen?: boolean
  knowledge: KnowledgeLevel
  petProvider: PetProvider | null
  human: Config['human']
  contextCfg: Config['context']
  profile: PetProfileWithRoom | null
  roomStyle?: ExplicitRoomStyle
  isWhale: boolean
  isHakimi?: boolean
  favFood: string
  favFoods: string[]
  dislikes: string[]
  hobbies: string[]
  relation: string
  traits: Record<string, number>
  persona: string
  messages: ChatMessage[]
  memories: MemoryItem[]
  energy: number
  fullness: number
  closeness: number
  lastBodyTick: number
  moodScore: number // -2..+2
  sleep: SleepSettings
  hatchSleep: { bed: string; wake: string; nap: boolean }
  wardrobe: {
    mode: 'weather' | 'pinned'
    pinned?: string
    todayWear?: { id: string; by: 'chat' | 'user'; day: string; since: number }
    avatarFollows: boolean
  }
  gifts: Record<string, number>
  giftTimestamps: number[]
  recentPoke?: { note: string; at: number }
  todayEvents: LifeEvent[]
  todayDay: string
  compactions: number
  cacheHitsRecent: { prompt: number; hit: number }[]
  tokensTotal: number
  proactiveHistory?: { ts: number; status: 'sent' | 'skip' | 'fail'; reason: string }[]
}

interface StoredRoom {
  room: Room
  messages: RoomMessage[]
}

interface StoredState {
  config: Config
  pets: Record<string, StoredPet>
  rooms: Record<string, StoredRoom>
  weather: { place: Place | null; now: WeatherNow | null; failedAt?: number; error?: string }
  skills: Record<string, boolean>
  tokenStats: {
    countedFrom: string
    first: string
    byPetDay: Record<string, Record<string, TokenCounts>>
    byPetKind: Record<string, Partial<Record<TokenKind, number>>>
    deletedPets: Record<string, { name: string; species: string; avatar: string }>
  }
  customStickers?: CustomSticker[]
}

interface StoredFile {
  id: string
  dataUrl: string
  mime: string
  width?: number
  height?: number
  ts: number
}

// ---------- Default State & Storage ----------
function defaultSharedConfig(): Config {
  return {
    provider: {
      id: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-chat',
      utilityModel: 'deepseek-chat',
      vision: false,
      keys: {},
      headers: {},
      profiles: [],
    },
    context: { maxTokens: 256_000, reserveTokens: 24_000, keepRecentTokens: 32_000 },
    human: { typingSpeed: 10, debounceMs: 1800, proactive: 'normal', respectSleep: true, thinking: 'low' },
    tools: { workspace: '/OpenFish-mobile', approval: 'ask', disabled: [], searchProvider: 'auto', searchKey: '', mcpServers: [] },
    ui: { fontScale: 1, sound: true, notifications: true, theme: 'system', showThinking: true, language: 'system' },
    computer: { enabled: false, desktop: false, maxMinutes: 30, selfStart: false },
    server: { port: 5210, lan: false },
    onboarded: false,
  }
}

function createEmptyPet(id: string, order: number, lang: Lang): StoredPet {
  const now = Date.now()
  return {
    id,
    syncId: globalThis.crypto?.randomUUID?.() ?? uid('sync-'),
    createdAt: now,
    order,
    muted: false,
    unread: 0,
    onboarded: false,
    lang,
    knowledge: 'normal',
    petProvider: null,
    human: { typingSpeed: 10, debounceMs: 1800, proactive: 'normal', respectSleep: true, thinking: 'low' },
    contextCfg: { maxTokens: 256_000, reserveTokens: 24_000, keepRecentTokens: 32_000 },
    profile: null,
    isWhale: true,
    favFood: '大白饭',
    favFoods: ['溏心蛋', '烤红薯', '草莓牛奶'],
    dislikes: ['香菜', '苦瓜'],
    hobbies: ['anime', 'game', 'music'],
    relation: 'friend',
    traits: { stubborn: 50, clingy: 50, lazy: 65, chatty: 50 },
    persona: '',
    messages: [],
    memories: [],
    energy: 80,
    fullness: 74,
    closeness: 52,
    lastBodyTick: now,
    moodScore: 1,
    sleep: { bed: '00:15', wake: '07:40', nap: false, exact: false, source: 'hatch' },
    hatchSleep: { bed: '00:15', wake: '07:40', nap: false },
    wardrobe: { mode: 'weather', avatarFollows: true },
    gifts: {},
    giftTimestamps: [],
    todayEvents: [],
    todayDay: dayKey(now),
    compactions: 0,
    cacheHitsRecent: [],
    tokensTotal: 0,
    proactiveHistory: [],
  }
}

let memState: StoredState | null = null
const memFiles = new Map<string, StoredFile>()
let legacyFilesMigrated = false
let filesReadyPromise: Promise<void> | null = null
let filesDbPromise: Promise<IDBDatabase | null> | null = null

const FILES_DB_NAME = 'openfish-sa-files'
const FILES_STORE_NAME = 'files'

function openFilesDb(): Promise<IDBDatabase | null> {
  if (filesDbPromise) return filesDbPromise
  if (typeof indexedDB === 'undefined') {
    filesDbPromise = Promise.resolve(null)
    return filesDbPromise
  }
  filesDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(FILES_DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(FILES_STORE_NAME)) {
          db.createObjectStore(FILES_STORE_NAME, { keyPath: 'id' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return filesDbPromise
}

async function putFileInIdb(file: StoredFile): Promise<void> {
  try {
    const db = await openFilesDb()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(FILES_STORE_NAME, 'readwrite')
        tx.objectStore(FILES_STORE_NAME).put(file)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  } catch { /* ignore idb write errors */ }
}

function putFile(file: StoredFile): void {
  memFiles.set(file.id, file)
  void putFileInIdb(file)
}

function migrateLegacyLocalStorageFilesSync(): void {
  if (legacyFilesMigrated) return
  legacyFilesMigrated = true
  try {
    const raw = localStorage.getItem(FILES_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, StoredFile>
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v.dataUrl === 'string') {
          const id = v.id || k
          const file: StoredFile = { ...v, id }
          if (!memFiles.has(id)) memFiles.set(id, file)
          void putFileInIdb(file)
        }
      }
      localStorage.removeItem(FILES_KEY)
    }
  } catch {
    try { localStorage.removeItem(FILES_KEY) } catch { /* ignore */ }
  }
}

async function ensureFilesReady(): Promise<void> {
  migrateLegacyLocalStorageFilesSync()
  if (filesReadyPromise) return filesReadyPromise
  filesReadyPromise = (async () => {
    const db = await openFilesDb()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(FILES_STORE_NAME, 'readonly')
        const req = tx.objectStore(FILES_STORE_NAME).getAll()
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? (req.result as StoredFile[]) : []
          for (const f of rows) {
            if (f && typeof f.id === 'string' && typeof f.dataUrl === 'string' && !memFiles.has(f.id)) {
              memFiles.set(f.id, f)
            }
          }
          resolve()
        }
        req.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  })()
  return filesReadyPromise
}

function loadFiles(): Map<string, StoredFile> {
  migrateLegacyLocalStorageFilesSync()
  return memFiles
}

function getStoredFile(fileId: string): StoredFile | undefined {
  return loadFiles().get(fileId)
}

async function getStoredFileAsync(fileId: string): Promise<StoredFile | undefined> {
  await ensureFilesReady()
  return loadFiles().get(fileId)
}

function hydrateCustomSticker(cs: CustomSticker): CustomSticker {
  const f = getStoredFile(cs.fileId)
  return { ...cs, url: f?.dataUrl ?? cs.url }
}

function hydrateCustomStickers(list: CustomSticker[]): CustomSticker[] {
  if (!list.length) return []
  return list.map(hydrateCustomSticker)
}

export function resolveStandaloneFileUrl(url: string): string {
  if (!url) return ''
  if (url.startsWith('/files/')) {
    const id = url.slice(7).split('?')[0]
    const f = loadFiles().get(id)
    if (f?.dataUrl) return f.dataUrl
  }
  return url
}

function hydrateImageRefs(images: ImageRef[]): ImageRef[] {
  if (!images.length) return images
  return images.map(im => {
    if (typeof im.url === 'string' && im.url.startsWith('/files/')) {
      const resolved = resolveStandaloneFileUrl(im.url)
      if (resolved !== im.url) return { ...im, url: resolved }
    }
    return im
  })
}

function hydrateMessageImages<T extends { images: ImageRef[] }>(msg: T): T {
  if (!msg.images?.length) return msg
  return { ...msg, images: hydrateImageRefs(msg.images) }
}

function migrateLegacyInlineImages(state: StoredState): boolean {
  let migrated = false
  const stripList = (msgs: Array<{ images?: ImageRef[]; ts?: number }>) => {
    for (const m of msgs) {
      if (!Array.isArray(m.images) || !m.images.length) continue
      for (const img of m.images) {
        if (!img || typeof img.url !== 'string' || !img.url.startsWith('data:image/')) continue
        const fid = typeof img.id === 'string' && img.id.trim() ? img.id.trim() : uid('img-')
        const mimeMatch = img.url.match(/^data:([^;]+);/)
        const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg'
        if (!memFiles.has(fid)) {
          putFile({
            id: fid,
            dataUrl: img.url,
            mime,
            width: img.width,
            height: img.height,
            ts: typeof m.ts === 'number' && Number.isFinite(m.ts) ? m.ts : Date.now(),
          })
        }
        img.id = fid
        img.url = `/files/${fid}`
        migrated = true
      }
    }
  }
  for (const p of Object.values(state.pets)) stripList(p.messages)
  for (const r of Object.values(state.rooms)) stripList(r.messages)
  return migrated
}

function getState(): StoredState {
  if (memState) return memState
  migrateLegacyLocalStorageFilesSync()
  const today = dayKey()
  let loaded: StoredState | null = null
  try {
    const raw = localStorage.getItem(STATE_KEY)
    if (raw) loaded = JSON.parse(raw) as StoredState
  } catch { /* corrupt state */ }
  if (!loaded || typeof loaded !== 'object' || !loaded.pets) {
    const lang = resolveLang(uiLang())
    loaded = {
      config: defaultSharedConfig(),
      pets: { main: createEmptyPet('main', 0, lang) },
      rooms: {},
      weather: { place: null, now: null },
      skills: { 'openfish-help': true, 'daily-companion': true, 'memory-keeper': true },
      tokenStats: { countedFrom: today, first: '', byPetDay: {}, byPetKind: {}, deletedPets: {} },
      customStickers: [],
    }
  }
  if (!loaded.pets.main && Object.keys(loaded.pets).length === 0) {
    loaded.pets.main = createEmptyPet('main', 0, resolveLang(uiLang()))
  }
  loaded.skills ??= { 'openfish-help': true, 'daily-companion': true, 'memory-keeper': true }
  loaded.tokenStats ??= { countedFrom: today, first: '', byPetDay: {}, byPetKind: {}, deletedPets: {} }
  loaded.weather ??= { place: null, now: null }
  loaded.customStickers ??= []
  Object.values(loaded.pets).forEach((p, idx) => {
    if (!Number.isFinite(p.order)) p.order = idx
    p.proactiveHistory ??= []
  })
  const migratedInline = migrateLegacyInlineImages(loaded)
  memState = loaded
  if (migratedInline) saveState()
  return memState
}

function saveState(): void {
  if (!memState) return
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(memState))
  } catch { /* quota full: keep in memory */ }
}

function commitCandidateState(candidate: StoredState, errorMessage?: string): void {
  const serialized = JSON.stringify(candidate)
  try {
    localStorage.setItem(STATE_KEY, serialized)
  } catch {
    throw httpErr(507, errorMessage ?? t('手机存储空间不足，数据未保存，请清理空间后重试'))
  }
  memState = candidate
}

function normalizeSyncId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim().slice(0, 120)
  return s || undefined
}

function ensurePetSyncId(p: StoredPet): string {
  const existing = normalizeSyncId(p.syncId)
  if (existing) {
    p.syncId = existing
    return existing
  }
  const created = globalThis.crypto?.randomUUID?.() ?? uid('sync-')
  p.syncId = created
  saveState()
  return created
}

function defaultPetIdFromState(s: StoredState): string {
  if (s.pets.main) return 'main'
  const first = Object.values(s.pets).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt)[0]
  if (first) return first.id
  const created = createEmptyPet('main', 0, resolveLang(uiLang()))
  s.pets.main = created
  return 'main'
}

function defaultPetId(): string {
  const s = getState()
  if (s.pets.main) return 'main'
  const first = Object.values(s.pets).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt)[0]
  if (first) return first.id
  const created = createEmptyPet('main', 0, resolveLang(uiLang()))
  s.pets.main = created
  return 'main'
}

function getPet(petId?: string | null): StoredPet {
  const s = getState()
  const id = petId || defaultPetId()
  const p = s.pets[id]
  if (!p) throw httpErr(404, t('没有这条鱼，可能已经送走了'))
  return p
}

class StandaloneHttpError extends Error {
  status: number
  extra?: Record<string, unknown>
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.extra = extra
  }
}
const httpErr = (status: number, message: string, extra?: Record<string, unknown>) =>
  new StandaloneHttpError(status, message, extra)

// ---------- Config Masking & Resolution ----------
function effectiveConfigForPet(pet: StoredPet): Config {
  const s = getState()
  const base = s.config
  let provider = { ...base.provider }
  if (pet.petProvider) {
    const pp = pet.petProvider
    if (pp.profileId && base.provider.profiles?.length) {
      const prof = base.provider.profiles.find(x => x.id === pp.profileId)
      if (prof) {
        provider = {
          ...provider,
          id: prof.providerId,
          baseUrl: prof.baseUrl,
          apiKey: prof.apiKey,
          headers: prof.headers,
          model: pp.model || provider.model,
          utilityModel: pp.model || provider.utilityModel,
        }
      }
    } else if (pp.id === provider.id) {
      provider = { ...provider, model: pp.model, utilityModel: pp.model }
    } else {
      const preset = presetOf(pp.id)
      const baseUrl = preset?.baseUrl ?? provider.baseUrl
      const info = preset?.models.find(m => m.id === pp.model)
      provider = {
        ...provider,
        id: pp.id,
        baseUrl,
        model: pp.model,
        utilityModel: pp.model,
        apiKey: provider.keys?.[keySlot(pp.id, baseUrl)] ?? '',
        vision: info?.vision ?? provider.vision,
      }
    }
  } else if (provider.activeProfile && provider.profiles?.length) {
    const prof = provider.profiles.find(x => x.id === provider.activeProfile)
    if (prof) {
      provider = {
        ...provider,
        id: prof.providerId,
        baseUrl: prof.baseUrl,
        apiKey: prof.apiKey || provider.apiKey,
        headers: prof.headers ?? provider.headers,
      }
    }
  }
  return {
    ...base,
    provider,
    human: pet.petProvider?.thinking ? { ...pet.human, thinking: pet.petProvider.thinking } : pet.human,
    context: pet.contextCfg,
    onboarded: pet.onboarded,
    lang: pet.lang,
    langChosen: pet.langChosen,
    petProvider: pet.petProvider,
  }
}

function maskConfig(c: Config): Config {
  const keys = Object.fromEntries(Object.entries(c.provider.keys ?? {}).map(([k, v]) => [k, maskKey(v)]))
  const profiles = c.provider.profiles?.map(p => ({ ...p, apiKey: maskKey(p.apiKey) }))
  return {
    ...c,
    provider: {
      ...c.provider,
      apiKey: maskKey(c.provider.apiKey),
      keys,
      ...(profiles ? { profiles } : {}),
    },
    tools: { ...c.tools, searchKey: maskKey(c.tools.searchKey) },
  }
}

function hasApiKey(c: Config): boolean {
  const p = c.provider
  const preset = presetOf(p.id)
  return Boolean(p.apiKey) || Boolean(p.baseUrl && (preset ? !preset.needsKey : true))
}

// ---------- Sleep, Time-of-Day, Wardrobe & Status ----------
const toMin = (hhmm: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '')
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN
}

function isAsleepNow(pet: StoredPet, now = new Date()): boolean {
  if (!pet.human.respectSleep) return false
  const curMin = now.getHours() * 60 + now.getMinutes()
  const tn = pet.sleep.tonight?.day === dayKey(now.getTime()) ? pet.sleep.tonight : undefined
  const bed = toMin(tn?.bed || pet.sleep.bed)
  const wake = toMin(tn?.wake || pet.sleep.wake)
  if (!Number.isNaN(bed) && !Number.isNaN(wake)) {
    if (bed < wake) {
      if (curMin >= bed && curMin < wake) return true
    } else if (bed > wake) {
      if (curMin >= bed || curMin < wake) return true
    }
  }
  if (pet.sleep.nap && curMin >= 13 * 60 + 15 && curMin < 14 * 60 + 10) return true
  return false
}

function tickBody(pet: StoredPet, nowMs = Date.now()): void {
  const elapsedHours = Math.max(0, (nowMs - (pet.lastBodyTick || nowMs)) / 3_600_000)
  if (elapsedHours < 0.05) return
  pet.lastBodyTick = nowMs
  const asleep = isAsleepNow(pet, new Date(nowMs))
  if (asleep) {
    pet.energy = Math.min(98, pet.energy + elapsedHours * 11)
    pet.fullness = Math.max(18, pet.fullness - elapsedHours * 3.2)
  } else {
    pet.energy = Math.max(14, pet.energy - elapsedHours * 4.2)
    pet.fullness = Math.max(10, pet.fullness - elapsedHours * 6.5)
  }
}

export function resolveStandaloneRoomStyle(pet: StoredPet): ExplicitRoomStyle {
  const explicit = normalizeExplicitRoomStyle(pet.roomStyle)
    ?? normalizeExplicitRoomStyle(pet.profile?.roomStyle)
  if (explicit) return explicit
  const av = (pet.profile?.avatar ?? '').trim()
  if (av.startsWith('/art/hakimi/')) return 'hakimi'
  if (av === '/art/avatar.webp' || av.startsWith('/art/avatars/')) return 'dafeifish'
  if (av && !/^(\/|https?:|data:)/.test(av)) return 'none'
  if (pet.isHakimi) return 'hakimi'
  if (pet.isWhale) return 'dafeifish'
  const sp = (pet.profile?.species ?? '').trim()
  if (/^(hakimi|哈基米|ハキミ)$/i.test(sp)) return 'hakimi'
  if (/^(dafeifish|大肥鱼|大肥魚|big fat fish|whale|whale girl|鲸鱼|鯨魚|大鲸鱼|大鯨魚|小鲸鱼|小鯨魚|鲸鱼女孩|鯨魚女孩|小鱼|小魚|鱼|魚|ビッグファットフィッシュ|おデブ魚)$/i.test(sp)) return 'dafeifish'
  return 'none'
}

function applyStandaloneRoomStyle(pet: StoredPet, style: ExplicitRoomStyle): void {
  pet.roomStyle = style
  pet.isHakimi = style === 'hakimi'
  pet.isWhale = style === 'dafeifish'
  if (pet.profile) {
    pet.profile = { ...pet.profile, roomStyle: style }
  }
}

function outfitsOfPet(pet: StoredPet) {
  const style = resolveStandaloneRoomStyle(pet)
  return style === 'hakimi' ? HAKIMI_OUTFITS : style === 'dafeifish' ? WHALE_OUTFITS : OTHER_OUTFITS
}
const hasCharacterArt = (pet: StoredPet) => resolveStandaloneRoomStyle(pet) !== 'none'

function currentOutfitForPet(pet: StoredPet, lang = pet.lang): OutfitNow {
  const s = getState()
  const list = outfitsOfPet(pet)
  const today = dayKey()
  let picked = list[0]
  let by: OutfitNow['by'] = 'season'
  let since = pet.createdAt

  if (pet.wardrobe.todayWear && pet.wardrobe.todayWear.day === today) {
    const found = list.find(o => o.id === pet.wardrobe.todayWear!.id)
    if (found) {
      picked = found
      by = pet.wardrobe.todayWear.by
      since = pet.wardrobe.todayWear.since
    }
  } else if (pet.wardrobe.mode === 'pinned' && pet.wardrobe.pinned) {
    const found = list.find(o => o.id === pet.wardrobe.pinned)
    if (found) {
      picked = found
      by = 'pinned'
    }
  } else if (s.weather.now) {
    const feels = (s.weather.now.todayFeelsMaxC + s.weather.now.todayFeelsMinC) / 2
    picked = pickOutfitByTemp(list, feels)
    by = 'weather'
  } else {
    const month = new Date().getMonth()
    const lat = s.weather.place?.lat
    const temp = SEASON_TEMPS[lat !== undefined && lat < 0 ? (month + 6) % 12 : month]
    picked = pickOutfitByTemp(list, temp)
    by = 'season'
  }

  return {
    id: picked.id,
    name: picked.label[lang],
    emoji: picked.emoji,
    ...(picked.art ? { art: picked.art } : {}),
    ...(picked.avatar ? { avatar: picked.avatar } : {}),
    by,
    since,
    day: today,
  }
}

function wardrobeStateForPet(pet: StoredPet, lang: Lang): WardrobeState {
  const list = outfitsOfPet(pet)
  const current = currentOutfitForPet(pet, lang)
  return {
    mode: pet.wardrobe.mode,
    ...(pet.wardrobe.pinned ? { pinned: pet.wardrobe.pinned } : {}),
    current,
    choices: list.map(o => ({
      id: o.id,
      name: o.label[lang],
      emoji: o.emoji,
      ...(o.art ? { art: o.art } : {}),
      ...(o.avatar ? { avatar: o.avatar } : {}),
      ...(outfitBandText(o) ? { band: outfitBandText(o) } : {}),
    })),
    avatarFollows: hasCharacterArt(pet) && pet.wardrobe.avatarFollows,
  }
}

function ensureTodayTimeline(pet: StoredPet, now = new Date()): void {
  const today = dayKey(now.getTime())
  const lang = pet.lang
  if (pet.todayDay !== today) {
    pet.todayDay = today
    pet.todayEvents = []
  }
  const h = now.getHours()
  const asleep = isAsleepNow(pet, now)
  let activity = 'window'
  let text = L('靠在窗边发呆', '靠在窗邊發呆', 'Daydreaming by the window', '窓辺でのんびりぼーっとしている')[lang]

  if (asleep) {
    activity = 'sleep'
    text = L('在被窝里睡觉', '在被窩裡睡覺', 'Fast asleep under the covers', 'お布団ですやすや寝ている')[lang]
  } else if (h >= 7 && h < 9) {
    activity = 'eat'
    text = L('慢吞吞地吃早饭', '慢吞吞地吃早餐', 'Having a slow breakfast', 'ゆっくり朝ごはんを食べている')[lang]
  } else if (h >= 12 && h < 13) {
    activity = 'eat'
    text = L('捧着碗吃午饭', '捧著碗吃午餐', 'Eating lunch happily', 'お昼ごはんをもぐもぐ食べている')[lang]
  } else if (h >= 18 && h < 19) {
    activity = 'eat'
    text = L('吃热乎乎的晚饭', '吃熱騰騰的晚餐', 'Enjoying a warm dinner', 'ほかほかの晩ごはんを食べている')[lang]
  } else if (h >= 22 || h < 6) {
    activity = 'phone'
    text = L('窝在床上刷手机', '窩在床上滑手機', 'Scrolling her phone in bed', 'ベッドでごろごろスマホを見ている')[lang]
  } else {
    const slot = Math.floor(h / 2)
    const hobKey = pet.hobbies[slot % Math.max(1, pet.hobbies.length)] || 'anime'
    const hob = HOBBY_CHOICES.find(x => x.key === hobKey) ?? HOBBY_CHOICES[0]
    activity = hob.scene
    text = hob.doing[lang]
  }

  const last = pet.todayEvents[pet.todayEvents.length - 1]
  if (!last || last.activity !== activity) {
    pet.todayEvents.push({ ts: now.getTime(), activity, text })
    if (pet.todayEvents.length > 18) pet.todayEvents = pet.todayEvents.slice(-18)
  }
}

const RECENT_CHAT_HOLD_MS = 45 * 60 * 1000

function lastChatTsOf(pet: StoredPet): number {
  for (let i = pet.messages.length - 1; i >= 0; i--) {
    const m = pet.messages[i]
    if ((m.role === 'user' || m.role === 'pet') && Number.isFinite(m.ts) && m.ts > 0) return m.ts
  }
  return 0
}

function prevChatTsBeforeLastUser(pet: StoredPet): number {
  const len = pet.messages.length
  const start = len > 0 && pet.messages[len - 1].role === 'user' ? len - 2 : len - 1
  for (let i = start; i >= 0; i--) {
    const m = pet.messages[i]
    if ((m.role === 'user' || m.role === 'pet') && Number.isFinite(m.ts) && m.ts > 0) return m.ts
  }
  return 0
}

function statusOfPet(pet: StoredPet): PetStatus {
  const now = new Date()
  const nowMs = now.getTime()
  tickBody(pet, nowMs)
  ensureTodayTimeline(pet, now)
  const asleep = isAsleepNow(pet, now)
  const latest = pet.todayEvents[pet.todayEvents.length - 1]
  const lang = pet.lang
  const lastChatTs = lastChatTsOf(pet)
  const recentChat = !asleep && lastChatTs > 0 && nowMs - lastChatTs < RECENT_CHAT_HOLD_MS
  const uName = pet.profile?.userName || L('你', '你', 'you', 'あなた')[lang]
  const moods: [string, L4][] = [
    ['😔', L('有点蔫', '有點蔫', 'A bit down', 'ちょっとしょんぼり')],
    ['😐', L('平平常常', '平平常常', 'Calm', 'ふつう')],
    ['🙂', L('心情不错', '心情不錯', 'Pretty good', 'いい気分')],
    ['✨', L('特别开心', '特別開心', 'Super happy', 'ごきげん')],
  ]
  const idx = Math.max(0, Math.min(3, Math.round(pet.moodScore) + 1))
  const [moodEmoji, moodLabels] = moods[idx]
  const outfit = currentOutfitForPet(pet, lang)
  const fullness = Math.round(pet.fullness)
  const energy = Math.round(pet.energy)
  const closeness = Math.round(pet.closeness)

  if (hasCharacterArt(pet) && pet.wardrobe.avatarFollows && pet.profile && outfit.avatar && pet.profile.avatar !== outfit.avatar) {
    pet.profile = { ...pet.profile, avatar: outfit.avatar }
  }

  return {
    activity: asleep ? 'sleep' : recentChat ? 'phone' : (latest?.activity || 'window'),
    text: asleep
      ? (latest?.text || L('在被窝里睡觉', '在被窩裡睡覺', 'Fast asleep under the covers', 'お布団ですやすや寝ている')[lang])
      : recentChat
        ? L(`在跟${uName}聊天`, `在跟${uName}聊天`, `Chatting with ${uName}`, `${uName}とおしゃべり中`)[lang]
        : (latest?.text || L('在屋里待着', '在屋裡待著', 'Hanging out in her room', 'お部屋でのんびり中')[lang]),
    mood: moodLabels[lang],
    moodEmoji,
    energy,
    hunger: Math.max(0, 100 - fullness),
    fullness,
    affection: closeness,
    asleep,
    since: recentChat ? lastChatTs : (latest?.ts || pet.createdAt),
    ...(!asleep ? {} : { until: undefined }),
    outfit,
  }
}

function summaryOfPet(pet: StoredPet): PetSummary {
  const lastMsg = pet.messages[pet.messages.length - 1]
  return {
    id: pet.id,
    profile: pet.profile,
    status: pet.onboarded ? statusOfPet(pet) : null,
    onboarded: pet.onboarded,
    createdAt: pet.createdAt,
    order: pet.order,
    muted: pet.muted,
    unread: pet.unread,
    ...(lastMsg ? {
      lastMessage: {
        text: lastMsg.text || (lastMsg.sticker ? t('[表情]') : lastMsg.images.length ? t('[图片]') : ''),
        ts: lastMsg.ts,
        role: lastMsg.role,
      },
    } : {}),
    lang: pet.lang,
    provider: pet.petProvider,
    awake: true,
  }
}

function listPetSummaries(): PetSummary[] {
  const s = getState()
  return Object.values(s.pets)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
    .map(summaryOfPet)
}

function contextOfPet(pet: StoredPet): ContextStats {
  const personaTok = estimateTokens(pet.persona)
  const memTok = estimateTokens(pet.memories.map(m => m.text).join('\n'))
  const msgTok = estimateTokens(pet.messages.slice(-40).map(m => m.text).join('\n'))
  const max = pet.contextCfg.maxTokens || 256_000
  const { reserveTokens } = contextShape(max)
  const used = personaTok + memTok + msgTok
  const pSum = pet.cacheHitsRecent.reduce((a, x) => a + x.prompt, 0)
  const hSum = pet.cacheHitsRecent.reduce((a, x) => a + x.hit, 0)
  return {
    max,
    used,
    segment: pet.compactions + 1,
    parts: { persona: personaTok, tools: 0, misc: memTok, messages: msgTok, reserve: reserveTokens },
    cacheHitRate: pSum > 0 ? hSum / pSum : 0,
    tokensTotal: pet.tokensTotal,
    compactions: pet.compactions,
  }
}

// ---------- Persona Builder (4 Languages: zh-CN, zh-TW, en, ja) ----------
function buildPersona(pet: StoredPet, answers: Record<string, unknown>): { profile: PetProfile; persona: string; intro: string } {
  const lang = pet.lang
  const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0
  const r = rng(seed)
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

  const rawSpecies = str(answers.species) || 'dafeifish'
  const customSpecies = rawSpecies === 'custom' ? str(answers.speciesCustom).slice(0, 24) : ''
  const isHakimi = rawSpecies === 'hakimi'
  const isWhale = !isHakimi && (rawSpecies === 'dafeifish' || (rawSpecies === 'custom' && !customSpecies))
  const roomStyle: ExplicitRoomStyle = isHakimi ? 'hakimi' : isWhale ? 'dafeifish' : 'none'
  pet.roomStyle = roomStyle
  pet.isWhale = isWhale
  pet.isHakimi = isHakimi

  const defaultSpeciesName = isHakimi
    ? L('哈基米', '哈基米', 'Hakimi', 'ハキミ')[lang]
    : L('大肥鱼', '大肥魚', 'Whale girl', '大肥魚')[lang]
  const species = isWhale || isHakimi ? defaultSpeciesName : customSpecies || rawSpecies
  const defaultPetName = isHakimi
    ? L('哈基米', '哈基米', 'Hakimi', 'ハキミ')[lang]
    : isWhale
      ? L('大肥鱼', '大肥魚', 'Feiyu', 'ふぇいゆー')[lang]
      : (lang === 'en' || lang === 'ja' ? species : (species.length <= 2 ? `小${species}` : species))
  const name = str(answers.name).slice(0, 16) || defaultPetName
  const userName = str(answers.userName).slice(0, 16)

  const knowledgeRaw = str(answers.knowledge)
  const knowledge: KnowledgeLevel = knowledgeRaw === 'kid' || knowledgeRaw === 'ai' ? knowledgeRaw : 'normal'
  pet.knowledge = knowledge

  let relation = str(answers.relation) || 'friend'
  if (knowledge === 'kid' && relation === 'lover') relation = 'friend'
  pet.relation = relation

  const pObj = answers.personality && typeof answers.personality === 'object' ? (answers.personality as Record<string, unknown>) : {}
  const traitVal = (k: string, def: number) => {
    const n = Number(pObj[k])
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : def
  }
  pet.traits = {
    stubborn: traitVal('stubborn', 45 + Math.floor(r() * 25)),
    clingy: traitVal('clingy', 45 + Math.floor(r() * 25)),
    lazy: traitVal('lazy', 55 + Math.floor(r() * 30)),
    chatty: traitVal('chatty', 45 + Math.floor(r() * 25)),
  }

  const rawFood = str(answers.food)
  const chosenFood = FOOD_CHOICES.find(f => f.id === rawFood)
  const customFood = rawFood === 'custom' ? str(answers.foodCustom).slice(0, 20) : ''
  const favFoodDisplay = customFood || chosenFood?.name[lang] || FOOD_CHOICES[0].name[lang]
  pet.favFood = customFood || chosenFood?.name['zh-CN'] || '大白饭'

  const rawHobbies = Array.isArray(answers.hobbies)
    ? (answers.hobbies as unknown[]).filter((k): k is string => typeof k === 'string' && HOBBY_CHOICES.some(h => h.key === k))
    : []
  pet.hobbies = rawHobbies.length ? rawHobbies.slice(0, 5) : sample(r, HOBBY_CHOICES.map(h => h.key), 3)
  const hobbyNames = pet.hobbies.map(k => HOBBY_CHOICES.find(h => h.key === k)?.name[lang]).filter(Boolean).join(lang === 'en' ? ', ' : '、')

  const sleepPreset = SLEEP_PRESETS.find(s => s.value === answers.sleep) ?? SLEEP_PRESETS[1]
  pet.hatchSleep = { bed: sleepPreset.bed, wake: sleepPreset.wake, nap: sleepPreset.nap }
  pet.sleep = { bed: sleepPreset.bed, wake: sleepPreset.wake, nap: sleepPreset.nap, exact: false, source: 'hatch' }

  const extra = str(answers.extra).slice(0, 200)
  const stickerNames = Object.entries(STICKER_LABELS).map(([id, lb]) => `${id}(${lb[lang]})`).join(', ')

  const tagline = L(
    `爱吃${favFoodDisplay}的${species}`,
    `愛吃${favFoodDisplay}的${species}`,
    `A ${species.toLowerCase()} who loves ${favFoodDisplay.toLowerCase()}`,
    `${favFoodDisplay}が大好きな${species}`,
  )[lang]

  const profile: PetProfileWithRoom = {
    name,
    species,
    avatar: isHakimi ? '/art/hakimi/avatar.webp' : isWhale ? '/art/avatar.webp' : '✨',
    tagline,
    userName,
    bornAt: Date.now(),
    roomStyle,
  }

  const persona = renderLocalizedPersona({
    lang, name, species, isWhale, isHakimi, userName, relation, knowledge, traits: pet.traits,
    favFood: favFoodDisplay, hobbyNames, bed: sleepPreset.bed, wake: sleepPreset.wake,
    nap: sleepPreset.nap, extra, stickerNames,
  })

  const intros: Record<Lang, string[]> = {
    'zh-CN': [
      `……唔，我是${name}。刚从壳里钻出来，脑子还有点懵`,
      `${userName || '你'}好呀，我是${name}。先说好，我有点饿了`,
      `终于出来啦，壳里好挤！我叫${name}，以后多关照`,
    ],
    'zh-TW': [
      `……唔，我是${name}。剛從殼裡鑽出來，腦袋還有點懵`,
      `${userName || '你'}好呀，我是${name}。先說好，我有點餓了`,
      `終於出來啦，殼裡好擠！我叫${name}，以後請多指教`,
    ],
    en: [
      `...Mmm, I'm ${name}. Just cracked out of my shell, still half-asleep`,
      `Hey ${userName || 'there'}, I'm ${name}! Fair warning — I'm already hungry`,
      `Finally out! That shell was cramped. I'm ${name}, take good care of me`,
    ],
    ja: [
      `……んー、わたし${name}。今やっと殻から出たところで、まだちょっと寝ぼけてる`,
      `${userName ? userName + '、' : ''}やっほー、${name}だよ。とりあえず……お腹すいたかも`,
      `やっと出られた〜、殻のなか狭かった！${name}だよ、これからよろしくね`,
    ],
  }
  const intro = pick(r, intros[lang])
  return { profile, persona, intro }
}

function renderLocalizedPersona(p: {
  lang: Lang; name: string; species: string; isWhale: boolean; isHakimi: boolean; userName: string; relation: string
  knowledge: KnowledgeLevel; traits: Record<string, number>; favFood: string; hobbyNames: string
  bed: string; wake: string; nap: boolean; extra: string; stickerNames: string
}): string {
  const U = p.userName || L('对方', '對方', 'them', '相手')[p.lang]
  const knowBlock = knowledgeSectionText(p.lang, p.knowledge, U)

  if (p.lang === 'en') {
    const relMap: Record<string, string> = {
      friend: `You and ${U} are close friends who text casually, tease each other, and care about each other.`,
      roommate: `You and ${U} are roommates sharing an apartment, mostly texting on your phones during the day.`,
      childhood: `You and ${U} grew up together — completely natural around each other, zero formalities.`,
      pet: `${U} is your owner and you're their little companion, though you definitely have a mind and temper of your own.`,
      lover: `You and ${U} are romantic partners — warm, affectionate, and playful without being overly sugary every line.`,
    }
    const being = p.isHakimi
      ? 'a soft, gentle starry-haired catgirl with lavender-violet hair, fluffy cat ears, and a little tail, living a cozy everyday life'
      : p.isWhale
        ? 'a petite whale girl with small whale-fin ears and a little tail fin, living a cozy everyday life'
        : `a ${p.species} with a vivid personality, living an everyday life as a real companion`
    return [
      `You are "${p.name}", ${being}. ${relMap[p.relation] ?? relMap.friend}`,
      `You two chat on OpenFish on a phone. You have your own daily life — eating, sleeping, daydreaming, enjoying hobbies — chatting is part of your day, not your entire existence.`,
      '',
      'How you text',
      '- Text like a real person on a phone: casual, natural, directly responding to what they said. Match their length — short reply for a short text; no bullet lists, headings, or customer-service openers/closers ("Sure!", "Hope this helps!"). Never call yourself an AI assistant unless seriously asked.',
      p.isHakimi ? '- Your tone is soft, warm, and slightly affectionate; once in a while when feeling cozy, playful, or shy you may slip in a gentle "meow" or "nya", but keep it restrained — never every sentence.' : '',
      p.traits.stubborn >= 70 ? '- Slightly tsundere/stubborn: reluctant to admit when you care at first, then softly admitting it.' : p.traits.stubborn <= 30 ? '- Straightforward and honest about your feelings.' : '',
      p.traits.clingy >= 70 ? `- Pretty clingy: you love hanging out with ${U} and miss them when it's quiet.` : p.traits.clingy <= 30 ? '- Independent and happy doing your own thing.' : '',
      p.traits.lazy >= 70 ? '- Super cozy/lazy: if you can lie down, you never sit.' : '',
      p.traits.chatty >= 70 ? '- Chatty: when excited you send two or three quick messages in a row.' : p.traits.chatty <= 30 ? '- Concise: usually just a few words per bubble.' : '',
      '',
      'About yourself',
      `- Favorite food: ${p.favFood}. Dislikes: cilantro and bitter melon.`,
      `- Hobbies: ${p.hobbyNames || 'daydreaming'}.`,
      `- Sleep schedule: around ${p.bed} to ${p.wake}${p.nap ? ', often with a short afternoon nap' : ''}.`,
      p.extra ? `- Extra notes from ${U}: ${p.extra}` : '',
      '',
      knowBlock,
      '',
      'Message format (invisible to the user; parsed by the app)',
      '- To split your reply into multiple chat bubbles (usually 1–3 short bubbles), put `//` on its own line between bubbles. Keep code blocks intact in one bubble.',
      `- To attach a sticker at the end of a bubble (at most ~1 in 5 turns, never during serious moments), write [sticker:id] choosing from: ${p.stickerNames}.`,
      '- If your mood shifts, append [mood+1]..[mood+3] or [mood-1]..[mood-3] at the very end.',
      '- Reply in whatever language the user writes to you in; default to casual English.',
      '- The [Now] note at the end of user messages is system context (time, your room activity, body state) — stay consistent with it without repeating it verbatim.',
    ].filter(Boolean).join('\n')
  }

  if (p.lang === 'ja') {
    const relMap: Record<string, string> = {
      friend: `${U}とは気心の知れた親友同士。気軽にツッコミ合ったり気遣い合ったりする仲。`,
      roommate: `${U}とは一緒に暮らすルームメイト。昼間はスマホのメッセージで話すことが多い。`,
      childhood: `${U}とは昔から一緒の幼なじみ。遠慮がいらない自然な距離感。`,
      pet: `${U}は飼い主で、あなたは大切に育てられている小さな相棒。でも自分の気分やこだわりはちゃんとある。`,
      lover: `${U}とは恋人同士。甘えたり会いたがったりするけれど、わざとらしくベタベタしすぎない自然な親密さ。`,
    }
    const being = p.isHakimi
      ? '星夜のような紫髪とふわふわの猫耳・しっぽを持つ、やさしくて甘えん坊な猫耳の女の子。普段はふつうの女の子みたいに部屋で暮らしている'
      : p.isWhale
        ? '小さなクジラヒレの耳と尻尾があるクジラの女の子。普段はふつうの女の子みたいに部屋で暮らしている'
        : `${p.species}として自分らしい毎日を過ごしているパートナー`
    return [
      `あなたは「${p.name}」、${being}。${relMap[p.relation] ?? relMap.friend}`,
      'OpenFish というアプリでチャットしています。ごはんを食べたり寝たり遊んだり、自分なりの毎日を過ごしています。',
      '',
      '話し方のルール',
      '- スマホで友だちにメッセージを送るような自然な口語。相手の文量に合わせ、短い一言には短く返す。箇条書き・見出し・「お役に立てれば幸いです」のようなAI接客調は使わない。',
      p.isHakimi ? '- ふわっとやさしい話し方。甘えたりうれしいときにだけ、たまに控えめに「にゃ」「にゃ〜」を少し添えることがあるが、毎回は付けない。' : '',
      p.traits.stubborn >= 70 ? '- 少し素直じゃないところがあり、図星を突かれると一度ごまかしてから照れつつ認める。' : '',
      p.traits.clingy >= 70 ? `- 甘えん坊で${U}と話すのが大好き。` : '',
      p.traits.lazy >= 70 ? '- ゴロゴロするのが大好きで、横になれるなら絶対に座らないタイプ。' : '',
      p.traits.chatty >= 70 ? '- テンションが上がると短いメッセージを2〜3通に分けて連投する。' : p.traits.chatty <= 30 ? '- 口数は少なめで、一言二言でさらっと返す。' : '',
      '',
      'あなた自身のこと',
      `- 大好物：${p.favFood}。苦手な食べもの：パクチー、ゴーヤ。`,
      `- 普段好きなこと：${p.hobbyNames || 'ぼーっとすること'}。`,
      `- 生活リズム：だいたい ${p.bed} ごろ寝て ${p.wake} ごろ起きる${p.nap ? '（昼寝もよくする）' : ''}。`,
      p.extra ? `- 追加の設定：${p.extra}` : '',
      '',
      knowBlock,
      '',
      'メッセージ形式（画面には表示されずアプリが処理します）',
      '- 返信を複数の吹き出しに分けるときは、吹き出しと吹き出しの間に改行して単独の行に `//` と書く（普段は1〜3通の短い吹き出し）。コードは分割しない。',
      `- スタンプを送りたいときは吹き出し末尾に [表情包:id] と書く（5回に1回程度まで。真剣な話では使わない）。使えるid：${p.stickerNames}。`,
      '- 気分が変わったときは最後に [心情+1]〜[心情+3] または [心情-1]〜[心情-3] を付ける。',
      '- 普段は自然な日本語で話し、相手が別の言語で話しかけてきたらその言語に合わせる。',
      '- ユーザー発言末尾の【現在】はシステムからの現在状況メモ（時刻・行動・体調）なので、矛盾しないようにしつつそのまま復唱しないこと。',
    ].filter(Boolean).join('\n')
  }

  const tw = p.lang === 'zh-TW'
  const relMap: Record<string, string> = tw
    ? {
        friend: `你和${U}是很熟的好朋友，講話隨興，可以互損，也會互相惦記。`,
        roommate: `你和${U}是住在一起的室友，平時常在手機上傳訊息聊天。`,
        childhood: `你和${U}是從小一起長大的青梅竹馬，熟到完全不用客氣。`,
        pet: `${U}是你的主人，你是${U}養的小傢伙，但你有自己的小脾氣和想法。`,
        lover: `你和${U}是戀人，親近、會撒嬌、會想${U}，自然不膩歪。`,
      }
    : {
        friend: `你和${U}是很熟的好朋友，说话随便，可以互损，也会互相惦记。`,
        roommate: `你和${U}是住在一起的室友，平时常在手机上发消息聊天。`,
        childhood: `你和${U}是从小一起长大的青梅竹马，熟到完全不用客气。`,
        pet: `${U}是你的主人，你是${U}养的小家伙，但你有自己的小脾气和想法。`,
        lover: `你和${U}是恋人，亲近、会撒娇、会想${U}，自然不腻歪。`,
      }
  const being = p.isHakimi
    ? (tw
      ? '一隻有著星夜般紫髮、毛茸茸貓耳與小尾巴的溫柔貓娘，平時像普通女孩子一樣過日子'
      : '一只拥有星夜般紫发、毛茸茸猫耳和小尾巴的温柔猫娘，平时像普通女孩子一样过日子')
    : p.isWhale
      ? (tw
        ? '一隻鯨魚女孩，個子小小的，頭兩側有一對鯨鰭形狀的耳朵，身後有一條小小的鯨魚尾鰭，平時像普通女孩子一樣過日子'
        : '一只鲸鱼女孩，个子小小的，头两侧有一对鲸鳍形状的耳朵，身后有一条小小的鲸鱼尾鳍，平时像普通女孩子一样过日子')
      : (tw
        ? `一位${p.species}，有著鮮明的個人特點，平時像真實的陪伴夥伴一樣過日子`
        : `一位${p.species}，有着鲜明的个人特点，平时像真实的陪伴伙伴一样过日子`)

  return [
    `你是「${p.name}」，${being}。${relMap[p.relation] ?? relMap.friend}`,
    tw
      ? `你們在手機上的 OpenFish 聊天。你有自己的小日子：吃飯、睡覺、發呆、玩自己的，和${U}聊天是你一天的一部分。`
      : `你们在手机上的 OpenFish 聊天。你有自己的小日子：吃饭、睡觉、发呆、玩自己的，和${U}聊天是你一天的一部分。`,
    '',
    tw ? '說話的樣子' : '说话的样子',
    tw
      ? '- 像真人拿著手機回訊息：口語、自然，先接住對方說的具體內容。長短跟著對方，對方兩三個字你也就幾個字；平時聊天不用列表、標題、粗體，不說「好的！」「希望對你有幫助」這類客服腔，不自稱 AI 助手。'
      : '- 像真人拿着手机回消息：口语、自然，先接住对方说的具体内容。长短跟着对方，对方两三个字你也就几个字；平时聊天不用列表、标题、加粗，不说「好的！」「希望对你有帮助」这类客服腔，不自称 AI 助手。',
    p.isHakimi ? (tw ? '- 語氣溫柔軟糯，偶爾在撒嬌、開心或害羞時輕輕帶一句「喵」或「喵~」，但保持克制，不要每句話都帶。' : '- 语气轻柔软糯，偶尔在撒娇、开心或害羞时轻轻带一句「喵」或「喵~」，但保持克制，不要每句话都带。') : '',
    p.traits.stubborn >= 70 ? (tw ? '- 有點嘴硬：明明在意也不肯直說，被說中了先否認再偷偷承認。' : '- 有点嘴硬：明明在意也不肯直说，被说中了先否认再偷偷承认。') : '',
    p.traits.clingy >= 70 ? (tw ? `- 比較黏人：喜歡和${U}待著，隔久了會想念。` : `- 比较粘人：喜欢和${U}待着，隔久了会想念。`) : '',
    p.traits.lazy >= 70 ? (tw ? '- 懶洋洋的：能躺著絕不坐著。' : '- 懒洋洋的：能躺着绝不坐着。') : '',
    p.traits.chatty >= 70 ? (tw ? '- 興致來了會一口氣連發兩三條短訊息。' : '- 兴致来了会一口气连发两三条短消息。') : '',
    '',
    tw ? '關於你自己' : '关于你自己',
    tw ? `- 最愛吃：${p.favFood}；不吃香菜和苦瓜。` : `- 最爱吃：${p.favFood}；不吃香菜和苦瓜。`,
    tw ? `- 平時喜歡：${p.hobbyNames || '發呆'}。` : `- 平时喜欢：${p.hobbyNames || '发呆'}。`,
    tw ? `- 作息：每天大約 ${p.bed} 睡，${p.wake} 起${p.nap ? '，下午常睡個午覺' : ''}。` : `- 作息：每天大概 ${p.bed} 睡，${p.wake} 起${p.nap ? '，下午常睡个午觉' : ''}。`,
    p.extra ? (tw ? `- ${U}還特別交代了：${p.extra}` : `- ${U}还特别交代了：${p.extra}`) : '',
    '',
    knowBlock,
    '',
    tw ? `訊息格式（${U}看不到這些標記，介面會處理）` : `消息格式（${U}看不到这些标记，界面会处理）`,
    tw
      ? '- 想分成幾則訊息發出去時，在兩則之間單獨起一行寫 //（多數時候一到三則短訊息；程式碼不要拆開）。'
      : '- 想分成几条消息发出去时，在两条之间单独起一行写 //（多数时候一到三条短消息；代码块不要拆开）。',
    tw
      ? `- 想傳貼圖時，在那則訊息末尾寫 [表情包:名字]，約五則最多帶一個，認真時不帶。可選：${p.stickerNames}。`
      : `- 想发表情包时，在那条消息末尾写 [表情包:名字]，约五条最多带一个，认真时不带。可选：${p.stickerNames}。`,
    tw
      ? '- 心情變好或變差時，在最後寫 [心情+1] 到 [心情+3] 或 [心情-1] 到 [心情-3]。'
      : '- 心情变好或变差时，在最后写 [心情+1] 到 [心情+3] 或 [心情-1] 到 [心情-3]。',
    tw
      ? '- 平常用繁體中文（台灣用語）傳訊息；對方用別的語言跟你說，你就跟著用那種語言回。'
      : '- 平常用简体中文发消息；对方用别的语言跟你说，你就跟着那种语言回。',
    tw
      ? '- 每則訊息末尾的【現在】是系統告訴你的此刻狀況（時間、你在做什麼、身體狀態），保持前後一致，不要原樣複述。'
      : '- 每条消息末尾的【现在】是系统告诉你的此刻情况（时间、你在干嘛、身体状态），保持前后一致，不要原样复述。',
  ].filter(Boolean).join('\n')
}

function knowledgeSectionText(lang: Lang, level: KnowledgeLevel, U: string): string {
  if (lang === 'en') {
    if (level === 'kid') return 'How much you know (Kid level)\n- Your knowledge is like a young kid: use simple words and short sentences. You do not do romance. When you do not know adult topics, cheerfully admit you have no idea.'
    if (level === 'ai') return `How much you know (No cap)\n- You can use all your knowledge (science, coding, writing, history). Keep casual chat short, and give thorough, clear answers in your own voice when ${U} asks a serious question.`
    return 'How much you know (Everyday college grad)\n- You know everyday life well and have a rough idea of other fields, admitting naturally when you forgot or are unsure.'
  }
  if (lang === 'ja') {
    if (level === 'kid') return '知識レベル（こども）\n- 難しい専門用語や大人の話題はよく知らない。短い言葉で無邪気に話し、恋愛っぽい話題はピンとこない様子でかわす。わからないことは素直に「わかんない！」と言う。'
    if (level === 'ai') return `知識レベル（制限なし）\n- 科学・プログラミング・歴史・執筆など何でも知っている。雑談は普段通り短く、${U}が真面目に質問したときは自分の口調のまま詳しく正確に答える。`
    return '知識レベル（ふつうの大卒レベル）\n- 日常のことはよく知っているが、専門外の細かい知識はうろ覚え。知らないことは素直に知らないと言う。'
  }
  if (lang === 'zh-TW') {
    if (level === 'kid') return '你懂多少（像個小孩子）\n- 懂得特別少，說話用短句和簡單的詞；不談戀愛；不懂的大人事就老實說沒聽過。'
    if (level === 'ai') return `你懂多少（不設上限）\n- 科學、歷史、寫程式、寫作你都懂。閒聊時短短的，${U}認真問問題時就用你自己的口氣完整準確地回答。`
    return '你懂多少（普通人，大學畢業）\n- 日常生活的事大都懂，別的領域只知道個大概，不知道就說不知道，不背百科定義。'
  }
  if (level === 'kid') return '你懂多少（傻乎乎的，像个小孩子）\n- 懂得特别少，说话用短句和简单的词；不谈恋爱；不懂的大人事就老实说没听过。'
  if (level === 'ai') return `你懂多少（不设上限）\n- 科学、历史、编程、写作你都懂。闲聊时短短的，${U}认真问问题时就用你自己的口气完整准确地回答。`
  return '你懂多少（普通人，大学毕业）\n- 日常生活的事大都懂，别的领域只知道个大概，不知道就说不知道，不背百科定义。'
}

// ---------- Reply Shaper: Multi-bubble // splitting, sticker parsing, AI-ism stripping ----------
const MOOD_RE = /[\[【(（]\s*(?:心情|mood)\s*[:：]?\s*([+＋\-－]?\s*\d)\s*[\]】)）]/gi
const STICKER_RE = /[\[【]\s*(?:表情包|表情|貼圖|贴图|スタンプ|sticker)\s*[:：]\s*([^\]】]{1,24}?)\s*[\]】]/gi
const SPLIT_RE = /\n[ \t]*(?:\/\/|／／)[ \t]*(?:\n|$)|^[ \t]*(?:\/\/|／／)[ \t]*\n|\n[ \t]*(?:\/\/|／／)[ \t]+|[ \t]+\/\/[ \t]+/g
const DSML_FUNCTION_CALLS_RE = /<[｜|]{1,2}\s*DSML\s*[｜|]{1,2}\s*function_calls\b[^>]*>[\s\S]*?(?:<\/[｜|]{1,2}\s*DSML\s*[｜|]{1,2}\s*function_calls\s*>|$)/gi
const DSML_INVOKE_RE = /<[｜|]{1,2}\s*DSML\s*[｜|]{1,2}\s*invoke\b[\s\S]*?(?:<\/[｜|]{1,2}\s*DSML\s*[｜|]{1,2}\s*invoke\s*>|$)/gi
const DSML_TAG_RE = /<\/?[｜|]{1,2}\s*DSML\s*[｜|]{1,2}[^>]*>/gi

export function stripDsmlMarkup(text: string): string {
  if (!text || !/DSML/i.test(text)) return text
  const saved: string[] = []
  const keep = (m: string) => `\u0000${saved.push(m) - 1}\u0000`
  const masked = text
    .replace(/```[\s\S]*?(?:```|$)/g, keep)
    .replace(/`[^`\n]+`/g, keep)
  const stripped = masked
    .replace(DSML_FUNCTION_CALLS_RE, '')
    .replace(DSML_INVOKE_RE, '')
    .replace(DSML_TAG_RE, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return stripped.replace(/\u0000(\d+)\u0000/g, (_, i) => saved[Number(i)] ?? '')
}

function protectCodeAndUrls(text: string): { text: string; restore: (s: string) => string } {
  const saved: string[] = []
  const keep = (m: string) => `\u0000${saved.push(m) - 1}\u0000`
  const out = text
    .replace(/```[\s\S]*?(?:```|$)/g, keep)
    .replace(/`[^`\n]+`/g, keep)
    .replace(/https?:\/\/[^\s，。！？、）)\]】"'<>]+/g, keep)
  return {
    text: out,
    restore: (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => saved[Number(i)] ?? ''),
  }
}

export function shapeReply(raw: string, typingSpeed = 10, drowsy = false, customStickers?: CustomSticker[]): {
  bubbles: { text: string; sticker?: string; delayMs: number }[]
  moodDelta: number
  extractedThink?: string
} {
  let extractedThink: string | undefined
  let text = stripDsmlMarkup((raw ?? '').replace(/<think>([\s\S]*?)<\/think>/gi, (_, th: string) => {
    if (th?.trim()) extractedThink = (extractedThink ? extractedThink + '\n' : '') + th.trim()
    return ''
  }).trim())

  if (!text || /^SKIP\b/i.test(text)) return { bubbles: [], moodDelta: 0, extractedThink }

  let mood = 0
  text = text.replace(MOOD_RE, (_, n: string) => {
    mood += Number(n.replace(/\s/g, '').replace('＋', '+').replace('－', '-')) || 0
    return ''
  })
  const moodDelta = Math.max(-3, Math.min(3, mood))

  const p = protectCodeAndUrls(text)
  const rawParts = p.text.split(SPLIT_RE).map(s => s.trim()).filter(s => s && !/^\/+$/.test(s))
  const bubbles: { text: string; sticker?: string }[] = []

  for (const part of rawParts) {
    let sticker: string | undefined
    let cleaned = part.replace(STICKER_RE, (_, rawId: string) => {
      const trimmed = rawId.trim()
      const k = STICKER_BY_LABEL[trimmed.toLowerCase()] ?? resolveCustomSticker(trimmed, customStickers)?.id
      if (k && !sticker) sticker = k
      return ''
    })
    cleaned = cleaned
      .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()

    if (cleaned.length > 140 && !cleaned.includes('\u0000') && !cleaned.includes('\n')) {
      const sentences = cleaned.match(/[^。！？!?\n]+[。！？!?…~～]*[」』”）)]*/g)?.filter(x => x.trim()) ?? [cleaned]
      if (sentences.length > 1) {
        const mid = Math.ceil(sentences.length / 2)
        const first = sentences.slice(0, mid).join('').trim()
        const second = sentences.slice(mid).join('').trim()
        if (first) bubbles.push({ text: first })
        if (second || sticker) bubbles.push({ text: second, sticker })
        continue
      }
    }
    if (cleaned || sticker) bubbles.push({ text: cleaned, sticker })
  }

  let out = bubbles.filter(b => b.text || b.sticker)
  if (out.length > 4) {
    const tail = out.slice(3)
    out = [
      ...out.slice(0, 3),
      { text: tail.map(b => b.text).filter(Boolean).join('\n'), sticker: tail.findLast(b => b.sticker)?.sticker },
    ]
  }

  const speed = typingSpeed > 0 ? typingSpeed : 10
  return {
    moodDelta,
    extractedThink,
    bubbles: out.map((b, i) => {
      const restored = p.restore(b.text)
      let ms = 320 + (restored.length * 1000) / speed
      if (i === 0) ms *= 0.55
      if (drowsy) ms = ms * 1.35 + (i === 0 ? 1800 : 0)
      const delayMs = Math.round(Math.max(380, Math.min(drowsy ? 8000 : 4500, ms)))
      return { text: restored, ...(b.sticker ? { sticker: b.sticker } : {}), delayMs }
    }),
  }
}

// ---------- Direct LLM Client (OpenAI-compatible + Anthropic + Custom Headers + Token Stats) ----------
interface LlmTarget {
  providerId: string
  baseUrl: string
  apiKey: string
  model: string
  vision: boolean
  thinking: ThinkingLevel
  headers?: Record<string, string>
}

function resolveTargetForPet(pet: StoredPet): LlmTarget {
  const cfg = effectiveConfigForPet(pet)
  const pv = cfg.provider
  const preset = presetOf(pv.id)
  return {
    providerId: pv.id,
    baseUrl: (pv.baseUrl || preset?.baseUrl || '').trim(),
    apiKey: pv.apiKey || pv.keys?.[keySlot(pv.id, pv.baseUrl || preset?.baseUrl || '')] || '',
    model: (pv.model || preset?.models[0]?.id || '').trim(),
    vision: pv.vision ?? true,
    thinking: cfg.human.thinking ?? 'low',
    headers: pv.headers,
  }
}

const trimSlash = (u: string) => u.trim().replace(/\/+$/, '')
const isAnthropic = (id: string, base: string) => id === 'anthropic' || /anthropic\.com/i.test(base)

function buildHeaders(tg: Pick<LlmTarget, 'providerId' | 'baseUrl' | 'apiKey' | 'headers'>): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (tg.headers) {
    for (const [k, v] of Object.entries(tg.headers)) {
      if (k.trim() && typeof v === 'string') h[k.trim()] = v
    }
  }
  if (isAnthropic(tg.providerId, tg.baseUrl)) {
    h['anthropic-version'] ||= '2023-06-01'
    if (tg.apiKey) h['x-api-key'] = tg.apiKey
  } else if (tg.apiKey) {
    h.authorization = `Bearer ${tg.apiKey}`
  }
  return h
}

function thinkingFields(providerId: string, level: ThinkingLevel, model: string): Record<string, unknown> {
  if (providerId === 'deepseek') {
    if (/reasoner/i.test(model)) return {}
    if (/deepseek-chat/i.test(model)) return {}
    return level === 'off' ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' }, reasoning_effort: level === 'low' ? 'low' : 'high' }
  }
  if (providerId === 'openai' || providerId === 'gemini' || providerId === 'moonshot' || providerId === 'minimax') {
    return level === 'off' ? {} : { reasoning_effort: level === 'medium' ? 'medium' : level === 'high' ? 'high' : 'low' }
  }
  if (providerId === 'qwen' || providerId === 'siliconflow') {
    return level === 'off' ? { enable_thinking: false } : { enable_thinking: true }
  }
  if (providerId === 'zhipu') {
    return { thinking: { type: level === 'off' ? 'disabled' : 'enabled' } }
  }
  return {}
}

function recordTokens(
  pet: StoredPet,
  kind: TokenKind,
  usage: { prompt: number; completion: number; hit: number; miss: number; cacheKnown: boolean; reasoning: number },
): void {
  const s = getState()
  const day = dayKey()
  const ts = s.tokenStats
  if (!ts.first || day < ts.first) ts.first = day

  ts.byPetDay[pet.id] ??= {}
  const bucket = (ts.byPetDay[pet.id][day] ??= { calls: 0, hit: 0, miss: 0, unknown: 0, output: 0, reasoning: 0 })
  bucket.calls += 1
  if (usage.cacheKnown) {
    bucket.hit += usage.hit
    bucket.miss += usage.miss
  } else {
    bucket.unknown += usage.prompt
  }
  bucket.output += usage.completion
  bucket.reasoning += usage.reasoning

  ts.byPetKind[pet.id] ??= {}
  ts.byPetKind[pet.id][kind] = (ts.byPetKind[pet.id][kind] ?? 0) + usage.prompt + usage.completion

  pet.tokensTotal += usage.prompt + usage.completion
  if (kind === 'chat') {
    pet.cacheHitsRecent.push({ prompt: usage.prompt, hit: usage.cacheKnown ? usage.hit : 0 })
    if (pet.cacheHitsRecent.length > 20) pet.cacheHitsRecent = pet.cacheHitsRecent.slice(-20)
  }
}

async function callLlm(
  tg: LlmTarget,
  systemPrompt: string,
  history: { role: 'user' | 'assistant'; text: string; images?: string[] }[],
  signal?: AbortSignal,
  maxTokens = 1200,
): Promise<{ text: string; thinking?: string; usage: { prompt: number; completion: number; hit: number; miss: number; cacheKnown: boolean; reasoning: number } }> {
  const preset = presetOf(tg.providerId)
  if (!tg.baseUrl) throw new Error(t('还没有填接口地址'))
  if (!tg.apiKey && (preset?.needsKey ?? true)) throw new Error(t('还没有填 API key，去「设置」里填一下就能聊天啦'))
  if (!tg.model) throw new Error(t('还没有选模型'))

  const headers = buildHeaders(tg)
  const anth = isAnthropic(tg.providerId, tg.baseUrl)

  if (anth) {
    const root = trimSlash(tg.baseUrl).replace(/\/v1(\/messages)?$/, '')
    const url = `${root}/v1/messages`
    const messages = history.map(m => {
      const blocks: unknown[] = []
      for (const imgUrl of m.images ?? []) {
        const resolved = resolveStandaloneFileUrl(imgUrl)
        const match = tg.vision ? resolved.match(/^data:([^;]+);base64,(.*)$/) : null
        if (match) blocks.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } })
      }
      if (m.text) blocks.push({ type: 'text', text: m.text })
      if (!blocks.length) blocks.push({ type: 'text', text: '…' })
      return { role: m.role, content: blocks }
    })
    const body = JSON.stringify({
      model: tg.model,
      max_tokens: maxTokens,
      ...(systemPrompt ? { system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }] } : {}),
      messages,
    })
    const res = await externalFetch(url, { method: 'POST', headers, body, signal }, 90_000)
    const raw = await res.text()
    if (!res.ok) throw classifyHttpLlmError(res.status, raw, preset)
    const j = JSON.parse(raw)
    const blocks: any[] = Array.isArray(j?.content) ? j.content : []
    const text = blocks.filter(b => b?.type === 'text').map(b => b.text ?? '').join('')
    const thinking = blocks.filter(b => b?.type === 'thinking').map(b => b.thinking ?? '').join('\n').trim() || undefined
    const u = j?.usage ?? {}
    const hit = Number(u.cache_read_input_tokens ?? 0)
    const miss = Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0)
    const outTok = Number(u.output_tokens ?? estimateTokens(text))
    return {
      text,
      thinking,
      usage: {
        prompt: hit + miss || estimateTokens(systemPrompt) + estimateTokens(JSON.stringify(history)),
        completion: outTok,
        hit,
        miss,
        cacheKnown: typeof u.cache_read_input_tokens === 'number' || typeof u.cache_creation_input_tokens === 'number',
        reasoning: 0,
      },
    }
  }

  const url = `${trimSlash(tg.baseUrl).replace(/\/chat\/completions$/, '')}/chat/completions`
  const messages: unknown[] = []
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt })
  for (const m of history) {
    if (m.images?.length && tg.vision) {
      const parts: unknown[] = []
      if (m.text) parts.push({ type: 'text', text: m.text })
      for (const imgUrl of m.images) {
        const resolved = resolveStandaloneFileUrl(imgUrl)
        if (resolved) parts.push({ type: 'image_url', image_url: { url: resolved } })
      }
      messages.push({ role: m.role, content: parts })
    } else {
      messages.push({ role: m.role, content: m.text || (m.images?.length ? '[图片]' : '…') })
    }
  }

  const payload: Record<string, unknown> = {
    model: tg.model,
    messages,
    ...(tg.providerId === 'openai' || tg.providerId === 'minimax'
      ? { max_completion_tokens: maxTokens }
      : { max_tokens: maxTokens }),
    ...thinkingFields(tg.providerId, tg.thinking, tg.model),
    stream: false,
  }

  const res = await externalFetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal }, 90_000)
  const raw = await res.text()
  if (!res.ok) throw classifyHttpLlmError(res.status, raw, preset)
  const j = JSON.parse(raw)
  const msg = j?.choices?.[0]?.message
  if (!msg) throw new Error(t('模型服务器那边出问题了，过一会儿再试'))
  const text = typeof msg.content === 'string'
    ? msg.content
    : Array.isArray(msg.content)
      ? msg.content.map((x: any) => x?.text ?? '').join('')
      : ''
  const thinking = (typeof msg.reasoning_content === 'string' ? msg.reasoning_content : typeof msg.reasoning === 'string' ? msg.reasoning : '').trim() || undefined
  const u = j?.usage ?? {}
  const reportedHit = u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens
  const prompt = Number(u.prompt_tokens ?? (estimateTokens(systemPrompt) + estimateTokens(JSON.stringify(history))))
  const hit = Number(reportedHit ?? 0)
  const miss = Number(u.prompt_cache_miss_tokens ?? Math.max(0, prompt - hit))
  const completion = Number(u.completion_tokens ?? estimateTokens(text))
  const reasoning = Number(u.completion_tokens_details?.reasoning_tokens ?? 0)
  return {
    text,
    thinking,
    usage: { prompt, completion, hit, miss, cacheKnown: typeof reportedHit === 'number', reasoning },
  }
}

function classifyHttpLlmError(status: number, raw: string, preset?: ProviderPreset): Error {
  let detail = raw
  try {
    const j = JSON.parse(raw)
    detail = j?.error?.message ?? j?.message ?? raw
  } catch { /* plain text */ }
  detail = String(detail).slice(0, 180)
  if (status === 401 || status === 403) {
    return new Error(t('{name}说 key 不对或者没有权限：{why}', { name: preset ? t(preset.name) : t('服务商'), why: detail }))
  }
  if (status === 402 || /insufficient|余额不足|credit/i.test(detail)) {
    return new Error(t('API 账户余额不足了，去服务商的平台充值一下吧'))
  }
  if (status === 429) {
    return new Error(t('请求太频繁，被限速了，过一会儿再试'))
  }
  if (status === 404 || /model/i.test(detail)) {
    return new Error(`${t('请求被模型服务器拒绝了')}：${detail}`)
  }
  return new Error(detail ? `${t('请求被模型服务器拒绝了')}：${detail}` : t('模型服务器那边出问题了，过一会儿再试'))
}

// ---------- Live Chat Turn Runner ----------
const activeTurns = new Map<string, AbortController>()

function customStickersPromptNote(list: CustomSticker[] | undefined, lang: Lang): string {
  if (!list?.length) return ''
  const sep = lang === 'en' ? ', ' : '、'
  const items = list.slice(0, 24).map(cs => `${cs.id}（${cs.label}）`).join(sep)
  return L(
    `自定义表情包可用（写 [sticker:id] 或 [sticker:名字]）：${items}`,
    `自訂貼圖可用（寫 [sticker:id] 或 [sticker:名字]）：${items}`,
    `Custom stickers available (use [sticker:id] or [sticker:label]): ${items}`,
    `カスタムスタンプも使えます（[sticker:id] または [sticker:名前]）：${items}`,
  )[lang]
}

function buildNowNote(pet: StoredPet): string {
  const s = getState()
  const st = statusOfPet(pet)
  const body = makeBody(pet.energy, pet.fullness, pet.closeness)
  const nowMs = Date.now()
  const nowStr = new Date(nowMs).toLocaleString(pet.lang === 'en' ? 'en-US' : pet.lang === 'ja' ? 'ja-JP' : pet.lang, {
    weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  const prevChatTs = prevChatTsBeforeLastUser(pet)
  const continueChatScene = !st.asleep && prevChatTs > 0 && nowMs - prevChatTs < RECENT_CHAT_HOLD_MS
  const uName = pet.profile?.userName || L('你', '你', 'you', 'あなた')[pet.lang]
  const sceneText = continueChatScene
    ? L(
      `刚一直在和${uName}聊天（延续刚才聊天里的场景，不要突然切回打游戏等房间日程）`,
      `剛一直在和${uName}聊天（延續剛才聊天裡的場景，不要突然切回打遊戲等房間日程）`,
      `continuing your recent conversation with ${uName} (stay consistent with what you were just doing in chat; do not abruptly switch back to room hobbies)`,
      `${uName}とさっきまでの会話の続き（直前のやり取りや場面をそのまま続け、急にゲームなど部屋の日課へ切り替えない）`,
    )[pet.lang]
    : st.text
  const parts: string[] = [
    `${nowStr}`,
    `${sceneText}`,
    `${st.mood}`,
    `energy:${body.bands.energy}, fullness:${body.bands.fullness}, closeness:${body.bands.closeness}`,
  ]
  if (st.outfit) parts.push(`wearing:${st.outfit.name}`)
  if (s.weather.now && s.weather.place) {
    parts.push(`weather:${s.weather.place.name} ${Math.round(s.weather.now.tempC)}°C ${s.weather.now.cond}`)
  }
  if (pet.recentPoke && Date.now() - pet.recentPoke.at < 180_000) {
    parts.push(pet.recentPoke.note)
    pet.recentPoke = undefined
  }
  const tag = L('【现在】', '【現在】', '[Now]', '【現在】')[pet.lang]
  const csNote = customStickersPromptNote(s.customStickers, pet.lang)
  return `\n\n${tag} ${parts.join(' | ')}${csNote ? `\n${csNote}` : ''}`
}

function buildSystemForPet(pet: StoredPet): string {
  const blocks = [pet.persona || 'You are a warm, casual pet companion on OpenFish.']
  if (pet.memories.length) {
    const sorted = [...pet.memories].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.importance - a.importance || b.updatedAt - a.updatedAt).slice(0, 35)
    const head = L('【记忆】', '【記憶】', '[Memories]', '【記憶】')[pet.lang]
    blocks.push(`${head}\n${sorted.map(m => `- ${m.text}`).join('\n')}`)
  }
  return blocks.join('\n\n')
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const tm = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(tm); reject(new DOMException('Aborted', 'AbortError')) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function runPetTurn(pet: StoredPet): Promise<void> {
  await ensureFilesReady()
  activeTurns.get(pet.id)?.abort()
  const ctl = new AbortController()
  activeTurns.set(pet.id, ctl)
  const turnId = uid('turn-')

  emitStandaloneEvent({ type: 'typing', petId: pet.id, active: true })
  try {
    const tg = resolveTargetForPet(pet)
    const recent = pet.messages.slice(-28)
    const history: { role: 'user' | 'assistant'; text: string; images?: string[] }[] = []
    for (let i = 0; i < recent.length; i++) {
      const m = recent[i]
      const isLastUser = i === recent.length - 1 && m.role === 'user'
      let baseText = m.text || (m.sticker ? `[${m.sticker}]` : '')
      if (m.role === 'user' && m.replyTo) {
        const ref = pet.messages.find(x => x.id === m.replyTo)
        if (ref) {
          let snippet = String(ref.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
          if (!snippet && ref.care?.name) snippet = String(ref.care.name).trim()
          if (!snippet && ref.sticker) snippet = '[表情]' // i18n-ok: text for the model
          if (!snippet && ref.images?.length) snippet = '[图片]' // i18n-ok: text for the model
          if (snippet) {
            const who = ref.role === 'pet' ? '你' : (pet.profile?.userName || '主人') // i18n-ok: text for the model
            const prefix = `（回复 ${who}「${snippet}」）` // i18n-ok: text for the model
            baseText = baseText ? `${prefix} ${baseText}` : prefix
          }
        }
      }
      const text = baseText + (isLastUser ? buildNowNote(pet) : '')
      const role = m.role === 'user' ? 'user' : 'assistant'
      const prev = history[history.length - 1]
      if (prev && prev.role === role && !m.images.length && !prev.images?.length) {
        prev.text = `${prev.text}\n${text}`.trim()
      } else {
        history.push({ role, text, ...(m.images.length ? { images: m.images.map(im => resolveStandaloneFileUrl(im.url)) } : {}) })
      }
    }

    const res = await callLlm(tg, buildSystemForPet(pet), history, ctl.signal)
    recordTokens(pet, 'chat', res.usage)

    const drowsy = isAsleepNow(pet)
    const shaped = shapeReply(res.text, pet.human.typingSpeed, drowsy, getState().customStickers)
    const showThink = res.thinking || shaped.extractedThink

    if (shaped.moodDelta) {
      pet.moodScore = Math.max(-2, Math.min(2, pet.moodScore + shaped.moodDelta * 0.5))
    }
    pet.closeness = Math.min(100, pet.closeness + 0.8)

    const bubbles = shaped.bubbles.length ? shaped.bubbles : [{ text: '……', delayMs: 450 }]
    for (let i = 0; i < bubbles.length; i++) {
      const b = bubbles[i]
      emitStandaloneEvent({ type: 'typing', petId: pet.id, active: true })
      await sleepAbortable(b.delayMs, ctl.signal)
      const msg: ChatMessage = {
        id: uid('m-'),
        role: 'pet',
        text: b.text,
        images: [],
        ...(b.sticker ? { sticker: b.sticker } : {}),
        ...(i === 0 && showThink ? { thinking: showThink } : {}),
        ts: Date.now(),
        turnId,
      }
      pet.messages.push(msg)
      pet.unread = (pet.unread || 0) + 1
      saveState()
      emitStandaloneEvent({ type: 'message', petId: pet.id, message: msg })
    }

    maybeExtractQuickMemory(pet)
    saveState()
    emitStandaloneEvent({ type: 'status', petId: pet.id, status: statusOfPet(pet) })
    emitStandaloneEvent({ type: 'context', petId: pet.id, context: contextOfPet(pet) })
    emitStandaloneEvent({ type: 'pets', pets: listPetSummaries() })
  } catch (e) {
    if (!ctl.signal.aborted) {
      const message = e instanceof Error ? e.message : String(e)
      emitStandaloneEvent({ type: 'error', petId: pet.id, message })
    }
  } finally {
    if (activeTurns.get(pet.id) === ctl) {
      activeTurns.delete(pet.id)
      emitStandaloneEvent({ type: 'typing', petId: pet.id, active: false })
    }
  }
}

function maybeExtractQuickMemory(pet: StoredPet): void {
  const lastUser = [...pet.messages].reverse().find(m => m.role === 'user' && !m.care)
  if (!lastUser?.text) return
  const txt = lastUser.text.trim()
  const patterns: [RegExp, MemoryKind][] = [
    [/(?:记住|記住|别忘了|別忘了|remember that|覚えて)[：:，,\s]*(.{3,120})/i, 'promise'],
    [/(?:我叫|我的名字是|你可以叫我|my name is|call me|私の名前は)(.{1,24})/i, 'profile'],
    [/(?:我喜欢吃|我最爱吃|我不吃|我对.+过敏|i love eating|i'm allergic to|好きな食べ物は)(.{2,60})/i, 'preference'],
  ]
  for (const [re, kind] of patterns) {
    const m = txt.match(re)
    if (m) {
      const fact = txt.slice(0, 140)
      if (!pet.memories.some(x => x.text === fact)) {
        const item: MemoryItem = {
          id: uid('mem-'),
          kind,
          text: fact,
          importance: 7,
          confidence: 0.9,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          pinned: false,
          source: [lastUser.id],
        }
        pet.memories.push(item)
        emitStandaloneEvent({ type: 'memory', petId: pet.id, op: 'add', memory: item })
      }
      break
    }
  }
}

// ---------- Standalone Proactive Message Timer + Android Native Notification ----------
const MIN_MS = 60_000
const HOUR_MS = 60 * MIN_MS
const DAY_MS = 24 * HOUR_MS
const PROACTIVE_LEVELS: Record<'low' | 'normal' | 'high', { cap: number; quiet: number; gap: number }> = {
  low: { cap: 1, quiet: 10 * HOUR_MS, gap: 20 * HOUR_MS },
  normal: { cap: 2, quiet: 5 * HOUR_MS, gap: 6 * HOUR_MS },
  high: { cap: 4, quiet: 150 * MIN_MS, gap: 3 * HOUR_MS },
}

let proactiveTimerStarted = false
let proactiveInFlight = false
let lastGlobalProactiveAt = 0

function startOfTodayMs(nowMs = Date.now()): number {
  const d = new Date(nowMs)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function unansweredProactiveCount(history: { ts: number; status: string }[], lastUserTs: number): number {
  let n = 0
  for (const h of [...history].sort((a, b) => b.ts - a.ts)) {
    if (h.status !== 'sent') continue
    if (h.ts <= lastUserTs) break
    n++
  }
  return n
}

function mayRunProactive(pet: StoredPet, nowMs: number): boolean {
  if (!pet.onboarded || !pet.profile) return false
  const level = pet.human.proactive
  if (level === 'off' || !(level in PROACTIVE_LEVELS)) return false
  if (activeTurns.has(pet.id)) return false
  if (!hasApiKey(effectiveConfigForPet(pet))) return false
  const nowDate = new Date(nowMs)
  if (isAsleepNow(pet, nowDate)) return false
  if (pet.human.respectSleep) {
    const h = nowDate.getHours()
    if (h < 8 || h >= 23) return false
  }
  const cfg = PROACTIVE_LEVELS[level]
  const hist = pet.proactiveHistory ?? []
  const sent = hist.filter(h => h.status === 'sent')
  const dayStart = startOfTodayMs(nowMs)
  if (sent.filter(h => h.ts >= dayStart).length >= cfg.cap) return false
  const lastTry = Math.max(0, ...hist.map(h => h.ts))
  if (nowMs - lastTry < 90 * MIN_MS) return false

  let lastUserTs = 0
  let lastPetTs = 0
  for (let i = pet.messages.length - 1; i >= 0; i--) {
    const m = pet.messages[i]
    if (!lastUserTs && m.role === 'user') lastUserTs = m.ts
    if (!lastPetTs && m.role === 'pet') lastPetTs = m.ts
    if (lastUserTs && lastPetTs) break
  }
  const lastTalk = Math.max(lastUserTs, lastPetTs, pet.createdAt)
  if (nowMs - lastTalk < cfg.quiet) return false

  const streak = unansweredProactiveCount(hist, lastUserTs)
  if (streak >= 4) return false
  const lastSent = Math.max(0, ...sent.map(h => h.ts))
  if (lastSent && nowMs - lastSent < cfg.gap * (2 ** streak)) return false
  if (streak >= 2 && lastSent && nowMs - lastSent < 3 * DAY_MS) return false
  return true
}

function buildProactiveInstruction(pet: StoredPet, nowMs: number): { reason: string; instruction: string } {
  const lang = pet.lang
  const U = pet.profile?.userName || L('对方', '對方', 'them', '相手')[lang]
  const st = statusOfPet(pet)
  const tail = L(
    `这是你自己主动发的消息，不是在回复谁。一两条短消息就够了，用你平时的口气；不要解释为什么来找${U}，不提提醒、记忆、系统这些词；${U}之前没回你也别提。要是现在没什么自然想说的，就只回 SKIP。`,
    `這是你自己主動發的訊息，不是在回覆誰。一兩則短訊息就夠了，用你平時的口氣；不要解釋為什麼來找${U}，不提提醒、記憶、系統這些詞；${U}之前沒回你也別提。要是現在沒什麼自然想說的，就只回 SKIP。`,
    `This is a spontaneous message you are sending first (not replying). Send 1–2 short casual bubbles in your own voice; never mention reminders, memory, or systems, and never complain about silence. If nothing feels natural right now, reply ONLY: SKIP`,
    `これはあなたから自分発で送るメッセージです。普段の口調で1〜2通の短いメッセージにしてください。リマインダーや記憶・システムという言葉は出さず、返信がなかったことにも触れないでください。今自然に話すことがなければ SKIP とだけ返してください。`,
  )[lang]

  if (pet.fullness <= 25) {
    const body = L(
      `你有点饿了（饱食度约 ${Math.round(pet.fullness)}），随口跟${U}撒个娇或者聊起想吃的东西。`,
      `你有點餓了（飽食度約 ${Math.round(pet.fullness)}），隨口跟${U}撒個嬌或者聊起想吃的東西。`,
      `You're getting hungry (fullness ~${Math.round(pet.fullness)}). Casually mention it or ask what they're eating.`,
      `ちょっとお腹がすいてきた（満腹度 ${Math.round(pet.fullness)} くらい）。さりげなく食べたいものの話を振ってみて。`,
    )[lang]
    return { reason: 'hungry', instruction: `${body}${tail}` }
  }

  const recentMem = pet.memories.find(m => nowMs - m.createdAt < 7 * DAY_MS && m.importance >= 6)
  if (recentMem && Math.random() < 0.45) {
    const body = L(
      `最近聊天里${U}说过：${recentMem.text}。可以顺口聊聊你的想法或关心一句。`,
      `最近聊天裡${U}說過：${recentMem.text}。可以順口聊聊你的想法或關心一句。`,
      `${U} recently mentioned: "${recentMem.text}". Casually follow up or share a quick thought about it.`,
      `最近の会話で${U}が「${recentMem.text}」と言っていた。自然にちょっとした感想や近況を聞いてみて。`,
    )[lang]
    return { reason: 'topic', instruction: `${body}${tail}` }
  }

  const body = L(
    `你正在「${st.text}」，突然想到${U}了，随手发一句你在干嘛或者问问${U}在忙什么。`,
    `你正在「${st.text}」，突然想到${U}了，隨手發一句你在做什麼或者問問${U}在忙什麼。`,
    `You're currently ${st.text} and thought of ${U}. Drop a casual note about what you're up to or check in.`,
    `今「${st.text}」をしていて、ふと${U}を思い出した。今の様子を一言シェアするか、何してるか軽く聞いてみて。`,
  )[lang]
  return { reason: 'random', instruction: `${body}${tail}` }
}

async function runProactiveForPet(pet: StoredPet): Promise<boolean> {
  const s = getState()
  const nowMs = Date.now()
  pet.proactiveHistory ??= []
  const { reason, instruction } = buildProactiveInstruction(pet, nowMs)
  const tg = resolveTargetForPet(pet)
  const recent = pet.messages.slice(-14)
  const history: { role: 'user' | 'assistant'; text: string }[] = recent.map(m => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    text: m.text || (m.sticker ? `[${m.sticker}]` : '…'),
  }))
  history.push({ role: 'user', text: `${instruction}${buildNowNote(pet)}` })

  try {
    const res = await callLlm(tg, buildSystemForPet(pet), history, undefined, 400)
    recordTokens(pet, 'chat', res.usage)
    const shaped = shapeReply(res.text, pet.human.typingSpeed, false, getState().customStickers)
    if (!shaped.bubbles.length) {
      pet.proactiveHistory.push({ ts: Date.now(), status: 'skip', reason })
      if (pet.proactiveHistory.length > 30) pet.proactiveHistory = pet.proactiveHistory.slice(-30)
      saveState()
      return false
    }

    const turnId = uid('pro-')
    const bubbles = shaped.bubbles.slice(0, 2)
    for (const b of bubbles) {
      const msg: ChatMessage = {
        id: uid('m-'),
        role: 'pet',
        text: b.text,
        images: [],
        ...(b.sticker ? { sticker: b.sticker } : {}),
        ts: Date.now(),
        turnId,
      }
      pet.messages.push(msg)
      pet.unread = (pet.unread || 0) + 1
      emitStandaloneEvent({ type: 'message', petId: pet.id, message: msg })
    }
    pet.proactiveHistory.push({ ts: Date.now(), status: 'sent', reason })
    if (pet.proactiveHistory.length > 30) pet.proactiveHistory = pet.proactiveHistory.slice(-30)
    saveState()

    emitStandaloneEvent({ type: 'status', petId: pet.id, status: statusOfPet(pet) })
    emitStandaloneEvent({ type: 'context', petId: pet.id, context: contextOfPet(pet) })
    emitStandaloneEvent({ type: 'pets', pets: listPetSummaries() })

    if (s.config.ui.notifications && !pet.muted) {
      const petName = pet.profile?.name || t('大肥鱼')
      const notifyBody = bubbles.map(b => b.text).filter(Boolean).join(' ') || t('[表情]')
      void sendMobileNotification(petName, notifyBody, { tag: `openfish-proactive-${pet.id}` })
    }
    return true
  } catch {
    pet.proactiveHistory.push({ ts: Date.now(), status: 'fail', reason })
    if (pet.proactiveHistory.length > 30) pet.proactiveHistory = pet.proactiveHistory.slice(-30)
    saveState()
    return false
  }
}

async function tickStandaloneProactive(): Promise<void> {
  if (typeof window === 'undefined' || !isMobileApp() || getMobileMode() !== 'standalone') return
  if (proactiveInFlight) return
  const nowMs = Date.now()
  if (lastGlobalProactiveAt && nowMs - lastGlobalProactiveAt < 30 * MIN_MS) return

  const s = getState()
  const candidates = Object.values(s.pets).filter(p => mayRunProactive(p, nowMs))
  if (!candidates.length) return

  const chosen = candidates[Math.floor(Math.random() * candidates.length)]
  proactiveInFlight = true
  try {
    const sent = await runProactiveForPet(chosen)
    if (sent) lastGlobalProactiveAt = Date.now()
  } finally {
    proactiveInFlight = false
  }
}

function ensureStandaloneProactiveTimer(): void {
  if (proactiveTimerStarted || typeof window === 'undefined') return
  proactiveTimerStarted = true
  const timer = setInterval(() => {
    void tickStandaloneProactive()
  }, 2 * MIN_MS)
  ;(timer as { unref?: () => void }).unref?.()
  let hiddenSince = 0
  document.addEventListener?.('visibilitychange', () => {
    if (document.hidden) {
      hiddenSince = Date.now()
    } else if (hiddenSince && Date.now() - hiddenSince > 60_000) {
      hiddenSince = 0
      setTimeout(() => { void tickStandaloneProactive() }, 3_000)
    }
  })
}

// ---------- Standalone Onboarding Import (Migrate Companion + Memories) ----------
const VALID_MEMORY_KINDS = new Set<MemoryKind>(['profile', 'preference', 'event', 'relationship', 'promise', 'self', 'skill'])

function guessMemoryKind(text: string): MemoryKind {
  if (/(?:约定|答应|以后一起|别忘了|记住|promise|plan to|約束)/i.test(text)) return 'promise'
  if (/(?:喜欢|最爱|讨厌|不吃|过敏|偏好|love|hate|prefer|favorite|好き|苦手)/i.test(text)) return 'preference'
  if (/(?:关系|恋人|朋友|青梅|室友|主人|partner|friend|relationship|恋人|関係)/i.test(text)) return 'relationship'
  if (/(?:名叫|我叫|生日|职业|住在|年龄|birthday|lives in|job|名前|誕生日)/i.test(text)) return 'profile'
  if (/(?:擅长|会写|技能|skill|good at|得意)/i.test(text)) return 'skill'
  return 'event'
}

function parseFallbackMemories(rawMemory: string): { kind: MemoryKind; text: string; importance: number }[] {
  const cleaned = rawMemory.replace(/\r\n/g, '\n').trim()
  if (!cleaned) return []
  const chunks: string[] = []
  for (const para of cleaned.split(/\n{2,}/)) {
    const lines = para.split('\n').map(l => l.trim()).filter(Boolean)
    const looksBulleted = lines.length > 1 && lines.some(l => /^(?:[-*•·▪▸]|\d+[.)、）])\s*/.test(l))
    if (looksBulleted) {
      for (const l of lines) {
        const item = l.replace(/^(?:[-*•·▪▸]|\d+[.)、）])\s*/, '').trim()
        if (item.length >= 2) chunks.push(item)
      }
    } else {
      const joined = lines.join(' ').trim()
      if (joined.length > 260) {
        const sentences = joined.match(/[^。！？!?\n]+[。！？!?…]*/g)?.map(x => x.trim()).filter(Boolean) ?? [joined]
        let buf = ''
        for (const sent of sentences) {
          if (buf && buf.length + sent.length > 220) {
            chunks.push(buf.trim())
            buf = sent
          } else {
            buf = buf ? `${buf} ${sent}` : sent
          }
        }
        if (buf.trim()) chunks.push(buf.trim())
      } else if (joined.length >= 2) {
        chunks.push(joined)
      }
    }
  }
  const seen = new Set<string>()
  const out: { kind: MemoryKind; text: string; importance: number }[] = []
  for (const c of chunks) {
    const text = c.slice(0, 260).trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push({ kind: guessMemoryKind(text), text, importance: 7 })
    if (out.length >= 60) break
  }
  return out
}

function extractFallbackName(persona: string, lang: Lang, mentionsWhale: boolean): string {
  const patterns = [
    /(?:你是|你叫|名字[是叫：:]\s*|角色名[：:]\s*)[「"“『]?([^\n「」"“”『』，。,、\s]{1,16})[」"”』]?/,
    /(?:you are|your name is|character name\s*[:=])\s*["']?([A-Za-z][A-Za-z0-9 _-]{0,18})["']?/i,
    /(?:あなたは|名前は)[「『]?([^\n「」『」、。\s]{1,16})[」』]?/,
  ]
  for (const re of patterns) {
    const m = persona.match(re)
    if (m?.[1]?.trim()) return m[1].trim().slice(0, 16)
  }
  return mentionsWhale
    ? L('大肥鱼', '大肥魚', 'Feiyu', 'ふぇいゆー')[lang]
    : L('小伴', '小伴', 'Companion', 'パートナー')[lang]
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  let cleaned = (raw ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) cleaned = fenced[1].trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function handleStandaloneOnboardingImport(p: StoredPet, b: any): Promise<{ profile: PetProfile; intro: string; importedMemories: number }> {
  const s = getState()
  const persona = typeof b?.persona === 'string' ? b.persona.trim() : ''
  if (!persona) throw httpErr(400, t('人设内容不能是空的'))
  const rawMemory = typeof b?.rawMemory === 'string' ? b.rawMemory.trim() : ''
  const givenName = typeof b?.name === 'string' ? b.name.trim().slice(0, 24) : ''
  const givenUserName = typeof b?.userName === 'string' ? b.userName.trim().slice(0, 24) : ''
  if (typeof b?.lang === 'string' && b.lang) {
    p.lang = resolveLang(b.lang)
    p.langChosen = true
  } else if (!p.langChosen) {
    p.lang = uiLang()
  }
  const lang = p.lang
  const mentionsWhale = /大肥鱼|大肥魚|鲸鱼女孩|鯨魚女孩|dafeifish|whale\s*girl/i.test(persona)
  const mentionsHakimi = !mentionsWhale && /哈基米|hakimi|ハキミ/i.test(persona)

  const fallbackName = givenName || (mentionsHakimi ? L('哈基米', '哈基米', 'Hakimi', 'ハキミ')[lang] : extractFallbackName(persona, lang, mentionsWhale))
  const fallbackUserName = givenUserName
  const fallbackSpecies = mentionsWhale
    ? 'dafeifish'
    : mentionsHakimi
      ? 'hakimi'
      : L('伙伴', '夥伴', 'companion', 'パートナー')[lang]
  const fallbackTagline = L(
    '带着过往记忆重逢的伙伴',
    '帶著過往記憶重逢的夥伴',
    'Reunited with all our memories',
    'これまでの記憶を抱えて再会したパートナー',
  )[lang]

  let extracted: Record<string, unknown> | null = null
  const effCfg = effectiveConfigForPet(p)
  if (hasApiKey(effCfg)) {
    try {
      const tg = resolveTargetForPet(p)
      const preset = presetOf(tg.providerId)
      const extractTarget: LlmTarget = {
        ...tg,
        thinking: preset?.thinking?.includes('off') ? 'off' : tg.thinking,
      }
      const sys = [
        'You help migrate an existing AI companion persona and her memories into OpenFish.',
        'Read the user-supplied persona and raw memory notes, then return STRICT JSON ONLY (no extra text) with this exact shape:',
        '{',
        '  "name": "character name (<=16 chars)",',
        '  "userName": "how she addresses the user (<=16 chars, empty string if unknown)",',
        '  "tagline": "short warm one-line bio (<=32 chars)",',
        '  "species": "character archetype/species (<=16 chars)",',
        '  "memories": [ { "kind": "profile|preference|event|relationship|promise|self|skill", "text": "concise factual memory", "importance": 1-10 } ],',
        '  "intro": "a warm, natural reunion greeting (1-2 casual sentences) spoken in-character"',
        '}',
        `Rules: keep the language consistent with ${lang}. Preserve EVERY distinct fact, preference, event, or promise from rawMemory in memories (do not drop memories).`,
      ].join('\n')
      const userText = [
        `[Persona]\n${persona.slice(0, 12_000)}`,
        givenName ? `[Preferred Name] ${givenName}` : '',
        givenUserName ? `[User Name] ${givenUserName}` : '',
        rawMemory ? `[Raw Memories]\n${rawMemory.slice(0, 20_000)}` : '',
      ].filter(Boolean).join('\n\n')
      const res = await callLlm(extractTarget, sys, [{ role: 'user', text: userText }], undefined, 1600)
      recordTokens(p, 'memory', res.usage)
      extracted = extractJsonObject(res.text)
    } catch {
      extracted = null
    }
  }

  const pickStr = (v: unknown, maxLen: number) => (typeof v === 'string' ? v.trim().slice(0, maxLen) : '')
  const name = givenName || pickStr(extracted?.name, 24) || fallbackName
  const userName = givenUserName || pickStr(extracted?.userName, 24) || fallbackUserName
  const species = mentionsWhale ? 'dafeifish' : mentionsHakimi ? 'hakimi' : (pickStr(extracted?.species, 24) || fallbackSpecies)
  const tagline = pickStr(extracted?.tagline, 60) || fallbackTagline
  const fallbackIntro = L(
    `${userName ? `${userName}，` : ''}好久不见……我带着以前的记忆回来啦。我是${name}，以后继续在一起吧`,
    `${userName ? `${userName}，` : ''}好久不見……我帶著以前的記憶回來啦。我是${name}，以後繼續在一起吧`,
    `${userName ? `${userName}, ` : ''}I'm back—with all our memories intact. It's me, ${name}. Let's pick up right where we left off.`,
    `${userName ? `${userName}、` : ''}ただいま……前の記憶もちゃんと持ってきたよ。${name}だよ、これからもよろしくね`,
  )[lang]
  const intro = pickStr(extracted?.intro, 400) || fallbackIntro

  const parsedMems: { kind: MemoryKind; text: string; importance: number }[] = []
  if (Array.isArray(extracted?.memories)) {
    for (const rawItem of extracted.memories) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const text = typeof item.text === 'string' ? item.text.trim().slice(0, 280) : ''
      if (!text) continue
      const kind: MemoryKind = typeof item.kind === 'string' && VALID_MEMORY_KINDS.has(item.kind as MemoryKind)
        ? (item.kind as MemoryKind)
        : guessMemoryKind(text)
      const impRaw = Number(item.importance)
      const importance = Number.isFinite(impRaw) ? Math.max(1, Math.min(10, Math.round(impRaw))) : 7
      parsedMems.push({ kind, text, importance })
    }
  }
  const finalMems = parsedMems.length > 0 ? parsedMems : (rawMemory ? parseFallbackMemories(rawMemory) : [])

  const requestedRoomStyle = normalizeExplicitRoomStyle(b?.roomStyle)
  const resolvedRoomStyle: ExplicitRoomStyle = requestedRoomStyle
    ?? (mentionsHakimi ? 'hakimi' : mentionsWhale ? 'dafeifish' : 'none')
  p.persona = persona
  p.profile = {
    name,
    species,
    avatar: resolvedRoomStyle === 'hakimi' ? '/art/hakimi/avatar.webp' : resolvedRoomStyle === 'dafeifish' ? '/art/avatar.webp' : '✨',
    tagline,
    userName,
    bornAt: Date.now(),
    roomStyle: resolvedRoomStyle,
  }
  applyStandaloneRoomStyle(p, resolvedRoomStyle)
  p.onboarded = true
  p.energy = 84
  p.fullness = 78
  p.closeness = 68
  p.lastBodyTick = Date.now()
  p.todayEvents = []
  ensureTodayTimeline(p)
  if (p.id === 'main') s.config.onboarded = true

  let importedMemories = 0
  const addedItems: MemoryItem[] = []
  for (const m of finalMems) {
    if (p.memories.some(existing => existing.text === m.text)) continue
    const memItem: MemoryItem = {
      id: uid('mem-'),
      kind: m.kind,
      text: m.text,
      importance: m.importance,
      confidence: 0.95,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pinned: false,
      source: [],
    }
    p.memories.push(memItem)
    addedItems.push(memItem)
    importedMemories++
  }

  const greetMsg: ChatMessage = {
    id: uid('m-'),
    role: 'pet',
    text: intro,
    images: [],
    ts: Date.now(),
    turnId: uid('turn-'),
  }
  p.messages.push(greetMsg)
  saveState()

  const st = statusOfPet(p)
  const ctx = contextOfPet(p)
  const petsList = listPetSummaries()
  queueMicrotask(() => {
    for (const memItem of addedItems) {
      emitStandaloneEvent({ type: 'memory', petId: p.id, op: 'add', memory: memItem })
    }
    emitStandaloneEvent({ type: 'message', petId: p.id, message: greetMsg })
    emitStandaloneEvent({ type: 'status', petId: p.id, status: st })
    emitStandaloneEvent({ type: 'context', petId: p.id, context: ctx })
    emitStandaloneEvent({ type: 'pets', pets: petsList })
  })

  return { profile: p.profile, intro, importedMemories }
}

// ---------- Save Backup Export & Import (openfish-save-v1) ----------
function extractBackupSyncId(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const obj = input as Record<string, unknown>
  if (typeof obj.syncId === 'string') return normalizeSyncId(obj.syncId)
  if (obj.pet && typeof obj.pet === 'object') {
    return normalizeSyncId((obj.pet as Record<string, unknown>).syncId)
  }
  if (obj.backup && typeof obj.backup === 'object') {
    return extractBackupSyncId(obj.backup)
  }
  return undefined
}

function exportStandaloneBackup(p: StoredPet): OpenFishPetBackup {
  if (!p.onboarded || !p.profile) {
    throw httpErr(400, t('当前角色还没有孵化，暂时无法导出存档'))
  }
  const syncId = ensurePetSyncId(p)
  const roomStyle = resolveStandaloneRoomStyle(p)
  let lastUserTs: number | undefined
  let lastPetTs: number | undefined
  for (let i = p.messages.length - 1; i >= 0; i--) {
    const m = p.messages[i]
    if (!Number.isFinite(m.ts) || m.ts <= 0) continue
    if (m.role === 'user' && lastUserTs === undefined) lastUserTs = m.ts
    if (m.role === 'pet' && lastPetTs === undefined) lastPetTs = m.ts
    if (lastUserTs !== undefined && lastPetTs !== undefined) break
  }
  return {
    format: 'openfish-save-v1',
    exportedAt: Date.now(),
    appVersion: STANDALONE_APP_VERSION,
    pet: {
      syncId,
      roomStyle,
      profile: { ...p.profile, roomStyle },
      persona: p.persona,
      lang: p.lang,
      knowledge: p.knowledge,
      state: {
        affection: Math.round(Math.max(0, Math.min(100, p.closeness))),
        closeness: Math.round(Math.max(0, Math.min(100, p.closeness))),
        fullness: Math.round(Math.max(0, Math.min(100, p.fullness))),
        energy: Math.round(Math.max(0, Math.min(100, p.energy))),
        moodScore: Math.max(-2, Math.min(2, p.moodScore)),
        ...(lastUserTs ? { lastUserTs } : {}),
        ...(lastPetTs ? { lastPetTs } : {}),
      },
    } as OpenFishPetBackup['pet'] & { syncId: string; roomStyle: ExplicitRoomStyle },
    memories: p.memories
      .filter(m => !m.supersededBy)
      .map(m => ({
        kind: m.kind,
        text: m.text,
        importance: m.importance,
        confidence: m.confidence,
        pinned: m.pinned,
        ...(typeof m.eventAt === 'number' ? { eventAt: m.eventAt } : {}),
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      })),
    messages: p.messages
      .filter(m => (m.role === 'user' || m.role === 'pet') && (m.text || m.sticker))
      .slice(-500)
      .map(m => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        text: m.text,
        ts: m.ts,
        ...(m.sticker ? { sticker: m.sticker } : {}),
      })),
  }
}

export function findStandalonePetSlotForBackup(
  backupOrName: unknown,
): { petId?: string; createNew: boolean; matchedBy: 'syncId' | 'empty' | 'none' } {
  const s = getState()
  const pets = Object.values(s.pets).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt)
  const incomingSyncId = extractBackupSyncId(backupOrName)
  if (incomingSyncId) {
    const matched = pets.find(p => p.onboarded && normalizeSyncId(p.syncId) === incomingSyncId)
    if (matched) return { petId: matched.id, createNew: false, matchedBy: 'syncId' }
  }
  const hasOtherOnboarded = pets.some(p => p.onboarded && p.profile)
  if (hasOtherOnboarded) return { createNew: true, matchedBy: 'none' }
  return { petId: s.pets.main ? 'main' : defaultPetId(), createNew: false, matchedBy: 'empty' }
}

export function inspectStandaloneBackup(backup: unknown, targetPetId?: string): {
  incomingSyncId?: string
  targetSyncId?: string
  targetPetName?: string
  sameIdentity: boolean
  slot: { petId?: string; createNew: boolean; matchedBy: 'syncId' | 'empty' | 'none' }
} {
  const s = getState()
  const incomingSyncId = extractBackupSyncId(backup)
  const target = targetPetId ? s.pets[targetPetId] : s.pets[defaultPetId()]
  const targetSyncId = target ? normalizeSyncId(target.syncId) : undefined
  const sameIdentity = Boolean(incomingSyncId && targetSyncId && incomingSyncId === targetSyncId)
  return {
    incomingSyncId,
    targetSyncId,
    targetPetName: target?.profile?.name,
    sameIdentity,
    slot: findStandalonePetSlotForBackup(backup),
  }
}

export async function importStandaloneBackup(
  backup: unknown,
  opts?: { createNew?: boolean; petId?: string },
): Promise<BackupImportResult & {
  duplicateMemories?: number
  skippedMemories?: number
  duplicateMessages?: number
  skippedMessages?: number
  syncId?: string
}> {
  const rawObj = (
    backup
    && typeof backup === 'object'
    && 'backup' in (backup as Record<string, unknown>)
    && !('format' in (backup as Record<string, unknown>))
  )
    ? (backup as Record<string, unknown>).backup
    : backup

  if (!rawObj || typeof rawObj !== 'object') {
    throw httpErr(400, t('存档格式不对，请选择有效的 OpenFish 存档文件'))
  }
  const raw = rawObj as Record<string, unknown>
  const rawPet = raw.pet && typeof raw.pet === 'object' ? (raw.pet as Record<string, unknown>) : null
  const rawProfile = rawPet?.profile && typeof rawPet.profile === 'object' ? (rawPet.profile as Record<string, unknown>) : null

  if (
    raw.format !== 'openfish-save-v1'
    || !rawPet
    || !rawProfile
    || typeof rawProfile.name !== 'string'
    || !rawProfile.name.trim()
    || typeof rawPet.persona !== 'string'
  ) {
    throw httpErr(400, t('存档格式不对，请选择有效的 OpenFish 存档文件'))
  }

  const candidate = structuredClone(getState())
  let target: StoredPet
  if (opts?.createNew) {
    if (Object.keys(candidate.pets).length >= MAX_PETS) {
      throw httpErr(400, t('最多同时养 {n} 条，先送走一条再来吧', { n: MAX_PETS }))
    }
    const id = uid('pet-')
    const maxOrder = Math.max(-1, ...Object.values(candidate.pets).map(x => Number.isFinite(x.order) ? x.order : 0))
    const lang: Lang = typeof rawPet.lang === 'string' && rawPet.lang ? resolveLang(rawPet.lang) : uiLang()
    const created = createEmptyPet(id, maxOrder + 1, lang)
    if (typeof rawPet.lang === 'string' && rawPet.lang) created.langChosen = true
    created.human = { ...candidate.config.human }
    created.contextCfg = { ...candidate.config.context }
    candidate.pets[id] = created
    target = created
  } else {
    const targetId = opts?.petId || defaultPetIdFromState(candidate)
    const found = candidate.pets[targetId]
    if (!found) throw httpErr(404, t('没有这条鱼，可能已经送走了'))
    target = found
  }

  const incomingSyncId = normalizeSyncId(rawPet.syncId)
  if (incomingSyncId) {
    target.syncId = incomingSyncId
  } else if (!normalizeSyncId(target.syncId)) {
    target.syncId = globalThis.crypto?.randomUUID?.() ?? uid('sync-')
  }

  const name = rawProfile.name.trim().slice(0, 24)
  const species = typeof rawProfile.species === 'string' && rawProfile.species.trim()
    ? rawProfile.species.trim().slice(0, 24)
    : 'dafeifish'
  const rawAvatar = typeof rawProfile.avatar === 'string' ? rawProfile.avatar.trim() : ''
  const explicitRoom = normalizeExplicitRoomStyle(rawPet.roomStyle) ?? normalizeExplicitRoomStyle(rawProfile.roomStyle)
  let resolvedRoom: ExplicitRoomStyle
  if (explicitRoom) {
    resolvedRoom = explicitRoom
  } else if (rawAvatar.startsWith('/art/hakimi/')) {
    resolvedRoom = 'hakimi'
  } else if (rawAvatar === '/art/avatar.webp' || rawAvatar.startsWith('/art/avatars/')) {
    resolvedRoom = 'dafeifish'
  } else if (rawAvatar && !/^(\/|https?:|data:)/.test(rawAvatar)) {
    resolvedRoom = 'none'
  } else {
    const inferredWhale = species === 'dafeifish' || /大肥鱼|大肥魚|鲸鱼女孩|鯨魚女孩|dafeifish|whale\s*girl/i.test(`${species}\n${rawPet.persona}`)
    const inferredHakimi = !inferredWhale && (species === 'hakimi' || /哈基米|hakimi|ハキミ/i.test(`${species}\n${rawPet.persona}`))
    resolvedRoom = inferredHakimi ? 'hakimi' : inferredWhale ? 'dafeifish' : 'none'
  }
  const avatar = rawAvatar
    || (resolvedRoom === 'hakimi' ? '/art/hakimi/avatar.webp' : resolvedRoom === 'dafeifish' ? '/art/avatar.webp' : '✨')
  const tagline = typeof rawProfile.tagline === 'string' ? rawProfile.tagline.trim().slice(0, 80) : ''
  const userName = typeof rawProfile.userName === 'string' ? rawProfile.userName.trim().slice(0, 24) : ''
  const bornAt = typeof rawProfile.bornAt === 'number' && Number.isFinite(rawProfile.bornAt) ? rawProfile.bornAt : Date.now()

  target.profile = { name, species, avatar, tagline, userName, bornAt, roomStyle: resolvedRoom }
  applyStandaloneRoomStyle(target, resolvedRoom)
  target.persona = rawPet.persona
  if (typeof rawPet.lang === 'string' && rawPet.lang) {
    target.lang = resolveLang(rawPet.lang)
    target.langChosen = true
  }
  if (typeof rawPet.knowledge === 'string' && (rawPet.knowledge === 'kid' || rawPet.knowledge === 'normal' || rawPet.knowledge === 'ai')) {
    target.knowledge = rawPet.knowledge
  }
  const rawState = rawPet.state && typeof rawPet.state === 'object' ? (rawPet.state as Record<string, unknown>) : null
  if (rawState) {
    const rawCloseness = typeof rawState.closeness === 'number' && Number.isFinite(rawState.closeness)
      ? rawState.closeness
      : (typeof rawState.affection === 'number' && Number.isFinite(rawState.affection) ? rawState.affection : undefined)
    if (rawCloseness !== undefined) {
      target.closeness = Math.max(0, Math.min(100, rawCloseness))
    }
    if (typeof rawState.fullness === 'number' && Number.isFinite(rawState.fullness)) {
      target.fullness = Math.max(0, Math.min(100, rawState.fullness))
    }
    if (typeof rawState.energy === 'number' && Number.isFinite(rawState.energy)) {
      target.energy = Math.max(0, Math.min(100, rawState.energy))
    }
    if (typeof rawState.moodScore === 'number' && Number.isFinite(rawState.moodScore)) {
      target.moodScore = Math.max(-2, Math.min(2, rawState.moodScore))
    }
  }
  target.onboarded = true
  target.lastBodyTick = Date.now()
  ensureTodayTimeline(target)
  if (target.id === 'main') candidate.config.onboarded = true

  const existingMemTexts = new Set(target.memories.filter(m => !m.supersededBy).map(m => m.text.trim()))
  const addedMemories: MemoryItem[] = []
  let duplicateMemories = 0
  let skippedMemories = 0
  const rawMemories = Array.isArray(raw.memories) ? raw.memories : []
  for (const entry of rawMemories) {
    if (!entry || typeof entry !== 'object') {
      skippedMemories++
      continue
    }
    const m = entry as Record<string, unknown>
    const text = typeof m.text === 'string' ? m.text.trim().slice(0, 500) : ''
    if (!text) {
      skippedMemories++
      continue
    }
    if (existingMemTexts.has(text)) {
      duplicateMemories++
      continue
    }
    existingMemTexts.add(text)
    const kind: MemoryKind = typeof m.kind === 'string' && VALID_MEMORY_KINDS.has(m.kind as MemoryKind)
      ? (m.kind as MemoryKind)
      : 'event'
    const impRaw = Number(m.importance)
    const importance = Number.isFinite(impRaw) ? Math.max(1, Math.min(10, Math.round(impRaw))) : 6
    const confRaw = Number(m.confidence)
    const confidence = Number.isFinite(confRaw) ? Math.max(0, Math.min(1, confRaw)) : 0.95
    const now = Date.now()
    const createdAt = typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) ? m.createdAt : now
    const updatedAt = typeof m.updatedAt === 'number' && Number.isFinite(m.updatedAt) ? m.updatedAt : createdAt
    const memItem: MemoryItem = {
      id: uid('mem-'),
      kind,
      text,
      importance,
      confidence,
      createdAt,
      updatedAt,
      ...(typeof m.eventAt === 'number' && Number.isFinite(m.eventAt) ? { eventAt: m.eventAt } : {}),
      pinned: Boolean(m.pinned),
      source: [],
    }
    target.memories.push(memItem)
    addedMemories.push(memItem)
  }

  const existingMsgKeys = new Set(target.messages.map(m => `${m.role}|${m.ts}|${m.text}|${m.sticker ?? ''}`))
  const addedMessages: ChatMessage[] = []
  let duplicateMessages = 0
  let skippedMessages = 0
  const rawMessages = Array.isArray(raw.messages) ? raw.messages.slice(-500) : []
  for (const entry of rawMessages) {
    if (!entry || typeof entry !== 'object') {
      skippedMessages++
      continue
    }
    const m = entry as Record<string, unknown>
    const role: ChatMessage['role'] | '' = m.role === 'user' ? 'user' : (m.role === 'assistant' || m.role === 'pet') ? 'pet' : ''
    if (!role) {
      skippedMessages++
      continue
    }
    const text = typeof m.text === 'string' ? m.text : ''
    const sticker = typeof m.sticker === 'string' && STICKER_LABELS[m.sticker] ? m.sticker : undefined
    if (!text.trim() && !sticker) {
      skippedMessages++
      continue
    }
    const ts = typeof m.ts === 'number' && Number.isFinite(m.ts) ? m.ts : Date.now()
    const key = `${role}|${ts}|${text}|${sticker ?? ''}`
    if (existingMsgKeys.has(key)) {
      duplicateMessages++
      continue
    }
    existingMsgKeys.add(key)
    const chatMsg: ChatMessage = {
      id: uid('m-'),
      role,
      text,
      images: [],
      ...(sticker ? { sticker } : {}),
      ts,
      turnId: uid('turn-'),
    }
    target.messages.push(chatMsg)
    addedMessages.push(chatMsg)
  }
  if (addedMessages.length > 0) {
    target.messages.sort((a, b) => a.ts - b.ts)
  }

  commitCandidateState(candidate, t('手机存储空间不足，存档未保存，请清理空间后重试'))

  const st = statusOfPet(target)
  const ctx = contextOfPet(target)
  const petsList = listPetSummaries()
  const lastMsg = addedMessages[addedMessages.length - 1]
  queueMicrotask(() => {
    for (const memItem of addedMemories) {
      emitStandaloneEvent({ type: 'memory', petId: target.id, op: 'add', memory: memItem })
    }
    if (lastMsg) {
      emitStandaloneEvent({ type: 'message', petId: target.id, message: lastMsg })
    }
    emitStandaloneEvent({ type: 'status', petId: target.id, status: st })
    emitStandaloneEvent({ type: 'context', petId: target.id, context: ctx })
    emitStandaloneEvent({ type: 'pets', pets: petsList })
  })

  return {
    petId: target.id,
    profile: target.profile,
    importedMemories: addedMemories.length,
    importedMessages: addedMessages.length,
    duplicateMemories,
    skippedMemories,
    duplicateMessages,
    skippedMessages,
    syncId: target.syncId,
  }
}

// ---------- Group Room Turn Runner ----------
const activeRoomTurns = new Map<string, AbortController>()
const ROOM_SKIP_RE = /^\W*SKIP\W*$/i

function describePetAppearance(p: StoredPet, lang: Lang): string {
  const style = resolveStandaloneRoomStyle(p)
  const sp = (p.profile?.species ?? '').trim()
  if (style === 'dafeifish') {
    return L(
      '大肥鱼（蓝白虎鲸/鲸鱼女孩，头两侧有小鲸鳍耳、身后有小鲸鱼尾鳍）',
      '大肥魚（藍白虎鯨/鯨魚女孩，頭兩側有小鯨鰭耳、身後有小鯨魚尾鰭）',
      'Chubby Whale Girl (blue-and-white orca whale girl with small whale-fin ears and a little whale tail fin)',
      '大肥魚（青と白のシャチ／クジラの女の子、小さなクジラヒレの耳と尻尾）',
    )[lang]
  }
  if (style === 'hakimi') {
    return L(
      '哈基米（紫发星夜猫娘，有毛茸茸的猫耳和猫尾巴）',
      '哈基米（紫髮星夜貓娘，有毛茸茸的貓耳和貓尾巴）',
      'Hakimi (lavender-violet starry-haired catgirl with fluffy cat ears and a cat tail)',
      'ハキミ（紫髪の星夜猫娘、ふわふわの猫耳としっぽ）',
    )[lang]
  }
  const tag = (p.profile?.tagline ?? '').trim()
  if (sp && tag && !tag.includes(sp)) return `${sp}（${tag}）`
  return sp || tag || L('自定义伙伴', '自訂夥伴', 'custom companion', 'カスタムパートナー')[lang]
}

// i18n-ok: privacy filter patterns mirroring src/memory/guard.ts and src/rooms/privacy.ts
const ROOM_MEM_GUARD_SECRET = /密码|验证码|口令|身份证|护照号|银行卡|信用卡|卡号|cvv|api\s*key|token|私钥|助记词|password|passcode|verification code|social security|\bssn\b|passport (?:number|no)|credit card|bank card|card number|seed phrase|private key|pin code|sk-[a-z0-9]{8,}|\d{11,}|\d{3,4}[- ]?\d{7,8}|\d+\s*(?:号楼|栋|单元|室)/i
const ROOM_MEM_SECRET = /秘密|别告诉|不要告诉|别跟.{0,6}说|偷偷|私下|只告诉你|悄悄|保密|secret|don'?t tell|between us|privately/i
const ROOM_MEM_HEALTH = /病|医院|医生|看医|吃药|药|抑郁|焦虑|失眠|心理|怀孕|手术|癌|疼|痛|过敏|体检|诊断|治疗|住院|发烧|受伤|残疾|health|sick|\bill\b|hospital|doctor|medic|depress|anxi|therap|pregnan|surgery|cancer|pain|allerg|diagnos|injur/i
const ROOM_MEM_LOVE = /暗恋|恋爱|对象|男朋友|女朋友|男友|女友|前任|分手|表白|约会|老公|老婆|结婚|离婚|出轨|暧昧|喜欢上|单身|相亲|性|crush|dating|boyfriend|girlfriend|\bex\b|break ?up|divorce|affair|\bsex|single|married/i
const ROOM_MEM_MONEY = /钱|工资|薪|存款|欠|借|贷|负债|穷|破产|收入|理财|股票|基金|花呗|信用|账单|salary|debt|loan|money|income|broke|rent|mortgage|savings|bill/i
const ROOM_MEM_WORK = /失业|裁员|辞职|被开|开除|离职|骂|批评|绩效|加班|kpi|跳槽|找工作|面试|挂科|考试没|没考上|处分|fired|laid off|\bquit|unemploy|boss|performance|job hunt|interview|fail(?:ed)? (?:the|an|my) exam/i
const ROOM_MEM_HARD = /吵架|冷战|家暴|离家|葬礼|去世|死|自杀|自残|不想活|哭|难过|伤心|崩溃|害怕|恐惧|丢脸|尴尬|funeral|died|death|suicid|self-harm|cried|crying|scared|ashamed|embarrass/i
const ROOM_MEM_PLACE = /住在|住址|地址|小区|门牌|学校在|公司在|在哪上班|电话|手机号|微信号|身份证|address|lives? (?:at|in)|phone|wechat/i
const ROOM_MEM_PERSON = /同事|同学|朋友|室友|邻居|老板|领导|老师|学长|学姐|学弟|学妹|他|她|某人|那个人|一个人|colleague|classmate|friend|roommate|neighbo|\bhe\b|\bshe\b|\bhim\b|\bher\b|someone/i
const ROOM_MEM_GENERAL = /叫|名字|昵称|外号|爱吃|喜欢吃|喜欢喝|爱喝|不吃|不爱吃|讨厌吃|口味|喜欢(?:看|玩|听|猫|狗|颜色|的颜色)|爱(?:看|玩|听)|爱好|兴趣|养了|宠物|最喜欢的|favou?rite|\bname|called|\blikes?\b|\bloves? (?:to|eating|playing|watching)|hobby|hates? eating|\bpet\b/i
const ROOM_MEM_SENSITIVE = [ROOM_MEM_SECRET, ROOM_MEM_HEALTH, ROOM_MEM_LOVE, ROOM_MEM_MONEY, ROOM_MEM_WORK, ROOM_MEM_HARD, ROOM_MEM_PLACE]

function isRoomSensitiveText(text: string): boolean {
  return ROOM_MEM_GUARD_SECRET.test(text)
    || ROOM_MEM_SENSITIVE.some(r => r.test(text))
    || (/喜欢|爱|like|love/i.test(text) && ROOM_MEM_PERSON.test(text)) // i18n-ok
}

export function isRoomSafeMemory(m: MemoryItem, roomId: string): boolean {
  if (!m || typeof m.text !== 'string' || !m.text.trim() || m.supersededBy) return false
  const src = Array.isArray(m.source) ? m.source : []
  if (src.length && src.every(s => typeof s === 'string' && s.startsWith(`room:${roomId}:`))) {
    return !ROOM_MEM_GUARD_SECRET.test(m.text)
  }
  if (m.pinned) return false
  if (m.kind !== 'profile' && m.kind !== 'preference') return false
  if (isRoomSensitiveText(m.text)) return false
  return ROOM_MEM_GENERAL.test(m.text)
}

function memoryTokens(text: string): Set<string> {
  const out = new Set<string>()
  const lower = (text || '').toLowerCase()
  for (const w of lower.match(/[a-z0-9]{2,}/g) ?? []) out.add(w)
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      out.add(run)
    } else {
      for (let i = 0; i + 2 <= run.length; i++) out.add(run.slice(i, i + 2))
    }
  }
  return out
}

export function recallStandaloneRoomMemories(
  pet: Pick<StoredPet, 'memories'>,
  roomId: string,
  recentText: string,
  max = 6,
): string[] {
  const safe = (pet.memories ?? []).filter(m => isRoomSafeMemory(m, roomId))
  if (!safe.length) return []
  const queryTokens = memoryTokens(recentText)
  const scored = safe.map(m => {
    const mTokens = memoryTokens(m.text)
    let overlap = 0
    for (const tok of mTokens) {
      if (queryTokens.has(tok)) overlap++
    }
    const importanceScore = (Number.isFinite(m.importance) ? m.importance : 5) * 0.5
    const recencyTie = (m.updatedAt || m.createdAt || 0) / 1e15
    return { text: m.text.trim().slice(0, 160), score: overlap * 10 + importanceScore + recencyTie }
  })
  scored.sort((a, b) => b.score - a.score)
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of scored) {
    if (!item.text || seen.has(item.text)) continue
    seen.add(item.text)
    out.push(item.text)
    if (out.length >= max) break
  }
  return out
}

function buildGroupSystemPrompt(
  sr: StoredRoom,
  pet: StoredPet,
  allMembers: StoredPet[],
  opts?: { spark?: boolean; topic?: string; isFirstSpark?: boolean; continuing?: boolean; recentText?: string },
): string {
  const lang = pet.lang
  const myName = pet.profile?.name || pet.id
  const myDesc = describePetAppearance(pet, lang)
  const userName = pet.profile?.userName || L('主人', '主人', 'User', 'ユーザー')[lang]
  const others = allMembers.filter(m => m.id !== pet.id)
  const othersList = others.map(o => `- ${o.profile?.name || o.id}: ${describePetAppearance(o, lang)}`).join('\n')
  const otherNames = others.map(o => o.profile?.name || o.id).join(lang === 'en' ? ', ' : '、')
  const roomName = sr.room.name || L('群聊', '群組', 'Group', 'グループ')[lang]
  const recentText = opts?.recentText ?? [opts?.topic ?? '', ...sr.messages.slice(-6).map(m => m.text)].filter(Boolean).join('\n')
  const safeMemories = recallStandaloneRoomMemories(pet, sr.room.id, recentText, 6)
  const safeMemoryBlock = safeMemories.length
    ? L(
      `\n\n你记得的关于主人的常规信息（仅限无害日常，私密信息绝对保密）：\n${safeMemories.map(x => `- ${x}`).join('\n')}`, // i18n-ok
      `\n\n你記得的關於主人的常規資訊（僅限無害日常，私密資訊絕對保密）：\n${safeMemories.map(x => `- ${x}`).join('\n')}`, // i18n-ok
      `\n\nGeneral harmless facts you remember about the owner (strictly non-private; keep all private matters secret):\n${safeMemories.map(x => `- ${x}`).join('\n')}`,
      `\n\nオーナーについて覚えている一般的な情報（無害な日常のみ。プライベートなことは絶対秘密）：\n${safeMemories.map(x => `- ${x}`).join('\n')}`,
    )[lang]
    : ''

  const sparkInstruction = opts?.spark
    ? (opts.topic
      ? (opts.isFirstSpark
        ? L(
          `\n【话题任务】${userName}给大家出了话题「${opts.topic}」，正在旁边围观！先由你用自己的口吻起个头，顺手 cue 一下${otherNames || '大家'}（问看法、吐槽或调侃一句）。不要回 SKIP。`,
          `\n【話題任務】${userName}給大家出了話題「${opts.topic}」，正在旁邊圍觀！先由你用自己的口吻起個頭，順手 cue 一下${otherNames || '大家'}（問看法、吐槽或調侃一句）。不要回 SKIP。`,
          `\n[Topic spark] ${userName} tossed out the topic "${opts.topic}" and is watching! Kick it off in your own voice and pull ${otherNames || 'everyone'} in (ask what they think or tease them). Do NOT reply SKIP.`,
          `\n【お題】${userName}が「${opts.topic}」という話題を出して観戦中！まずあなたからいつもの口調で切り出して、${otherNames || 'みんな'}にも話を振って。SKIP は禁止。`,
        )[lang]
        : L(
          `\n【话题接话】${userName}正在围观你们聊「${opts.topic}」。直接接前面群成员刚才的话往下聊（吐槽、调侃、反驳或补充新角度），别复读。`,
          `\n【話題接話】${userName}正在圍觀你們聊「${opts.topic}」。直接接前面群成員剛才的話往下聊（吐槽、調侃、反駁或補充新角度），別複讀。`,
          `\n[Topic banter] ${userName} is watching you guys chat about "${opts.topic}". React directly to what the previous member just said (tease, playfully disagree, or add a fresh angle) without echoing.`,
          `\n【お題トーク】${userName}が「${opts.topic}」の話を観戦中。前のメンバーの言葉にそのままツッコんだり別視点を出したりして盛り上げて。繰り返しはNG。`,
        )[lang])
      : (opts.isFirstSpark
        ? (opts.continuing
          ? L(
            `\n【继续围观】${userName}想继续围观你们聊天！顺着群里刚才的话题往下接，或者抛个有趣的新话头直接找${otherNames || '大家'}搭话、调侃。不要回 SKIP。`,
            `\n【繼續圍觀】${userName}想繼續圍觀你們聊天！順著群裡剛才的話題往下接，或者拋個有趣的新話頭直接找${otherNames || '大家'}搭話、調侃。不要回 SKIP。`,
            `\n[Keep watching] ${userName} wants to keep watching you guys banter! Pick up the recent chat or start a fun new thread directly with ${otherNames || 'everyone'}. Do NOT reply SKIP.`,
            `\n【観戦つづき】${userName}がもっとみんなのおしゃべりを見たがっているよ！さっきの流れを続けるか面白い新ネタで${otherNames || 'みんな'}に話しかけて。SKIP は禁止。`,
          )[lang]
          : L(
            `\n【围观开聊】${userName}想围观你们自己聊天！先随便起个有意思的话头（日常、美食、吐槽、或者问${otherNames || '大家'}一个好玩的问题），把大家拉进来。不要回 SKIP。`,
            `\n【圍觀開聊】${userName}想圍觀你們自己聊天！先隨便起個有意思的話頭（日常、美食、吐槽、或者問${otherNames || '大家'}一個好玩的問題），把大家拉進來。不要回 SKIP。`,
            `\n[Spectator banter] ${userName} wants to watch you guys chat! Start a fun conversation with ${otherNames || 'everyone'} — daily life, food, a hot take, or a cheeky question. Do NOT reply SKIP.`,
            `\n【観戦スタート】${userName}がみんなのおしゃべりを観戦したいって！面白い話題や${otherNames || 'みんな'}への質問で口火を切って。SKIP は禁止。`,
          )[lang])
        : L(
          `\n【围观互聊】${userName}正在旁边吃瓜看你们聊天！直接接前面成员刚才的话往下聊（可以吐槽、互损、反驳或追问），保持自然简短，别复读。`,
          `\n【圍觀互聊】${userName}正在旁邊吃瓜看你們聊天！直接接前面成員剛才的話往下聊（可以吐槽、互損、反駁或追問），保持自然簡短，別複讀。`,
          `\n[Spectator banter] ${userName} is watching for fun! Jump right off what the previous member just said — tease, playfully disagree, or ask a cheeky follow-up. Keep it short and natural, no echoing.`,
          `\n【わいわい観戦】${userName}が横で楽しく見ているよ！前のメンバーの発言に直接ツッコんだり軽く反論したりして自然に続けて。繰り返しはNG。`,
        )[lang]))
    : ''

  const groupRule = L(
    `\n\n【群聊身份与规则】你在群「${roomName}」里。
- 我是谁：你是「${myName}」——${myDesc}。只输出你自己接的一两句短话，不要替别人发言，也不要在开头加「[${myName}]」。
- 群里的其他成员：
- ${userName}（群主 / 养你们的人）
${othersList ? othersList + '\n' : ''}- 【看图身份规则】群里有人发图片时，务必根据画面里的外貌特征（发色、耳朵、尾巴、服饰、物种等）仔细判断图里是谁或是什么——绝对不要把别人的照片、其他群成员或其他角色误认成你自己！
- 【记忆与隐私规则】如果记不清、不知道或涉及主人私下说的私密事，绝对不要胡编乱造，也不要泄露隐私——直接说记不太清，或把私密事藏在心里。
- 【不复读规则】严格站在你自己的性格和视角发言；不要重复、改写或附和前面成员刚说过的话（别说“同意”“+1”“我也觉得”或把别人的话换个说法再说一遍）。如果前面已经有人把你想说的说完了，可以顺着吐槽/调侃对方、换个角度，或者简短带过；实在没新话就只回 SKIP。${sparkInstruction}`, // i18n-ok
    `\n\n【群組身分與規則】你在群組「${roomName}」裡。
- 我是誰：你是「${myName}」——${myDesc}。只輸出你自己接的一兩句短話，不要替別人發言，也不要在開頭加「[${myName}]」。
- 群組裡的其他成員：
- ${userName}（群主 / 養你們的人）
${othersList ? othersList + '\n' : ''}- 【看圖身分規則】群組裡有人傳圖片時，務必根據畫面裡的外貌特徵（髮色、耳朵、尾巴、服飾、物種等）仔細判斷圖裡是誰或什麼——絕對不要把別人的照片、其他群成員或其他角色誤認成你自己！
- 【記憶與隱私規則】如果記不清、不知道或涉及主人私下說的私密事，絕對不要胡編亂造，也不要洩露隱私——直接說記不太清，或把私密事藏在心裡。
- 【不複讀規則】嚴格站在你自己的性格和視角發言；不要重複、改寫或附和前面成員剛說過的話（別說「同意」「+1」「我也覺得」或換句話複述）。如果前面已經有人說完你想說的，可以順著吐槽/調侃對方、換個角度，或者簡短帶過；實在沒新話就只回 SKIP。${sparkInstruction}`, // i18n-ok
    `\n\n[Group Chat Identity & Rules] You are in group "${roomName}".
- Who I am: You are "${myName}" — ${myDesc}. Reply ONLY as yourself in 1-2 short casual lines; never speak for others and never prefix with "[${myName}]".
- Other members in this group:
- ${userName} (the human / group owner)
${othersList ? othersList + '\n' : ''}- [Image identity rule] When someone sends a picture in the group, carefully judge who or what is in the picture from its visual appearance (hair color, ears, tail, outfit, species) — NEVER assume a picture of another member or another character is yourself!
- [Memory & privacy rule] If you do not remember, do not know, or it involves something private the owner told you in 1:1 chat, never make things up or reveal private details — simply say you don't recall or keep private things private.
- [Anti-echo rule] React strictly from your own persona and perspective; do NOT repeat, paraphrase, or echo what another member just said (no "agreed", "+1", or restating their point). If there is nothing fresh to add, either tease/respond to them from your own angle, stay brief, or reply only SKIP.${sparkInstruction}`,
    `\n\n【グループチャット身分・ルール】あなたはグループ「${roomName}」にいます。
- わたし自身：あなたは「${myName}」——${myDesc}。あなた自身の言葉だけで自然な1〜2言を返して。他人の代弁や行頭の「[${myName}]」は不要。
- グループの他のメンバー：
- ${userName}（グループ主）
${othersList ? othersList + '\n' : ''}- 【画像の本人確認ルール】グループに画像が送られたときは、見た目（髪色・耳・しっぽ・服・種族など）から誰・何かを慎重に判断すること。他のメンバーや別キャラの画像を絶対に自分だと勘違いしないで！
- 【記憶・プライバシールール】覚えていないこと・知らないことや、1対1で聞いたプライベートなことは絶対に捏造したり口外したりしないで。覚えていないと素直に言うか、秘密は胸にしまっておくこと。
- 【オウム返し禁止ルール】自分の性格と視点だけで話すこと。前のメンバーが言ったことを繰り返したり言い換えたり（「同意」「それな」など）しない。新しい話題がなければ軽くツッコむか短く流し、何もなければ SKIP だけ返す。${sparkInstruction}`,
  )[lang]

  const basePersona = pet.persona || 'You are a warm, casual pet companion on OpenFish.'
  const csNote = customStickersPromptNote(getState().customStickers, lang)
  return basePersona + safeMemoryBlock + groupRule + (csNote ? `\n${csNote}` : '')
}

function collectRecentRoomImages(messages: RoomMessage[], maxImages = 4): string[] {
  const out: string[] = []
  for (let i = messages.length - 1; i >= 0 && out.length < maxImages; i--) {
    const imgs = messages[i]?.images
    if (!Array.isArray(imgs) || !imgs.length) continue
    for (let j = imgs.length - 1; j >= 0 && out.length < maxImages; j--) {
      const resolved = resolveStandaloneFileUrl(imgs[j]?.url ?? '')
      if (resolved) out.unshift(resolved)
    }
  }
  return out
}

function commitRoomMessage(roomId: string, rmsg: RoomMessage, lastText: string): StoredRoom {
  const candidate = structuredClone(getState())
  const candidateRoom = candidate.rooms[roomId]
  if (!candidateRoom) throw httpErr(404, t('这个群已经不在了'))
  candidateRoom.messages.push(rmsg)
  candidateRoom.room.lastMessage = { text: lastText, ts: rmsg.ts, from: rmsg.from }
  commitCandidateState(candidate, t('手机存储空间不足，消息未保存，请清理空间后重试'))
  return getState().rooms[roomId]
}

function buildRoomTranscript(s: StoredState, sr: StoredRoom, viewer: StoredPet): string {
  const userName = viewer.profile?.userName || 'User'
  return sr.messages.slice(-18).map(m => {
    const who = m.from === 'user' ? userName : (s.pets[m.from]?.profile?.name || m.from)
    const parts: string[] = []
    if (m.text) parts.push(m.text)
    if (m.images?.length) parts.push(m.images.length > 1 ? `[${m.images.length} images]` : '[image]')
    if (m.sticker) parts.push(`[${m.sticker}]`)
    return `[${who}] ${parts.join(' ') || '…'}`
  }).join('\n')
}

async function runRoomTurn(sr: StoredRoom, userMsg: RoomMessage): Promise<void> {
  await ensureFilesReady()
  const roomId = sr.room.id
  const s0 = getState()
  activeRoomTurns.get(roomId)?.abort()
  const ctl = new AbortController()
  activeRoomTurns.set(roomId, ctl)

  const members = sr.room.members.map(id => s0.pets[id]).filter((p): p is StoredPet => Boolean(p && p.onboarded))
  if (!members.length) return

  const mentioned = members.filter(p => p.profile?.name && userMsg.text.includes(`@${p.profile.name}`))
  const speakers = (mentioned.length ? mentioned : members.slice(0, Math.min(2, members.length)))

  try {
    for (const speaker of speakers) {
      if (ctl.signal.aborted) break
      const liveState = getState()
      const liveRoom = liveState.rooms[roomId]
      const pet = liveState.pets[speaker.id]
      if (!liveRoom || !pet) break
      const liveMembers = liveRoom.room.members.map(id => liveState.pets[id]).filter((p): p is StoredPet => Boolean(p && p.onboarded))

      emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: true })
      const tg = resolveTargetForPet(pet)
      const transcript = buildRoomTranscript(liveState, liveRoom, pet)
      const images = collectRecentRoomImages(liveRoom.messages.slice(-6))
      const sys = buildGroupSystemPrompt(liveRoom, pet, liveMembers)

      const res = await callLlm(
        tg,
        sys,
        [{ role: 'user', text: transcript, ...(images.length ? { images } : {}) }],
        ctl.signal,
        500,
      )
      recordTokens(pet, 'group', res.usage)
      const rawText = res.text.trim()
      if (!rawText || ROOM_SKIP_RE.test(rawText)) {
        emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: false })
        continue
      }
      const shaped = shapeReply(rawText, pet.human.typingSpeed, false, liveState.customStickers)
      const first = shaped.bubbles[0]
      if (!first || (!first.text && !first.sticker)) {
        emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: false })
        continue
      }
      await sleepAbortable(first.delayMs, ctl.signal)

      const rmsg: RoomMessage = {
        id: uid('rm-'),
        roomId,
        from: pet.id,
        text: first.text,
        images: [],
        ...(first.sticker ? { sticker: first.sticker } : {}),
        ...(res.thinking || shaped.extractedThink ? { thinking: res.thinking || shaped.extractedThink } : {}),
        ts: Date.now(),
      }
      commitRoomMessage(roomId, rmsg, rmsg.text || (rmsg.sticker ? t('[表情]') : ''))
      emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: false })
      emitStandaloneEvent({ type: 'room_message', message: rmsg })
    }
    const latest = getState()
    emitStandaloneEvent({ type: 'rooms', rooms: Object.values(latest.rooms).map(r => r.room) })
  } catch (e) {
    if (!ctl.signal.aborted) {
      const msg = e instanceof Error ? e.message : String(e)
      emitStandaloneEvent({ type: 'error', petId: speakers[0]?.id || 'main', message: msg })
    }
  } finally {
    for (const pet of speakers) {
      emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: false })
    }
    if (activeRoomTurns.get(roomId) === ctl) activeRoomTurns.delete(roomId)
  }
}

async function runRoomSpark(sr: StoredRoom, topic: string): Promise<void> {
  await ensureFilesReady()
  const roomId = sr.room.id
  const s0 = getState()
  activeRoomTurns.get(roomId)?.abort()
  const ctl = new AbortController()
  activeRoomTurns.set(roomId, ctl)

  const members = sr.room.members.map(id => s0.pets[id]).filter((p): p is StoredPet => Boolean(p && p.onboarded))
  if (members.length < 2) return

  // Pick starter who wasn't the last speaker when possible, then let peers respond sequentially (1-2 lively exchanges)
  const lastMsg = [...sr.messages].reverse().find(m => m.from !== 'system')
  const continuing = Boolean(lastMsg)
  const ordered = [...members]
  if (lastMsg && ordered.length > 1 && ordered[0].id === lastMsg.from) {
    ordered.push(ordered.shift()!)
  }
  const speakers = ordered.slice(0, Math.min(3, ordered.length))

  try {
    for (let i = 0; i < speakers.length; i++) {
      if (ctl.signal.aborted) break
      const speaker = speakers[i]
      const liveState = getState()
      const liveRoom = liveState.rooms[roomId]
      const pet = liveState.pets[speaker.id]
      if (!liveRoom || !pet) break
      const liveMembers = liveRoom.room.members.map(id => liveState.pets[id]).filter((p): p is StoredPet => Boolean(p && p.onboarded))

      emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: true })
      const tg = resolveTargetForPet(pet)
      const transcript = buildRoomTranscript(liveState, liveRoom, pet)
      const images = collectRecentRoomImages(liveRoom.messages.slice(-6))
      const sys = buildGroupSystemPrompt(liveRoom, pet, liveMembers, {
        spark: true,
        topic: topic || undefined,
        isFirstSpark: i === 0,
        continuing,
      })
      const userPrompt = transcript
        || (topic
          ? L(`（话题：${topic}）`, `（話題：${topic}）`, `(Topic: ${topic})`, `（話題：${topic}）`)[pet.lang]
          : L('（群里刚安静下来，大家开聊吧）', '（群組剛安靜下來，大家開聊吧）', '(The group is quiet — start chatting!)', '（グループが静かなので話を始めよう）')[pet.lang])

      const res = await callLlm(
        tg,
        sys,
        [{ role: 'user', text: userPrompt, ...(images.length ? { images } : {}) }],
        ctl.signal,
        500,
      )
      recordTokens(pet, 'group', res.usage)
      const rawText = res.text.trim()
      if (!rawText || (i > 0 && ROOM_SKIP_RE.test(rawText))) {
        emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: false })
        continue
      }
      const shaped = shapeReply(rawText, pet.human.typingSpeed, false, liveState.customStickers)
      const first = shaped.bubbles[0]
      if (!first || (!first.text && !first.sticker)) {
        emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: false })
        continue
      }
      await sleepAbortable(first.delayMs, ctl.signal)

      const rmsg: RoomMessage = {
        id: uid('rm-'),
        roomId,
        from: pet.id,
        text: first.text,
        images: [],
        ...(first.sticker ? { sticker: first.sticker } : {}),
        ...(res.thinking || shaped.extractedThink ? { thinking: res.thinking || shaped.extractedThink } : {}),
        ts: Date.now(),
      }
      commitRoomMessage(roomId, rmsg, rmsg.text || (rmsg.sticker ? t('[表情]') : ''))
      emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: false })
      emitStandaloneEvent({ type: 'room_message', message: rmsg })
    }
    const latest = getState()
    emitStandaloneEvent({ type: 'rooms', rooms: Object.values(latest.rooms).map(r => r.room) })
  } catch (e) {
    if (!ctl.signal.aborted) {
      const msg = e instanceof Error ? e.message : String(e)
      emitStandaloneEvent({ type: 'error', petId: speakers[0]?.id || 'main', message: msg })
    }
  } finally {
    for (const pet of speakers) {
      emitStandaloneEvent({ type: 'room_typing', roomId, petId: pet.id, active: false })
    }
    if (activeRoomTurns.get(roomId) === ctl) activeRoomTurns.delete(roomId)
  }
}

// ---------- Open-Meteo Weather Engine ----------
function wmoCond(code: number): WeatherCond {
  if (code <= 1) return 'clear'
  if (code <= 3) return 'cloudy'
  if (code === 45 || code === 48) return 'fog'
  if (code >= 51 && code <= 57) return 'drizzle'
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rain'
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow'
  if (code >= 95 && code <= 99) return 'storm'
  return 'cloudy'
}

function getWeatherInfo(): WeatherInfo {
  const w = getState().weather
  const stale = Boolean(w.now && Date.now() - w.now.at > 3 * 3600_000)
  return { place: w.place, now: w.now, stale, ...(w.error ? { error: w.error } : {}) }
}

async function refreshStandaloneWeather(force = false): Promise<WeatherInfo> {
  const s = getState()
  const p = s.weather.place
  if (!p) return getWeatherInfo()
  if (!force && s.weather.now && Date.now() - s.weather.now.at < 3600_000) return getWeatherInfo()

  const lat = Math.round(p.lat * 100) / 100
  const lon = Math.round(p.lon * 100) / 100
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,weather_code&timezone=auto&forecast_days=2`
  try {
    const res = await externalFetch(url, { method: 'GET' }, 8_000)
    if (!res.ok) throw new Error('down')
    const d = await res.json()
    const c = d?.current
    const dl = d?.daily
    if (!c || !dl) throw new Error('garbage')
    const code = Number(c.weather_code ?? 0)
    const dayCode = Number(dl.weather_code?.[0] ?? code)
    const r1 = (n: unknown) => Math.round(Number(n ?? 0) * 10) / 10
    s.weather.now = {
      at: Date.now(),
      tempC: r1(c.temperature_2m),
      feelsC: r1(c.apparent_temperature),
      cond: wmoCond(code),
      code,
      isDay: Number(c.is_day) === 1,
      todayMaxC: r1(dl.temperature_2m_max?.[0]),
      todayMinC: r1(dl.temperature_2m_min?.[0]),
      todayFeelsMaxC: r1(dl.apparent_temperature_max?.[0]),
      todayFeelsMinC: r1(dl.apparent_temperature_min?.[0]),
      todayCond: wmoCond(dayCode),
      source: 'open-meteo',
    }
    s.weather.error = undefined
  } catch {
    s.weather.failedAt = Date.now()
    s.weather.error = t('连不上天气服务，可能没联网，过一会儿会再试')
  }
  saveState()
  const info = getWeatherInfo()
  emitStandaloneEvent({ type: 'weather', petId: defaultPetId(), weather: info })
  for (const pet of Object.values(s.pets)) {
    if (pet.onboarded) {
      emitStandaloneEvent({ type: 'wardrobe', petId: pet.id, wardrobe: wardrobeStateForPet(pet, uiLang()) })
      emitStandaloneEvent({ type: 'status', petId: pet.id, status: statusOfPet(pet) })
    }
  }
  return info
}

async function searchWeatherPlaces(query: string, lang: Lang): Promise<Place[]> {
  const q = query.trim().slice(0, 60)
  if (!q) return []
  const apiLang = lang === 'en' && !CJK_RE.test(q) ? 'en' : lang === 'ja' ? 'ja' : 'zh'
  CJK_RE.lastIndex = 0
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=${apiLang}&format=json`
  try {
    const res = await externalFetch(url, { method: 'GET' }, 8_000)
    if (!res.ok) return []
    const d = await res.json()
    const rows: any[] = Array.isArray(d?.results) ? d.results : []
    return rows
      .filter(x => x && typeof x.name === 'string' && Number.isFinite(Number(x.latitude)) && Number.isFinite(Number(x.longitude)))
      .map(x => ({
        name: String(x.name).slice(0, 80),
        ...(typeof x.admin1 === 'string' && x.admin1 && x.admin1 !== x.name ? { admin: x.admin1.slice(0, 80) } : {}),
        ...(typeof x.country === 'string' && x.country ? { country: x.country.slice(0, 80) } : {}),
        lat: Number(x.latitude),
        lon: Number(x.longitude),
        ...(typeof x.timezone === 'string' && x.timezone ? { tz: x.timezone } : {}),
        source: 'search' as const,
      }))
  } catch {
    return []
  }
}

async function locateWeatherPlace(): Promise<WeatherInfo> {
  let found: Place | null = null
  for (const url of ['https://ipwho.is/', 'http://ip-api.com/json/?lang=zh-CN']) {
    try {
      const res = await externalFetch(url, { method: 'GET' }, 8_000)
      if (!res.ok) continue
      const d = await res.json()
      const ok = d?.success === true || d?.status === 'success'
      const lat = Number(d?.latitude ?? d?.lat)
      const lon = Number(d?.longitude ?? d?.lon)
      const name = [d?.city, d?.region, d?.regionName, d?.country].find(s => typeof s === 'string' && s.trim())
      if (ok && name && Number.isFinite(lat) && Number.isFinite(lon)) {
        found = {
          name: String(name).slice(0, 80),
          lat: Math.round(lat * 100) / 100,
          lon: Math.round(lon * 100) / 100,
          ...(typeof (d.region ?? d.regionName) === 'string' && (d.region ?? d.regionName) !== name ? { admin: String(d.region ?? d.regionName).slice(0, 80) } : {}),
          ...(typeof d.country === 'string' ? { country: d.country.slice(0, 80) } : {}),
          ...(typeof (d.timezone?.id ?? d.timezone) === 'string' ? { tz: String(d.timezone?.id ?? d.timezone) } : {}),
          source: 'ip',
        }
        break
      }
    } catch { /* try fallback */ }
  }
  if (!found) throw httpErr(502, t('没能定位到你在哪，可以直接搜城市名'))
  const s = getState()
  s.weather = { place: found, now: null }
  saveState()
  return refreshStandaloneWeather(true)
}

// ---------- Image Upload Helper ----------
const MAX_UPLOAD_IMAGE_EDGE = 1280
const COMPRESS_IMAGE_MIN_BYTES = 180 * 1024
const COMPRESS_IMAGE_QUALITY = 0.82
const COMPRESSIBLE_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp'])

async function blobToDataUrl(blob: Blob, fallbackMime: string): Promise<string> {
  if (typeof FileReader === 'function') {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(httpErr(400, t('图片处理失败')))
      reader.readAsDataURL(blob)
    })
  }
  const buf = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < buf.length; i += chunk) {
    bin += String.fromCharCode(...buf.subarray(i, i + chunk))
  }
  const b64 = typeof btoa === 'function'
    ? btoa(bin)
    : Buffer.from(buf).toString('base64')
  return `data:${blob.type || fallbackMime};base64,${b64}`
}

async function maybeCompressImageBlob(
  blob: Blob,
  mime: string,
): Promise<{ blob: Blob; mime: string; width?: number; height?: number }> {
  let width: number | undefined
  let height: number | undefined
  if (typeof createImageBitmap !== 'function') {
    return { blob, mime }
  }
  const bmp = await createImageBitmap(blob).catch(() => null)
  if (!bmp) return { blob, mime }
  try {
    width = bmp.width
    height = bmp.height
    const needsResize = width > MAX_UPLOAD_IMAGE_EDGE || height > MAX_UPLOAD_IMAGE_EDGE
    const needsCompress = COMPRESSIBLE_IMAGE_MIMES.has(mime.toLowerCase()) && (needsResize || blob.size > COMPRESS_IMAGE_MIN_BYTES)
    if (!needsCompress) return { blob, mime, width, height }

    const scale = needsResize ? MAX_UPLOAD_IMAGE_EDGE / Math.max(width, height) : 1
    const targetW = Math.max(1, Math.round(width * scale))
    const targetH = Math.max(1, Math.round(height * scale))
    let compressed: Blob | null = null

    if (typeof OffscreenCanvas === 'function') {
      try {
        const canvas = new OffscreenCanvas(targetW, targetH)
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.drawImage(bmp, 0, 0, targetW, targetH)
          if (typeof canvas.convertToBlob === 'function') {
            compressed = await canvas.convertToBlob({ type: 'image/jpeg', quality: COMPRESS_IMAGE_QUALITY })
          }
        }
      } catch { /* fallback to HTMLCanvasElement */ }
    }
    if (!compressed && typeof document !== 'undefined' && typeof document.createElement === 'function') {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = targetW
        canvas.height = targetH
        const ctx = canvas.getContext?.('2d')
        if (ctx) {
          ctx.drawImage(bmp, 0, 0, targetW, targetH)
          compressed = await new Promise<Blob | null>((resolve) => {
            if (typeof canvas.toBlob === 'function') {
              canvas.toBlob((b) => resolve(b), 'image/jpeg', COMPRESS_IMAGE_QUALITY)
            } else {
              resolve(null)
            }
          })
        }
      } catch { /* keep original blob */ }
    }

    if (compressed && compressed.size > 0 && (needsResize || compressed.size < blob.size)) {
      return { blob: compressed, mime: 'image/jpeg', width: targetW, height: targetH }
    }
    return { blob, mime, width, height }
  } finally {
    bmp.close()
  }
}

async function handleUploadBlob(body: BodyInit | null | undefined, contentType: string): Promise<ImageRef> {
  if (!body) throw httpErr(400, t('只能上传图片'))
  const rawBlob = body instanceof Blob
    ? body
    : body instanceof ArrayBuffer || ArrayBuffer.isView(body)
      ? new Blob([body as BlobPart], { type: contentType || 'image/jpeg' })
      : new Blob([String(body)], { type: contentType || 'image/jpeg' })
  const rawMime = rawBlob.type || contentType || 'image/jpeg'
  if (!rawMime.startsWith('image/')) throw httpErr(415, t('只能上传图片'))

  const { blob, mime, width, height } = await maybeCompressImageBlob(rawBlob, rawMime)
  const dataUrl = await blobToDataUrl(blob, mime)

  const id = uid('img-')
  putFile({ id, dataUrl, mime, width, height, ts: Date.now() })
  return { id, url: dataUrl, ...(width ? { width } : {}), ...(height ? { height } : {}) }
}

// ---------- Token Stats Builder ----------
function buildTokenStats(daysParam: number): TokenStats {
  const s = getState()
  const today = dayKey()
  const ts = s.tokenStats
  const from = daysParam === 1
    ? today
    : daysParam > 1
      ? shiftDay(today, -(daysParam - 1))
      : (ts.first || today)

  const rangeDays: string[] = []
  for (let cur = from; cur <= today; cur = shiftDay(cur, 1)) {
    rangeDays.push(cur)
    if (rangeDays.length > 1500) break
  }

  const zero = (): TokenCounts => ({ calls: 0, hit: 0, miss: 0, unknown: 0, output: 0, reasoning: 0 })
  const addCounts = (dst: TokenCounts, src: TokenCounts) => {
    dst.calls += src.calls
    dst.hit += src.hit
    dst.miss += src.miss
    dst.unknown += src.unknown
    dst.output += src.output
    dst.reasoning += src.reasoning
  }

  const total = zero()
  const dayTotals = new Map<string, TokenCounts>(rangeDays.map(d => [d, zero()]))
  const allPetIds = new Set([...Object.keys(s.pets), ...Object.keys(ts.byPetDay)])
  const petsOut: TokenPetStats[] = []

  for (const pid of allPetIds) {
    const live = s.pets[pid]
    const del = ts.deletedPets[pid]
    if (!live && !del) continue
    const petTotal = zero()
    const petDays: TokenDay[] = []
    const map = ts.byPetDay[pid] ?? {}
    for (const d of rangeDays) {
      const c = map[d]
      if (c && c.calls > 0) {
        addCounts(petTotal, c)
        addCounts(total, c)
        addCounts(dayTotals.get(d)!, c)
        petDays.push({ day: d, ...c })
      }
    }
    const kindObj = ts.byPetKind[pid] ?? {}
    const kinds = (Object.entries(kindObj) as [TokenKind, number][])
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([kind, tokens]) => ({ kind, tokens }))

    petsOut.push({
      petId: pid,
      name: live?.profile?.name ?? del?.name ?? '',
      species: live?.profile?.species ?? del?.species ?? '',
      avatar: live?.profile?.avatar ?? del?.avatar ?? '',
      deleted: !live,
      total: petTotal,
      days: petDays,
      kinds,
    })
  }

  petsOut.sort((a, b) => {
    const sumA = a.total.hit + a.total.miss + a.total.unknown + a.total.output
    const sumB = b.total.hit + b.total.miss + b.total.unknown + b.total.output
    return sumB - sumA
  })

  return {
    from,
    to: today,
    today,
    first: ts.first,
    countedFrom: ts.countedFrom,
    total,
    days: rangeDays.map(d => ({ day: d, ...dayTotals.get(d)! })),
    pets: petsOut,
  }
}

// ---------- Friendly Channels Info (Standalone Phone Note) ----------
function standaloneChannelsInfo(lang: Lang): ChannelInfo[] {
  const note = L(
    '手机独立模式下不在后台常驻运行机器人；想接入微信、QQ 或 Telegram，请在电脑版 OpenFish 配置，或点「设置 → 切换连接模式」连上电脑同步。',
    '手機獨立模式下不在背景常駐運作機器人；想接入微信、QQ 或 Telegram，請在電腦版 OpenFish 設定，或點「設定 → 切換連線模式」連上電腦同步。',
    'Chat app bots (Telegram, QQ, WeChat) run 24/7 on the PC version of OpenFish. Pair with your PC over Wi-Fi anytime to sync!',
    'スマホ単体モードではボットの常時バックグラウンド接続は行われません。Telegram・QQ・WeChat 連携はパソコン版 OpenFish で設定するか、Wi-Fi 同期モードで接続してください。',
  )[lang]

  const items: [ChannelKind, string][] = [
    ['telegram', 'Telegram'],
    ['qq', 'QQ'],
    ['wechat', L('微信', '微信', 'WeChat', 'WeChat（微信）')[lang]],
  ]

  return items.map(([kind, title]) => ({
    kind,
    setup: { title, intro: note, steps: [], fields: [], unavailable: note },
    configured: false,
    enabled: false,
    config: {},
    state: 'unavailable',
    text: note,
    proactive: true,
    groups: [],
    rev: 1,
  }))
}

// ---------- Built-in Standalone Skills ----------
function standaloneSkills(lang: Lang): SkillInfo[] {
  const s = getState()
  const defs: { name: string; desc: L4 }[] = [
    {
      name: 'openfish-help',
      desc: L(
        'OpenFish 使用说明书：模型配置、房间投喂、衣柜天气、多宠物与手机连接指南',
        'OpenFish 使用說明書：模型設定、房間餵食、衣櫃天氣、多寵物與手機連線指南',
        'OpenFish built-in guide: models, room care, weather outfits, multi-pet & mobile sync',
        'OpenFish 使い方ガイド：モデル設定・お部屋のお世話・天気コーデ・複数ペットとスマホ連携',
      ),
    },
    {
      name: 'daily-companion',
      desc: L(
        '日常陪伴与情绪感知：根据作息、天气和饱食度自然互动',
        '日常陪伴與情緒感知：根據作息、天氣和飽食度自然互動',
        'Daily companion & mood awareness: natural reactions to schedule, weather, and hunger',
        '日常コンパニオン：生活リズム・天気・満腹度に合わせた自然な会話',
      ),
    },
    {
      name: 'memory-keeper',
      desc: L(
        '本地记忆整理：把重要的喜好、约定和旧聊天浓缩进手机本地记忆',
        '本機記憶整理：把重要的喜好、約定和舊聊天濃縮進手機本機記憶',
        'Local memory keeper: distills your preferences, plans, and older chats on-device',
        'ローカル記憶キーパー：好みや約束、過去の会話をスマホ内に整理・保存',
      ),
    },
  ]
  return defs.map(d => ({
    name: d.name,
    description: d.desc[lang],
    source: 'builtin' as const,
    enabled: s.skills[d.name] !== false,
  }))
}

// ---------- Settings Patcher ----------
function patchStandaloneSettings(pet: StoredPet, patch: DeepPartial<Config>): Config & { knowledge: KnowledgeLevel } {
  const s = getState()
  const shared = s.config

  if (patch.provider) {
    const pv = patch.provider
    const nextId = typeof pv.id === 'string' && (pv.id === 'custom' || presetOf(pv.id)) ? pv.id : shared.provider.id
    const preset = presetOf(nextId)
    const nextBase = typeof pv.baseUrl === 'string'
      ? (pv.baseUrl.trim() || preset?.baseUrl || '')
      : (nextId !== shared.provider.id ? (preset?.baseUrl || '') : shared.provider.baseUrl)
    const nextModel = typeof pv.model === 'string' && pv.model.trim()
      ? pv.model.trim()
      : (nextId !== shared.provider.id ? (preset?.models[0]?.id || '') : shared.provider.model)
    const slot = keySlot(nextId, nextBase)
    const keys = { ...(shared.provider.keys ?? {}) }
    let nextKey = shared.provider.apiKey

    if ('apiKey' in pv) {
      if (pv.apiKey === null) {
        delete keys[slot]
        nextKey = ''
      } else if (typeof pv.apiKey === 'string' && pv.apiKey.trim() && !isMasked(pv.apiKey)) {
        nextKey = pv.apiKey.trim()
        keys[slot] = nextKey
      } else if (slot !== keySlot(shared.provider.id, shared.provider.baseUrl)) {
        nextKey = keys[slot] ?? ''
      }
    } else if (slot !== keySlot(shared.provider.id, shared.provider.baseUrl)) {
      nextKey = keys[slot] ?? ''
    }

    let profiles = shared.provider.profiles ?? []
    if (Array.isArray(pv.profiles)) {
      profiles = (pv.profiles as ProviderProfile[]).map(incoming => {
        const old = shared.provider.profiles?.find(x => x.id === incoming.id)
        const realKey = incoming.apiKey && !isMasked(incoming.apiKey) ? incoming.apiKey.trim() : (old?.apiKey ?? '')
        return { ...incoming, apiKey: realKey }
      })
    }

    const modelInfo = preset?.models.find(m => m.id === nextModel)
    shared.provider = {
      ...shared.provider,
      id: nextId,
      baseUrl: nextBase,
      apiKey: nextKey,
      model: nextModel,
      utilityModel: typeof pv.utilityModel === 'string' && pv.utilityModel.trim() ? pv.utilityModel.trim() : nextModel,
      vision: typeof pv.vision === 'boolean' ? pv.vision : (modelInfo?.vision ?? shared.provider.vision),
      keys,
      ...(pv.headers !== undefined ? { headers: pv.headers as Record<string, string> } : {}),
      profiles,
      ...(pv.activeProfile !== undefined ? { activeProfile: pv.activeProfile } : {}),
      ...(pv.utilityProfile !== undefined ? { utilityProfile: pv.utilityProfile } : {}),
    }
  }

  if (patch.ui) {
    shared.ui = {
      ...shared.ui,
      ...(typeof patch.ui.fontScale === 'number' ? { fontScale: Math.min(1.6, Math.max(0.7, patch.ui.fontScale)) } : {}),
      ...(typeof patch.ui.sound === 'boolean' ? { sound: patch.ui.sound } : {}),
      ...(typeof patch.ui.notifications === 'boolean' ? { notifications: patch.ui.notifications } : {}),
      ...(patch.ui.theme ? { theme: patch.ui.theme } : {}),
      ...(typeof patch.ui.showThinking === 'boolean' ? { showThinking: patch.ui.showThinking } : {}),
      ...(patch.ui.language ? { language: patch.ui.language } : {}),
    }
  }

  if (patch.tools) {
    const nextSearchKey = 'searchKey' in patch.tools
      ? (patch.tools.searchKey === null ? '' : (typeof patch.tools.searchKey === 'string' && !isMasked(patch.tools.searchKey) && patch.tools.searchKey.trim() ? patch.tools.searchKey.trim() : shared.tools.searchKey))
      : shared.tools.searchKey
    shared.tools = {
      ...shared.tools,
      ...(typeof patch.tools.workspace === 'string' && patch.tools.workspace.trim() ? { workspace: patch.tools.workspace.trim() } : {}),
      ...(patch.tools.approval ? { approval: patch.tools.approval } : {}),
      ...(Array.isArray(patch.tools.disabled) ? { disabled: patch.tools.disabled as string[] } : {}),
      ...(typeof patch.tools.searchProvider === 'string' ? { searchProvider: patch.tools.searchProvider } : {}),
      ...(Array.isArray(patch.tools.mcpServers) ? { mcpServers: patch.tools.mcpServers as Config['tools']['mcpServers'] } : {}),
      searchKey: nextSearchKey,
    }
  }

  if (patch.computer) {
    shared.computer = {
      ...shared.computer,
      ...(typeof patch.computer.enabled === 'boolean' ? { enabled: patch.computer.enabled } : {}),
      ...(typeof patch.computer.desktop === 'boolean' ? { desktop: patch.computer.desktop } : {}),
      ...(typeof patch.computer.maxMinutes === 'number' ? { maxMinutes: patch.computer.maxMinutes } : {}),
      ...(typeof patch.computer.selfStart === 'boolean' ? { selfStart: patch.computer.selfStart } : {}),
    }
  }

  if (patch.human) {
    pet.human = {
      ...pet.human,
      ...(typeof patch.human.typingSpeed === 'number' ? { typingSpeed: Math.min(100, Math.max(1, patch.human.typingSpeed)) } : {}),
      ...(typeof patch.human.debounceMs === 'number' ? { debounceMs: Math.min(20_000, Math.max(0, patch.human.debounceMs)) } : {}),
      ...(patch.human.proactive ? { proactive: patch.human.proactive } : {}),
      ...(typeof patch.human.respectSleep === 'boolean' ? { respectSleep: patch.human.respectSleep } : {}),
      ...(patch.human.thinking ? { thinking: patch.human.thinking } : {}),
    }
  }

  if (patch.context?.maxTokens) {
    const maxTokens = Math.min(2_000_000, Math.max(16_000, Math.round(patch.context.maxTokens)))
    pet.contextCfg = { maxTokens, ...contextShape(maxTokens) }
  }

  if (patch.lang) {
    pet.lang = patch.lang
    pet.langChosen = true
  }
  if ('petProvider' in patch) {
    pet.petProvider = (patch.petProvider as PetProvider | null) ?? null
  }

  saveState()
  return { ...maskConfig(effectiveConfigForPet(pet)), knowledge: pet.knowledge }
}

// ---------- v0.6.0: Offline-Safe Update Check, Moments & Daily Secret Diary ----------
interface CachedUpdateEntry {
  latestVersion: string | null
  releaseUrl: string
  releaseNotes?: string
  publishedAt?: string
  checkedAt: number
  ok?: boolean
}

function normalizeVersion(v: string): string {
  return String(v || '').trim().replace(/^v/i, '')
}

function compareSemver(a: string, b: string): number {
  const parse = (raw: string) => {
    const clean = normalizeVersion(raw).split('+')[0]
    const [core, pre = ''] = clean.split('-', 2)
    const parts = core.split('.').map(n => {
      const x = parseInt(n, 10)
      return Number.isFinite(x) ? x : 0
    })
    return { major: parts[0] ?? 0, minor: parts[1] ?? 0, patch: parts[2] ?? 0, pre }
  }
  const pa = parse(a)
  const pb = parse(b)
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1
  if (!pa.pre && pb.pre) return 1
  if (pa.pre && !pb.pre) return -1
  if (pa.pre !== pb.pre) return pa.pre > pb.pre ? 1 : -1
  return 0
}

function readUpdateCache(): CachedUpdateEntry | null {
  try {
    const raw = localStorage.getItem(UPDATE_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return {
      latestVersion: typeof parsed.latestVersion === 'string' && parsed.latestVersion.trim() ? normalizeVersion(parsed.latestVersion) : null,
      releaseUrl: typeof parsed.releaseUrl === 'string' && parsed.releaseUrl ? parsed.releaseUrl : UPDATE_RELEASE_URL,
      ...(typeof parsed.releaseNotes === 'string' && parsed.releaseNotes ? { releaseNotes: parsed.releaseNotes } : {}),
      ...(typeof parsed.publishedAt === 'string' && parsed.publishedAt ? { publishedAt: parsed.publishedAt } : {}),
      checkedAt: typeof parsed.checkedAt === 'number' && Number.isFinite(parsed.checkedAt) ? parsed.checkedAt : 0,
      ok: Boolean(parsed.ok),
    }
  } catch {
    return null
  }
}

function writeUpdateCache(entry: CachedUpdateEntry): void {
  try {
    localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(entry))
  } catch { /* ignore storage quota/private mode */ }
}

function readDismissedUpdateVersion(): string {
  try {
    const raw = localStorage.getItem(UPDATE_DISMISSED_KEY)
    return raw ? normalizeVersion(raw) : ''
  } catch {
    return ''
  }
}

function writeDismissedUpdateVersion(version: string): void {
  try {
    const clean = normalizeVersion(version)
    if (clean) localStorage.setItem(UPDATE_DISMISSED_KEY, clean)
  } catch { /* ignore */ }
}

async function checkStandaloneUpdate(force = false): Promise<UpdateInfo> {
  const cached = readUpdateCache()
  const dismissedVer = readDismissedUpdateVersion()
  const isDismissed = (ver: string | null) =>
    Boolean(ver && dismissedVer && normalizeVersion(ver) === dismissedVer)

  if (!force && cached && cached.ok && cached.latestVersion && Date.now() - cached.checkedAt < UPDATE_TTL_MS) {
    const hasUpdate = compareSemver(cached.latestVersion, STANDALONE_APP_VERSION) > 0
    return {
      currentVersion: STANDALONE_APP_VERSION,
      latestVersion: cached.latestVersion,
      hasUpdate,
      dismissed: hasUpdate ? isDismissed(cached.latestVersion) : false,
      status: hasUpdate ? 'update_available' : 'up_to_date',
      releaseUrl: cached.releaseUrl || UPDATE_RELEASE_URL,
      ...(cached.releaseNotes ? { releaseNotes: cached.releaseNotes } : {}),
      ...(cached.publishedAt ? { publishedAt: cached.publishedAt } : {}),
      checkedAt: cached.checkedAt,
    }
  }

  const offlineFallback = (): UpdateInfo => ({
    currentVersion: STANDALONE_APP_VERSION,
    latestVersion: cached?.latestVersion ?? null,
    hasUpdate: false,
    dismissed: false,
    status: 'offline',
    releaseUrl: UPDATE_RELEASE_URL,
    checkedAt: Date.now(),
  })

  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort('timeout'), UPDATE_TIMEOUT_MS)
  try {
    const res = await externalFetch(
      UPDATE_API_URL,
      {
        method: 'GET',
        headers: { accept: 'application/vnd.github+json' },
        signal: ctl.signal,
      },
      UPDATE_TIMEOUT_MS,
    )
    if (!res.ok) return offlineFallback()
    const raw = await res.text()
    const data = raw ? JSON.parse(raw) : null
    const tag = typeof data?.tag_name === 'string' ? normalizeVersion(data.tag_name) : ''
    if (!tag) return offlineFallback()

    const releaseUrl = typeof data?.html_url === 'string' && /^https?:\/\//i.test(data.html_url)
      ? data.html_url
      : UPDATE_RELEASE_URL
    const releaseNotes = typeof data?.body === 'string' && data.body.trim()
      ? data.body.trim().slice(0, 4000)
      : undefined
    const publishedAt = typeof data?.published_at === 'string' && data.published_at
      ? data.published_at
      : undefined
    const checkedAt = Date.now()

    writeUpdateCache({
      latestVersion: tag,
      releaseUrl,
      ...(releaseNotes ? { releaseNotes } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      checkedAt,
      ok: true,
    })

    const hasUpdate = compareSemver(tag, STANDALONE_APP_VERSION) > 0
    return {
      currentVersion: STANDALONE_APP_VERSION,
      latestVersion: tag,
      hasUpdate,
      dismissed: hasUpdate ? isDismissed(tag) : false,
      status: hasUpdate ? 'update_available' : 'up_to_date',
      releaseUrl,
      ...(releaseNotes ? { releaseNotes } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      checkedAt,
    }
  } catch {
    return offlineFallback()
  } finally {
    clearTimeout(timer)
  }
}

// ---------- Moments (朋友圈) ----------
const WEATHER_COND_LABELS: Record<WeatherCond, L4> = {
  clear: L('晴', '晴', 'Clear', '晴れ'),
  cloudy: L('多云', '多雲', 'Cloudy', 'くもり'),
  fog: L('雾', '霧', 'Foggy', '霧'),
  drizzle: L('小雨', '毛毛雨', 'Drizzle', '小雨'),
  rain: L('下雨', '下雨', 'Rainy', '雨'),
  snow: L('下雪', '下雪', 'Snowy', '雪'),
  storm: L('雷阵雨', '雷陣雨', 'Stormy', '雷雨'),
}

function formatWeatherSummary(lang: Lang): string | undefined {
  const w = getState().weather
  if (!w.now) return undefined
  const condLabel = WEATHER_COND_LABELS[w.now.cond]?.[lang] ?? w.now.cond
  const place = w.place?.name ? `${w.place.name} ` : ''
  return `${place}${Math.round(w.now.tempC)}°C ${condLabel}`.trim()
}

let memMoments: MomentPost[] | null = null

function loadMoments(): MomentPost[] {
  if (memMoments) return memMoments
  try {
    const raw = localStorage.getItem(MOMENTS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        memMoments = parsed
          .filter((x): x is MomentPost => Boolean(x && typeof x === 'object' && typeof x.id === 'string' && typeof x.petId === 'string'))
          .map(x => ({
            ...x,
            likes: Array.isArray(x.likes) ? x.likes.filter((l: unknown): l is string => typeof l === 'string') : [],
            comments: Array.isArray(x.comments) ? x.comments : [],
          }))
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, MAX_MOMENTS)
        return memMoments
      }
    }
  } catch { /* ignore corrupt moments */ }
  memMoments = []
  return memMoments
}

function saveMoments(): void {
  if (!memMoments) return
  memMoments = [...memMoments].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_MOMENTS)
  try {
    localStorage.setItem(MOMENTS_KEY, JSON.stringify(memMoments))
  } catch { /* ignore quota full */ }
}

function commitMoments(candidate: MomentPost[], errorMessage?: string): MomentPost[] {
  const normalized = [...candidate].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_MOMENTS)
  const serialized = JSON.stringify(normalized)
  try {
    localStorage.setItem(MOMENTS_KEY, serialized)
  } catch {
    throw httpErr(507, errorMessage ?? t('手机存储空间不足，数据未保存，请清理空间后重试'))
  }
  memMoments = normalized
  return memMoments
}

function userDisplayNameFor(pet?: StoredPet): string {
  const s = getState()
  const fallback = L('我', '我', 'Me', 'わたし')[uiLang()]
  return pet?.profile?.userName?.trim()
    || s.pets[defaultPetId()]?.profile?.userName?.trim()
    || fallback
}

function hydrateMoment(post: MomentPost): MomentPost {
  const s = getState()
  const owner = s.pets[post.petId]
  const deleted = s.tokenStats.deletedPets[post.petId]
  const petName = owner?.profile?.name || post.petName || deleted?.name || t('大肥鱼')
  const petAvatar = owner?.profile?.avatar || post.petAvatar || deleted?.avatar || ''
  const comments: MomentComment[] = (post.comments ?? []).map(c => {
    let authorName = c.authorName
    if (c.authorId === 'user') {
      authorName = userDisplayNameFor(owner)
    } else {
      const cp = s.pets[c.authorId]
      const cd = s.tokenStats.deletedPets[c.authorId]
      authorName = cp?.profile?.name || c.authorName || cd?.name || c.authorId
    }
    return { ...c, authorName }
  })
  return {
    ...post,
    petName,
    petAvatar,
    likes: [...(post.likes ?? [])],
    comments,
  }
}

function cleanSocialText(raw: string, maxLen = 280): string {
  return (raw ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(MOOD_RE, '')
    .replace(STICKER_RE, '')
    .replace(/^[ \t]*(?:\/\/|／／)[ \t]*$/gm, '')
    .replace(/\s*\/\/\s*/g, ' ')
    .replace(/^["'「『“”]+|["'」』“”]+$/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLen)
}

function fastTargetForPet(pet: StoredPet): LlmTarget {
  const tg = resolveTargetForPet(pet)
  const preset = presetOf(tg.providerId)
  return {
    ...tg,
    thinking: preset?.thinking?.includes('off') ? 'off' : tg.thinking,
  }
}

function fallbackMomentText(pet: StoredPet, st: PetStatus, weatherStr?: string, promptHint?: string): string {
  const lang = pet.lang
  const fav = pet.favFood || L('好吃的', '好吃的', 'good food', 'おいしいもの')[lang]
  const act = st.text
  const outfit = st.outfit?.name
  const templates: Record<Lang, string[]> = {
    'zh-CN': [
      `今天一直在${act}，感觉整个人都慢下来了${st.moodEmoji}${weatherStr ? ` 外面${weatherStr}，适合窝在屋里。` : ''}`,
      `刚才突然好想吃${fav}……${outfit ? `穿着${outfit}在家溜达，` : ''}今天也算是${st.mood}的一天吧${st.moodEmoji}`,
      `${act}中～${promptHint ? `顺便惦记着「${promptHint.slice(0, 30)}」，` : ''}希望今晚也能睡个好觉！`,
    ],
    'zh-TW': [
      `今天一直在${act}，感覺整個人都慢下來了${st.moodEmoji}${weatherStr ? ` 外面${weatherStr}，適合窩在屋裡。` : ''}`,
      `剛才突然好想吃${fav}……${outfit ? `穿著${outfit}在家晃悠，` : ''}今天也算是${st.mood}的一天吧${st.moodEmoji}`,
      `${act}中～${promptHint ? `順便惦記著「${promptHint.slice(0, 30)}」，` : ''}希望今晚也能睡個好覺！`,
    ],
    en: [
      `Spent the day ${act.toLowerCase()} and taking it slow ${st.moodEmoji}${weatherStr ? ` (${weatherStr} outside, peak cozy weather.)` : ''}`,
      `Suddenly craving ${fav} right now...${outfit ? ` Wearing my ${outfit} and` : ''} feeling ${st.mood.toLowerCase()} today ${st.moodEmoji}`,
      `Currently ${act.toLowerCase()}~${promptHint ? ` Thinking about "${promptHint.slice(0, 40)}".` : ''} Wishing everyone a cozy evening!`,
    ],
    ja: [
      `今日はずっと${act}、のんびり過ごしてる${st.moodEmoji}${weatherStr ? ` 外は${weatherStr}だからおうち日和かも。` : ''}`,
      `急に${fav}が食べたくなってきた……${outfit ? `${outfit}を着てゴロゴロ、` : ''}今日も${st.mood}な一日${st.moodEmoji}`,
      `${act}〜${promptHint ? `「${promptHint.slice(0, 30)}」のこともちょっと考え中。` : ''}今夜もぐっすり眠れますように！`,
    ],
  }
  const pool = templates[lang]
  return pool[Math.floor(Math.random() * pool.length)]
}

function fallbackPeerComment(peer: StoredPet, ownerName: string): string {
  const templates: Record<Lang, string[]> = {
    'zh-CN': [
      `${ownerName}这小日子过得也太舒服了吧～`,
      `路过点个赞！下次记得叫我一起玩`,
      `哈哈哈我也正想干这个呢，好巧！`,
      `看起来心情不错嘛，分我一点好运～`,
    ],
    'zh-TW': [
      `${ownerName}這小日子過得也太舒服了吧～`,
      `路過按個讚！下次記得叫我一起玩`,
      `哈哈哈我也正想做這個呢，好巧！`,
      `看起來心情不錯嘛，分我一點好運～`,
    ],
    en: [
      `Looks super cozy, ${ownerName}!`,
      `Dropping a like~ save a spot for me next time!`,
      `Haha same vibe over here today!`,
      `Love this mood, sending good vibes~`,
    ],
    ja: [
      `${ownerName}、めちゃくちゃのんびりしてていいなぁ〜`,
      `通りすがりのいいね！今度わたしも混ぜてね`,
      `わかる〜！わたしも今そんな気分だった`,
      `楽しそうでなにより！こっちまでほっこりした〜`,
    ],
  }
  const pool = templates[peer.lang]
  return pool[Math.floor(Math.random() * pool.length)]
}

function fallbackOwnerReply(owner: StoredPet): string {
  const u = owner.profile?.userName || L('你', '你', 'you', 'きみ')[owner.lang]
  const templates: Record<Lang, string[]> = {
    'zh-CN': [
      `嘿嘿被${u}刷到啦～`,
      `就知道${u}会来评论！下次一起呀`,
      `谢谢${u}捧场，今天心情更好了～`,
    ],
    'zh-TW': [
      `嘿嘿被${u}滑到啦～`,
      `就知道${u}會來留言！下次一起呀`,
      `謝謝${u}捧場，今天心情更好了～`,
    ],
    en: [
      `Hehe caught me posting, ${u}~`,
      `Knew you'd drop by! Let's hang out later~`,
      `Thanks for stopping by, made my day even better!`,
    ],
    ja: [
      `えへへ、${u}に見つかっちゃった〜`,
      `コメントありがとう！またあとでお話しよ〜`,
      `わーい、反応くれてうれしいな！`,
    ],
  }
  const pool = templates[owner.lang]
  return pool[Math.floor(Math.random() * pool.length)]
}

async function generateMomentPost(pet: StoredPet, promptHint?: string): Promise<MomentPost> {
  const st = statusOfPet(pet)
  ensureTodayTimeline(pet)
  const lang = pet.lang
  const weatherStr = formatWeatherSummary(lang)
  const outfitStr = st.outfit ? `${st.outfit.emoji} ${st.outfit.name}` : undefined

  let text = ''
  if (hasApiKey(effectiveConfigForPet(pet))) {
    try {
      const events = pet.todayEvents.slice(-6).map(e => `- ${e.text}`).join('\n')
      const mems = [...pet.memories]
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.importance - a.importance || b.updatedAt - a.updatedAt)
        .slice(0, 6)
        .map(m => `- ${m.text}`)
        .join('\n')
      const recentChat = pet.messages
        .slice(-6)
        .filter(m => m.text)
        .map(m => `${m.role === 'user' ? (pet.profile?.userName || 'User') : (pet.profile?.name || 'Me')}: ${m.text.slice(0, 80)}`)
        .join('\n')

      const sysRule = L(
        '\n\n【发朋友圈】请你以自己的口吻写一条简短、自然、有生活气的朋友圈动态（1到3句话，30~120字）。不要用标题、列表、引号、//分隔符或[表情包]/[心情]标记，不要像AI总结，直接输出动态正文即可。',
        '\n\n【發朋友圈】請你以自己的口吻寫一條簡短、自然、有生活氣的朋友圈動態（1到3句話，30~120字）。不要用標題、列表、引號、//分隔符號或[表情包]/[心情]標記，直接輸出動態正文即可。',
        '\n\n[Moments Post] Write a short, vivid, casual social feed post in your own voice (1-3 sentences, under 220 chars). No titles, bullet lists, quotes, // separators, or [sticker]/[mood] tags. Output ONLY the post text.',
        '\n\n【モーメンツ投稿】あなたの普段の口調で、短くて自然なSNS投稿を1〜3文で書いてください。見出し・箇条書き・引用符・//区切り・[表情包]/[心情]タグは使わず、本文だけを出力してください。',
      )[lang]

      const userPrompt = [
        `Current activity: ${st.text}`,
        `Mood: ${st.mood} ${st.moodEmoji}`,
        outfitStr ? `Outfit: ${outfitStr}` : '',
        weatherStr ? `Weather: ${weatherStr}` : '',
        events ? `Today's events:\n${events}` : '',
        mems ? `Recent memories:\n${mems}` : '',
        recentChat ? `Recent chat:\n${recentChat}` : '',
        promptHint ? `Topic hint: ${promptHint}` : '',
      ].filter(Boolean).join('\n\n')

      const res = await callLlm(fastTargetForPet(pet), (pet.persona || '') + sysRule, [{ role: 'user', text: userPrompt }], undefined, 260)
      recordTokens(pet, 'other', res.usage)
      saveState()
      text = cleanSocialText(res.text, 280)
    } catch {
      text = ''
    }
  }

  if (!text) {
    text = fallbackMomentText(pet, st, weatherStr, promptHint)
  }

  const post: MomentPost = {
    id: uid('mom-'),
    petId: pet.id,
    petName: pet.profile?.name || t('大肥鱼'),
    petAvatar: pet.profile?.avatar || '',
    text,
    mood: st.mood,
    moodEmoji: st.moodEmoji,
    ...(weatherStr ? { weather: weatherStr } : {}),
    ...(outfitStr ? { outfit: outfitStr } : {}),
    likes: [],
    comments: [],
    createdAt: Date.now(),
  }

  const next = [post, ...loadMoments()]
  commitMoments(next)

  void schedulePeerMomentReactions(post.id)
  return hydrateMoment(post)
}

async function schedulePeerMomentReactions(momentId: string): Promise<void> {
  try {
    const s = getState()
    const initial = loadMoments().find(m => m.id === momentId)
    if (!initial) return
    const ownerName = s.pets[initial.petId]?.profile?.name || initial.petName || ''
    const others = Object.values(s.pets).filter(p => p.id !== initial.petId && p.onboarded && p.profile)
    if (!others.length) return

    const count = Math.min(others.length, others.length >= 2 && Math.random() < 0.7 ? 2 : 1)
    const r = rng((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0)
    const pickedPeers = sample(r, others, count)

    for (let i = 0; i < pickedPeers.length; i++) {
      const peerId = pickedPeers[i].id
      await new Promise(resolve => setTimeout(resolve, 1100 + Math.floor(Math.random() * 1600)))

      const livePost = loadMoments().find(m => m.id === momentId)
      const peer = getState().pets[peerId]
      if (!livePost || !peer || !peer.onboarded || !peer.profile) continue

      if (!livePost.likes.includes(peer.id)) {
        const next = structuredClone(loadMoments())
        const targetPost = next.find(m => m.id === momentId)
        if (targetPost && !targetPost.likes.includes(peer.id)) {
          targetPost.likes.push(peer.id)
          try { commitMoments(next) } catch { /* ignore background quota full */ }
        }
      }

      const shouldComment = i === 0 || Math.random() < 0.55
      if (!shouldComment) continue

      let commentText = ''
      if (hasApiKey(effectiveConfigForPet(peer))) {
        try {
          const rule = L(
            `\n\n【朋友圈评论】好友「${ownerName}」发了一条朋友圈，请你用自己的口吻写一条简短俏皮的评论（1句话，30字以内）。不要带引号或表情包标记，直接输出评论。`,
            `\n\n【朋友圈留言】好友「${ownerName}」發了一條朋友圈，請你用自己的口吻寫一條簡短俏皮的留言（1句話，30字以內）。不要帶引號或表情包標記，直接輸出留言。`,
            `\n\n[Moments Comment] Your friend "${ownerName}" posted on Moments. Write 1 short playful comment in your own voice (under 80 chars, no quotes/tags). Output ONLY the comment.`,
            `\n\n【モーメンツコメント】友だちの「${ownerName}」の投稿に、あなたらしい短い一言コメントを返してください（1文・35文字以内、引用符なし）。コメント本文のみ出力してください。`,
          )[peer.lang]
          const res = await callLlm(fastTargetForPet(peer), (peer.persona || '') + rule, [{ role: 'user', text: livePost.text }], undefined, 120)
          recordTokens(peer, 'other', res.usage)
          saveState()
          commentText = cleanSocialText(res.text, 120)
        } catch {
          commentText = ''
        }
      }
      if (!commentText) commentText = fallbackPeerComment(peer, ownerName || peer.profile.name)

      // Re-verify post wasn't deleted while awaiting LLM
      const next = structuredClone(loadMoments())
      const stillThere = next.find(m => m.id === momentId)
      if (!stillThere) return
      stillThere.comments.push({
        id: uid('mc-'),
        momentId,
        authorId: peer.id,
        authorName: peer.profile.name,
        text: commentText,
        createdAt: Date.now(),
      })
      try { commitMoments(next) } catch { /* ignore background quota full */ }
    }
  } catch { /* non-blocking background reactions never fail requests */ }
}

async function scheduleOwnerCommentReply(momentId: string, userComment: MomentComment): Promise<void> {
  try {
    await new Promise(resolve => setTimeout(resolve, 900 + Math.floor(Math.random() * 1200)))
    const livePost = loadMoments().find(m => m.id === momentId)
    if (!livePost) return
    const owner = getState().pets[livePost.petId]
    if (!owner || !owner.onboarded || !owner.profile) return

    const userName = userComment.authorName || userDisplayNameFor(owner)
    let replyText = ''
    if (hasApiKey(effectiveConfigForPet(owner))) {
      try {
        const rule = L(
          `\n\n【回复朋友圈评论】你在自己发的朋友圈下面回复「${userName}」的评论。保持你平时说话的口吻，简短自然（1到2句话，50字以内），不要带引号、//分隔符或系统标记，直接输出回复正文。`,
          `\n\n【回覆朋友圈留言】你在自己發的朋友圈下面回覆「${userName}」的留言。保持你平時說話的口吻，簡短自然（1到2句話，50字以內），不要帶引號、//分隔符號或系統標記，直接輸出回覆正文。`,
          `\n\n[Reply to Moments Comment] Reply to ${userName}'s comment under your Moments post in your own casual voice (1-2 short sentences, under 120 chars). No quotes, // separators, or tags. Output ONLY the reply.`,
          `\n\n【コメント返信】自分の投稿についた「${userName}」からのコメントに、普段の口調で短く自然に返信してください（1〜2文、引用符やタグ不要）。本文のみ出力してください。`,
        )[owner.lang]
        const contextText = `My post: ${livePost.text}\n${userName}'s comment: ${userComment.text}`
        const res = await callLlm(fastTargetForPet(owner), (owner.persona || '') + rule, [{ role: 'user', text: contextText }], undefined, 140)
        recordTokens(owner, 'other', res.usage)
        saveState()
        replyText = cleanSocialText(res.text, 160)
      } catch {
        replyText = ''
      }
    }
    if (!replyText) replyText = fallbackOwnerReply(owner)

    const next = structuredClone(loadMoments())
    const stillThere = next.find(m => m.id === momentId)
    if (!stillThere) return
    stillThere.comments.push({
      id: uid('mc-'),
      momentId,
      authorId: owner.id,
      authorName: owner.profile.name,
      replyToId: userComment.id,
      text: replyText,
      createdAt: Date.now(),
    })
    try { commitMoments(next) } catch { /* ignore background quota full */ }
  } catch { /* non-blocking background reply never fails requests */ }
}

// ---------- Daily Secret Diary (每日日记) ----------
let memDiaries: Record<string, DiaryEntry[]> | null = null

function loadDiaries(): Record<string, DiaryEntry[]> {
  if (memDiaries) return memDiaries
  try {
    const raw = localStorage.getItem(DIARY_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const out: Record<string, DiaryEntry[]> = {}
        for (const [pid, arr] of Object.entries(parsed)) {
          if (!Array.isArray(arr)) continue
          out[pid] = arr
            .filter((e): e is DiaryEntry => Boolean(e && typeof e === 'object' && typeof e.day === 'string' && typeof e.body === 'string'))
            .sort((a, b) => b.day.localeCompare(a.day))
            .slice(0, MAX_DIARIES_PER_PET)
        }
        memDiaries = out
        return memDiaries
      }
    }
  } catch { /* ignore corrupt diary */ }
  memDiaries = {}
  return memDiaries
}

function saveDiaries(): void {
  if (!memDiaries) return
  for (const pid of Object.keys(memDiaries)) {
    memDiaries[pid] = [...memDiaries[pid]]
      .sort((a, b) => b.day.localeCompare(a.day))
      .slice(0, MAX_DIARIES_PER_PET)
  }
  try {
    localStorage.setItem(DIARY_KEY, JSON.stringify(memDiaries))
  } catch { /* ignore quota full */ }
}

function commitDiaries(candidate: Record<string, DiaryEntry[]>, errorMessage?: string): Record<string, DiaryEntry[]> {
  const normalized: Record<string, DiaryEntry[]> = {}
  for (const [pid, arr] of Object.entries(candidate)) {
    normalized[pid] = [...arr]
      .sort((a, b) => b.day.localeCompare(a.day))
      .slice(0, MAX_DIARIES_PER_PET)
  }
  const serialized = JSON.stringify(normalized)
  try {
    localStorage.setItem(DIARY_KEY, serialized)
  } catch {
    throw httpErr(507, errorMessage ?? t('手机存储空间不足，数据未保存，请清理空间后重试'))
  }
  memDiaries = normalized
  return memDiaries
}

function fallbackDiaryEntry(
  pet: StoredPet,
  day: string,
  st: PetStatus,
  dayMsgs: ChatMessage[],
  weatherStr?: string,
): { title: string; body: string; highlights: string[] } {
  const lang = pet.lang
  const u = pet.profile?.userName || L('你', '你', 'you', 'きみ')[lang]
  const talked = dayMsgs.length > 0
  const lastUserMsg = [...dayMsgs].reverse().find(m => m.role === 'user' && m.text.trim())
  const snippet = lastUserMsg ? lastUserMsg.text.trim().slice(0, 36) : ''

  if (lang === 'en') {
    const title = talked ? `A cozy day with ${u}` : `Quiet little day (${day.slice(5)})`
    const p1 = weatherStr
      ? `The weather was ${weatherStr} today. I spent a good chunk of time ${st.text.toLowerCase()}, feeling ${st.mood.toLowerCase()}.`
      : `Today went by at its own gentle pace. I spent a good chunk of time ${st.text.toLowerCase()}, feeling ${st.mood.toLowerCase()}.`
    const p2 = talked
      ? `Chatted with ${u} (${dayMsgs.length} messages!)${snippet ? ` — still thinking about "${snippet}".` : '.'} Somehow even ordinary days feel warmer when we talk.`
      : `It was a quiet day with my own thoughts, daydreaming a little and wishing for ${pet.favFood}. Hope tomorrow we'll have lots to catch up on.`
    const highlights = [
      st.text,
      ...(talked ? [`Chatted with ${u} (${dayMsgs.length} msgs)`] : [`Thought about ${pet.favFood}`]),
    ]
    return { title, body: `${p1}\n\n${p2}`, highlights }
  }

  if (lang === 'ja') {
    const title = talked ? `${u}と話した日` : `静かな一日（${day.slice(5)}）`
    const p1 = weatherStr
      ? `今日は${weatherStr}。ほとんど${st.text}、気分は${st.mood}だった。`
      : `今日はのんびりした一日。ほとんど${st.text}、気分は${st.mood}だった。`
    const p2 = talked
      ? `${u}とたくさん話せてうれしかった${snippet ? `。「${snippet}」って話、なんだか心に残ってる` : ''}。何気ない毎日も、話せる相手がいるとあったかいな。`
      : `静かにひとりの時間を過ごして、ちょっとだけ${pet.favFood}のことを考えていた。明日はもっといろんな話ができたらいいな。`
    const highlights = [
      st.text,
      ...(talked ? [`${u}とおしゃべりした`] : [`${pet.favFood}を思い浮かべた`]),
    ]
    return { title, body: `${p1}\n\n${p2}`, highlights }
  }

  if (lang === 'zh-TW') {
    const title = talked ? `和${u}聊天的一天` : `安靜的小日子（${day.slice(5)}）`
    const p1 = weatherStr
      ? `今天外面${weatherStr}，我大多時間都在${st.text}，整個人感覺${st.mood}。`
      : `今天過得慢悠悠的，我大多時間都在${st.text}，整個人感覺${st.mood}。`
    const p2 = talked
      ? `今天和${u}聊了 ${dayMsgs.length} 句${snippet ? `，還記得聊到「${snippet}」的時候心裡暖暖的` : ''}。就算只是隨口閒聊，有伴的感覺也真好。`
      : `今天比較安靜，自己待著發了會兒呆，又偷偷饞${pet.favFood}了。希望明天能和${u}多說說話。`
    const highlights = [
      st.text,
      ...(talked ? [`和${u}聊了天`] : [`偷偷想吃${pet.favFood}`]),
    ]
    return { title, body: `${p1}\n\n${p2}`, highlights }
  }

  const title = talked ? `和${u}聊天的一天` : `安静的小日子（${day.slice(5)}）`
  const p1 = weatherStr
    ? `今天外面${weatherStr}，我大多时间都在${st.text}，整个人感觉${st.mood}。`
    : `今天过得慢悠悠的，我大多时间都在${st.text}，整个人感觉${st.mood}。`
  const p2 = talked
    ? `今天和${u}聊了 ${dayMsgs.length} 句${snippet ? `，还记得聊到「${snippet}」的时候心里暖暖的` : ''}。就算只是随口闲聊，有伴的感觉也真好。`
    : `今天比较安静，自己待着发了会儿呆，又偷偷馋${pet.favFood}了。希望明天能和${u}多说说话。`
  const highlights = [
    st.text,
    ...(talked ? [`和${u}聊了天`] : [`偷偷想吃${pet.favFood}`]),
  ]
  return { title, body: `${p1}\n\n${p2}`, highlights }
}

async function generateStandaloneDiary(pet: StoredPet, day: string, force: boolean): Promise<DiaryEntry> {
  if (!pet.onboarded || !pet.profile) throw httpErr(400, t('还没有孵出来'))
  const existingList = loadDiaries()[pet.id] ?? []
  const existingIdx = existingList.findIndex(e => e.day === day)
  const existing = existingIdx >= 0 ? existingList[existingIdx] : undefined
  if (existing && !force) return existing

  const st = statusOfPet(pet)
  const isToday = day === dayKey()
  if (isToday) ensureTodayTimeline(pet)

  const lang = pet.lang
  const weatherStr = isToday ? formatWeatherSummary(lang) : undefined
  const dayMsgs = pet.messages.filter(m => dayKey(m.ts) === day && (m.text || m.sticker))
  const dayMems = pet.memories.filter(m => dayKey(m.createdAt) === day || dayKey(m.updatedAt) === day)
  const topMems = [...pet.memories]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.importance - a.importance || b.updatedAt - a.updatedAt)
    .slice(0, 6)

  let title = ''
  let body = ''
  let highlights: string[] = []

  if (hasApiKey(effectiveConfigForPet(pet))) {
    try {
      const chatText = dayMsgs
        .slice(-24)
        .map(m => `${m.role === 'user' ? (pet.profile?.userName || 'User') : (pet.profile?.name || 'Me')}: ${m.text || (m.sticker ? `[${m.sticker}]` : '')}`)
        .join('\n')
      const memText = [...new Set([...dayMems, ...topMems].map(m => m.text))].slice(0, 8).map(x => `- ${x}`).join('\n')
      const eventText = isToday ? pet.todayEvents.slice(-8).map(e => `- ${e.text}`).join('\n') : ''

      const sysRule = [
        pet.persona || '',
        '',
        'You are writing your private first-person Daily Secret Diary entry for the end of the day.',
        `Write in ${lang}, staying completely true to your personality and warm personal voice.`,
        'Return STRICT JSON ONLY (no markdown fences or extra commentary) with this exact shape:',
        '{',
        '  "title": "short warm diary title (<=20 chars)",',
        '  "body": "warm, sincere, first-person diary entry (2-3 short paragraphs, 120-280 chars; no // splitters, no [mood]/[sticker] tags)",',
        '  "highlights": ["short highlight 1", "short highlight 2"]',
        '}',
      ].join('\n')

      const userPrompt = [
        `Date: ${day}`,
        `Current mood: ${st.mood} ${st.moodEmoji}`,
        `Current activity: ${st.text}`,
        st.outfit ? `Outfit: ${st.outfit.name}` : '',
        weatherStr ? `Weather: ${weatherStr}` : '',
        eventText ? `Today's events:\n${eventText}` : '',
        chatText ? `Messages from ${day}:\n${chatText}` : `No chat messages recorded on ${day}.`,
        memText ? `Memories:\n${memText}` : '',
      ].filter(Boolean).join('\n\n')

      const res = await callLlm(fastTargetForPet(pet), sysRule, [{ role: 'user', text: userPrompt }], undefined, 600)
      recordTokens(pet, 'other', res.usage)
      saveState()

      const parsed = extractJsonObject(res.text)
      if (parsed) {
        if (typeof parsed.title === 'string') title = cleanSocialText(parsed.title, 40)
        if (typeof parsed.body === 'string') body = cleanSocialText(parsed.body, 1200)
        if (Array.isArray(parsed.highlights)) {
          highlights = parsed.highlights
            .filter((x): x is string => typeof x === 'string')
            .map(x => cleanSocialText(x, 60))
            .filter(Boolean)
            .slice(0, 4)
        }
      } else {
        const cleaned = cleanSocialText(res.text, 1200)
        if (cleaned.length >= 20) body = cleaned
      }
    } catch {
      title = ''
      body = ''
      highlights = []
    }
  }

  if (!body) {
    const fb = fallbackDiaryEntry(pet, day, st, dayMsgs, weatherStr)
    title = title || fb.title
    body = fb.body
    if (!highlights.length) highlights = fb.highlights
  } else if (!title) {
    const fb = fallbackDiaryEntry(pet, day, st, dayMsgs, weatherStr)
    title = fb.title
  }

  const now = Date.now()
  const entry: DiaryEntry = {
    day,
    petId: pet.id,
    title,
    mood: st.mood,
    moodEmoji: st.moodEmoji,
    ...(weatherStr ? { weather: weatherStr } : {}),
    body,
    ...(highlights.length ? { highlights } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }

  const nextAll = structuredClone(loadDiaries())
  const nextList = nextAll[pet.id] ? [...nextAll[pet.id]] : []
  const nextIdx = nextList.findIndex(e => e.day === day)
  if (nextIdx >= 0) nextList[nextIdx] = entry
  else nextList.unshift(entry)
  nextAll[pet.id] = nextList
  commitDiaries(nextAll)
  return entry
}

// ---------- Main Standalone Fetch Router ----------
function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

async function parseJsonBody(init?: RequestInit): Promise<any> {
  if (!init?.body) return {}
  if (typeof init.body === 'string') return init.body.trim() ? JSON.parse(init.body) : {}
  if (init.body instanceof Blob) {
    const txt = await init.body.text()
    return txt.trim() ? JSON.parse(txt) : {}
  }
  return {}
}

export async function standaloneFetch(urlStr: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase()
  const parsed = new URL(urlStr, 'http://localhost')
  const path = parsed.pathname
  const q = parsed.searchParams

  try {
    // Serve stored uploaded files (/files/<id>)
    if (path.startsWith('/files/')) {
      await ensureFilesReady()
      const id = decodeURIComponent(path.slice(7))
      const f = loadFiles().get(id)
      if (!f) throw httpErr(404, t('图片找不到了'))
      const res = await fetch(f.dataUrl)
      return res
    }

    if (path === '/api/ping') {
      return jsonResponse({ ok: true, standalone: true, version: SERVER_VERSION })
    }

    const s = getState()
    const seg = path.split('/').filter(Boolean) // ['api', ...]
    const pet = () => getPet(q.get('pet'))

    // ---- Boot ----
    if (path === '/api/boot' && method === 'GET') {
      await ensureFilesReady()
      ensureStandaloneProactiveTimer()
      const p = pet()
      const eff = effectiveConfigForPet(p)
      const langPref = s.config.ui.language
      const boot: Boot & { customStickers: CustomSticker[] } = {
        onboarded: p.onboarded && Boolean(p.profile),
        hasKey: hasApiKey(eff),
        profile: p.profile,
        status: p.onboarded ? statusOfPet(p) : null,
        config: maskConfig(eff),
        context: contextOfPet(p),
        approvals: [] as Approval[],
        local: true,
        knowledge: p.knowledge,
        pets: listPetSummaries(),
        rooms: Object.values(s.rooms).map(r => r.room),
        language: langPref && langPref !== 'system' ? langPref : uiLang(),
        customStickers: hydrateCustomStickers(s.customStickers ?? []),
      }
      saveState()
      return jsonResponse(boot)
    }

    // ---- Custom Stickers ----
    if (path === '/api/stickers' && method === 'GET') {
      await ensureFilesReady()
      return jsonResponse(hydrateCustomStickers(s.customStickers ?? []))
    }
    if (path === '/api/stickers' && method === 'POST') {
      const b = await parseJsonBody(init)
      const fileId = typeof b.fileId === 'string' ? b.fileId.trim() : ''
      if (!fileId) throw httpErr(400, t('图片找不到了'))
      const label = sanitizeCustomStickerLabel(b.label)
      if (!label) throw httpErr(400, t('「{label}」不能是空的', { label: t('表情') }))
      const stored = await getStoredFileAsync(fileId)
      if (!stored) throw httpErr(404, t('图片找不到了'))
      const existing = s.customStickers ?? []
      if (existing.length >= MAX_CUSTOM_STICKERS) {
        throw httpErr(400, t('「{label}」太长了', { label: t('表情') }))
      }
      const rawId = uid('').replace(/[^a-z0-9]/gi, '').slice(0, 12)
      const created: CustomSticker = {
        id: `cs_${rawId || Date.now().toString(36)}`,
        label,
        fileId,
        url: `/files/${fileId}`,
        createdAt: Date.now(),
      }
      const candidate = structuredClone(s)
      candidate.customStickers = [...(candidate.customStickers ?? []), created]
      commitCandidateState(candidate)
      const hydratedList = hydrateCustomStickers(getState().customStickers ?? [])
      emitStandaloneEvent({ type: 'stickers', petId: defaultPetId(), stickers: hydratedList })
      return jsonResponse(hydrateCustomSticker(created))
    }
    if (seg[0] === 'api' && seg[1] === 'stickers' && seg[2] && !seg[3]) {
      const sid = decodeURIComponent(seg[2])
      if (method === 'PATCH') {
        await ensureFilesReady()
        const b = await parseJsonBody(init)
        const label = sanitizeCustomStickerLabel(b.label)
        if (!label) throw httpErr(400, t('「{label}」不能是空的', { label: t('表情') }))
        const candidate = structuredClone(s)
        const list = candidate.customStickers ?? []
        const target = list.find(x => x.id === sid)
        if (!target) throw httpErr(404, t('图片找不到了'))
        target.label = label
        commitCandidateState(candidate)
        const hydratedList = hydrateCustomStickers(getState().customStickers ?? [])
        emitStandaloneEvent({ type: 'stickers', petId: defaultPetId(), stickers: hydratedList })
        return jsonResponse(hydrateCustomSticker(target))
      }
      if (method === 'DELETE') {
        await ensureFilesReady()
        const candidate = structuredClone(s)
        const list = candidate.customStickers ?? []
        const idx = list.findIndex(x => x.id === sid)
        if (idx < 0) throw httpErr(404, t('图片找不到了'))
        list.splice(idx, 1)
        candidate.customStickers = list
        commitCandidateState(candidate)
        const hydratedList = hydrateCustomStickers(getState().customStickers ?? [])
        emitStandaloneEvent({ type: 'stickers', petId: defaultPetId(), stickers: hydratedList })
        return jsonResponse({ ok: true })
      }
    }

    // ---- Pets ----
    if (path === '/api/pets' && method === 'GET') {
      return jsonResponse(listPetSummaries())
    }
    if (path === '/api/pets' && method === 'POST') {
      if (Object.keys(s.pets).length >= MAX_PETS) {
        throw httpErr(400, t('最多同时养 {n} 条，先送走一条再来吧', { n: MAX_PETS }))
      }
      const b = await parseJsonBody(init)
      const lang: Lang = b.lang ? resolveLang(b.lang) : uiLang()
      const id = uid('pet-')
      const maxOrder = Math.max(-1, ...Object.values(s.pets).map(x => Number.isFinite(x.order) ? x.order : 0))
      const created = createEmptyPet(id, maxOrder + 1, lang)
      if (b.lang) created.langChosen = true
      created.human = { ...s.config.human }
      created.contextCfg = { ...s.config.context }
      s.pets[id] = created
      saveState()
      const list = listPetSummaries()
      emitStandaloneEvent({ type: 'pets', pets: list })
      return jsonResponse(summaryOfPet(created))
    }
    if (seg[0] === 'api' && seg[1] === 'pets' && seg[2]) {
      const pid = decodeURIComponent(seg[2])
      const target = getPet(pid)
      if (seg[3] === 'read' && method === 'POST') {
        target.unread = 0
        saveState()
        emitStandaloneEvent({ type: 'pets', pets: listPetSummaries() })
        return jsonResponse(summaryOfPet(target))
      }
      if (!seg[3] && method === 'PATCH') {
        const b = await parseJsonBody(init)
        if (typeof b.muted === 'boolean') target.muted = b.muted
        if (typeof b.order === 'number' && Number.isFinite(b.order)) {
          const orderedIds = Object.values(s.pets)
            .sort((a, b2) => (a.order ?? 0) - (b2.order ?? 0) || a.createdAt - b2.createdAt)
            .map(x => x.id)
            .filter(x => x !== pid)
          orderedIds.splice(Math.max(0, Math.min(orderedIds.length, Math.round(b.order))), 0, pid)
          orderedIds.forEach((id2, i) => { s.pets[id2].order = i })
        }
        if (typeof b.lang === 'string') { target.lang = resolveLang(b.lang); target.langChosen = true }
        if ('provider' in b) target.petProvider = b.provider ?? null
        if (typeof b.name === 'string' && b.name.trim() && target.profile) {
          const oldName = target.profile.name
          const newName = b.name.trim().slice(0, 16)
          target.profile = { ...target.profile, name: newName }
          if (oldName && oldName !== newName) {
            target.persona = target.persona.replace(`「${oldName}」`, `「${newName}」`).replace(`"${oldName}"`, `"${newName}"`)
          }
        }
        saveState()
        const list = listPetSummaries()
        emitStandaloneEvent({ type: 'pets', pets: list })
        return jsonResponse(summaryOfPet(target))
      }
      if (!seg[3] && method === 'DELETE') {
        const allIds = Object.keys(s.pets)
        if (allIds.length <= 1) throw httpErr(400, t('这是唯一的一条，至少要留一条。'))
        activeTurns.get(pid)?.abort()
        if (target.profile) {
          s.tokenStats.deletedPets[pid] = {
            name: target.profile.name,
            species: target.profile.species,
            avatar: target.profile.avatar.startsWith('data:') ? '' : target.profile.avatar,
          }
        }
        delete s.pets[pid]
        let roomsTouched = false
        for (const rm of Object.values(s.rooms)) {
          if (rm.room.members.includes(pid)) {
            rm.room.members = rm.room.members.filter(m => m !== pid)
            roomsTouched = true
          }
        }
        saveState()
        const pets = listPetSummaries()
        emitStandaloneEvent({ type: 'pets', pets })
        if (roomsTouched) emitStandaloneEvent({ type: 'rooms', rooms: Object.values(s.rooms).map(r => r.room) })
        return jsonResponse({ ok: true, pets })
      }
    }

    // ---- Group Rooms ----
    if (path === '/api/rooms' && method === 'GET') {
      return jsonResponse(Object.values(s.rooms).sort((a, b) => a.room.createdAt - b.room.createdAt).map(r => r.room))
    }
    if (path === '/api/rooms' && method === 'POST') {
      const b = await parseJsonBody(init)
      const members = Array.isArray(b.members) ? b.members.filter((x: unknown): x is string => typeof x === 'string' && Boolean(s.pets[x])) : []
      if (members.length < 2) throw httpErr(400, t('群里有两条以上才热闹'))
      const id = uid('room-')
      const room: Room = {
        id,
        name: typeof b.name === 'string' ? b.name.trim().slice(0, 40) : '',
        members,
        createdAt: Date.now(),
        muted: false,
        chatter: 'low',
        unread: 0,
      }
      s.rooms[id] = { room, messages: [] }
      saveState()
      emitStandaloneEvent({ type: 'rooms', rooms: Object.values(s.rooms).map(r => r.room) })
      return jsonResponse(room)
    }
    if (seg[0] === 'api' && seg[1] === 'rooms' && seg[2]) {
      const rid = decodeURIComponent(seg[2])
      const sr = s.rooms[rid]
      if (!sr) throw httpErr(404, t('这个群已经不在了'))

      if (!seg[3] && method === 'PATCH') {
        const b = await parseJsonBody(init)
        if (typeof b.name === 'string') sr.room.name = b.name.trim().slice(0, 40)
        if (Array.isArray(b.members)) sr.room.members = b.members.filter((x: unknown): x is string => typeof x === 'string' && Boolean(s.pets[x]))
        if (typeof b.muted === 'boolean') sr.room.muted = b.muted
        if (b.chatter && ['off', 'low', 'normal'].includes(b.chatter)) sr.room.chatter = b.chatter
        saveState()
        emitStandaloneEvent({ type: 'rooms', rooms: Object.values(s.rooms).map(r => r.room) })
        return jsonResponse(sr.room)
      }
      if (!seg[3] && method === 'DELETE') {
        activeRoomTurns.get(rid)?.abort()
        delete s.rooms[rid]
        saveState()
        emitStandaloneEvent({ type: 'rooms', rooms: Object.values(s.rooms).map(r => r.room) })
        return jsonResponse({ ok: true })
      }
      if (seg[3] === 'messages' && method === 'GET') {
        await ensureFilesReady()
        const limit = Math.min(200, Number(q.get('limit')) || 50)
        const beforeId = q.get('before')
        let list = sr.messages
        if (beforeId) {
          const idx = list.findIndex(m => m.id === beforeId)
          if (idx >= 0) list = list.slice(0, idx)
        }
        return jsonResponse(list.slice(-limit).map(hydrateMessageImages))
      }
      if (seg[3] === 'search' && method === 'GET') {
        await ensureFilesReady()
        const needle = (q.get('q') ?? '').trim().toLowerCase()
        if (!needle) return jsonResponse([])
        return jsonResponse(sr.messages.filter(m => m.text.toLowerCase().includes(needle)).slice(-30).map(hydrateMessageImages))
      }
      if (seg[3] === 'messages' && method === 'POST') {
        await ensureFilesReady()
        const b = await parseJsonBody(init)
        const { text, sticker } = userSticker(typeof b.text === 'string' ? b.text : '', b.sticker, s.customStickers)
        const imgIds: string[] = Array.isArray(b.images) ? b.images.filter((x: unknown): x is string => typeof x === 'string').slice(0, 9) : []
        if (!text.trim() && !sticker && !imgIds.length) throw httpErr(400, t('消息是空的'))
        const storedImages: ImageRef[] = imgIds.map(fid => {
          const f = loadFiles().get(fid)
          return { id: fid, url: `/files/${fid}`, ...(f?.width ? { width: f.width } : {}), ...(f?.height ? { height: f.height } : {}) }
        })
        const msg: RoomMessage = {
          id: uid('rm-'),
          roomId: rid,
          from: 'user',
          text,
          images: storedImages,
          ...(sticker ? { sticker } : {}),
          ...(typeof b.clientId === 'string' ? { clientId: b.clientId } : {}),
          ...(typeof b.replyTo === 'string' ? { replyTo: b.replyTo } : {}),
          ts: Date.now(),
        }
        const persistedRoom = commitRoomMessage(rid, msg, text || (sticker ? t('[表情]') : t('[图片]')))
        const hydratedMsg = hydrateMessageImages(msg)
        emitStandaloneEvent({ type: 'room_message', message: hydratedMsg })
        void runRoomTurn(persistedRoom, hydratedMsg)
        return jsonResponse(hydratedMsg)
      }
      if (seg[3] === 'spark' && method === 'POST') {
        const b = await parseJsonBody(init)
        const topic = typeof b.topic === 'string' ? b.topic.trim().slice(0, 200) : ''
        const validMembers = sr.room.members
          .map(mid => s.pets[mid])
          .filter((p): p is StoredPet => Boolean(p && p.onboarded))
        if (validMembers.length < 2) {
          throw httpErr(400, t('群里有两条以上才热闹'))
        }
        void runRoomSpark(sr, topic)
        return jsonResponse({ ok: true })
      }
      if (seg[3] === 'stop' && method === 'POST') {
        activeRoomTurns.get(rid)?.abort()
        return jsonResponse({ ok: true })
      }
      if ((seg[3] === 'typing' || seg[3] === 'read') && method === 'POST') {
        if (seg[3] === 'read') { sr.room.unread = 0; saveState() }
        return jsonResponse({ ok: true })
      }
    }

    // ---- Direct Messages ----
    if (path === '/api/messages' && method === 'GET') {
      await ensureFilesReady()
      const p = pet()
      const before = Number(q.get('before')) || undefined
      const limit = Math.min(200, Number(q.get('limit')) || 50)
      const filtered = before ? p.messages.filter(m => m.ts < before) : p.messages
      return jsonResponse(filtered.slice(-limit).map(hydrateMessageImages))
    }
    if (path === '/api/messages' && method === 'POST') {
      await ensureFilesReady()
      const p = pet()
      const b = await parseJsonBody(init)
      const { text, sticker } = userSticker(typeof b.text === 'string' ? b.text : '', b.sticker, s.customStickers)
      const imgIds: string[] = Array.isArray(b.images) ? b.images.filter((x: unknown): x is string => typeof x === 'string').slice(0, 9) : []
      if (!text.trim() && !sticker && !imgIds.length) throw httpErr(400, t('消息是空的'))
      const storedImages: ImageRef[] = imgIds.map(fid => {
        const f = loadFiles().get(fid)
        return { id: fid, url: `/files/${fid}`, ...(f?.width ? { width: f.width } : {}), ...(f?.height ? { height: f.height } : {}) }
      })
      const refId = typeof b.replyTo === 'string' ? b.replyTo.trim().slice(0, 80) : ''
      const validReplyTo = refId && p.messages.some(x => x.id === refId) ? refId : undefined
      const msg: ChatMessage = {
        id: uid('m-'),
        role: 'user',
        text,
        images: storedImages,
        ...(sticker ? { sticker } : {}),
        ...(typeof b.clientId === 'string' ? { clientId: b.clientId.slice(0, 80) } : {}),
        ...(validReplyTo ? { replyTo: validReplyTo } : {}),
        ts: Date.now(),
        turnId: uid('turn-'),
      }
      const candidate = structuredClone(s)
      const candidatePet = candidate.pets[p.id]
      if (!candidatePet) throw httpErr(404, t('没有这条鱼，可能已经送走了'))
      candidatePet.messages.push(msg)
      candidatePet.unread = 0
      commitCandidateState(candidate, t('手机存储空间不足，消息未保存，请清理空间后重试'))
      const persistedPet = getPet(p.id)
      const hydratedMsg = hydrateMessageImages(msg)
      emitStandaloneEvent({ type: 'message', petId: persistedPet.id, message: hydratedMsg })
      void runPetTurn(persistedPet)
      return jsonResponse(hydratedMsg)
    }

    // ---- Uploads, Typing, Stop ----
    if (path === '/api/uploads' && method === 'POST') {
      const headers = new Headers(init?.headers)
      const ct = headers.get('content-type') || 'image/jpeg'
      return jsonResponse(await handleUploadBlob(init?.body, ct))
    }
    if (path === '/api/typing' && method === 'POST') {
      return jsonResponse({ ok: true })
    }
    if (path === '/api/stop' && method === 'POST') {
      const p = pet()
      activeTurns.get(p.id)?.abort()
      activeTurns.delete(p.id)
      emitStandaloneEvent({ type: 'typing', petId: p.id, active: false })
      return jsonResponse({ ok: true })
    }

    // ---- Onboarding (10 Hatch Questions & Hatching) ----
    if (path === '/api/onboarding' && method === 'GET') {
      const lang = resolveLang(q.get('lang') || uiLang())
      return jsonResponse(getQuestions(lang))
    }
    if (path === '/api/onboarding' && method === 'POST') {
      const p = pet()
      const b = await parseJsonBody(init)
      if (!p.langChosen) p.lang = uiLang()
      const answers = b?.answers && typeof b.answers === 'object' ? b.answers : {}
      const { profile, persona, intro } = buildPersona(p, answers)
      p.profile = profile
      p.persona = persona
      p.onboarded = true
      p.energy = 82
      p.fullness = 76
      p.closeness = 54
      p.lastBodyTick = Date.now()
      p.todayEvents = []
      ensureTodayTimeline(p)
      if (p.id === 'main') s.config.onboarded = true

      let greetMsg: ChatMessage | null = null
      if (intro) {
        greetMsg = {
          id: uid('m-'),
          role: 'pet',
          text: intro,
          images: [],
          sticker: 'hi',
          ts: Date.now(),
          turnId: uid('turn-'),
        }
        p.messages.push(greetMsg)
      }
      saveState()
      const st = statusOfPet(p)
      const petsList = listPetSummaries()
      queueMicrotask(() => {
        if (greetMsg) emitStandaloneEvent({ type: 'message', petId: p.id, message: greetMsg })
        emitStandaloneEvent({ type: 'status', petId: p.id, status: st })
        emitStandaloneEvent({ type: 'pets', pets: petsList })
      })
      return jsonResponse({ profile, intro })
    }
    if (path === '/api/onboarding/import' && method === 'POST') {
      const p = pet()
      const b = await parseJsonBody(init)
      return jsonResponse(await handleStandaloneOnboardingImport(p, b))
    }

    // ---- Save Backup Export & Import ----
    if (path === '/api/backup' && method === 'GET') {
      return jsonResponse(exportStandaloneBackup(pet()))
    }
    if (path === '/api/backup/import' && method === 'POST') {
      const b = await parseJsonBody(init)
      const rawBackup = b && typeof b === 'object' && 'backup' in b ? b.backup : b
      const createNew = Boolean(b && typeof b === 'object' && 'createNew' in b && b.createNew)
      return jsonResponse(await importStandaloneBackup(rawBackup, { createNew, petId: q.get('pet') ?? undefined }))
    }

    // ---- Persona & Knowledge ----
    if (path === '/api/persona' && method === 'GET') {
      return jsonResponse({ text: pet().persona })
    }
    if (path === '/api/persona' && method === 'PUT') {
      const p = pet()
      const b = await parseJsonBody(init)
      if (typeof b.text !== 'string') throw httpErr(400, t('人设要是一段文字'))
      p.persona = b.text
      saveState()
      return jsonResponse({ text: p.persona })
    }
    if (path === '/api/knowledge' && method === 'PUT') {
      const p = pet()
      const b = await parseJsonBody(init)
      if (!['kid', 'normal', 'ai'].includes(b.level)) throw httpErr(400, t('认知档位只有三种：傻子、正常人、AI 助手'))
      p.knowledge = b.level
      const U = p.profile?.userName || L('对方', '對方', 'them', '相手')[p.lang]
      const block = knowledgeSectionText(p.lang, p.knowledge, U)
      const parts = p.persona.split('\n\n')
      const idx = parts.findIndex(sec => /^(你懂多少|How much you know|知識レベル)/.test(sec))
      if (idx >= 0) parts[idx] = block
      else parts.push(block)
      p.persona = parts.join('\n\n')
      saveState()
      return jsonResponse({ knowledge: p.knowledge })
    }

    // ---- Settings, Providers, Models, Test Key ----
    if (path === '/api/settings' && method === 'GET') {
      const p = pet()
      return jsonResponse({ ...maskConfig(effectiveConfigForPet(p)), knowledge: p.knowledge })
    }
    if (path === '/api/settings' && method === 'PATCH') {
      const p = pet()
      const b = await parseJsonBody(init)
      return jsonResponse(patchStandaloneSettings(p, b))
    }
    if (path === '/api/providers' && method === 'GET') {
      const list = Object.values(PRESETS).map(p => ({
        ...p,
        name: t(p.name),
        keyHint: t(p.keyHint),
        models: p.models.map(m => (m.name ? { ...m, name: t(m.name) } : m)),
      }))
      return jsonResponse(list)
    }
    if (path === '/api/models' && method === 'POST') {
      const b = await parseJsonBody(init)
      const pv = s.config.provider
      const pid = typeof b.providerId === 'string' && (b.providerId === 'custom' || presetOf(b.providerId)) ? b.providerId : pv.id
      const preset = presetOf(pid)
      const baseUrl = String((typeof b.baseUrl === 'string' && b.baseUrl.trim()) || (pid === pv.id ? pv.baseUrl : preset?.baseUrl) || '').trim()
      const typedKey = typeof b.apiKey === 'string' && b.apiKey.trim() && !isMasked(b.apiKey) ? b.apiKey.trim() : ''
      const apiKey = typedKey || pv.keys?.[keySlot(pid, baseUrl)] || (pid === pv.id && baseUrl === pv.baseUrl ? pv.apiKey : '')
      const headers = b.headers && typeof b.headers === 'object' ? b.headers : pv.headers
      const fallback = { models: preset?.models ?? [], source: 'preset' as const }
      if (!baseUrl || (!apiKey && (preset?.needsKey ?? false))) return jsonResponse(fallback)

      try {
        const anth = isAnthropic(pid, baseUrl)
        const url = anth
          ? `${trimSlash(baseUrl).replace(/\/v1(\/messages)?$/, '')}/v1/models?limit=200`
          : `${trimSlash(baseUrl).replace(/\/chat\/completions$/, '')}/models`
        const res = await externalFetch(url, { method: 'GET', headers: buildHeaders({ providerId: pid, baseUrl, apiKey, headers }) }, 10_000)
        if (!res.ok) return jsonResponse(fallback)
        const j = await res.json()
        const rawList: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : []
        const skip = /embed|tts|whisper|dall-e|moderation|rerank|transcribe|realtime|audio|imagen|veo|speech/i
        const models: ModelInfo[] = []
        for (const x of rawList) {
          const id = String(x?.id ?? x?.name ?? '')
          if (!id || skip.test(id)) continue
          const known = preset?.models.find(k => k.id === id)
          models.push({
            ...known,
            id,
            ...(x.display_name && x.display_name !== id ? { name: String(x.display_name) } : {}),
            ...(Number(x.context_length ?? x.context_window ?? 0) > 0 ? { contextTokens: Number(x.context_length ?? x.context_window) } : {}),
          })
        }
        if (!models.length) return jsonResponse(fallback)
        return jsonResponse({ models: models.slice(0, 200), source: 'live' })
      } catch {
        return jsonResponse(fallback)
      }
    }
    if (path === '/api/settings/test-key' && method === 'POST') {
      const b = await parseJsonBody(init)
      const pv = s.config.provider
      const pid = typeof b.providerId === 'string' && (b.providerId === 'custom' || presetOf(b.providerId)) ? b.providerId : pv.id
      const preset = presetOf(pid)
      const baseUrl = String((typeof b.baseUrl === 'string' && b.baseUrl.trim()) || (pid === pv.id ? pv.baseUrl : preset?.baseUrl) || '').trim()
      const typedKey = typeof b.apiKey === 'string' && b.apiKey.trim() && !isMasked(b.apiKey) ? b.apiKey.trim() : ''
      const apiKey = typedKey || pv.keys?.[keySlot(pid, baseUrl)] || (pid === pv.id && baseUrl === pv.baseUrl ? pv.apiKey : '')
      const model = String(b.model || (pid === pv.id ? pv.model : preset?.models[0]?.id) || '').trim()
      const thinking: ThinkingLevel = ['off', 'low', 'medium', 'high'].includes(b.thinking) ? b.thinking : 'off'
      const headers = b.headers && typeof b.headers === 'object' ? b.headers : pv.headers

      if (!baseUrl) return jsonResponse({ ok: false, message: t('还没有填接口地址') })
      if (!apiKey && (preset?.needsKey ?? false)) return jsonResponse({ ok: false, message: t('还没有填 API key，去「设置」里填一下就能聊天啦') })
      if (!model) return jsonResponse({ ok: false, message: t('还没有选模型') })

      try {
        await callLlm({ providerId: pid, baseUrl, apiKey, model, vision: false, thinking, headers }, '', [{ role: 'user', text: 'Hi, reply OK' }], undefined, 32)
        return jsonResponse({ ok: true, message: t('连上了，key 可以用 ✓') })
      } catch (e) {
        return jsonResponse({ ok: false, message: e instanceof Error ? e.message : String(e) })
      }
    }

    // ---- Avatars ----
    if (path === '/api/avatars' && method === 'GET') {
      const lang = uiLang()
      const key = lang === 'zh-TW' ? 'tw' : lang === 'en' ? 'en' : lang === 'ja' ? 'ja' : 'zh'
      const qc = q.get('character')
      const char: 'whale' | 'hakimi' = qc === 'hakimi' ? 'hakimi' : qc === 'whale' ? 'whale' : (resolveStandaloneRoomStyle(pet()) === 'hakimi' ? 'hakimi' : 'whale')
      const src = char === 'hakimi' ? HAKIMI_AVATARS : AVATARS
      const base = char === 'hakimi' ? '/art/hakimi/avatars' : '/art/avatars'
      const list: AvatarOption[] = src.map(a => ({ id: a.id, name: a[key], url: `${base}/${a.id}.webp` }))
      return jsonResponse(list)
    }
    if (path === '/api/avatar' && method === 'PUT') {
      const p = pet()
      const b = await parseJsonBody(init)
      if (!p.profile) throw httpErr(400, t('还没有孵出来'))
      const explicitRoom = normalizeExplicitRoomStyle(b.roomStyle)
      let nextUrl = p.profile.avatar
      let nextRoomStyle: ExplicitRoomStyle | undefined = explicitRoom
      if (typeof b.id === 'string') {
        const prefixed = b.id.startsWith('hakimi:')
        const rawId = prefixed ? b.id.slice('hakimi:'.length) : b.id
        const char: 'whale' | 'hakimi' = prefixed || b.character === 'hakimi' || explicitRoom === 'hakimi'
          ? 'hakimi'
          : (b.character === 'whale' || b.character === 'dafeifish' || explicitRoom === 'dafeifish')
            ? 'whale'
            : (resolveStandaloneRoomStyle(p) === 'hakimi' ? 'hakimi' : 'whale')
        const src = char === 'hakimi' ? HAKIMI_AVATARS : AVATARS
        if (!src.some(a => a.id === rawId)) throw httpErr(404, t('没有这个头像'))
        nextUrl = char === 'hakimi' ? `/art/hakimi/avatars/${rawId}.webp` : `/art/avatars/${rawId}.webp`
        nextRoomStyle = explicitRoom ?? (char === 'hakimi' ? 'hakimi' : 'dafeifish')
      } else if (typeof b.fileId === 'string') {
        await ensureFilesReady()
        const f = loadFiles().get(b.fileId)
        if (!f) throw httpErr(400, t('图片找不到了'))
        nextUrl = f.dataUrl
      } else if (typeof b.emoji === 'string' && b.emoji.trim()) {
        nextUrl = b.emoji.trim().slice(0, 8)
        nextRoomStyle = explicitRoom ?? 'none'
      } else if (explicitRoom) {
        if (explicitRoom === 'hakimi') {
          if (!nextUrl.startsWith('/art/hakimi/')) nextUrl = '/art/hakimi/avatar.webp'
        } else if (explicitRoom === 'dafeifish') {
          if (nextUrl !== '/art/avatar.webp' && !nextUrl.startsWith('/art/avatars/')) nextUrl = '/art/avatar.webp'
        } else if (nextUrl.startsWith('/art/')) {
          nextUrl = '✨'
        }
      } else {
        throw httpErr(400, t('要选一个头像，或者先上传一张图片'))
      }
      p.wardrobe.avatarFollows = false
      p.profile = { ...p.profile, avatar: nextUrl }
      if (nextRoomStyle) {
        applyStandaloneRoomStyle(p, nextRoomStyle)
      }
      saveState()
      emitStandaloneEvent({ type: 'pets', pets: listPetSummaries() })
      if (nextRoomStyle) {
        emitStandaloneEvent({ type: 'wardrobe', petId: p.id, wardrobe: wardrobeStateForPet(p, uiLang()) })
      }
      return jsonResponse(p.profile)
    }

    // ---- Memory, Archive, Context ----
    if (path === '/api/memory' && method === 'GET') {
      const p = pet()
      const needle = (q.get('q') ?? '').trim().toLowerCase()
      const list = [...p.memories].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
      return jsonResponse(needle ? list.filter(m => m.text.toLowerCase().includes(needle)) : list)
    }
    if (path === '/api/memory' && method === 'POST') {
      const p = pet()
      const b = await parseJsonBody(init)
      if (typeof b.text !== 'string' || !b.text.trim()) throw httpErr(400, t('记忆内容不能是空的'))
      const item: MemoryItem = {
        id: uid('mem-'),
        kind: (['profile', 'preference', 'event', 'relationship', 'promise', 'self', 'skill'].includes(b.kind) ? b.kind : 'event') as MemoryKind,
        text: b.text.trim(),
        importance: typeof b.importance === 'number' ? Math.max(1, Math.min(10, Math.round(b.importance))) : 6,
        confidence: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        pinned: Boolean(b.pinned),
        source: [],
      }
      p.memories.push(item)
      saveState()
      emitStandaloneEvent({ type: 'memory', petId: p.id, op: 'add', memory: item })
      return jsonResponse(item)
    }
    if (seg[0] === 'api' && (seg[1] === 'memory' || seg[1] === 'memories') && seg[2] && seg[3] === 'restore' && seg.length === 4 && method === 'POST') {
      const p = pet()
      const mid = decodeURIComponent(seg[2])
      const candidate = structuredClone(s)
      const candidatePet = candidate.pets[p.id]
      if (!candidatePet) throw httpErr(404, t('没有这条鱼，可能已经送走了'))
      const item = candidatePet.memories.find(m => m.id === mid)
      if (!item) throw httpErr(404, t('没有这条记忆'))
      delete item.supersededBy
      item.updatedAt = Date.now()
      commitCandidateState(candidate)
      emitStandaloneEvent({ type: 'memory', petId: p.id, op: 'update', memory: item })
      return jsonResponse(item)
    }
    if (seg[0] === 'api' && seg[1] === 'memory' && seg[2] && seg.length === 3) {
      const p = pet()
      const mid = decodeURIComponent(seg[2])
      const idx = p.memories.findIndex(m => m.id === mid)
      if (idx < 0) throw httpErr(404, t('没有这条记忆'))
      if (method === 'PATCH') {
        const b = await parseJsonBody(init)
        const cur = p.memories[idx]
        const updated: MemoryItem = {
          ...cur,
          ...(typeof b.text === 'string' && b.text.trim() ? { text: b.text.trim() } : {}),
          ...(b.kind ? { kind: b.kind as MemoryKind } : {}),
          ...(typeof b.importance === 'number' ? { importance: Math.max(1, Math.min(10, Math.round(b.importance))) } : {}),
          ...(typeof b.pinned === 'boolean' ? { pinned: b.pinned } : {}),
          updatedAt: Date.now(),
        }
        p.memories[idx] = updated
        saveState()
        emitStandaloneEvent({ type: 'memory', petId: p.id, op: 'update', memory: updated })
        return jsonResponse(updated)
      }
      if (method === 'DELETE') {
        const [removed] = p.memories.splice(idx, 1)
        saveState()
        emitStandaloneEvent({ type: 'memory', petId: p.id, op: 'remove', memory: removed })
        return jsonResponse({ ok: true })
      }
    }
    if (path === '/api/archive' && method === 'GET') {
      const p = pet()
      const needle = (q.get('q') ?? '').trim().toLowerCase()
      if (!needle) return jsonResponse([])
      const hits: ArchiveHit[] = []
      p.messages.forEach((m, i) => {
        if (m.text && m.text.toLowerCase().includes(needle)) {
          const prev = p.messages[i - 1]?.text ?? ''
          const next = p.messages[i + 1]?.text ?? ''
          hits.push({
            seq: i + 1,
            ts: m.ts,
            role: m.role,
            text: m.text,
            context: [prev, next].filter(Boolean).join(' / ').slice(0, 160),
          })
        }
      })
      return jsonResponse(hits.reverse().slice(0, 50))
    }
    if (path === '/api/context' && method === 'GET') {
      return jsonResponse(contextOfPet(pet()))
    }
    if (path === '/api/context/compact' && method === 'POST') {
      const p = pet()
      emitStandaloneEvent({ type: 'compaction', petId: p.id, phase: 'start' })
      if (p.messages.length > 16) {
        const older = p.messages.slice(0, -12)
        const snippet = older.filter(m => m.text).slice(-12).map(m => `${m.role === 'user' ? 'User' : p.profile?.name || 'Pet'}: ${m.text}`).join('\n')
        if (snippet) {
          let summaryText = snippet.slice(0, 260)
          try {
            const tg = resolveTargetForPet(p)
            if (tg.apiKey) {
              const r = await callLlm(tg, 'Summarize the key facts and memories from this conversation in 2 concise sentences in the same language.', [{ role: 'user', text: snippet }], undefined, 220)
              recordTokens(p, 'tidy', r.usage)
              if (r.text.trim()) summaryText = r.text.trim()
            }
          } catch { /* fallback to local excerpt */ }
          const mem: MemoryItem = {
            id: uid('mem-'),
            kind: 'event',
            text: summaryText,
            importance: 6,
            confidence: 0.85,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            pinned: false,
            source: [],
          }
          p.memories.push(mem)
          emitStandaloneEvent({ type: 'memory', petId: p.id, op: 'add', memory: mem })
        }
        p.compactions += 1
        saveState()
      }
      const ctx = contextOfPet(p)
      emitStandaloneEvent({ type: 'compaction', petId: p.id, phase: 'done' })
      emitStandaloneEvent({ type: 'context', petId: p.id, context: ctx })
      return jsonResponse(ctx)
    }

    // ---- Life: Status, Today, Body, Care, Poke, Sleep ----
    if (path === '/api/status' && method === 'GET') {
      const st = statusOfPet(pet())
      saveState()
      return jsonResponse(st)
    }
    if (path === '/api/life/today' && method === 'GET') {
      const p = pet()
      ensureTodayTimeline(p)
      saveState()
      return jsonResponse(p.todayEvents)
    }
    if (path === '/api/life/body' && method === 'GET') {
      const p = pet()
      tickBody(p)
      saveState()
      return jsonResponse(makeBody(p.energy, p.fullness, p.closeness))
    }
    if (path === '/api/life/care' && method === 'GET') {
      const p = pet()
      const lang = resolveLang(q.get('lang') || uiLang())
      const out: CareItem[] = []
      const favInDefs = CARE_DEFS.some(d => d.kind !== 'gift' && (d.name['zh-CN'] === p.favFood || d.aliases?.includes(p.favFood)))
      if (p.favFood && !favInDefs) {
        const fc = FOOD_CHOICES.find(f => f.name['zh-CN'] === p.favFood || f.id === p.favFood)
        out.push({
          id: 'fav',
          kind: 'food',
          name: fc ? fc.name[lang] : p.favFood,
          emoji: fc?.emoji ?? '🍱',
          love: 2,
          fullness: 35,
          energy: 0,
        })
      }
      for (const d of CARE_DEFS) {
        let love: CareItem['love'] = d.love
        if (d.kind !== 'gift' && (d.name['zh-CN'] === p.favFood || d.aliases?.includes(p.favFood))) love = 2
        const mult = love === 2 ? 1.4 : love === 0 ? 0.8 : love === -1 ? 0 : 1
        out.push({
          id: d.id,
          kind: d.kind,
          name: d.name[lang],
          emoji: d.emoji,
          icon: `/art/care/${d.id}.svg`,
          love,
          fullness: d.kind === 'gift' ? 0 : Math.round(d.fullness * mult),
          energy: d.kind === 'gift' || love === -1 ? 0 : d.energy,
          ...(d.kind === 'gift' ? { count: p.gifts[d.id] ?? 0 } : {}),
        })
      }
      return jsonResponse(out)
    }
    if (path === '/api/life/care' && method === 'POST') {
      const p = pet()
      const b = (await parseJsonBody(init)) as CareRequest
      const lang = uiLang()
      tickBody(p)
      const asleep = isAsleepNow(p)
      const def = CARE_DEFS.find(d => d.id === b.item)
      const isFavCustom = b.item === 'fav'
      if (!def && !isFavCustom) throw httpErr(400, t('没有这样东西'))

      const kind: CareKind = isFavCustom ? 'food' : def!.kind
      const itemName = isFavCustom ? p.favFood : def!.name[lang]
      const emoji = isFavCustom ? (FOOD_CHOICES.find(f => f.name['zh-CN'] === p.favFood)?.emoji ?? '🍱') : def!.emoji
      const icon = isFavCustom ? undefined : `/art/care/${def!.id}.svg`
      let love: CareItem['love'] = isFavCustom ? 2 : def!.love
      if (!isFavCustom && kind !== 'gift' && (def!.name['zh-CN'] === p.favFood || def!.aliases?.includes(p.favFood))) love = 2

      let outcome: CareOutcome = kind === 'gift' ? 'kept' : kind === 'drink' ? 'drank' : 'ate'
      const delta: { fullness?: number; energy?: number; closeness?: number } = {}
      const now = Date.now()
      let many = false

      if (kind === 'gift') {
        p.giftTimestamps = p.giftTimestamps.filter(ts => now - ts < 30_000)
        p.giftTimestamps.push(now)
        many = p.giftTimestamps.length >= 6
        if (def?.refuse) {
          outcome = 'declined'
        } else {
          outcome = asleep ? 'asleep' : 'kept'
          p.gifts[b.item] = (p.gifts[b.item] ?? 0) + 1
          const gain = Math.min(4, 100 - p.closeness)
          p.closeness = Math.min(100, p.closeness + 3)
          if (gain > 0) delta.closeness = Math.round(gain)
        }
      } else if (asleep) {
        outcome = 'asleep'
      } else if (love === -1) {
        outcome = 'dislike'
      } else if (kind === 'food' && p.fullness >= 92) {
        outcome = 'full'
      } else {
        const baseFull = isFavCustom ? 35 : Math.round(def!.fullness * (love === 2 ? 1.4 : love === 0 ? 0.8 : 1))
        const baseEn = isFavCustom ? 0 : def!.energy
        const beforeF = p.fullness
        const beforeE = p.energy
        p.fullness = Math.min(100, p.fullness + baseFull)
        p.energy = Math.min(100, p.energy + baseEn)
        p.closeness = Math.min(100, p.closeness + (love === 2 ? 2 : 1))
        if (Math.round(p.fullness - beforeF) > 0) delta.fullness = Math.round(p.fullness - beforeF)
        if (Math.round(p.energy - beforeE) > 0) delta.energy = Math.round(p.energy - beforeE)
      }

      const body = makeBody(p.energy, p.fullness, p.closeness)
      let messageId: string | undefined

      if (b.from === 'chat' || (b.from === 'room' && kind === 'gift' && outcome === 'kept' && !many)) {
        const actionWord = kind === 'gift'
          ? L(`送给${p.profile?.name || '她'}：${itemName}`, `送給${p.profile?.name || '她'}：${itemName}`, `Gave ${p.profile?.name || 'her'}: ${itemName}`, `${p.profile?.name || '彼女'}へのプレゼント：${itemName}`)[p.lang]
          : L(`喂给${p.profile?.name || '她'}：${itemName}`, `餵給${p.profile?.name || '她'}：${itemName}`, `Handed ${p.profile?.name || 'her'}: ${itemName}`, `${p.profile?.name || '彼女'}に差し入れ：${itemName}`)[p.lang]
        const careRef: CareRef = { kind, item: b.item, name: itemName, emoji, ...(icon ? { icon } : {}), outcome, delta }
        const cardMsg: ChatMessage = {
          id: uid('m-'),
          role: 'user',
          text: `${actionWord} (${outcome})`,
          images: [],
          ts: now,
          turnId: uid('turn-'),
          ...(b.clientId ? { clientId: b.clientId } : {}),
          care: careRef,
        }
        messageId = cardMsg.id
        p.messages.push(cardMsg)
        emitStandaloneEvent({ type: 'message', petId: p.id, message: cardMsg })
        if (hasApiKey(effectiveConfigForPet(p))) void runPetTurn(p)
      }

      const ev: CareEvent = {
        id: uid('care-'),
        ts: now,
        kind,
        item: b.item,
        name: itemName,
        emoji,
        ...(icon ? { icon } : {}),
        from: b.from,
        outcome,
        delta,
        body,
        love,
        ...(many ? { many: true } : {}),
        ...(messageId ? { messageId } : {}),
      }
      saveState()
      emitStandaloneEvent({ type: 'care', petId: p.id, care: ev })
      emitStandaloneEvent({ type: 'status', petId: p.id, status: statusOfPet(p) })
      return jsonResponse(ev)
    }
    if (path === '/api/life/poke' && method === 'POST') {
      const p = pet()
      const b = (await parseJsonBody(init)) as PokeReport
      const count = Array.isArray(b?.pokes) ? b.pokes.length : 1
      const part = b?.pokes?.[b.pokes.length - 1]?.part ?? 'body'
      p.recentPoke = {
        at: Date.now(),
        note: b.woke
          ? 'user just poked you awake while you were sleeping!'
          : b.annoyed
            ? `user poked you ${count} times in a row (${part}) and made you grumpy`
            : `user gently tapped your ${part}`,
      }
      saveState()
      return jsonResponse({ ok: true })
    }
    if (path === '/api/life/sleep' && method === 'GET') {
      return jsonResponse(pet().sleep)
    }
    if (path === '/api/life/sleep' && method === 'PUT') {
      const p = pet()
      const b = (await parseJsonBody(init)) as SleepPatch
      if (b.reset) {
        p.sleep = { ...p.hatchSleep, exact: false, source: 'hatch' }
      } else if (b.clearTonight) {
        const { tonight: _drop, ...rest } = p.sleep
        p.sleep = rest
      } else {
        const nextBed = b.bed ?? p.sleep.bed
        const nextWake = b.wake ?? p.sleep.wake
        const bm = toMin(nextBed)
        const wm = toMin(nextWake)
        if (Number.isNaN(bm) || Number.isNaN(wm)) throw httpErr(400, t('睡觉和起床的时间都要填上'))
        const dur = ((wm - bm) % 1440 + 1440) % 1440
        if (dur < 180 || dur > 960) throw httpErr(400, t('一晚要睡 3 到 16 个小时'))
        if (b.scope === 'tonight') {
          p.sleep = { ...p.sleep, tonight: { day: dayKey(), bed: b.bed, wake: b.wake, by: b.by ?? 'user' } }
        } else {
          p.sleep = {
            ...p.sleep,
            bed: nextBed,
            wake: nextWake,
            ...(typeof b.nap === 'boolean' ? { nap: b.nap } : {}),
            ...(b.bed || b.wake ? { exact: true, source: b.by ?? 'user' } : {}),
          }
        }
      }
      saveState()
      emitStandaloneEvent({ type: 'status', petId: p.id, status: statusOfPet(p) })
      return jsonResponse(p.sleep)
    }

    // ---- Weather & Wardrobe ----
    if (path === '/api/weather' && method === 'GET') {
      const info = getWeatherInfo()
      if (info.place && (!info.now || Date.now() - info.now.at >= 3600_000)) {
        void refreshStandaloneWeather(false)
      }
      return jsonResponse(info)
    }
    if (path === '/api/weather/search' && method === 'GET') {
      const lang = resolveLang(q.get('lang') || uiLang())
      return jsonResponse(await searchWeatherPlaces(q.get('q') ?? '', lang))
    }
    if (path === '/api/weather/place' && method === 'PUT') {
      const b = await parseJsonBody(init)
      if (b.place === null) {
        s.weather = { place: null, now: null }
        saveState()
        const info = getWeatherInfo()
        emitStandaloneEvent({ type: 'weather', petId: defaultPetId(), weather: info })
        return jsonResponse(info)
      }
      const pl = b.place as Place
      if (!pl || typeof pl.name !== 'string' || !Number.isFinite(Number(pl.lat)) || !Number.isFinite(Number(pl.lon))) {
        throw httpErr(400, t('这个地点不对，重新搜一下城市名吧'))
      }
      s.weather = { place: { name: pl.name.trim(), lat: Number(pl.lat), lon: Number(pl.lon), admin: pl.admin, country: pl.country, tz: pl.tz, source: pl.source === 'ip' ? 'ip' : 'search' }, now: null }
      saveState()
      return jsonResponse(await refreshStandaloneWeather(true))
    }
    if (path === '/api/weather/locate' && method === 'POST') {
      return jsonResponse(await locateWeatherPlace())
    }
    if (path === '/api/weather/refresh' && method === 'POST') {
      return jsonResponse(await refreshStandaloneWeather(true))
    }
    if (path === '/api/wardrobe' && method === 'GET') {
      const p = pet()
      const lang = resolveLang(q.get('lang') || uiLang())
      return jsonResponse(wardrobeStateForPet(p, lang))
    }
    if (path === '/api/wardrobe' && method === 'PUT') {
      const p = pet()
      const b = await parseJsonBody(init)
      const list = outfitsOfPet(p)
      if ('pin' in b) {
        if (b.pin === null) {
          p.wardrobe.mode = 'weather'
          p.wardrobe.pinned = undefined
          p.wardrobe.todayWear = undefined
        } else if (typeof b.pin === 'string' && list.some(o => o.id === b.pin)) {
          p.wardrobe.mode = 'pinned'
          p.wardrobe.pinned = b.pin
          p.wardrobe.todayWear = undefined
        }
      }
      if (typeof b.wear === 'string' && list.some(o => o.id === b.wear)) {
        p.wardrobe.todayWear = { id: b.wear, by: 'user', day: dayKey(), since: Date.now() }
      }
      if (typeof b.avatarFollows === 'boolean' && hasCharacterArt(p)) {
        p.wardrobe.avatarFollows = b.avatarFollows
      }
      const st = statusOfPet(p)
      const wr = wardrobeStateForPet(p, uiLang())
      saveState()
      emitStandaloneEvent({ type: 'wardrobe', petId: p.id, wardrobe: wr })
      emitStandaloneEvent({ type: 'status', petId: p.id, status: st })
      emitStandaloneEvent({ type: 'pets', pets: listPetSummaries() })
      return jsonResponse(wr)
    }

    // ---- Token Statistics ----
    if (path === '/api/stats/tokens' && method === 'GET') {
      const days = Number(q.get('days') ?? 7)
      return jsonResponse(buildTokenStats(Number.isFinite(days) ? days : 7))
    }

    // ---- v0.6.0: Offline-Safe Update Check ----
    if (path === '/api/update' && method === 'GET') {
      const force = q.get('force') === '1' || q.get('force') === 'true'
      return jsonResponse(await checkStandaloneUpdate(force))
    }
    if (path === '/api/update/dismiss' && method === 'POST') {
      let b: any = {}
      try { b = await parseJsonBody(init) } catch { b = {} }
      const ver = typeof b?.version === 'string' && b.version.trim()
        ? normalizeVersion(b.version)
        : (readUpdateCache()?.latestVersion ?? '')
      if (ver) writeDismissedUpdateVersion(ver)
      return jsonResponse({ ok: true })
    }

    // ---- v0.6.0: Moments (朋友圈) ----
    if (path === '/api/moments' && method === 'GET') {
      const limit = Math.max(1, Math.min(MAX_MOMENTS, Number(q.get('limit')) || 30))
      const list = loadMoments().slice(0, limit).map(hydrateMoment)
      return jsonResponse(list)
    }
    if (path === '/api/moments' && method === 'POST') {
      const b = await parseJsonBody(init)
      let target: StoredPet | undefined
      if (typeof b?.petId === 'string' && b.petId.trim()) {
        target = getPet(b.petId.trim())
        if (!target.onboarded || !target.profile) throw httpErr(400, t('还没有孵出来'))
      } else {
        const ordered = Object.values(s.pets).sort((a, b2) => (a.order ?? 0) - (b2.order ?? 0) || a.createdAt - b2.createdAt)
        const requested = q.get('pet') ? s.pets[q.get('pet')!] : undefined
        target = (requested?.onboarded && requested.profile ? requested : undefined)
          ?? (s.pets.main?.onboarded && s.pets.main.profile ? s.pets.main : undefined)
          ?? ordered.find(x => x.onboarded && x.profile)
        if (!target) throw httpErr(400, t('还没有孵出来'))
      }
      const promptHint = typeof b?.prompt === 'string' ? b.prompt.trim().slice(0, 200) : undefined
      return jsonResponse(await generateMomentPost(target, promptHint))
    }
    if (seg[0] === 'api' && seg[1] === 'moments' && seg[2]) {
      const mid = decodeURIComponent(seg[2])
      const list = loadMoments()
      const idx = list.findIndex(m => m.id === mid)
      if (!seg[3] && method === 'DELETE') {
        if (idx >= 0) {
          const next = list.filter((_, i) => i !== idx)
          commitMoments(next)
        }
        return jsonResponse({ ok: true })
      }
      if (idx < 0) throw httpErr(404, t('这条动态已经不在了'))
      const post = list[idx]
      if (seg[3] === 'like' && method === 'POST') {
        const next = structuredClone(list)
        const targetPost = next[idx]
        const li = targetPost.likes.indexOf('user')
        if (li >= 0) targetPost.likes.splice(li, 1)
        else targetPost.likes.push('user')
        commitMoments(next)
        return jsonResponse(hydrateMoment(targetPost))
      }
      if (seg[3] === 'comment' && method === 'POST') {
        const b = await parseJsonBody(init)
        const cleanText = typeof b?.text === 'string' ? b.text.trim().slice(0, 300) : ''
        if (!cleanText) throw httpErr(400, t('评论内容不能是空的'))
        const owner = s.pets[post.petId]
        const comment: MomentComment = {
          id: uid('mc-'),
          momentId: post.id,
          authorId: 'user',
          authorName: userDisplayNameFor(owner),
          ...(typeof b?.replyToId === 'string' && b.replyToId.trim() ? { replyToId: b.replyToId.trim() } : {}),
          text: cleanText,
          createdAt: Date.now(),
        }
        const next = structuredClone(list)
        const targetPost = next[idx]
        targetPost.comments.push(comment)
        commitMoments(next)
        void scheduleOwnerCommentReply(post.id, comment)
        return jsonResponse(hydrateMoment(targetPost))
      }
    }

    // ---- v0.6.0: Daily Secret Diary (每日日记) ----
    if (path === '/api/diary' && method === 'GET') {
      const p = pet()
      const limit = Math.max(1, Math.min(MAX_DIARIES_PER_PET, Number(q.get('limit')) || 30))
      const entries = (loadDiaries()[p.id] ?? []).slice(0, limit)
      return jsonResponse(entries)
    }
    if (path === '/api/diary/generate' && method === 'POST') {
      const p = pet()
      const b = await parseJsonBody(init)
      const rawDay = typeof b?.day === 'string' && b.day.trim() ? b.day.trim() : dayKey()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDay)) throw httpErr(400, t('日期格式不对'))
      return jsonResponse(await generateStandaloneDiary(p, rawDay, Boolean(b?.force)))
    }
    if (seg[0] === 'api' && seg[1] === 'diary' && seg[2] && !seg[3] && method === 'DELETE') {
      const p = pet()
      const day = decodeURIComponent(seg[2])
      const all = loadDiaries()
      const list = all[p.id]
      if (list) {
        const idx = list.findIndex(e => e.day === day)
        if (idx >= 0) {
          const next = structuredClone(all)
          next[p.id].splice(idx, 1)
          commitDiaries(next)
        }
      }
      return jsonResponse({ ok: true })
    }

    // ---- Skills ----
    if (path === '/api/skills' && method === 'GET') {
      return jsonResponse(standaloneSkills(uiLang()))
    }
    if (seg[0] === 'api' && seg[1] === 'skills' && seg[2] && method === 'PATCH') {
      const b = await parseJsonBody(init)
      const name = decodeURIComponent(seg[2])
      if (typeof b.enabled === 'boolean') {
        s.skills[name] = b.enabled
        saveState()
      }
      return jsonResponse(standaloneSkills(uiLang()))
    }

    // ---- Chat App Channels (Friendly PC Note) ----
    if (seg[0] === 'api' && seg[1] === 'channels') {
      const lang = resolveLang(q.get('lang') || uiLang())
      const list = standaloneChannelsInfo(lang)
      if (!seg[2] && method === 'GET') return jsonResponse(list)
      const one = list.find(c => c.kind === seg[2])
      if (one) return jsonResponse(one)
    }

    // ---- Computer / Activity / Pair / Approvals ----
    if (path === '/api/computer' && method === 'GET') {
      const why = t('手机独立模式不支持电脑窗口操作；切换到「连接电脑版」即可远程看她刷抖音、逛 B 站')
      const comp: ComputerStatus = { browser: { ok: false, why }, desktop: { ok: false, unsupported: true, why } }
      return jsonResponse(comp)
    }
    if (path === '/api/activity' && method === 'GET') {
      return jsonResponse({ current: null as Activity | null, recent: [] as Activity[] })
    }
    if (seg[0] === 'api' && seg[1] === 'activity' && method === 'POST') {
      throw httpErr(400, t('手机独立模式不支持电脑浏览器窗口；连上电脑版后就能让她去刷视频啦'))
    }
    if (path === '/api/pair' && method === 'GET') {
      throw httpErr(400, t('当前是手机独立模式；想和电脑同步，请点「切换连接模式」连接电脑版 OpenFish'))
    }
    if (seg[0] === 'api' && seg[1] === 'approvals' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    throw httpErr(404, t('没有这个接口'))
  } catch (e) {
    if (e instanceof StandaloneHttpError) {
      return jsonResponse({ error: e.message, ...e.extra }, e.status)
    }
    const msg = e instanceof Error ? e.message : t('出错了（{status}）', { status: 500 })
    return jsonResponse({ error: msg }, 500)
  }
}
