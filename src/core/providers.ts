import { t, tk } from '../i18n/index.ts'
import type { Config, ModelInfo, ProviderPreset, ThinkingLevel } from '../types.ts'

// Presets, checked against each provider's own docs in 2026-12. Values the docs did not state
// (a context size, vision) are left out rather than guessed; the live /models list fills in what it can.
const ALL: ThinkingLevel[] = ['off', 'low', 'medium', 'high']
const ON: ThinkingLevel[] = ['low', 'medium', 'high']
const m = (id: string, contextTokens?: number, vision?: boolean, thinking?: ThinkingLevel[], name?: string): ModelInfo => {
  const out: ModelInfo = { id }
  if (name) out.name = name
  if (contextTokens) out.contextTokens = contextTokens
  if (vision !== undefined) out.vision = vision
  if (thinking) out.thinking = thinking
  return out
}

export const PROVIDERS: Record<string, ProviderPreset> = {
  deepseek: {
    id: 'deepseek', name: tk('DeepSeek（默认）'), baseUrl: 'https://api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys', keyHint: tk('sk- 开头的一串'),
    models: [m('deepseek-flash', 1_000_000, true, ['off', 'low', 'high']), m('deepseek-v4-pro', 1_000_000, false, ['off', 'low', 'high'])],
    thinking: ['off', 'low', 'high'], needsKey: true,
  },
  stepfun: {
    id: 'stepfun', name: tk('阶跃星辰（按量线路）'), baseUrl: 'https://api.stepfun.com/v1', keyUrl: 'https://platform.stepfun.com/interface-key', keyHint: tk('阶跃星辰开放平台的 API Key'),
    models: [m('step-5', 256_000, true, ALL), m('step-3', 128_000, true, ALL), m('step-2-16k', 16_000, false, ['off'])],
    thinking: ALL, needsKey: true,
  },
  'stepfun-plan': {
    id: 'stepfun-plan', name: tk('阶跃星辰（Step Plan 套餐线路）'), baseUrl: 'https://api.stepfun.com/step_plan/v1', keyUrl: 'https://platform.stepfun.com/interface-key', keyHint: tk('阶跃 Step Plan 套餐专用 API Key'),
    models: [m('step-5', 256_000, true, ALL), m('step-3', 128_000, true, ALL)],
    thinking: ALL, needsKey: true,
  },
  'opencode-go': {
    id: 'opencode-go', name: tk('OpenCode Go（套餐线路）'), baseUrl: 'https://opencode.ai/zen/go/v1', keyUrl: 'https://opencode.ai/zen', keyHint: tk('OpenCode Go 套餐 API Key'),
    defaultHeaders: { 'x-opencode-session': '{{session}}' },
    models: [m('deepseek-v4-flash', 1_000_000, true, ['off', 'low', 'high']), m('deepseek-v4-pro', 1_000_000, false, ['off', 'low', 'high'])],
    thinking: ['off', 'low', 'high'], needsKey: true,
  },
  'command-code': {
    id: 'command-code', name: tk('Command Code（套餐线路）'), baseUrl: 'https://api.commandcode.ai/provider/v1', keyUrl: 'https://commandcode.ai', keyHint: tk('Command Code Studio 的 API Key'),
    models: [m('commandcode/deepseek-v4-flash', 1_000_000, true, ['off', 'low', 'high']), m('commandcode/deepseek-v4-pro', 1_000_000, false, ['off', 'low', 'high'])],
    thinking: ['off', 'low', 'high'], needsKey: true,
  },
  'open-design': {
    id: 'open-design', name: tk('OpenDesign（套餐线路）'), baseUrl: 'https://amr-link.open-design.ai/v1', keyUrl: 'https://open-design.ai', keyHint: tk('OpenDesign 控制台的 API Key'),
    models: [m('deepseek-v4.1-flash-1214', 1_000_000, true, ['off', 'low', 'high']), m('deepseek-v4-pro', 1_000_000, false, ['off', 'low', 'high'])],
    thinking: ['off', 'low', 'high'], needsKey: true,
  },
  openai: {
    id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys', keyHint: tk('sk- 开头'),
    models: [m('gpt-6.1-terra', 1_050_000, true, ALL), m('gpt-6-luna', 1_050_000, true, ALL), m('gpt-6.2-sol', 1_050_000, true, ON)],
    thinking: ALL, needsKey: true,
  },
  anthropic: {
    id: 'anthropic', name: tk('Anthropic（Claude）'), baseUrl: 'https://api.anthropic.com', keyUrl: 'https://platform.claude.com/settings/keys', keyHint: tk('sk-ant- 开头'),
    // Opus 5.5 cannot switch thinking off: 'off' there means the lowest effort.
    models: [m('claude-sonnet-5-5', 1_000_000, true, ALL), m('claude-opus-5-5', 1_000_000, true, ALL), m('claude-haiku-5-5', 1_000_000, true, ALL)],
    thinking: ALL, needsKey: true,
  },
  gemini: {
    id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyUrl: 'https://aistudio.google.com/apikey', keyHint: tk('AIza 开头'),
    // Gemini 3/4 cannot switch reasoning off.
    models: [m('gemini-4-hydrogen', 1_048_576, true, ON), m('gemini-4-neon', 1_048_576, true, ON), m('gemini-4-carbon', 1_048_576, true, ON)],
    thinking: ON, needsKey: true,
  },
  openrouter: {
    id: 'openrouter', name: tk('OpenRouter（很多家模型）'), baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/settings/keys', keyHint: tk('sk-or- 开头'),
    models: [m('deepseek/deepseek-flash'), m('anthropic/claude-sonnet-5-5'), m('google/gemini-4-hydrogen')],
    thinking: ALL, needsKey: true,
  },
  moonshot: {
    id: 'moonshot', name: tk('Kimi（月之暗面）'), baseUrl: 'https://api.moonshot.ai/v1', keyUrl: 'https://platform.kimi.ai/console/api-keys', keyHint: tk('sk- 开头'),
    // Always reasons; effort low/high/max.
    models: [m('kimi-k3.1-pro', 1_000_000, true, ['low', 'high']), m('kimi-k3', 1_000_000, true, ['low', 'high'])],
    thinking: ['low', 'high'], needsKey: true,
  },
  qwen: {
    id: 'qwen', name: tk('通义千问（阿里云百炼）'), baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key', keyHint: tk('sk- 开头；百炼控制台里创建'),
    models: [m('qwen3.8-flash', undefined, undefined, ALL), m('qwen3.8-max', undefined, undefined, ALL), m('qwen-plus', undefined, undefined, ALL)],
    thinking: ALL, needsKey: true,
  },
  zhipu: {
    id: 'zhipu', name: tk('智谱 GLM'), baseUrl: 'https://open.bigmodel.cn/api/paas/v4', keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys', keyHint: tk('智谱开放平台的 API Key'),
    models: [m('glm-4.7-flash', 200_000, false, ['off', 'high'], tk('GLM-4.7-Flash（免费）')), m('glm-5.1', 200_000, false, ['off', 'high']), m('glm-4.6v-flash', 128_000, true, ['off', 'high'], tk('GLM-4.6V-Flash（免费，能看图）'))],
    thinking: ['off', 'high'], needsKey: true,
  },
  siliconflow: {
    id: 'siliconflow', name: tk('硅基流动'), baseUrl: 'https://api.siliconflow.cn/v1', keyUrl: 'https://cloud.siliconflow.cn/account/ak', keyHint: tk('sk- 开头'),
    models: [m('deepseek-ai/DeepSeek-V4-Flash')],
    thinking: ALL, needsKey: true,
  },
  ark: {
    id: 'ark', name: tk('火山方舟（豆包）'), baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', keyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey', keyHint: tk('方舟控制台里创建的 API Key'),
    models: [m('doubao-seed-2-2-turbo-261215'), m('doubao-seed-2-1-pro-260915'), m('doubao-seed-2-1-lite-260915')],
    thinking: ALL, needsKey: true,
  },
  minimax: {
    id: 'minimax', name: 'MiniMax', baseUrl: 'https://api.minimax.cn/v1', keyUrl: 'https://platform.minimax.cn/user-center/basic-information/interface-key', keyHint: tk('MiniMax 开放平台的 API Key'),
    // M4 cannot switch thinking off.
    models: [m('MiniMax-M4', 1_000_000, true, ON), m('MiniMax-M4-Highspeed', 1_000_000, true, ON), m('MiniMax-M3.1-Flash', 1_000_000, true, ON)],
    thinking: ON, needsKey: true,
  },
  xai: {
    id: 'xai', name: tk('xAI（Grok）'), baseUrl: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai', keyHint: tk('xai- 开头'),
    models: [m('grok-4.7', 500_000, undefined, ON), m('grok-4.6', 500_000, undefined, ON), m('grok-4.3', 1_000_000, undefined, ALL)],
    thinking: ALL, needsKey: true,
  },
  ollama: {
    id: 'ollama', name: tk('Ollama（本机模型）'), baseUrl: 'http://localhost:11434/v1', keyUrl: 'https://ollama.com/download', keyHint: tk('本机运行不需要 key'),
    models: [], thinking: ALL, needsKey: false,
  },
  lmstudio: {
    id: 'lmstudio', name: tk('LM Studio（本机模型）'), baseUrl: 'http://localhost:1234/v1', keyUrl: 'https://lmstudio.ai', keyHint: tk('本机运行不需要 key'),
    models: [], thinking: ['off'], needsKey: false,
  },
  custom: {
    id: 'custom', name: tk('自定义（OpenAI 兼容接口）'), baseUrl: '', keyUrl: '', keyHint: tk('填服务商给的 key；本机模型可以不填'),
    models: [], thinking: ALL, needsKey: false,
  },
}

