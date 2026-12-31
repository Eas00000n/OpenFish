import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { Config, ConfigStore, DeepPartial, Lang, McpServerConfig, PetProvider, ProviderProfile, ThinkingLevel } from '../types.ts'
import { isProviderId, keySlot, presetOf, sameOrigin } from './providers.ts'
import { contextShape } from './llm.ts'
import { PREFIX_LIMIT } from '../memory/chunks.ts'

// DeepSeek (checked against api-docs.deepseek.com, 2026-12): `deepseek-flash` has a 1M context, vision,
// tool calls, JSON output and prefix caching on by default. We keep the context at 256k by default anyway:
// cheaper, faster, and the owner asked for it.
export function defaultConfig(home: string): Config {
  return {
    provider: { id: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: '', model: 'deepseek-flash', utilityModel: 'deepseek-flash', vision: true, keys: {} },
    context: { maxTokens: 256_000, reserveTokens: 24_000, keepRecentTokens: 32_000 },
    human: { typingSpeed: 9, debounceMs: 2500, proactive: 'normal', respectSleep: true, thinking: 'low' },
    // The workspace sits in the user's home, outside the data dir (the tools refuse to touch the data dir).
    tools: { workspace: process.env.OPENFISH_WORKSPACE || join(homedir(), 'OpenFish-files'), approval: 'ask', disabled: [], searchProvider: 'auto', searchKey: '' },
    ui: { fontScale: 1, sound: true, notifications: true, theme: 'system', showThinking: true, language: 'system' },
    computer: { enabled: true, desktop: false, maxMinutes: 30, pace: 'normal', selfStart: false, allowAll: false, browserSound: false, browserHidden: false },
    server: { port: 5210, lan: false },
    onboarded: false,
  }
}

export const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,120}$/

export function cleanHeadersRecord(v: unknown): Record<string, string> | undefined {
  if (!isObj(v)) return undefined
  const out: Record<string, string> = {}
  let n = 0
  for (const [rawK, rawV] of Object.entries(v)) {
    if (n >= 50) break
    const k = rawK.trim()
    if (!k || !HEADER_NAME.test(k) || k.toLowerCase() === 'content-type' || typeof rawV !== 'string') continue
    const val = rawV.replace(/[\r\n]+/g, ' ').trim()
    if (!val) continue
    out[k] = val.slice(0, 2000)
    n++
  }
  return Object.keys(out).length ? out : undefined
}

export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObj(base) || !isObj(patch)) return (patch === undefined ? base : patch) as T
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  const open = Object.keys(out).length === 0 && !('apiKey' in out) // e.g. provider.keys: a free-form map
  const isProv = 'apiKey' in out && 'baseUrl' in out
  const isTools = 'workspace' in out && 'approval' in out
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue
    const allowedExtra = (isProv && ['headers', 'profiles', 'activeProfile', 'utilityProfile', 'embeddingProfile', 'embeddingModel',
      'embeddingQueryPrefix', 'embeddingPassagePrefix', 'vectorWeight'].includes(k)) || (isTools && k === 'mcpServers')
    if (!open && !(k in out) && !allowedExtra) continue // unknown keys are dropped
    if (isProv && k === 'headers') {
      const cleaned = cleanHeadersRecord(v)
      if (cleaned) out[k] = cleaned
      else delete out[k]
      continue
    }
    if (isProv && ['activeProfile', 'utilityProfile', 'embeddingProfile'].includes(k) && (v === '' || v === null)) {
      delete out[k]
      continue
    }
    out[k] = isObj(out[k]) && isObj(v) ? deepMerge(out[k], v) : v
  }
  return out as T
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Old config files (round 1) have no provider.id/keys, no theme, no computer section, and a bigger font. */
export function migrateConfig(raw: any): any {
  if (!isObj(raw)) return raw
  const p: any = isObj(raw.provider) ? raw.provider : null
  if (p && typeof p.id !== 'string') {
    const url = String(p.baseUrl ?? '')
    p.id = !url || /(^|\.|\/\/)deepseek\.com/i.test(url) ? 'deepseek' : 'custom'
  }
  if (p && !isObj(p.keys)) p.keys = p.apiKey ? { [keySlot(p.id, String(p.baseUrl ?? ''))]: p.apiKey } : {}
  const ui: any = isObj(raw.ui) ? raw.ui : null
  if (ui && !('theme' in ui) && ui.fontScale === 1.15) ui.fontScale = 1 // the old default was too big
  // Before languages existed everyone used it in Chinese, whatever the computer's language: an installation that
  // is already set up keeps Chinese. Only a fresh install starts at 'system' (the first-run screen asks).
  if (raw.onboarded === true && !(ui && typeof ui.language === 'string')) raw.ui = { ...(ui ?? {}), language: 'zh-CN' }
  const h: any = isObj(raw.human) ? raw.human : null
  if (h && h.thinking !== undefined && !['off', 'low', 'medium', 'high'].includes(h.thinking)) h.thinking = 'low'
  return raw
}

