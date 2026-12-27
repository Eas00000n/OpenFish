import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path'
import type { App, Config, ConfigStore, DeepPartial, McpServerConfig, ProviderProfile, SettingsPatch } from '../types.ts'
import type { CoreLlm } from './llm.ts'
import { kvGet, kvSet } from './db.ts'
import { setLang, t, tk } from '../i18n/index.ts'
import { HEADER_NAME, isMasked } from './config.ts'
import { isProviderId, presetOf, sameOrigin } from './providers.ts'
import { PREFIX_LIMIT } from '../memory/chunks.ts'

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
// Prefixes are concatenated literally. The last space or line break is often the separator.
const embeddingPrefix: Check = (v, l) => {
  if (typeof v !== 'string') throw new SettingsError(t('「{label}」要是一段文字', { label: t(l) }))
  if (v.length > PREFIX_LIMIT) throw new SettingsError(t('「{label}」太长了', { label: t(l) }))
  return v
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
const toolNames: Check = (v, l) => {
  if (!Array.isArray(v) || v.length > 50) throw new SettingsError(t('「{label}」格式不对', { label: t(l) }))
  const out: string[] = []
  const seen = new Set<string>()
  for (const x of v) {
    if (typeof x !== 'string') throw new SettingsError(t('「{label}」格式不对', { label: t(l) }))
    const s = x.trim()
    if (!s) continue
    if (s.length > 80) throw new SettingsError(t('「{label}」格式不对', { label: t(l) }))
    if (!seen.has(s)) {
      seen.add(s)
      out.push(s)
    }
  }
  return out
}
const CLEAR_KEY = '\0CLEAR'
const headersCheck: Check = (v, l) => {
  if (v === null) return {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new SettingsError(t('「{label}」格式不对', { label: t(l) }))
  const entries = Object.entries(v)
  if (entries.length > 50) throw new SettingsError(t('「{label}」太多了，最多 50 条', { label: t(l) }))
  const out: Record<string, string> = {}
  for (const [rawK, rawV] of entries) {
    const k = rawK.trim()
    if (!k) continue
    if (!HEADER_NAME.test(k)) throw new SettingsError(t('请求头名字「{name}」格式不对，只能用英文字母、数字和连字符', { name: k.slice(0, 40) }))
    if (k.toLowerCase() === 'content-type') continue
    if (typeof rawV !== 'string') throw new SettingsError(t('请求头「{name}」的值要是一段文字', { name: k }))
    const val = rawV.replace(/[\r\n]+/g, ' ').trim()
    if (!val) continue
    if (val.length > 2000) throw new SettingsError(t('请求头「{name}」的值太长了', { name: k }))
    if (!isMasked(val) && /[^\x20-\x7e\x80-\xff]/.test(val)) throw new SettingsError(t('请求头「{name}」的值只能用英文字母、数字和常见符号', { name: k }))
    out[k] = val
  }
  return out
}
const profileRef: Check = (v, l) => {
  if (v === null || v === '') return ''
  if (typeof v !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(v.trim())) throw new SettingsError(t('「{label}」选的不对，从给出的选项里选一个', { label: t(l) }))
  return v.trim()
}
const profilesCheck: Check = (v, l) => {
  if (!Array.isArray(v) || v.length > 50) throw new SettingsError(t('「{label}」格式不对', { label: t(l) }))
  const seen = new Set<string>()
  const out: ProviderProfile[] = []
  for (const raw of v) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SettingsError(t('「{label}」格式不对', { label: t(l) }))
    const r = raw as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new SettingsError(t('服务商配置的代号格式不对'))
    if (seen.has(id)) throw new SettingsError(t('服务商配置的代号「{id}」重复了', { id }))
    seen.add(id)
    if (!isProviderId(r.providerId)) throw new SettingsError(t('「{label}」不认识，从列表里选一个', { label: t('服务商') }))
    const preset = presetOf(r.providerId)
    const name = (text(100, true)(r.name ?? '', tk('配置名称')) as string) || (preset ? t(preset.name) : id)
    let baseUrl = url(r.baseUrl ?? '', tk('接口地址')) as string
    if (!baseUrl) {
      if (!preset?.baseUrl) throw new SettingsError(t('自己填的服务商要写「接口地址」'))
      baseUrl = preset.baseUrl
    }
    const apiKey = r.apiKey === null ? CLEAR_KEY : (key(r.apiKey ?? '', 'API key') as string)
    const prof: ProviderProfile = { id, name, providerId: r.providerId, baseUrl, apiKey }
    if (r.headers !== undefined && r.headers !== null) {
      const hdrs = headersCheck(r.headers, tk('请求头')) as Record<string, string>
      if (Object.keys(hdrs).length) prof.headers = hdrs
    }
    out.push(prof)
  }
  return out
}
const mcpServersCheck: Check = (v, l) => {
  if (!Array.isArray(v) || v.length > 50) throw new SettingsError(t('「{label}」格式不对', { label: t(l) }))
  const seen = new Set<string>()
  const out: McpServerConfig[] = []
  for (const raw of v) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SettingsError(t('「{label}」格式不对', { label: t(l) }))
    const r = raw as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new SettingsError(t('MCP 服务的代号格式不对'))
    if (seen.has(id)) throw new SettingsError(t('MCP 服务的代号「{id}」重复了', { id }))
    seen.add(id)
    const name = text(100)(r.name, tk('MCP 服务名称')) as string
    const transport = oneOf(['stdio', 'http'])(r.transport, tk('连接方式')) as 'stdio' | 'http'
    const enabled = r.enabled === undefined ? true : (bool(r.enabled, tk('开关')) as boolean)
    const srv: McpServerConfig = { id, name, transport, enabled }
    if (transport === 'stdio') {
      srv.command = text(500)(r.command, tk('启动命令')) as string
      if (r.args !== undefined) {
        if (!Array.isArray(r.args) || r.args.length > 100 || !r.args.every((x) => typeof x === 'string' && x.length <= 4000))
          throw new SettingsError(t('「{label}」格式不对', { label: t('命令参数') }))
        srv.args = r.args as string[]
      }
      if (r.cwd !== undefined && r.cwd !== '') srv.cwd = text(1000, true)(r.cwd, tk('工作目录')) as string
      if (r.env !== undefined && r.env !== null) {
        if (typeof r.env !== 'object' || Array.isArray(r.env)) throw new SettingsError(t('「{label}」格式不对', { label: t('环境变量') }))
        const entries = Object.entries(r.env)
        if (entries.length > 100) throw new SettingsError(t('「{label}」太多了，最多 100 条', { label: t('环境变量') }))
        const env: Record<string, string> = {}
        for (const [ek, ev] of entries) {
          const k = ek.trim()
          if (!k) continue
          if (!/^[A-Za-z_][A-Za-z0-9_]{0,120}$/.test(k)) throw new SettingsError(t('环境变量名「{name}」格式不对', { name: k.slice(0, 40) }))
          if (typeof ev !== 'string' || ev.length > 2000) throw new SettingsError(t('环境变量「{name}」的值格式不对', { name: k }))
          env[k] = ev
        }
        if (Object.keys(env).length) srv.env = env
      }
    } else {
      const u = url(r.url, tk('服务地址')) as string
      if (!u) throw new SettingsError(t('「{label}」不能是空的', { label: t('服务地址') }))
      srv.url = u
      if (r.headers !== undefined && r.headers !== null) {
        const hdrs = headersCheck(r.headers, tk('请求头')) as Record<string, string>
        if (Object.keys(hdrs).length) srv.headers = hdrs
      }
    }
    out.push(srv)
  }
  return out
}