/** The presets as the UI shows them: names, key hints and model names in the UI language. */
export const presetList = (): ProviderPreset[] =>
  Object.values(PROVIDERS).map((p) => ({ ...p, name: t(p.name), keyHint: t(p.keyHint), models: p.models.map((m) => (m.name ? { ...m, name: t(m.name) } : m)) }))
/** Own keys only: ids come from the network, and PROVIDERS['__proto__'] must not count. */
export const presetOf = (id: string): ProviderPreset | undefined => (Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : undefined)
export const isProviderId = (id: unknown): id is string => typeof id === 'string' && (id === 'custom' || !!presetOf(id))

const originOf = (u: string) => {
  try {
    return new URL(u.trim()).origin.toLowerCase()
  } catch {
    return ''
  }
}
export const sameOrigin = (a: string, b: string) => !!originOf(a) && originOf(a) === originOf(b)

/**
 * Where a key is kept in config.provider.keys: the provider id when the base URL is the preset's own,
 * otherwise `id@host`. So a key only ever goes to the host it was entered for.
 */
export function keySlot(id: string, baseUrl: string): string {
  const p = presetOf(id)
  if (p?.baseUrl && sameOrigin(baseUrl, p.baseUrl)) return id
  const o = originOf(baseUrl)
  return o ? `${id}@${o.replace(/^https?:\/\//, '')}` : id
}