const ENUMS: [keyof Config, string, string[]][] = [
  ['human', 'proactive', ['off', 'low', 'normal', 'high']], ['human', 'thinking', ['off', 'low', 'medium', 'high']], ['tools', 'approval', ['ask', 'auto']],
  ['tools', 'searchProvider', ['auto', 'tavily', 'brave', 'bocha']], ['computer', 'pace', ['fast', 'normal', 'slow']], ['ui', 'theme', ['system', 'light', 'dark', 'navy']], ['ui', 'language', ['system', 'zh-CN', 'zh-TW', 'en', 'ja']],
]
const RANGES: [keyof Config, string, number, number][] = [
  ['human', 'typingSpeed', 1, 100], ['human', 'debounceMs', 0, 20_000], ['computer', 'maxMinutes', 0, 1440], ['ui', 'fontScale', 0.7, 1.6],
  ['context', 'maxTokens', 16_000, 2_000_000], ['server', 'port', 1024, 65_535],
]
/**
 * A config file written by an older version (or edited by hand) may hold values that make no sense: each one
 * falls back to its default, so the app starts and behaves as the settings page says.
 */
export function sanitizeConfig(c: Config, def: Config): Config {
  const fix = (v: any, d: any): any => {
    if (d && typeof d === 'object' && !Array.isArray(d)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return d
      if (!Object.keys(d).length) return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) // provider.keys
      const out: any = { ...v }
      for (const k of Object.keys(d)) out[k] = fix(v[k], d[k])
      return out
    }
    if (Array.isArray(d)) return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : d
    if (d === undefined) return v
    return typeof v === typeof d && (typeof v !== 'number' || Number.isFinite(v)) ? v : d
  }
  const out = fix(c, def) as Config
  const sec = (k: keyof Config) => out[k] as unknown as Record<string, unknown>
  for (const [s, k, list] of ENUMS) if (sec(s)[k] !== undefined && !list.includes(sec(s)[k] as string)) sec(s)[k] = (def[s] as any)[k]
  for (const [s, k, lo, hi] of RANGES) sec(s)[k] = Math.min(hi, Math.max(lo, sec(s)[k] as number))
  out.server.port = Math.round(out.server.port)
  if (out.provider.id !== 'custom' && !presetOf(out.provider.id)) out.provider.id = 'custom'
  const preset = presetOf(out.provider.id)
  if (!out.provider.baseUrl.trim() && preset) out.provider.baseUrl = preset.baseUrl
  if (!out.provider.model.trim() && preset?.models[0]) out.provider.model = preset.models[0].id
  if (!out.provider.utilityModel.trim()) out.provider.utilityModel = out.provider.model
  const hdrs = cleanHeadersRecord((c as any)?.provider?.headers)
  if (hdrs) out.provider.headers = hdrs
  else delete out.provider.headers
  const rawProfiles = (c as any)?.provider?.profiles
  if (Array.isArray(rawProfiles)) {
    const seen = new Set<string>()
    const profiles: ProviderProfile[] = []
    for (const item of rawProfiles) {
      if (!isObj(item) || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(item.id.trim()) || seen.has(item.id.trim())) continue
      const id = item.id.trim()
      const providerId = isProviderId(item.providerId) ? item.providerId : 'custom'
      const pr = presetOf(providerId)
      const baseUrl = (typeof item.baseUrl === 'string' && item.baseUrl.trim()) || pr?.baseUrl || ''
      if (!baseUrl) continue
      seen.add(id)
      const prof: ProviderProfile = {
        id,
        name: (typeof item.name === 'string' && item.name.trim() ? item.name.trim() : pr?.name ?? id).slice(0, 100),
        providerId,
        baseUrl: baseUrl.slice(0, 500),
        apiKey: typeof item.apiKey === 'string' ? item.apiKey.trim().slice(0, 2000) : '',
      }
      const ph = cleanHeadersRecord(item.headers)
      if (ph) prof.headers = ph
      profiles.push(prof)
      if (profiles.length >= 50) break
    }
    out.provider.profiles = profiles
  } else delete out.provider.profiles
  if (typeof out.provider.activeProfile !== 'string' || !out.provider.profiles?.some((x) => x.id === out.provider.activeProfile)) delete out.provider.activeProfile
  if (typeof out.provider.utilityProfile !== 'string' || !out.provider.profiles?.some((x) => x.id === out.provider.utilityProfile)) delete out.provider.utilityProfile
  if (!out.provider.profiles?.some((x) => x.id === out.provider.embeddingProfile)) delete out.provider.embeddingProfile
  if (typeof out.provider.embeddingModel !== 'string') delete out.provider.embeddingModel
  for (const k of ['embeddingQueryPrefix', 'embeddingPassagePrefix'] as const) {
    const prefix = out.provider[k]
    if (typeof prefix !== 'string' || prefix.length > PREFIX_LIMIT) delete out.provider[k]
  }
  if (typeof out.provider.vectorWeight !== 'number' || !(out.provider.vectorWeight >= 0 && out.provider.vectorWeight <= 1)) delete out.provider.vectorWeight
  const rawMcp = (c as any)?.tools?.mcpServers
  if (Array.isArray(rawMcp)) {
    const seen = new Set<string>()
    const servers: McpServerConfig[] = []
    for (const item of rawMcp) {
      if (!isObj(item) || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(item.id.trim()) || seen.has(item.id.trim())) continue
      if (item.transport !== 'stdio' && item.transport !== 'http') continue
      const id = item.id.trim()
      const srv: McpServerConfig = {
        id,
        name: (typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id).slice(0, 100),
        transport: item.transport,
        enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
      }
      if (item.transport === 'stdio') {
        const cmd = typeof item.command === 'string' ? item.command.trim() : ''
        if (!cmd) continue
        srv.command = cmd.slice(0, 500)
        if (Array.isArray(item.args)) srv.args = item.args.filter((x): x is string => typeof x === 'string').slice(0, 100).map((x) => x.slice(0, 4000))
        if (isObj(item.env)) {
          const env = Object.fromEntries(Object.entries(item.env).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]{0,120}$/.test(k) && typeof v === 'string').slice(0, 100).map(([k, v]) => [k, (v as string).slice(0, 2000)]))
          if (Object.keys(env).length) srv.env = env
        }
        if (typeof item.cwd === 'string' && item.cwd.trim()) srv.cwd = item.cwd.trim().slice(0, 1000)
      } else {
        const u = typeof item.url === 'string' ? item.url.trim() : ''
        if (!u) continue
        srv.url = u.slice(0, 500)
        const sh = cleanHeadersRecord(item.headers)
        if (sh) srv.headers = sh
      }
      seen.add(id)
      servers.push(srv)
      if (servers.length >= 50) break
    }
    out.tools.mcpServers = servers
  } else delete out.tools.mcpServers
  if (!out.tools.workspace.trim()) out.tools.workspace = def.tools.workspace
  const shape = contextShape(out.context.maxTokens)
  const { reserveTokens: r, keepRecentTokens: k } = out.context
  if (!(r > 0 && r < out.context.maxTokens / 2 && k > 0 && k < out.context.maxTokens / 2)) out.context = { ...out.context, ...shape }
  return out
}

