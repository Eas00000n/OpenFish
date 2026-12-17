import type { Config, ModelInfo, ProviderPreset } from '../types.ts'

// Provider presets. Filled in from each provider's own docs (see the report); unknown values are left out.
export const PROVIDERS: Record<string, ProviderPreset> = {
  deepseek: {
    id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys', keyHint: 'sk- 开头',
    models: [{ id: 'deepseek-flash', contextTokens: 1_000_000, vision: true, thinking: ['off', 'low', 'high'] }],
    thinking: ['off', 'low', 'high'], needsKey: true,
  },
  custom: {
    id: 'custom', name: '自定义（OpenAI 兼容）', baseUrl: '', keyUrl: '', keyHint: '填服务商给的 key；本地模型可以不填',
    models: [], thinking: ['off', 'low', 'medium', 'high'], needsKey: false,
  },
}

export const presetList = (): ProviderPreset[] => Object.values(PROVIDERS)

const origin = (u: string) => {
  try {
    return new URL(u.trim()).origin.toLowerCase()
  } catch {
    return ''
  }
}
export const sameOrigin = (a: string, b: string) => !!origin(a) && origin(a) === origin(b)

/**
 * Where a key is kept in config.provider.keys: the provider id when the base URL is the preset's own,
 * otherwise `id@host`. So a key only ever goes to the host it was entered for.
 */
export function keySlot(id: string, baseUrl: string): string {
  const p = PROVIDERS[id]
  if (p?.baseUrl && sameOrigin(baseUrl, p.baseUrl)) return id
  const o = origin(baseUrl)
  return o ? `${id}@${o.replace(/^https?:\/\//, '')}` : id
}

export function findModel(c: Pick<Config['provider'], 'id' | 'model'>, model = c.model): ModelInfo | undefined {
  return PROVIDERS[c.id]?.models.find((m) => m.id === model)
}