export function findModel(c: Pick<Config['provider'], 'id' | 'model'>, model = c.model): ModelInfo | undefined {
  return presetOf(c.id)?.models.find((x) => x.id === model)
}

// ---------- the differences between providers, in one place ----------
export interface Flavor {
  api: 'openai' | 'anthropic'
  /** request fields for a thinking level; {} = send nothing */
  thinking(level: ThinkingLevel, model: string): Record<string, unknown>
  /** name of the field that carries her earlier reasoning back to the API; null = strip it */
  reasoningBack: 'reasoning_content' | 'reasoning' | null
  /** is the reasoning the model's own raw text (shown folded in chat), not a summary or nothing? */
  rawReasoning: boolean
  maxTokensField: 'max_tokens' | 'max_completion_tokens'
  json: boolean // response_format json_object works
}

const effort = (level: ThinkingLevel, map: Partial<Record<ThinkingLevel, string | null>>) => {
  const v = map[level]
  return v ? { reasoning_effort: v } : {}
}
const openaiLike = (o: Partial<Flavor>): Flavor => ({
  api: 'openai', thinking: () => ({}), reasoningBack: 'reasoning_content', rawReasoning: true, maxTokensField: 'max_tokens', json: true, ...o,
})
// DeepSeek: thinking on by default; effort low|high (medium is an alias of high). With tools, reasoning_content of every
// earlier assistant message must be sent back.
const deepseekThinking = (l: ThinkingLevel) => (l === 'off' ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' }, reasoning_effort: l === 'low' ? 'low' : 'high' })
const deepseekOrEffort = (l: ThinkingLevel, model: string) => (/deepseek/i.test(model) ? deepseekThinking(l) : effort(l, { low: 'low', medium: 'medium', high: 'high' }))
// OpenRouter endpoints for Gemini 3/4 / Helium family reject reasoning.effort = 'none' ("Reasoning is mandatory").
const openrouterNeedsReasoning = (model: string) => /(?:^|\/)gemini-(?:[34]|helium|hydrogen|neon|carbon)/i.test(model)
const openrouterThinking = (l: ThinkingLevel, model: string) => ({
  reasoning: { effort: l === 'off' ? (openrouterNeedsReasoning(model) ? 'low' : 'none') : l },
})

export const FLAVORS: Record<string, Flavor> = {
  deepseek: openaiLike({ thinking: deepseekThinking }),
  stepfun: openaiLike({ thinking: (l) => effort(l, { low: 'low', medium: 'medium', high: 'high' }) }),
  'stepfun-plan': openaiLike({ thinking: (l) => effort(l, { low: 'low', medium: 'medium', high: 'high' }) }),
  'opencode-go': openaiLike({ thinking: deepseekOrEffort }),
  'command-code': openaiLike({ thinking: deepseekOrEffort }),
  'open-design': openaiLike({ thinking: deepseekOrEffort }),
  // Chat Completions returns no reasoning text; reasoning models want max_completion_tokens.
  openai: openaiLike({ thinking: (l) => effort(l, { off: 'none', low: 'low', medium: 'medium', high: 'high' }), reasoningBack: null, rawReasoning: false, maxTokensField: 'max_completion_tokens' }),
  anthropic: { api: 'anthropic', thinking: () => ({}), reasoningBack: null, rawReasoning: false, maxTokensField: 'max_tokens', json: false },
  // Reasoning cannot be switched off on Gemini 3/4 ('minimal' is not accepted by Gemini 4): off -> low. No raw thoughts.
  gemini: openaiLike({ thinking: (l) => effort(l, { off: 'low', low: 'low', medium: 'medium', high: 'high' }), reasoningBack: null, rawReasoning: false }),
  // `reasoning` text back; reasoning_details travel in provider_state.
  openrouter: openaiLike({ thinking: openrouterThinking, reasoningBack: 'reasoning' }),
  // Always reasons; effort low|high|max; temperature must not be set.
  moonshot: openaiLike({ thinking: (l) => effort(l, { off: 'low', low: 'low', medium: 'high', high: 'high' }) }),
  qwen: openaiLike({ thinking: (l) => (l === 'off' ? { enable_thinking: false } : { enable_thinking: true, thinking_budget: l === 'low' ? 1024 : l === 'medium' ? 4096 : 16384 }) }),
  zhipu: openaiLike({ thinking: (l) => ({ thinking: { type: l === 'off' ? 'disabled' : 'enabled' } }) }),
  siliconflow: openaiLike({ thinking: (l) => (l === 'off' ? { enable_thinking: false } : { enable_thinking: true, thinking_budget: l === 'low' ? 1024 : l === 'medium' ? 4096 : 16384 }) }),
  ark: openaiLike({ thinking: (l) => (l === 'off' ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' }, reasoning_effort: l }) }),
  minimax: openaiLike({ thinking: (l) => effort(l, { off: 'low', low: 'low', medium: 'medium', high: 'high' }), maxTokensField: 'max_completion_tokens' }),
  // grok-4.7 returns reasoning summaries only; 'none' exists only on grok-4.3.
  xai: openaiLike({ thinking: (l, model) => effort(l, { off: /grok-4\.3/.test(model) ? 'none' : 'low', low: 'low', medium: 'medium', high: 'high' }), reasoningBack: null, rawReasoning: false }),
  ollama: openaiLike({ thinking: (l) => effort(l, { low: 'low', medium: 'medium', high: 'high' }) }),
  lmstudio: openaiLike({ json: false }),
  custom: openaiLike({ thinking: deepseekOrEffort }),
}
export const flavorOf = (id: string): Flavor => (Object.hasOwn(FLAVORS, id) ? FLAVORS[id] : FLAVORS.custom)

/** Anthropic thinking per model family (adaptive + effort; how "off" works differs). */
export function anthropicThinking(level: ThinkingLevel, model: string): Record<string, unknown> {
  if (level !== 'off') {
    if (/haiku-4/.test(model)) return { thinking: { type: 'enabled', budget_tokens: level === 'low' ? 1024 : level === 'medium' ? 4096 : 12000 } }
    return { thinking: { type: 'adaptive' }, output_config: { effort: level } }
  }
  if (/opus-5-5|fable|mythos/.test(model)) return { output_config: { effort: 'low' } } // thinking cannot be disabled
  if (/sonnet-5-5/.test(model)) return { thinking: { type: 'between_tools' } }
  if (/haiku-4/.test(model)) return {}
  return { thinking: { type: 'disabled' } }
}