export function parseBoolEnv(v?: string): boolean | undefined {
  if (v === undefined) return undefined
  const s = v.trim().toLowerCase()
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false
  return undefined
}

export function createConfig(home: string): ConfigStore {
  const file = join(home, 'config.json')
  let stored: Config = defaultConfig(home)
  try {
    stored = sanitizeConfig(deepMerge(stored, migrateConfig(JSON.parse(readFileSync(file, 'utf8')))), defaultConfig(home))
  } catch {}
  const save = () => {
    mkdirSync(home, { recursive: true })
    writeFileSync(file + '.tmp', JSON.stringify(stored, null, 2), { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }
  save()
  // Env vars win but are never written to disk (handy for the mock LLM and for scripts).
  const env = (): DeepPartial<Config> => {
    const e = process.env
    const p: DeepPartial<Config['provider']> = {}
    if (e.OPENFISH_PROVIDER) p.id = e.OPENFISH_PROVIDER
    if (e.OPENFISH_BASE_URL) p.baseUrl = e.OPENFISH_BASE_URL
    if (e.OPENFISH_API_KEY) p.apiKey = e.OPENFISH_API_KEY
    if (e.OPENFISH_MODEL) p.model = p.utilityModel = e.OPENFISH_MODEL
    const out: DeepPartial<Config> = { provider: p }
    const srv: DeepPartial<Config['server']> = {}
    if (e.OPENFISH_PORT) srv.port = Number(e.OPENFISH_PORT)
    const lanEnv = parseBoolEnv(e.OPENFISH_LAN)
    if (lanEnv !== undefined) srv.lan = lanEnv
    if (Object.keys(srv).length) out.server = srv
    return out
  }
  return {
    get: () => deepMerge(stored, env()),
    patch(p) {
      const before = stored.provider
      stored = deepMerge(stored, p)
      if (p.provider) stored = { ...stored, provider: followKey(before, stored.provider, p.provider) }
      save()
      return deepMerge(stored, env())
    },
  }
}

/**
 * Keys live per provider and host (keySlot). A typed key is stored in its slot; when the provider or its
 * address changes without a new key, the key of the new slot (or none) becomes active, so a key is never
 * sent to another host.
 */
function followKey(before: Config['provider'], after: Config['provider'], p: DeepPartial<Config['provider']>): Config['provider'] {
  const activeProf = after.activeProfile ? after.profiles?.find((x) => x.id === after.activeProfile) : undefined
  if (activeProf) {
    const pid = isProviderId(activeProf.providerId) ? activeProf.providerId : 'custom'
    const baseUrl = activeProf.baseUrl || presetOf(pid)?.baseUrl || after.baseUrl
    const slot = keySlot(pid, baseUrl)
    const keys = { ...after.keys }
    const apiKey = typeof p.apiKey === 'string' ? p.apiKey : (activeProf.apiKey || keys[slot] || '')
    if (apiKey) keys[slot] = apiKey
    const next: Config['provider'] = { ...after, id: pid, baseUrl, apiKey, keys }
    const hdrs = p.headers !== undefined ? after.headers : activeProf.headers
    if (hdrs && Object.keys(hdrs).length) next.headers = hdrs
    else delete next.headers
    return next
  }
  const slot = keySlot(after.id, after.baseUrl)
  const keys = { ...after.keys }
  const sameSlot = slot === keySlot(before.id, before.baseUrl)
  const next: Config['provider'] = { ...after, keys }
  if (!sameSlot && p.headers === undefined && !sameOrigin(after.baseUrl, before.baseUrl)) delete next.headers
  if (typeof p.apiKey === 'string') {
    if (p.apiKey) keys[slot] = p.apiKey
    else delete keys[slot]
    return next
  }
  if (sameSlot) return next
  return { ...next, apiKey: keys[slot] ?? '' }
}

export function maskKey(k: string): string {
  if (!k) return ''
  return k.length <= 8 ? '••••' : `${k.slice(0, 3)}••••${k.slice(-4)}`
}
export const isMasked = (k: unknown) => typeof k === 'string' && k.includes('•')
export const SECRET_HEADER = /auth|token|key|secret|cookie/i
export const SECRET_ENV = /auth|token|key|secret|cookie|password|passwd|pwd/i

export function maskHeaders(h?: Record<string, string>): Record<string, string> | undefined {
  if (!h || !Object.keys(h).length) return undefined
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k, SECRET_HEADER.test(k) ? maskKey(v) : v]))
}

