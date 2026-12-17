import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { Config, ConfigStore, DeepPartial } from '../types.ts'
import { keySlot } from './providers.ts'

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
    ui: { fontScale: 1, sound: true, notifications: true, theme: 'system', showThinking: true },
    computer: { enabled: true, desktop: false, maxMinutes: 30, selfStart: false },
    server: { port: 5210, lan: true },
    onboarded: false,
  }
}

export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObj(base) || !isObj(patch)) return (patch === undefined ? base : patch) as T
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  const open = Object.keys(out).length === 0 // e.g. provider.keys: a free-form map
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || (!open && !(k in out))) continue // unknown keys are dropped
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
  const h: any = isObj(raw.human) ? raw.human : null
  if (h && h.thinking !== undefined && !['off', 'low', 'medium', 'high'].includes(h.thinking)) h.thinking = 'low'
  return raw
}

export function createConfig(home: string): ConfigStore {
  const file = join(home, 'config.json')
  let stored: Config = defaultConfig(home)
  try {
    stored = deepMerge(stored, migrateConfig(JSON.parse(readFileSync(file, 'utf8'))))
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
    if (e.OPENFISH_PORT) out.server = { port: Number(e.OPENFISH_PORT) }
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
  const slot = keySlot(after.id, after.baseUrl)
  const keys = { ...after.keys }
  if (typeof p.apiKey === 'string') {
    if (p.apiKey) keys[slot] = p.apiKey
    else delete keys[slot]
    return { ...after, keys }
  }
  if (slot === keySlot(before.id, before.baseUrl)) return after
  return { ...after, apiKey: keys[slot] ?? '' }
}

export function maskKey(k: string): string {
  if (!k) return ''
  return k.length <= 8 ? '••••' : `${k.slice(0, 3)}••••${k.slice(-4)}`
}
export const isMasked = (k: unknown) => typeof k === 'string' && k.includes('•')

export function maskedConfig(c: Config): Config {
  const keys = Object.fromEntries(Object.entries(c.provider.keys ?? {}).map(([id, k]) => [id, maskKey(k)]))
  return { ...c, provider: { ...c.provider, apiKey: maskKey(c.provider.apiKey), keys }, tools: { ...c.tools, searchKey: maskKey(c.tools.searchKey) } }
}
