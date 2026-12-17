import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, parse, resolve } from 'node:path'
import type { App, Config, DeepPartial } from '../types.ts'
import type { CoreLlm } from './llm.ts'
import { kvGet, kvSet } from './db.ts'
import { setLang, t, tk } from '../i18n/index.ts'
import { isMasked } from './config.ts'
import { isProviderId, presetOf } from './providers.ts'

/** A setting the owner cannot have meant; the message is plain Chinese and names the setting. */
export class SettingsError extends Error {}

export const MIN_CONTEXT = 16_000
const MAX_CONTEXT = 2_000_000 // for models whose limit we do not know
const WANTED = 'context.wanted' // the size the owner chose, before a model's own limit

type Check = (v: unknown, label: string) => unknown
const bool: Check = (v, l) => {
  if (typeof v !== 'boolean') throw new SettingsError(t('「{label}」只能是开或者关', { label: t(l) }))
  return v
}
const num = (min: number, max: number, int = false): Check => (v, l) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new SettingsError(t('「{label}」要填一个数字', { label: t(l) }))
  const n = Math.min(max, Math.max(min, v))
  return int ? Math.round(n) : n
}
const oneOf = (values: string[]): Check => (v, l) => {
  if (typeof v !== 'string' || !values.includes(v)) throw new SettingsError(t('「{label}」选的不对，从给出的选项里选一个', { label: t(l) }))
  return v
}
const text = (max: number, empty = false): Check => (v, l) => {
  if (typeof v !== 'string') throw new SettingsError(t('「{label}」要是一段文字', { label: t(l) }))
  const s = v.trim()
  if (!s && !empty) throw new SettingsError(t('「{label}」不能是空的', { label: t(l) }))
  if (s.length > max) throw new SettingsError(t('「{label}」太长了', { label: t(l) }))
  return s
}
const url: Check = (v, l) => {
  const s = text(500, true)(v, l) as string
  if (!s) return s // empty: the preset's own address (checked in apply)
  let u: URL | null = null
  try {
    u = new URL(s)
  } catch {}
  if (!u || !/^https?:$/.test(u.protocol)) throw new SettingsError(t('「{label}」要以 http:// 或 https:// 开头，比如 https://api.deepseek.com', { label: t(l) }))
  return s
}
const key: Check = (v, l) => {
  if (typeof v !== 'string') throw new SettingsError(t('「{label}」要是一段文字', { label: t(l) }))
  return v.trim()
}
const list: Check = (v, l) => {
  if (!Array.isArray(v) || v.length > 200 || !v.every((x) => typeof x === 'string')) throw new SettingsError(t('「{label}」格式不对', { label: t(l) }))
  return v
}

// What the owner may change, with the Chinese name used in errors. Anything else in a patch is ignored
// (reserve sizes follow the context length; onboarded and the key store are not settings).
const RULES: Record<string, [string, Record<string, [string, Check]>]> = {
  provider: [tk('模型'), {
    id: [tk('服务商'), (v, l) => { if (!isProviderId(v)) throw new SettingsError(t('「{label}」不认识，从列表里选一个', { label: t(l) })); return v }],
    baseUrl: [tk('接口地址'), url], apiKey: ['API key', key], model: [tk('模型'), text(200)], utilityModel: [tk('后台用的模型'), text(200)], vision: [tk('能看图'), bool],
  }],
  context: [tk('脑容量'), { maxTokens: [tk('最多记住多少'), num(1, 1e9)] }],
  human: [tk('像个真人'), {
    typingSpeed: [tk('打字速度'), num(1, 100)], debounceMs: [tk('等你打完字的时间'), num(0, 20_000, true)],
    proactive: [tk('主动找你'), oneOf(['off', 'low', 'normal', 'high'])], respectSleep: [tk('到点就睡觉'), bool], thinking: [tk('思考强度'), oneOf(['off', 'low', 'medium', 'high'])],
  }],
  tools: [tk('让她干活'), {
    workspace: [tk('工作文件夹'), text(1000)], approval: [tk('动你电脑上的东西之前'), oneOf(['ask', 'auto'])], disabled: [tk('关掉的工具'), list],
    searchProvider: [tk('搜索服务'), oneOf(['auto', 'tavily', 'brave', 'bocha'])], searchKey: [tk('搜索服务的 key'), key],
  }],
  ui: [tk('外观'), {
    fontScale: [tk('字的大小'), num(0.7, 1.6)], sound: [tk('新消息提示音'), bool], notifications: [tk('系统通知'), bool], theme: [tk('颜色'), oneOf(['system', 'light', 'dark', 'navy'])],
    showThinking: [tk('显示「她在想什么」'), bool], language: [tk('语言'), oneOf(['system', 'zh-CN', 'zh-TW', 'en'])],
  }],
  computer: [tk('电脑操作'), {
    enabled: [tk('她自己的浏览器窗口'), bool], desktop: [tk('让她用你真正的屏幕'), bool], maxMinutes: [tk('每次最多用多久'), num(1, 240, true)], selfStart: [tk('闲着的时候可以自己去刷'), bool],
  }],
  server: [tk('手机配对'), {
    port: [tk('端口'), (v, l) => { if (typeof v !== 'number' || !Number.isInteger(v) || v < 1024 || v > 65535) throw new SettingsError(t('「{label}」要是 1024 到 65535 之间的整数', { label: t(l) })); return v }],
    lan: [tk('允许手机连接'), bool],
  }],
}