export function maskEnv(e?: Record<string, string>): Record<string, string> | undefined {
  if (!e || !Object.keys(e).length) return undefined
  return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, SECRET_ENV.test(k) ? maskKey(v) : v]))
}

export function maskMcpServer(s: McpServerConfig): McpServerConfig {
  return {
    ...s,
    ...(s.headers ? { headers: maskHeaders(s.headers) } : {}),
    ...(s.env ? { env: maskEnv(s.env) } : {}),
  }
}

export function maskedConfig(c: Config): Config {
  const keys = Object.fromEntries(Object.entries(c.provider.keys ?? {}).map(([id, k]) => [id, maskKey(k)]))
  const provider: Config['provider'] = { ...c.provider, apiKey: maskKey(c.provider.apiKey), keys }
  if (c.provider.headers) provider.headers = maskHeaders(c.provider.headers)
  if (c.provider.profiles) {
    provider.profiles = c.provider.profiles.map((p) => ({
      ...p,
      apiKey: maskKey(p.apiKey),
      ...(p.headers ? { headers: maskHeaders(p.headers) } : {}),
    }))
  }
  const tools: Config['tools'] = { ...c.tools, searchKey: maskKey(c.tools.searchKey) }
  if (c.tools.mcpServers) tools.mcpServers = c.tools.mcpServers.map(maskMcpServer)
  return { ...c, provider, tools }
}

