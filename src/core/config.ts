import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { Config, ConfigStore, DeepPartial } from '../types.ts'

// DeepSeek (checked against api-docs.deepseek.com, 2026-12): `deepseek-flash` has a 1M context, vision,
// tool calls, JSON output and prefix caching on by default. We keep the context at 256k by default anyway:
// cheaper, faster, and the owner asked for it.
export function defaultConfig(home: string): Config {
  return {
    provider: { baseUrl: 'https://api.deepseek.com', apiKey: '', model: 'deepseek-flash', utilityModel: 'deepseek-flash', vision: true },
    context: { maxTokens: 256_000, reserveTokens: 24_000, keepRecentTokens: 32_000 },
    human: { typingSpeed: 9, debounceMs: 2500, proactive: 'normal', respectSleep: true, thinking: 'low' },
    // The workspace sits in the user's home, outside the data dir (the tools refuse to touch the data dir).
    tools: { workspace: process.env.OPENFISH_WORKSPACE || join(homedir(), 'OpenFish-files'), approval: 'ask', disabled: [], searchProvider: 'auto', searchKey: '' },
    ui: { fontScale: 1.15, sound: true, notifications: true },
    server: { port: 5210, lan: true },
    onboarded: false,
  }
}

export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObj(base) || !isObj(patch)) return (patch === undefined ? base : patch) as T
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || !(k in out)) continue // unknown keys are dropped
    out[k] = isObj(out[k]) && isObj(v) ? deepMerge(out[k], v) : v
  }
  return out as T
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function createConfig(home: string): ConfigStore {
  const file = join(home, 'config.json')
  let stored: Config = defaultConfig(home)
  try {
    stored = deepMerge(stored, JSON.parse(readFileSync(file, 'utf8')))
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
    if (e.OPENFISH_BASE_URL) p.baseUrl = e.OPENFISH_BASE_URL
    if (e.OPENFISH_API_KEY) p.apiKey = e.OPENFISH_API_KEY
    if (e.OPENFISH_MODEL) p.model = p.utilityModel = e.OPENFISH_MODEL
    const out: DeepPartial<Config> = { provider: p }
    if (e.OPENFISH_PORT) out.server = { port: Number(e.OPENFISH_PORT) }
    return out
  }
  return {
    get: () => deepMerge(stored, env()),
    patch(p) {
      stored = deepMerge(stored, p)
      save()
      return deepMerge(stored, env())
    },
  }
}

export function maskKey(k: string): string {
  if (!k) return ''
  return k.length <= 8 ? '••••' : `${k.slice(0, 3)}••••${k.slice(-4)}`
}
export const isMasked = (k: unknown) => typeof k === 'string' && k.includes('•')

export function maskedConfig(c: Config): Config {
  return { ...c, provider: { ...c.provider, apiKey: maskKey(c.provider.apiKey) }, tools: { ...c.tools, searchKey: maskKey(c.tools.searchKey) } }
}