/** Checks a PATCH body. Throws SettingsError on the first value that cannot be meant; out-of-range numbers are clamped. */
export function cleanSettings(body: unknown): DeepPartial<Config> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SettingsError(t('设置的格式不对'))
  const out: Record<string, Record<string, unknown>> = {}
  for (const [section, v] of Object.entries(body)) {
    if (!Object.hasOwn(RULES, section)) continue
    const [title, fields] = RULES[section]
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new SettingsError(t('「{label}」这一项格式不对', { label: t(title) }))
    const sub: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      if (!Object.hasOwn(fields, k) || x === undefined) continue
      const [label, check] = fields[k]
      if ((k === 'apiKey' || k === 'searchKey') && x === null) {
        sub[k] = '' // null deletes the saved key (an empty string means "unchanged")
        continue
      }
      const val = check(x, label)
      if ((k === 'apiKey' || k === 'searchKey') && (val === '' || isMasked(val))) continue // empty or masked = unchanged
      sub[k] = val
    }
    if (Object.keys(sub).length) out[section] = sub
  }
  return out as DeepPartial<Config>
}

/** The workspace may not be a whole disk, the home folder or anything holding OpenFish's own data. */
export function checkWorkspace(raw: string, dataDir: string): string {
  const home = homedir()
  const p = raw === '~' ? home : raw.replace(/^~(?=[/\\])/, home)
  if (!isAbsolute(p)) throw new SettingsError(t('「工作文件夹」要写完整的路径，比如 ~/OpenFish-files'))
  const abs = resolve(p)
  const inside = (child: string, parent: string) => {
    const c = resolve(child).toLowerCase(), q = resolve(parent).toLowerCase()
    return c === q || c.startsWith(q.endsWith('/') || q.endsWith('\\') ? q : q + (q.includes('\\') ? '\\' : '/'))
  }
  if (abs === parse(abs).root) throw new SettingsError(t('「工作文件夹」不能是整个硬盘，新建一个专门给她用的文件夹吧'))
  if (inside(home, abs)) throw new SettingsError(t('「工作文件夹」不能是整个用户文件夹，新建一个专门给她用的文件夹吧，比如 ~/OpenFish-files'))
  if (inside(dataDir, abs)) throw new SettingsError(t('「工作文件夹」把 OpenFish 自己存数据的地方也包进去了，换一个文件夹吧'))
  const st = statSync(abs, { throwIfNoEntry: false })
  if (st && !st.isDirectory()) throw new SettingsError(t('「工作文件夹」填的是一个文件，不是文件夹'))
  return raw
}

/**
 * Fills in what follows from a checked patch: a new provider brings its own address and first model, a model brings
 * its vision flag, and the context length is the owner's chosen size within the model's limit (remembered, so
 * switching to a smaller model and back restores it).
 */