// ---------- round 3: shared config + per pet config ----------
/** Sections that belong to one pet; everything else is shared by all pets (keys, appearance, server, computer use). */
export const PET_SECTIONS = ['human', 'context', 'onboarded'] as const
const LANGS = ['zh-CN', 'zh-TW', 'en', 'ja']
const THINK = ['off', 'low', 'medium', 'high']

interface PetFile { human?: Config['human']; context?: Config['context']; onboarded?: boolean; lang?: Lang; langChosen?: boolean; provider?: PetProvider | null } // langChosen: someone set her language; without it lang is only the guess made when her folder was created

function readJson(file: string): any {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
function writeJson(dir: string, file: string, data: unknown) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

export function cleanPetProvider(v: unknown): PetProvider | null {
  if (!isObj(v) || typeof v.model !== 'string' || !v.model.trim()) return null
  const profileId = typeof v.profileId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(v.profileId.trim()) ? v.profileId.trim() : undefined
  const rawId = typeof v.id === 'string' && v.id.trim() ? v.id.trim() : profileId ? 'custom' : ''
  if (!rawId || (rawId !== 'custom' && !presetOf(rawId) && !profileId)) return null
  const id = rawId !== 'custom' && !presetOf(rawId) ? 'custom' : rawId
  const out: PetProvider = { id, model: v.model.trim().slice(0, 200) }
  if (typeof v.thinking === 'string' && THINK.includes(v.thinking)) out.thinking = v.thinking as ThinkingLevel
  if (profileId) out.profileId = profileId
  return out
}

/** The provider a pet really uses: the shared one, or her own model (with the shared key of that provider or a saved profile). */
export function withPetProvider(c: Config, o: PetProvider | null | undefined): Config {
  if (!o) return c
  const p = c.provider
  let provider = p
  const prof = (o.profileId ? p.profiles?.find((x) => x.id === o.profileId) : undefined)
    ?? (o.id === 'custom' ? p.profiles?.find((x) => x.providerId === 'custom' && (x.id === p.activeProfile || x.baseUrl === p.baseUrl)) ?? p.profiles?.find((x) => x.providerId === 'custom') : undefined)
  const utilModel = p.utilityProfile ? p.utilityModel : o.model
  if (prof) {
    const pid = isProviderId(prof.providerId) ? prof.providerId : 'custom'
    const baseUrl = prof.baseUrl || presetOf(pid)?.baseUrl || ''
    const apiKey = prof.apiKey || p.keys?.[keySlot(pid, baseUrl)] || (pid === p.id && baseUrl === p.baseUrl ? p.apiKey : '')
    const info = presetOf(pid)?.models.find((m) => m.id === o.model)
    provider = { ...p, id: pid, baseUrl, apiKey, headers: prof.headers, activeProfile: prof.id, model: o.model, utilityModel: utilModel, vision: info?.vision ?? p.vision }
  } else if (o.id === p.id && !p.activeProfile) {
    const info = presetOf(o.id)?.models.find((m) => m.id === o.model)
    provider = { ...p, activeProfile: undefined, model: o.model, utilityModel: utilModel, vision: info?.vision ?? p.vision }
  } else if (o.id !== 'custom') {
    const preset = presetOf(o.id)!
    const baseUrl = preset.baseUrl
    const info = preset.models.find((m) => m.id === o.model)
    const headers = o.id === p.id && sameOrigin(baseUrl, p.baseUrl) ? p.headers : undefined
    provider = { ...p, id: o.id, baseUrl, model: o.model, utilityModel: utilModel, apiKey: p.keys?.[keySlot(o.id, baseUrl)] ?? '', headers, activeProfile: undefined, vision: info?.vision ?? p.vision }
  } else if (p.id === 'custom') {
    provider = { ...p, activeProfile: undefined, model: o.model, utilityModel: utilModel }
  }
  return { ...c, provider, human: o.thinking ? { ...c.human, thinking: o.thinking } : c.human }
}

/**
 * The config one pet sees: shared values from <home>/config.json and its own. The first pet ('main') keeps its
 * own sections in <home>/config.json, exactly where round 2 had them (an older build still reads them); only
 * the new per-pet values go to <home>/pet.json. Other pets keep all of theirs in <dir>/config.json.
 * get() returns one merged Config; patch() writes each part to the file it belongs to.
 */
export function createPetConfig(shared: ConfigStore, dir: string, petId: string, init: { lang?: Lang } = {}): ConfigStore {
  const main = petId === 'main'
  const file = join(dir, main ? 'pet.json' : 'config.json')
  const def = defaultConfig(dir)
  const raw = readJson(file)
  let own: PetFile = isObj(raw) ? raw : {}
  const fix = (o: PetFile): PetFile => {
    const out: PetFile = {}
    if (!main) {
      const base = shared.get()
      const c = sanitizeConfig(deepMerge({ ...base, human: def.human, context: def.context, onboarded: false }, migrateConfig({ human: o.human, context: o.context, onboarded: o.onboarded })), def)
      out.human = c.human
      out.context = c.context
      out.onboarded = c.onboarded
    }
    out.lang = typeof o.lang === 'string' && LANGS.includes(o.lang) ? o.lang : (init.lang ?? 'zh-CN')
    if (o.langChosen === true) out.langChosen = true
    out.provider = cleanPetProvider(o.provider)
    return out
  }
  own = fix(own)
  const save = () => writeJson(dir, file, own)
  if (JSON.stringify(own) !== JSON.stringify(raw)) save()

  const get = (): Config => {
    const base = shared.get()
    const c: Config = main ? base : { ...base, human: own.human!, context: own.context!, onboarded: !!own.onboarded }
    return { ...withPetProvider(c, own.provider), lang: own.lang, langChosen: !!own.langChosen, petProvider: own.provider ?? null }
  }
  return {
    get,
    patch(p) {
      const { lang, petProvider, ...rest } = p as DeepPartial<Config> & { lang?: Lang; petProvider?: PetProvider | null }
      const mine: Record<string, unknown> = {}
      const others: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(rest)) ((PET_SECTIONS as readonly string[]).includes(k) && !main ? mine : others)[k] = v
      if (Object.keys(others).length) shared.patch(others as DeepPartial<Config>)
      let changed = false
      if (Object.keys(mine).length) {
        const next = deepMerge({ human: own.human, context: own.context, onboarded: own.onboarded }, mine) as PetFile
        own = { ...own, human: next.human, context: next.context, onboarded: next.onboarded }
        changed = true
      }
      if (lang !== undefined && LANGS.includes(lang)) {
        own.lang = lang
        own.langChosen = true
        changed = true
      }
      if (petProvider !== undefined) {
        own.provider = cleanPetProvider(petProvider)
        changed = true
      }
      if (changed) save()
      return get()
    },
  }
}