// What the owner may change, with the Chinese name used in errors. Anything else in a patch is ignored
// (reserve sizes follow the context length; onboarded and the key store are not settings).
const RULES: Record<string, [string, Record<string, [string, Check]>]> = {
  provider: [tk('模型'), {
    id: [tk('服务商'), (v, l) => { if (!isProviderId(v)) throw new SettingsError(t('「{label}」不认识，从列表里选一个', { label: t(l) })); return v }],
    baseUrl: [tk('接口地址'), url], apiKey: ['API key', key], model: [tk('模型'), text(200)], utilityModel: [tk('后台用的模型'), text(200)], vision: [tk('能看图'), bool],
    headers: [tk('请求头'), headersCheck], profiles: [tk('服务商配置'), profilesCheck], activeProfile: [tk('当前服务商配置'), profileRef], utilityProfile: [tk('后台服务商配置'), profileRef],
    embeddingProfile: [tk('服务商配置'), profileRef], embeddingModel: [tk('向量模型'), text(200, true)], vectorWeight: [tk('向量权重'), num(0, 1)],
    embeddingBaseUrl: [tk('接口地址'), url],
    embeddingQueryPrefix: [tk('Query 前缀'), embeddingPrefix], embeddingPassagePrefix: [tk('Passage 前缀'), embeddingPrefix],
  }],
  context: [tk('脑容量'), { maxTokens: [tk('最多记住多少'), num(1, 1e9)] }],
  human: [tk('像个真人'), {
    typingSpeed: [tk('打字速度'), num(1, 100)], debounceMs: [tk('等你打完字的时间'), num(0, 20_000, true)],
    proactive: [tk('主动找你'), oneOf(['off', 'low', 'normal', 'high'])], respectSleep: [tk('到点就睡觉'), bool], thinking: [tk('思考强度'), oneOf(['off', 'low', 'medium', 'high'])],
  }],
  tools: [tk('让她干活'), {
    workspace: [tk('工作文件夹'), text(1000)], approval: [tk('动你电脑上的东西之前'), oneOf(['ask', 'auto'])], disabled: [tk('关掉的工具'), toolNames],
    searchProvider: [tk('搜索服务'), oneOf(['auto', 'tavily', 'brave', 'bocha'])], searchKey: [tk('搜索服务的 key'), key],
    mcpServers: [tk('MCP 服务'), mcpServersCheck],
  }],
  ui: [tk('外观'), {
    fontScale: [tk('字的大小'), num(0.7, 1.6)], sound: [tk('新消息提示音'), bool], notifications: [tk('系统通知'), bool], theme: [tk('颜色'), oneOf(['system', 'light', 'dark', 'navy'])],
    showThinking: [tk('显示「她在想什么」'), bool], language: [tk('语言'), oneOf(['system', 'zh-CN', 'zh-TW', 'en', 'ja'])],
  }],
  computer: [tk('电脑操作'), {
    enabled: [tk('她自己的浏览器窗口'), bool], desktop: [tk('让她用你真正的屏幕'), bool], maxMinutes: [tk('每次最多用多久'), num(0, 1440, true)], pace: [tk('浏览节奏'), oneOf(['fast', 'normal', 'slow'])], selfStart: [tk('闲着的时候可以自己去刷'), bool],
    allowAll: [tk('浏览时全部自动允许'), bool], browserSound: [tk('内置浏览器默认开启声音'), bool], browserHidden: [tk('在后台刷，不弹出她的浏览器窗口'), bool],
  }],
  server: [tk('手机配对'), {
    port: [tk('端口'), (v, l) => { if (typeof v !== 'number' || !Number.isInteger(v) || v < 1024 || v > 65535) throw new SettingsError(t('「{label}」要是 1024 到 65535 之间的整数', { label: t(l) })); return v }],
    lan: [tk('允许手机连接'), bool],
  }],
}