export function applySettings(app: App, before: Config, p: DeepPartial<Config>): DeepPartial<Config> {
  const llm = app.llm as CoreLlm
  const pv = p.provider
  if (pv) {
    const id = pv.id ?? before.provider.id
    const preset = presetOf(id)
    if (pv.baseUrl === '' || (id !== before.provider.id && pv.baseUrl === undefined)) {
      if (!preset?.baseUrl) throw new SettingsError(t('自己填的服务商要写「接口地址」'))
      pv.baseUrl = preset.baseUrl
    }
    if (id !== before.provider.id && pv.model === undefined) {
      if (!preset?.models[0]) throw new SettingsError(t('换了服务商，要选一个模型'))
      pv.model = preset.models[0].id
    }
    if (pv.model !== undefined && pv.model !== before.provider.model) {
      if (pv.utilityModel === undefined) pv.utilityModel = pv.model
      const info = llm.modelInfo(id, pv.model)
      if (pv.vision === undefined && info?.vision !== undefined) pv.vision = info.vision
    }
  }
  if (p.tools?.workspace !== undefined) checkWorkspace(p.tools.workspace, app.home)
  const prov = { ...before.provider, ...pv } as Config['provider']
  const modelChanged = prov.model !== before.provider.model || prov.id !== before.provider.id
  if (p.context?.maxTokens !== undefined) {
    const wanted = Math.round(Math.min(MAX_CONTEXT, Math.max(MIN_CONTEXT, p.context.maxTokens)))
    kvSet(app.db, WANTED, String(wanted))
    p.context = contextSizes(llm, wanted, prov)
  } else if (modelChanged) {
    const wanted = Number(kvGet(app.db, WANTED)) || before.context.maxTokens
    const c = contextSizes(llm, wanted, prov)
    if (c.maxTokens !== before.context.maxTokens) p.context = c
  }
  return p
}

function contextSizes(llm: CoreLlm, wanted: number, prov: Config['provider']) {
  const limit = llm.modelInfo(prov.id, prov.model)?.contextTokens ?? MAX_CONTEXT
  const m = Math.round(Math.min(limit, Math.max(MIN_CONTEXT, wanted)))
  return { maxTokens: m, ...llm.contextShape(m) }
}

/**
 * Everything a settings change does, for PATCH /api/settings and for her change_setting tool: checks the patch
 * (SettingsError with a plain message), fills in what follows from it, writes it (shared parts for all pets),
 * tells the agent, and stops computer use that was just switched off. The LAN switch is the server's (it rebinds).
 */
type AfterSettings = (before: Config, next: Config, app: App) => void | Promise<void>
const after = new Set<AfterSettings>()
/** Side effects that live elsewhere (the server re-listens when 「允许手机连接」 changes). Returns the way to remove it. */
export function onSettingsApplied(fn: AfterSettings): () => void {
  after.add(fn)
  return () => void after.delete(fn)
}

/** Checks, applies and runs every side effect of a settings patch: PATCH /api/settings and her change_setting tool both use it. */
export async function updateSettings(app: App, body: unknown): Promise<{ before: Config; next: Config }> {
  const before = app.config.get()
  const patch = applySettings(app, before, cleanSettings(body))
  const next = app.config.patch(patch)
  const agent = app.agent as { settingsChanged?: () => void; kick?: () => void }
  if (next.provider.id !== before.provider.id || next.provider.model !== before.provider.model || next.context.maxTokens !== before.context.maxTokens) agent.settingsChanged?.()
  // a new key, model or address may let waiting messages through (other changes: no retry, no repeated error)
  if (JSON.stringify(next.provider) !== JSON.stringify(before.provider)) agent.kick?.()
  // shared settings reach every awake pet: provider changes wake up waiting messages there too
  const others = (app.hub as { pets?: { loaded?: () => App[] } } | undefined)?.pets?.loaded?.().filter((a) => a !== app) ?? []
  if (JSON.stringify(next.provider) !== JSON.stringify(before.provider))
    for (const a of others) {
      const ag = a.agent as { settingsChanged?: () => void; kick?: () => void }
      ag.settingsChanged?.()
      ag.kick?.()
    }
  for (const a of [app, ...others]) {
    const cur = a.activity?.current()
    const running = cur && ['starting', 'running', 'waiting_user', 'paused'].includes(cur.state)
    if (running && (!next.computer.enabled || (cur.kind === 'desktop' && !next.computer.desktop)))
      await a.activity!.stop(cur.id).catch((e) => a.log('settings', '关掉电脑操作时停下活动失败', e))
  }
  if (next.ui.language !== before.ui.language) setLang(next.ui.language ?? 'system')
  for (const fn of after) await Promise.resolve(fn(before, next, app)).catch((e) => app.log('settings', '设置生效时出错', e))
  return { before, next }
}