/** Checks a PATCH body. Throws SettingsError on the first value that cannot be meant; out-of-range numbers are clamped. */
export function cleanSettings(body: unknown): SettingsPatch {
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
  return out as SettingsPatch
}

/** Resolves symlinks on `p`, walking up to the nearest existing ancestor when `p` does not exist yet. */
export function realPathOrAncestor(p: string): string {
  let cur = resolve(p)
  const rest: string[] = []
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...rest.reverse())
    } catch {
      const parent = dirname(cur)
      if (parent === cur) return resolve(p)
      rest.push(basename(cur))
      cur = parent
    }
  }
}

/** The workspace may not be a whole disk, the home folder or anything holding OpenFish's own data. */
export function checkWorkspace(raw: string, dataDir: string): string {
  const home = homedir()
  const p = raw === '~' ? home : raw.replace(/^~(?=[/\\])/, home)
  if (!isAbsolute(p)) throw new SettingsError(t('「工作文件夹」要写完整的路径，比如 ~/OpenFish-files'))
  const abs = realPathOrAncestor(p)
  const realHome = realPathOrAncestor(home)
  const realData = realPathOrAncestor(dataDir)
  const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32'
  const norm = (x: string) => (caseInsensitive ? x.toLowerCase() : x)
  const inside = (child: string, parent: string) => {
    const c = norm(resolve(child)), q = norm(resolve(parent))
    return c === q || c.startsWith(q.endsWith('/') || q.endsWith('\\') ? q : q + (q.includes('\\') ? '\\' : '/'))
  }
  if (abs === parse(abs).root) throw new SettingsError(t('「工作文件夹」不能是整个硬盘，新建一个专门给她用的文件夹吧'))
  if (inside(realHome, abs)) throw new SettingsError(t('「工作文件夹」不能是整个用户文件夹，新建一个专门给她用的文件夹吧，比如 ~/OpenFish-files'))
  if (inside(realData, abs)) throw new SettingsError(t('「工作文件夹」把 OpenFish 自己存数据的地方也包进去了，换一个文件夹吧'))
  const st = statSync(abs, { throwIfNoEntry: false })
  if (st && !st.isDirectory()) throw new SettingsError(t('「工作文件夹」填的是一个文件，不是文件夹'))
  return raw
}

/** Re-validates the saved workspace on startup and falls back safely if it now resolves to an unsafe target. */
export function validateStartupWorkspace(
  config: ConfigStore,
  dataDir: string,
  log?: (scope: string, msg: string, extra?: unknown) => void,
): string {
  const current = config.get().tools.workspace
  try {
    checkWorkspace(current, dataDir)
    return current
  } catch (e) {
    const fallback = join(homedir(), 'OpenFish-files')
    log?.('settings', `已保存的工作文件夹不安全（${current}），回退到 ${fallback}`, e)
    config.patch({ tools: { workspace: fallback } })
    return fallback
  }
}

/**
 * Fills in what follows from a checked patch: a new provider brings its own address and first model, a model brings
 * its vision flag, and the context length is the owner's chosen size within the model's limit (remembered, so
 * switching to a smaller model and back restores it).
 */
export function applySettings(app: App, before: Config, p: SettingsPatch): DeepPartial<Config> {
  const llm = app.llm as CoreLlm
  const pv = p.provider
  if (pv) {
    if (pv.profiles !== undefined) {
      for (const prof of pv.profiles as ProviderProfile[]) {
        const oldProf = before.provider.profiles?.find((x) => x.id === prof.id)
        const sameHost = !!oldProf && sameOrigin(prof.baseUrl, oldProf.baseUrl)
        if (prof.apiKey === CLEAR_KEY) prof.apiKey = ''
        else if (!prof.apiKey || isMasked(prof.apiKey)) prof.apiKey = sameHost ? oldProf!.apiKey : ''
        if (prof.headers) {
          for (const [hk, hv] of Object.entries(prof.headers)) {
            if (isMasked(hv)) {
              if (sameHost && oldProf?.headers?.[hk]) prof.headers[hk] = oldProf.headers[hk]
              else delete prof.headers[hk]
            }
          }
          if (!Object.keys(prof.headers).length) delete prof.headers
        }
      }
    }
    const nextProfiles = (pv.profiles as ProviderProfile[] | undefined) ?? before.provider.profiles ?? []
    if (pv.activeProfile !== undefined && pv.activeProfile !== '') {
      const prof = nextProfiles.find((x) => x.id === pv.activeProfile)
      if (!prof) throw new SettingsError(t('没有找到选中的服务商配置'))
      pv.id ??= prof.providerId
      pv.baseUrl ??= prof.baseUrl
    } else if (pv.activeProfile === undefined && before.provider.activeProfile) {
      if (pv.profiles !== undefined && !nextProfiles.some((x) => x.id === before.provider.activeProfile)) pv.activeProfile = ''
      else if ((pv.id && pv.id !== before.provider.id) || (pv.baseUrl && pv.baseUrl !== before.provider.baseUrl)) pv.activeProfile = ''
    }
    if (pv.utilityProfile !== undefined && pv.utilityProfile !== '') {
      if (!nextProfiles.some((x) => x.id === pv.utilityProfile)) throw new SettingsError(t('没有找到后台用的服务商配置'))
    } else if (pv.utilityProfile === undefined && pv.profiles !== undefined && before.provider.utilityProfile && !nextProfiles.some((x) => x.id === before.provider.utilityProfile)) {
      pv.utilityProfile = ''
    }
    const embeddingId = pv.embeddingProfile ?? before.provider.embeddingProfile
    const endpoint = pv.embeddingBaseUrl
    delete pv.embeddingBaseUrl
    const profile = nextProfiles.find(x => x.id === embeddingId)
    if (pv.embeddingProfile && !profile) throw new SettingsError(t('没有找到选中的服务商配置'))
    // A saved profile id can be repointed by another client between display and save.
    if ((pv.embeddingProfile || endpoint !== undefined) && (!profile || endpoint !== profile.baseUrl)) {
      throw new SettingsError(t('请刷新页面，重新选择并确认向量服务的接口地址。'))
    }
    if (embeddingId) {
      const old = before.provider.profiles?.find(x => x.id === embeddingId)
      if (pv.embeddingProfile !== undefined) {
        if (!(pv.embeddingModel ?? before.provider.embeddingModel)?.trim()) throw new SettingsError(t('「{label}」不能是空的', { label: t('向量模型') }))
      } else if (!profile || profile.baseUrl !== old?.baseUrl || pv.embeddingModel === '') {
        // Editing a saved profile must not silently redirect existing memories.
        pv.embeddingProfile = ''
      }
    }
    const id = pv.id ?? before.provider.id
    const preset = presetOf(id)
    if (pv.baseUrl === '' || (id !== before.provider.id && pv.baseUrl === undefined)) {
      if (!preset?.baseUrl) throw new SettingsError(t('自己填的服务商要写「接口地址」'))
      pv.baseUrl = preset.baseUrl
    }
    const nextBaseUrl = pv.baseUrl ?? before.provider.baseUrl
    if (pv.headers !== undefined) {
      const hdrs = pv.headers as Record<string, string>
      const oldHeaders = sameOrigin(nextBaseUrl, before.provider.baseUrl) ? (before.provider.headers ?? {}) : {}
      for (const [hk, hv] of Object.entries(hdrs)) {
        if (isMasked(hv)) {
          if (oldHeaders[hk]) hdrs[hk] = oldHeaders[hk]
          else delete hdrs[hk]
        }
      }
    }
    if (id !== before.provider.id && pv.model === undefined) {
      if (preset?.models[0]) pv.model = preset.models[0].id
      else if (!pv.activeProfile || !before.provider.model) throw new SettingsError(t('换了服务商，要选一个模型'))
    }
    if (pv.model !== undefined && pv.model !== before.provider.model) {
      if (pv.utilityModel === undefined && !(pv.utilityProfile ?? before.provider.utilityProfile)) pv.utilityModel = pv.model
      const info = llm.modelInfo(id, pv.model)
      if (pv.vision === undefined && info?.vision !== undefined) pv.vision = info.vision
    }
  }
  if (p.tools?.mcpServers !== undefined) {
    for (const srv of p.tools.mcpServers as McpServerConfig[]) {
      const oldSrv = before.tools.mcpServers?.find((x) => x.id === srv.id)
      if (srv.env) {
        for (const [ek, ev] of Object.entries(srv.env)) {
          if (isMasked(ev)) {
            if (oldSrv?.env?.[ek]) srv.env[ek] = oldSrv.env[ek]
            else delete srv.env[ek]
          }
        }
        if (!Object.keys(srv.env).length) delete srv.env
      }
      if (srv.headers) {
        const sameHost = !!oldSrv?.url && !!srv.url && sameOrigin(srv.url, oldSrv.url)
        for (const [hk, hv] of Object.entries(srv.headers)) {
          if (isMasked(hv)) {
            if (sameHost && oldSrv?.headers?.[hk]) srv.headers[hk] = oldSrv.headers[hk]
            else delete srv.headers[hk]
          }
        }
        if (!Object.keys(srv.headers).length) delete srv.headers
      }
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
  const agent = app.agent as { settingsChanged?: () => void; kick?: () => void } | undefined
  if (next.provider.id !== before.provider.id || next.provider.model !== before.provider.model || next.context.maxTokens !== before.context.maxTokens) agent?.settingsChanged?.()
  // a new key, model or address may let waiting messages through (other changes: no retry, no repeated error)
  if (JSON.stringify(next.provider) !== JSON.stringify(before.provider)) agent?.kick?.()
  // shared settings reach every awake pet: provider changes wake up waiting messages there too
  const others = (app.hub as { pets?: { loaded?: () => App[] } } | undefined)?.pets?.loaded?.().filter((a) => a !== app) ?? []
  if (JSON.stringify(next.provider) !== JSON.stringify(before.provider))
    for (const a of others) {
      const ag = a.agent as { settingsChanged?: () => void; kick?: () => void }
      ag.settingsChanged?.()
      ag.kick?.()
    }
  for (const a of [app, ...others]) {
    if (patch.provider) a.memory?.refreshEmbeddings?.()
    const cur = a.activity?.current()
    const running = cur && ['starting', 'running', 'waiting_user', 'paused'].includes(cur.state)
    if (running && (!next.computer.enabled || (cur.kind === 'desktop' && !next.computer.desktop)))
      await a.activity!.stop(cur.id).catch((e) => a.log('settings', '关掉电脑操作时停下活动失败', e))
  }
  if (next.ui.language !== before.ui.language) setLang(next.ui.language ?? 'system')
  if (JSON.stringify(next.tools.mcpServers ?? []) !== JSON.stringify(before.tools.mcpServers ?? [])) {
    for (const a of [app, ...others]) {
      await (a.tools as { mcp?: { reload(): Promise<void> } } | undefined)?.mcp?.reload().catch((e) => a.log('mcp', '重新加载 MCP 服务失败', e))
    }
  }
  for (const fn of after) await Promise.resolve(fn(before, next, app)).catch((e) => app.log('settings', '设置生效时出错', e))
  return { before, next }
}
