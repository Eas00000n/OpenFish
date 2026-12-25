import { randomUUID } from 'node:crypto'
import type { App, Config, Llm, LlmMessage, LlmPart, LlmRequest, LlmResult, LlmToolDef, LlmUsage, ModelInfo, ThinkingLevel } from '../types.ts'
import { dataUrl, fileInfo } from './files.ts'
import { kvGet, kvSet } from './db.ts'
import { t, tk } from '../i18n/index.ts'
import { anthropicThinking, findModel, flavorOf, isProviderId, keySlot, presetOf, sameOrigin, type Flavor } from './providers.ts'
import { cleanHeadersRecord, HEADER_NAME, isMasked } from './config.ts'
import { attachStats, recordUsage } from '../stats/index.ts'

export type LlmErrorCode = 'no_key' | 'auth' | 'balance' | 'rate' | 'network' | 'timeout' | 'server' | 'context' | 'bad_request' | 'aborted'
const MESSAGES: Record<LlmErrorCode, string> = {
  no_key: tk('还没有填 API key，去「设置」里填一下就能聊天啦'),
  auth: tk('API key 不对，去「设置」里检查一下（是不是复制漏了字？换了服务商的话 key 也要换）'),
  balance: tk('API 账户余额不足或额度已用完。如果用的是套餐/订阅类的 key，请确认接口地址填的是套餐专用线路（例如阶跃星辰的 Step Plan 线路）。'),
  rate: tk('请求太频繁，被限速了，过一会儿再试'),
  network: tk('连不上模型服务器，检查一下网络或者「接口地址」'),
  timeout: tk('模型太久没回应，超时了'),
  server: tk('模型服务器那边出问题了，过一会儿再试'),
  context: tk('对话太长，超过了模型能看的上限'),
  bad_request: tk('请求被模型服务器拒绝了'),
  aborted: tk('已经停下了'),
}
export class LlmError extends Error {
  code: LlmErrorCode
  status?: number
  detail?: string
  constructor(code: LlmErrorCode, detail?: string, status?: number) {
    super(t(MESSAGES[code]) + (code === 'bad_request' && detail ? t('：{detail}', { detail: detail.slice(0, 200) }) : ''))
    this.code = code
    this.detail = detail
    this.status = status
  }
  get retryable() {
    return this.code === 'rate' || this.code === 'network' || this.code === 'server' || this.code === 'timeout'
  }
}

/** Core-only extras on top of the shared LlmRequest. */
export type CoreLlmRequest = Omit<LlmRequest, 'thinking'> & { thinking?: ThinkingLevel; toolChoice?: 'auto' | 'none'; timeoutMs?: number }
/** thinking: the model's own raw reasoning of this call, for display only (missing when the provider gives none or only a summary). */
export type CoreLlmResult = LlmResult & { thinking?: string }
export interface Target { providerId: string; baseUrl: string; apiKey: string; headers?: Record<string, string>; profileId?: string }
export type CoreLlm = Omit<Llm, 'chat'> & {
  chat(r: CoreLlmRequest): Promise<CoreLlmResult>
  /** The exact JSON body that would be sent (images expanded): used by tests and the context builder. */
  body(r: CoreLlmRequest): string
  testKey(p: Target & { model: string; thinking?: ThinkingLevel }): Promise<{ ok: boolean; message: string }>
  listModels(p: Target): Promise<{ models: ModelInfo[]; source: 'live' | 'preset' }>
  /** What we know about a model: preset first, then the last live list. */
  modelInfo(providerId: string, model: string): ModelInfo | undefined
  contextShape(maxTokens: number): { reserveTokens: number; keepRecentTokens: number }
  stats(): { cacheHitRate: number; tokensTotal: number }
  hasKey(): boolean
}

type LlmApp = Pick<App, 'home' | 'db' | 'config' | 'log'>
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    if (signal?.aborted) return rej(new LlmError('aborted'))
    const t = setTimeout(() => { signal?.removeEventListener('abort', on); res() }, ms)
    const on = () => { clearTimeout(t); rej(new LlmError('aborted')) }
    signal?.addEventListener('abort', on, { once: true })
  })

// ---- token estimate ----
const CJK = /[⺀-鿿가-힯豈-﫿＀-￯　-〿]/g
export function rawTextTokens(s: string): number {
  if (!s) return 0
  const cjk = s.match(CJK)?.length ?? 0
  return Math.ceil(cjk * 0.62 + (s.length - cjk) / 3.6)
}
/** DeepSeek resizes images to between ~544² and ~1300² pixels and charges at most 1024 tokens. */
export function imageTokens(w?: number, h?: number): number {
  if (!w || !h) return 1024
  const px = Math.min(Math.max(w * h, 544 * 544), 1300 * 1300)
  return Math.min(1024, Math.ceil(px / 1650))
}

/** Reserve (reply + compaction room) and the verbatim tail kept by compaction scale with the window, within sane bounds. */
export function contextShape(max: number) {
  return {
    reserveTokens: Math.round(Math.min(24_000, Math.max(3_000, max * 0.094))),
    keepRecentTokens: Math.round(Math.min(32_000, Math.max(2_500, max * 0.125))),
  }
}

const trimBase = (u: string) => u.trim().replace(/\/+$/, '')
const anthropicRoot = (base: string) => trimBase(base).replace(/\/v1(\/messages)?$/, '')
const chatUrl = (fl: Flavor, base: string) =>
  fl.api === 'anthropic' ? anthropicRoot(base) + '/v1/messages' : trimBase(base).replace(/\/chat\/completions$/, '') + '/chat/completions'
const modelsUrl = (fl: Flavor, base: string) =>
  fl.api === 'anthropic' ? anthropicRoot(base) + '/v1/models?limit=1000' : trimBase(base).replace(/\/chat\/completions$/, '') + '/models'
export function mergePresetHeaders(providerId: string, userHeaders?: Record<string, string>): Record<string, string> | undefined {
  const defaults = presetOf(providerId)?.defaultHeaders
  if (!defaults && !userHeaders) return undefined
  const out: Record<string, string> = {}
  if (defaults) {
    for (const [k, v] of Object.entries(defaults)) out[k] = v
  }
  if (userHeaders) {
    for (const [k, v] of Object.entries(userHeaders)) {
      const lower = k.toLowerCase()
      for (const existing of Object.keys(out)) {
        if (existing.toLowerCase() === lower) delete out[existing]
      }
      out[k] = v
    }
  }
  return Object.keys(out).length ? out : undefined
}
export function headersFor(fl: Flavor, key: string, extraHeaders?: Record<string, string>, sessionId?: string): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (fl.api === 'anthropic') {
    h['anthropic-version'] = '2026-10-21'
    if (key) h['x-api-key'] = key
  } else if (key) h.authorization = `Bearer ${key}`
  if (extraHeaders) {
    const blocked = new Set(['content-type', 'content-length', 'host', 'transfer-encoding', 'connection'])
    let fallbackSid: string | undefined
    const getSid = () => sessionId?.trim() || (fallbackSid ??= `ses_${randomUUID()}`)
    for (const [rawK, rawV] of Object.entries(extraHeaders)) {
      const k = rawK.trim()
      if (!k || !HEADER_NAME.test(k) || typeof rawV !== 'string') continue
      const lower = k.toLowerCase()
      if (blocked.has(lower) || isMasked(rawV)) continue
      const val = rawV
        .replace(/[\r\n\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, ' ')
        .trim()
        .replace(/\{\{uuid\}\}/gi, () => randomUUID())
        .replace(/\{\{session\}\}/gi, getSid)
      if (!val || /[^\x20-\x7e\x80-\xff]/.test(val)) continue
      for (const existing of Object.keys(h)) {
        if (existing.toLowerCase() === lower) delete h[existing]
      }
      h[k] = val
    }
  }
  return h
}

function unmaskTargetHeaders(c: Config['provider'], baseUrl: string, raw?: Record<string, string>, profileId?: string): Record<string, string> | undefined {
  const prof = profileId ? c.profiles?.find((x) => x.id === profileId) : c.profiles?.find((x) => sameOrigin(baseUrl, x.baseUrl))
  const stored: Record<string, string> = {
    ...(sameOrigin(baseUrl, c.baseUrl) ? c.headers : undefined),
    ...(prof && sameOrigin(baseUrl, prof.baseUrl) ? prof.headers : undefined),
  }
  if (!raw) return Object.keys(stored).length ? stored : undefined
  const cleaned = cleanHeadersRecord(raw)
  if (!cleaned) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(cleaned)) {
    if (isMasked(v)) {
      if (stored[k]) out[k] = stored[k]
    } else out[k] = v
  }
  return Object.keys(out).length ? out : undefined
}

/** Resolves { providerId, baseUrl?, apiKey?, headers?, profileId? } from an API request body without leaking keys or secret headers across hosts. */
export function resolveTarget(c: Config['provider'], b: any): Target {
  const profileId = typeof b?.profileId === 'string' && b.profileId.trim() ? b.profileId.trim() : undefined
  const prof = profileId ? c.profiles?.find((x) => x.id === profileId) : undefined
  const providerId = isProviderId(b?.providerId) ? b.providerId : prof && isProviderId(prof.providerId) ? prof.providerId : c.id
  const baseUrl = String((typeof b?.baseUrl === 'string' && b.baseUrl.trim()) || prof?.baseUrl || (providerId === c.id ? c.baseUrl : presetOf(providerId)?.baseUrl) || '').trim()
  const typed = typeof b?.apiKey === 'string' && b.apiKey.trim() && !isMasked(b.apiKey) ? b.apiKey.trim() : ''
  const slot = keySlot(providerId, baseUrl)
  const fromProf = prof && sameOrigin(baseUrl, prof.baseUrl) ? prof.apiKey : ''
  const apiKey = typed || fromProf || c.keys?.[slot] || (providerId === c.id && baseUrl === c.baseUrl ? c.apiKey : '')
  const headers = b?.headers !== undefined
    ? unmaskTargetHeaders(c, baseUrl, b.headers, profileId)
    : (prof && sameOrigin(baseUrl, prof.baseUrl) ? prof.headers : (providerId === c.id && sameOrigin(baseUrl, c.baseUrl) ? c.headers : undefined))
  return { providerId, baseUrl, apiKey, ...(headers ? { headers } : {}), ...(profileId ? { profileId } : {}) }
}

export interface ActiveProviderTarget {
  providerId: string
  baseUrl: string
  apiKey: string
  headers?: Record<string, string>
  model: string
}

/** Resolves the active non-utility provider target matching createLlm's resolution rules (without leaking keys across hosts). */
export function resolveActiveProvider(c: Config['provider'], model?: string): ActiveProviderTarget {
  const prof = c.activeProfile ? c.profiles?.find((x) => x.id === c.activeProfile) : undefined
  if (prof) {
    const providerId = isProviderId(prof.providerId) ? prof.providerId : 'custom'
    const baseUrl = prof.baseUrl || presetOf(providerId)?.baseUrl || c.baseUrl
    const apiKey = prof.apiKey || c.keys?.[keySlot(providerId, baseUrl)] || (providerId === c.id && baseUrl === c.baseUrl ? c.apiKey : '')
    const headers = mergePresetHeaders(providerId, prof.headers ?? (providerId === c.id && sameOrigin(baseUrl, c.baseUrl) ? c.headers : undefined))
    return { providerId, baseUrl, apiKey, ...(headers ? { headers } : {}), model: model ?? c.model }
  }
  const headers = mergePresetHeaders(c.id, c.headers)
  return { providerId: c.id, baseUrl: c.baseUrl, apiKey: c.apiKey, ...(headers ? { headers } : {}), model: model ?? c.model }
}

// ---- DSML leaked tool-call recovery (DeepSeek / OpenAI-compatible gateways) ----
const DSML_MARK = '[\\uFF5C|]{1,2}\\s*DSML\\s*[\\uFF5C|]{1,2}'
export const DSML_TAG_RE = new RegExp(`</?${DSML_MARK}`)
const DSML_FC_BLOCK_RE = new RegExp(`<${DSML_MARK}\\s*function_calls\\b[^>]*>[\\s\\S]*?(?:</${DSML_MARK}\\s*function_calls\\s*>|$)`, 'g')
const DSML_INVOKE_STRIP_RE = new RegExp(`<${DSML_MARK}\\s*invoke\\b[^>]*>[\\s\\S]*?(?:</${DSML_MARK}\\s*invoke\\s*>|$)`, 'g')
const DSML_PARAM_STRIP_RE = new RegExp(`<${DSML_MARK}\\s*parameter\\b[^>]*>[\\s\\S]*?(?:</${DSML_MARK}\\s*parameter\\s*>|$)`, 'g')
const DSML_RESIDUAL_TAG_RE = new RegExp(`</?${DSML_MARK}(?:[^>]*>|$)`, 'g')
const DSML_INVOKE_PARSE_RE = new RegExp(`<${DSML_MARK}\\s*invoke\\b([^>]*)>([\\s\\S]*?)</${DSML_MARK}\\s*invoke\\s*>`, 'g')
const DSML_PARAM_PARSE_RE = new RegExp(`<${DSML_MARK}\\s*parameter\\b([^>]*)>([\\s\\S]*?)</${DSML_MARK}\\s*parameter\\s*>`, 'g')

function maskCodeSpans(text: string): { masked: string; restore: (s: string) => string } {
  const saved: string[] = []
  const keep = (m: string) => `\u0000${saved.push(m) - 1}\u0000`
  const masked = text
    .replace(/```[\s\S]*?```/g, keep)
    .replace(/`[^`\n]+`/g, keep)
  const restore = (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => saved[Number(i)])
  return { masked, restore }
}

/** True when text contains raw leaked DSML tool-call markup outside fenced/inline code. */
export function hasLeakedToolMarkup(text: string): boolean {
  if (!text || !text.includes('DSML')) return false
  return DSML_TAG_RE.test(maskCodeSpans(text).masked)
}

/** Removes complete or truncated DSML tool-call blocks/tags outside fenced/inline code. */
export function stripLeakedToolMarkup(text: string): string {
  if (!text || !text.includes('DSML')) return text
  const { masked, restore } = maskCodeSpans(text)
  const cleaned = masked
    .replace(DSML_FC_BLOCK_RE, '')
    .replace(DSML_INVOKE_STRIP_RE, '')
    .replace(DSML_PARAM_STRIP_RE, '')
    .replace(DSML_RESIDUAL_TAG_RE, '')
  return restore(cleaned).replace(/\n{3,}/g, '\n\n').trim()
}

/** Extracts well-formed DSML `<...DSML...invoke>` tool calls leaked into message content. */
export function extractLeakedToolCalls(text: string): { calls: NonNullable<LlmMessage['tool_calls']>; text: string } {
  if (!text || !text.includes('DSML')) return { calls: [], text }
  const { masked, restore } = maskCodeSpans(text)
  const calls: NonNullable<LlmMessage['tool_calls']> = []
  DSML_INVOKE_PARSE_RE.lastIndex = 0
  let invMatch: RegExpExecArray | null
  while ((invMatch = DSML_INVOKE_PARSE_RE.exec(masked)) !== null) {
    const attrs = invMatch[1] ?? ''
    const body = invMatch[2] ?? ''
    const nameMatch = attrs.match(/\bname\s*=\s*(["'])([^"']+)\1/)
    const name = nameMatch?.[2]?.trim()
    if (!name) continue
    // Reject invokes with unclosed/malformed parameter tags so truncated tool calls are not partially executed.
    const leftover = body.replace(DSML_PARAM_PARSE_RE, '')
    if (DSML_TAG_RE.test(leftover)) continue
    const args: Record<string, unknown> = {}
    DSML_PARAM_PARSE_RE.lastIndex = 0
    let pMatch: RegExpExecArray | null
    while ((pMatch = DSML_PARAM_PARSE_RE.exec(body)) !== null) {
      const pAttrs = pMatch[1] ?? ''
      const pNameMatch = pAttrs.match(/\bname\s*=\s*(["'])([^"']+)\1/)
      const pName = pNameMatch?.[2]?.trim()
      if (!pName) continue
      const pStringMatch = pAttrs.match(/\bstring\s*=\s*(["'])(true|false)\1/i)
      const rawVal = restore(pMatch[2] ?? '')
      if (pStringMatch && pStringMatch[2].toLowerCase() === 'false') {
        try {
          args[pName] = JSON.parse(rawVal.trim())
        } catch {
          args[pName] = rawVal
        }
      } else {
        args[pName] = rawVal
      }
    }
    calls.push({
      id: `dsml_call_${calls.length}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    })
  }
  if (!calls.length) return { calls: [], text }
  return { calls, text: stripLeakedToolMarkup(text) }
}

// Fields some OpenAI-compatible providers return and want back unchanged (only to themselves).
const KEEP_MSG = ['reasoning_details', 'encrypted_content'] as const
const KEEP_CALL = ['extra_content'] as const

interface Resolved { providerId: string; flavor: Flavor; baseUrl: string; key: string; headers?: Record<string, string>; model: string; vision: boolean; by: string }

// cacheKnown: the provider said how much of the input hit its cache (local models and some gateways don't); reasoning: the
// thinking part of the output when reported separately. Both feed the token statistics (src/stats/).
function openaiUsage(u: any = {}): LlmUsage {
  u ??= {}
  const prompt = u.prompt_tokens ?? 0
  const reported = u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens
  const hit = reported ?? 0
  const out: LlmUsage = { prompt, completion: u.completion_tokens ?? 0, cacheHit: hit, cacheMiss: u.prompt_cache_miss_tokens ?? Math.max(0, prompt - hit), cacheKnown: typeof reported === 'number' }
  const r = u.completion_tokens_details?.reasoning_tokens
  if (typeof r === 'number' && r > 0) out.reasoning = r
  return out
}
function anthropicUsage(u: any = {}): LlmUsage {
  u ??= {}
  const hit = u.cache_read_input_tokens ?? 0
  const miss = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
  return { prompt: hit + miss, completion: u.output_tokens ?? 0, cacheHit: hit, cacheMiss: miss, cacheKnown: typeof u.cache_read_input_tokens === 'number' || typeof u.cache_creation_input_tokens === 'number' }
}

export function createLlm(app: LlmApp): CoreLlm {
  attachStats(app as LlmApp & { petId?: string })
  let calib = Number(kvGet(app.db, 'llm.calib') ?? 1) || 1
  let sessionId = kvGet(app.db, 'llm.session_id')?.trim() ?? ''
  if (!sessionId) {
    sessionId = `ses_${randomUUID()}`
    kvSet(app.db, 'llm.session_id', sessionId)
  }
  const insertUsage = app.db.prepare('INSERT INTO usage(ts, purpose, model, prompt, completion, hit, miss, ms, est) VALUES(?,?,?,?,?,?,?,?,?)')

  const partTokens = (p: LlmPart) => {
    if (p.type === 'text') return rawTextTokens(p.text)
    const id = p.image_url.url.startsWith('/files/') ? p.image_url.url.slice(7) : ''
    const f = id ? fileInfo(app, id) : null
    return imageTokens(f?.width, f?.height)
  }
  const rawMessageTokens = (m: LlmMessage) => {
    let n = 4
    if (typeof m.content === 'string') n += rawTextTokens(m.content)
    else if (Array.isArray(m.content)) for (const p of m.content) n += partTokens(p)
    if (m.reasoning_content) n += rawTextTokens(m.reasoning_content)
    for (const c of m.tool_calls ?? []) n += 8 + rawTextTokens(c.function.name + c.function.arguments)
    return n
  }
  const rawCount = (m: LlmMessage[] | string) => (typeof m === 'string' ? rawTextTokens(m) : m.reduce((a, x) => a + rawMessageTokens(x), 0))

  const imagePart = (url: string, vision: boolean): LlmPart => {
    if (!url.startsWith('/files/')) return { type: 'image_url', image_url: { url } }
    // i18n-ok: text for the model
    if (!vision) return { type: 'text', text: '[一张图片，当前模型看不了图]' }
    const d = dataUrl(app, url.slice(7))
    // i18n-ok: text for the model
    return d ? { type: 'image_url', image_url: { url: d } } : { type: 'text', text: '[一张图片，文件已经丢失]' }
  }
  const parts = (c: LlmMessage['content'], vision: boolean): LlmPart[] | string | null =>
    Array.isArray(c) ? c.map((p) => (p.type === 'image_url' ? imagePart(p.image_url.url, vision) : p)) : c

  // ---------- OpenAI-compatible ----------
  function openaiMessage(m: LlmMessage, fl: Flavor, by: string, vision: boolean) {
    const o: Record<string, unknown> = { role: m.role, content: parts(m.content, vision) }
    const state = m.provider_state?.by === by ? (m.provider_state.data as { msg?: Record<string, unknown>; calls?: (Record<string, unknown> | null)[] }) : null
    if (m.tool_calls) o.tool_calls = m.tool_calls.map((c, i) => (state?.calls?.[i] ? { ...c, ...state.calls[i] } : c))
    if (m.tool_call_id !== undefined) o.tool_call_id = m.tool_call_id
    if (m.role === 'assistant' && fl.reasoningBack && typeof m.reasoning_content === 'string') o[fl.reasoningBack] = m.reasoning_content
    if (state?.msg) Object.assign(o, state.msg)
    return o
  }
  // OpenAI-compatible APIs (including Gemini's /v1beta/openai) reject image_url parts inside role:"tool" messages.
  // Keep tool content as plain text and forward any tool-returned images in the following role:"user" message.
  function openaiMessages(msgs: LlmMessage[], fl: Flavor, by: string, vision: boolean): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = []
    let pendingToolImages: LlmPart[] = []
    // i18n-ok: text for the model
    const toolImgLabel: LlmPart = { type: 'text', text: '（以上工具返回的图片，请直接查看画面内容）' }
    const flushIntoNewUser = () => {
      if (!pendingToolImages.length) return
      out.push({ role: 'user', content: [toolImgLabel, ...pendingToolImages] })
      pendingToolImages = []
    }
    for (const m of msgs) {
      if (m.role === 'tool') {
        const msg = openaiMessage(m, fl, by, vision)
        if (Array.isArray(msg.content)) {
          const expanded = msg.content as LlmPart[]
          const imgs = expanded.filter((p) => p.type === 'image_url')
          const texts = expanded.filter((p): p is { type: 'text'; text: string } => p.type === 'text').map((p) => p.text).filter(Boolean)
          if (imgs.length) pendingToolImages.push(...imgs)
          // i18n-ok: text for the model
          msg.content = texts.join('\n') || (imgs.length ? '（已返回图片）' : '')
        }
        out.push(msg)
        continue
      }
      if (pendingToolImages.length) {
        const imgs = pendingToolImages
        pendingToolImages = []
        if (m.role === 'user') {
          const msg = openaiMessage(m, fl, by, vision)
          const existing: LlmPart[] = Array.isArray(msg.content)
            ? (msg.content as LlmPart[])
            : typeof msg.content === 'string' && msg.content
              ? [{ type: 'text', text: msg.content }]
              : []
          msg.content = [toolImgLabel, ...imgs, ...existing]
          out.push(msg)
          continue
        }
        out.push({ role: 'user', content: [toolImgLabel, ...imgs] })
      }
      out.push(openaiMessage(m, fl, by, vision))
    }
    flushIntoNewUser()
    return out
  }
  function openaiBody(r: CoreLlmRequest, p: Resolved) {
    const fl = p.flavor
    // Fixed key order: the same request must always serialize to the same bytes.
    const b: Record<string, unknown> = { model: p.model, messages: openaiMessages(r.messages, fl, p.by, p.vision) }
    if (r.tools?.length) {
      b.tools = r.tools
      if (r.toolChoice) b.tool_choice = r.toolChoice
    }
    if (r.maxTokens) b[fl.maxTokensField] = r.maxTokens
    if (r.json && fl.json) b.response_format = { type: 'json_object' }
    Object.assign(b, fl.thinking(r.thinking ?? 'off', p.model))
    b.stream = false
    return b
  }
  function openaiResult(j: any, p: Resolved): { message: LlmMessage; thinking?: string; finish: string; usage: LlmUsage } {
    const choice = j?.choices?.[0]
    const m = choice?.message
    // i18n-ok: text for the model
    if (!m) throw new LlmError('server', '返回里没有回复')
    let content: string | null = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((x: any) => x?.text ?? '').join('') : null
    let reasoning = typeof m.reasoning_content === 'string' ? m.reasoning_content : typeof m.reasoning === 'string' ? m.reasoning : undefined
    // local models often put their thinking into the reply as <think>…</think>
    const think = content?.match(/^\s*<think>([\s\S]*?)<\/think>\s*/)
    if (think && content) {
      reasoning = (reasoning ? reasoning + '\n' : '') + think[1].trim()
      content = content.slice(think[0].length)
    }
    const out: LlmMessage = { role: 'assistant', content }
    if (Array.isArray(m.tool_calls) && m.tool_calls.length)
      out.tool_calls = m.tool_calls.map((c: any, i: number) => ({
        id: String(c.id || `call_${i}`),
        type: 'function' as const,
        function: { name: String(c.function?.name ?? ''), arguments: typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {}) },
      }))
    else if (out.content === null) out.content = ''
    let finish = choice.finish_reason ?? 'stop'
    if (!out.tool_calls?.length && typeof out.content === 'string' && hasLeakedToolMarkup(out.content)) {
      const recovered = extractLeakedToolCalls(out.content)
      if (recovered.calls.length > 0) {
        out.tool_calls = recovered.calls
        out.content = recovered.text || null
        finish = 'tool_calls'
      }
    } else if (out.tool_calls?.length && typeof out.content === 'string' && hasLeakedToolMarkup(out.content)) {
      out.content = stripLeakedToolMarkup(out.content) || null
    }
    if (reasoning !== undefined) out.reasoning_content = reasoning
    const msg: Record<string, unknown> = {}
    for (const k of KEEP_MSG) if (m[k] !== undefined) msg[k] = m[k]
    const calls = Array.isArray(m.tool_calls)
      ? m.tool_calls.map((c: any) => (KEEP_CALL.some((k) => c?.[k] !== undefined) ? Object.fromEntries(KEEP_CALL.filter((k) => c[k] !== undefined).map((k) => [k, c[k]])) : null))
      : []
    const hasMsg = Object.keys(msg).length > 0
    const hasCalls = calls.some(Boolean)
    if (hasMsg || hasCalls) out.provider_state = { by: p.by, data: { ...(hasMsg ? { msg } : {}), ...(hasCalls ? { calls } : {}) } }
    // only the model's own words are shown: no summaries, no encrypted or empty reasoning
    const details: any[] = Array.isArray(m.reasoning_details) ? m.reasoning_details : []
    const summarized = details.some((d) => d?.type && d.type !== 'reasoning.text')
    const thinking = p.flavor.rawReasoning && !summarized && reasoning?.trim() ? reasoning.trim() : undefined
    return { message: out, thinking, finish, usage: openaiUsage(j.usage) }
  }

  // ---------- Anthropic Messages API (native: keeps prompt caching and signed thinking blocks) ----------
  function anthropicBlocks(c: LlmMessage['content'], vision: boolean): any[] {
    const list: LlmPart[] = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []
    const out: any[] = []
    for (const part of list) {
      const p = part.type === 'image_url' ? imagePart(part.image_url.url, vision) : part
      if (p.type === 'text') {
        if (p.text) out.push({ type: 'text', text: p.text })
      } else {
        const d = p.image_url.url.match(/^data:([^;]+);base64,(.*)$/)
        out.push(d ? { type: 'image', source: { type: 'base64', media_type: d[1], data: d[2] } } : { type: 'image', source: { type: 'url', url: p.image_url.url } })
      }
    }
    return out
  }
  function anthropicBody(r: CoreLlmRequest, p: Resolved) {
    const system: any[] = []
    const msgs: { role: 'user' | 'assistant'; content: any[] }[] = []
    let i = 0
    for (; i < r.messages.length && r.messages[i].role === 'system'; i++) {
      const t = anthropicBlocks(r.messages[i].content, false).map((b) => b.text ?? '').join('')
      if (t) system.push({ type: 'text', text: t })
    }
    const hasTools = !!r.tools?.length
    for (; i < r.messages.length; i++) {
      const m = r.messages[i]
      if (m.role === 'tool') {
        const blocks = anthropicBlocks(m.content, p.vision)
        if (!hasTools) {
          // Anthropic rejects tool_result blocks when `tools` is omitted; forward as plain user content.
          // i18n-ok: text for the model
          const fallback = blocks.length ? blocks : [{ type: 'text', text: '（空）' }]
          const last = msgs[msgs.length - 1]
          if (last?.role === 'user') last.content.push(...fallback)
          else msgs.push({ role: 'user', content: fallback })
          continue
        }
        // i18n-ok: text for the model
        const res = { type: 'tool_result', tool_use_id: m.tool_call_id, content: blocks.length ? blocks : [{ type: 'text', text: '（空）' }] }
        const last = msgs[msgs.length - 1]
        // all results of one step go into one user message
        if (last?.role === 'user' && last.content.every((b) => b.type === 'tool_result')) last.content.push(res)
        else msgs.push({ role: 'user', content: [res] })
      } else if (m.role === 'assistant') {
        const state = m.provider_state?.by.startsWith('anthropic:') ? (m.provider_state.data as { content?: any[] }) : null
        const text = typeof m.content === 'string' ? m.content : ''
        // signed thinking goes back byte for byte, but only if the visible part was not cut afterwards
        const same = hasTools && !!state?.content && state.content.filter((b) => b.type === 'text').map((b) => b.text).join('') === text
        if (same) msgs.push({ role: 'assistant', content: state!.content! })
        else {
          const content: any[] = text ? [{ type: 'text', text }] : []
          if (hasTools) {
            for (const c of m.tool_calls ?? []) {
              let input: unknown = {}
              try {
                input = c.function.arguments.trim() ? JSON.parse(c.function.arguments) : {}
              } catch {}
              content.push({ type: 'tool_use', id: c.id, name: c.function.name, input })
            }
          }
          msgs.push({ role: 'assistant', content: content.length ? content : [{ type: 'text', text: '……' }] })
        }
      } else {
        // a system message in the middle (not used by core) is passed as a user note
        const blocks = anthropicBlocks(m.content, p.vision)
        msgs.push({ role: 'user', content: blocks.length ? blocks : [{ type: 'text', text: '……' }] })
      }
    }
    // Cache breakpoints: end of the frozen system part, end of the previous request, end of this one.
    const mark = (k: number) => {
      const blocks = [...msgs[k].content]
      const b = blocks[blocks.length - 1]
      if (!b || b.type === 'thinking' || b.type === 'redacted_thinking') return
      blocks[blocks.length - 1] = { ...b, cache_control: { type: 'ephemeral' } }
      msgs[k] = { ...msgs[k], content: blocks }
    }
    if (system.length) system[system.length - 1] = { ...system[system.length - 1], cache_control: { type: 'ephemeral' } }
    const lastA = msgs.findLastIndex((x, k) => x.role === 'assistant' && k < msgs.length - 1)
    if (lastA > 0) mark(lastA - 1)
    if (msgs.length) mark(msgs.length - 1)
    const b: Record<string, unknown> = { model: p.model, max_tokens: r.maxTokens ?? 16000 }
    if (system.length) b.system = system
    b.messages = msgs
    if (r.tools?.length) {
      b.tools = r.tools.map((t: LlmToolDef) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters }))
      if (r.toolChoice) b.tool_choice = { type: r.toolChoice }
    }
    Object.assign(b, anthropicThinking(r.thinking ?? 'off', p.model))
    return b
  }
  function anthropicResult(j: any, p: Resolved, json: boolean): { message: LlmMessage; thinking?: string; finish: string; usage: LlmUsage } {
    // i18n-ok: text for the model
    if (!j || j.type !== 'message') throw new LlmError('server', '返回里没有回复')
    const blocks: any[] = Array.isArray(j.content) ? j.content : []
    let text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('')
    if (json) text = text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')
    const out: LlmMessage = { role: 'assistant', content: text }
    const calls = blocks.filter((b) => b.type === 'tool_use')
    if (calls.length) out.tool_calls = calls.map((c) => ({ id: String(c.id), type: 'function' as const, function: { name: String(c.name), arguments: JSON.stringify(c.input ?? {}) } }))
    if (blocks.some((b) => b.type === 'thinking' || b.type === 'redacted_thinking')) out.provider_state = { by: p.by, data: { content: blocks } }
    const finish = j.stop_reason === 'tool_use' ? 'tool_calls' : j.stop_reason === 'max_tokens' ? 'length' : j.stop_reason === 'end_turn' ? 'stop' : String(j.stop_reason ?? 'stop')
    if (j.stop_reason === 'refusal') app.log('llm', '模型拒绝回答', j.stop_details)
    // Claude returns no raw chain of thought (only empty or summarized blocks): nothing to show.
    return { message: out, finish, usage: anthropicUsage(j.usage) }
  }

  // ---------- shared ----------
  function resolve(c: Config['provider'], model?: string, purpose?: string): Resolved {
    const useUtility = purpose !== undefined && purpose !== 'chat' && model !== undefined && model === c.utilityModel && !!c.utilityProfile
    const profId = useUtility ? c.utilityProfile : c.activeProfile
    const prof = profId ? c.profiles?.find((x) => x.id === profId) : undefined
    if (prof) {
      const pid = isProviderId(prof.providerId) ? prof.providerId : 'custom'
      const baseUrl = prof.baseUrl || presetOf(pid)?.baseUrl || (useUtility ? '' : c.baseUrl)
      const key = prof.apiKey || c.keys?.[keySlot(pid, baseUrl)] || (pid === c.id && baseUrl === c.baseUrl ? c.apiKey : '')
      const headers = mergePresetHeaders(pid, prof.headers ?? (!useUtility && pid === c.id && sameOrigin(baseUrl, c.baseUrl) ? c.headers : undefined))
      const mdl = model ?? c.model
      const info = mdl !== c.model || pid !== c.id ? llm.modelInfo(pid, mdl) : undefined
      return { providerId: pid, flavor: flavorOf(pid), baseUrl, key, headers, model: mdl, vision: info?.vision ?? c.vision, by: `${pid}:${mdl}` }
    }
    const mdl = model ?? c.model
    const info = model && model !== c.model ? llm.modelInfo(c.id, mdl) : undefined
    return { providerId: c.id, flavor: flavorOf(c.id), baseUrl: c.baseUrl, key: c.apiKey, headers: mergePresetHeaders(c.id, c.headers), model: mdl, vision: info?.vision ?? c.vision, by: `${c.id}:${mdl}` }
  }
  const targetHasKey = (p: Pick<Resolved, 'providerId' | 'baseUrl' | 'key'>) =>
    !!p.key || (!!p.baseUrl && (presetOf(p.providerId) ? !presetOf(p.providerId)!.needsKey : true))
  const buildBody = (r: CoreLlmRequest, p: Resolved) => JSON.stringify(p.flavor.api === 'anthropic' ? anthropicBody(r, p) : openaiBody(r, p))

  async function once(url: string, headers: Record<string, string>, body: string | undefined, signal: AbortSignal | undefined, timeoutMs: number) {
    const ctl = new AbortController()
    const onAbort = () => ctl.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => ctl.abort('timeout'), timeoutMs)
    try {
      // redirect: 'error' so a key never follows a redirect to another host
      const res = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers, body, signal: ctl.signal, redirect: 'error' })
      const text = await res.text()
      if (!res.ok) throw httpError(res.status, text, res.headers.get('retry-after'))
      try {
        return JSON.parse(text)
      } catch {
        // i18n-ok: text for the model
        throw new LlmError('server', '返回的不是 JSON', res.status)
      }
    } catch (e) {
      if (e instanceof LlmError) throw e
      if (signal?.aborted) throw new LlmError('aborted')
      if (ctl.signal.aborted) throw new LlmError('timeout')
      throw new LlmError('network', String((e as Error)?.message ?? e))
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  function httpError(status: number, text: string, retryAfter: string | null): LlmError {
    let detail = text
    try {
      const j = JSON.parse(text)
      detail = j?.error?.message ?? j?.message ?? text
    } catch {}
    detail = String(detail)
    const e =
      status === 401 || status === 403 ? new LlmError('auth', detail, status)
      : status === 402 || /insufficient.?balance|余额不足|credit balance/i.test(detail) ? new LlmError('balance', detail, status)
      : status === 429 ? new LlmError('rate', detail, status)
      : status >= 500 ? new LlmError('server', detail, status)
      : /context|too long|maximum.*tokens|token limit|prompt is too long/i.test(detail) ? new LlmError('context', detail, status)
      : new LlmError('bad_request', detail, status)
    if (retryAfter && Number(retryAfter) > 0) (e as LlmError & { waitMs?: number }).waitMs = Math.min(30_000, Number(retryAfter) * 1000)
    return e
  }

  const knownModels = (providerId: string): ModelInfo[] => {
    try {
      return JSON.parse(kvGet(app.db, `models.${providerId}`) ?? '[]')
    } catch {
      return []
    }
  }

  const llm: CoreLlm = {
    hasKey: () => targetHasKey(resolve(app.config.get().provider)),
    body(r) {
      return buildBody(r, resolve(app.config.get().provider, r.model, r.purpose))
    },
    async chat(r: CoreLlmRequest) {
      const c = app.config.get().provider
      const p = resolve(c, r.model, r.purpose)
      if (!targetHasKey(p)) throw new LlmError('no_key')
      const body = buildBody(r, p)
      const est = rawCount(r.messages) + (r.tools ? rawTextTokens(JSON.stringify(r.tools)) : 0)
      const t0 = Date.now()
      const scale = Number(process.env.OPENFISH_RETRY_SCALE ?? 1) // tests: 0.01
      const waits = [1000, 3000, 7000, 15000].map((w) => w * scale)
      for (let attempt = 0; ; attempt++) {
        try {
          const j = await once(chatUrl(p.flavor, p.baseUrl), headersFor(p.flavor, p.key, p.headers, sessionId), body, r.signal, r.timeoutMs ?? 240_000)
          let res: ReturnType<typeof openaiResult>
          try {
            res = p.flavor.api === 'anthropic' ? anthropicResult(j, p, !!r.json) : openaiResult(j, p)
          } catch (e) {
            // the tokens were spent even though the answer can't be used: they still count
            if (j?.usage) recordUsage(app as LlmApp & { petId?: string }, r.purpose, p.flavor.api === 'anthropic' ? anthropicUsage(j.usage) : openaiUsage(j.usage))
            throw e
          }
          const { usage } = res
          insertUsage.run(Date.now(), r.purpose, p.model, usage.prompt, usage.completion, usage.cacheHit, usage.cacheMiss, Date.now() - t0, est)
          recordUsage(app as LlmApp & { petId?: string }, r.purpose, usage)
          if (usage.prompt > 200 && est > 200) {
            calib = Math.min(2, Math.max(0.5, calib * 0.8 + (usage.prompt / est) * 0.2))
            kvSet(app.db, 'llm.calib', calib.toFixed(4))
          }
          const out: CoreLlmResult = { message: res.message, usage, finish: res.finish }
          if (res.thinking) out.thinking = res.thinking
          return out
        } catch (e) {
          const err = e as LlmError & { waitMs?: number }
          if (!(err instanceof LlmError) || !err.retryable || attempt >= waits.length) {
            app.log('llm', `调用失败（${r.purpose}）：${err.message}`, { status: err.status, detail: err.detail?.slice(0, 300) })
            throw err
          }
          app.log('llm', `第 ${attempt + 1} 次失败，稍后重试：${err.message}`)
          await sleep(err.waitMs ?? waits[attempt] * (0.8 + Math.random() * 0.4), r.signal)
        }
      }
    },
    countTokens: (m) => Math.ceil(rawCount(m) * calib),
    async testKey(tg) {
      const preset = presetOf(tg.providerId)
      if (!tg.baseUrl) return { ok: false, message: t('还没有填接口地址') }
      if (!tg.apiKey && (preset?.needsKey ?? false)) return { ok: false, message: t(MESSAGES.no_key) }
      if (!tg.model) return { ok: false, message: t('还没有选模型') }
      const fl = flavorOf(tg.providerId)
      const hdrs = mergePresetHeaders(tg.providerId, unmaskTargetHeaders(app.config.get().provider, tg.baseUrl, tg.headers, tg.profileId))
      const p: Resolved = { providerId: tg.providerId, flavor: fl, baseUrl: tg.baseUrl, key: tg.apiKey, headers: hdrs, model: tg.model, vision: false, by: '' }
      // A real, tiny request with the chosen thinking level, so a wrong model or level shows up now and not in the first chat.
      // i18n-ok: text for the model
      const body = buildBody({ purpose: 'test', messages: [{ role: 'user', content: '你好，回一个字就行' }], maxTokens: fl.api === 'anthropic' ? 64 : 32, thinking: tg.thinking ?? 'off' }, p)
      try {
        await once(chatUrl(fl, tg.baseUrl), headersFor(fl, tg.apiKey, hdrs, sessionId), body, undefined, 45_000)
        return { ok: true, message: t('连上了，key 可以用 ✓') }
      } catch (e) {
        const err = e as LlmError
        const d = err.detail ?? ''
        if (err.code === 'auth') return { ok: false, message: t('{name}说 key 不对或者没有权限：{why}', { name: preset ? t(preset.name) : t('服务商'), why: d.slice(0, 100) }) }
        if (err.code === 'network') return { ok: false, message: preset && !preset.needsKey ? t('连不上 {url}，本机的模型软件打开了吗？', { url: tg.baseUrl }) : t('连不上 {url}，检查一下网络或者接口地址', { url: tg.baseUrl }) }
        if (err.code === 'bad_request' && /think|reason|effort|budget|思考/i.test(d)) return { ok: false, message: t('这个模型不支持这个思考强度，换一档试试：{why}', { why: d.slice(0, 120) }) }
        if (err.status === 404 || (err.code === 'bad_request' && /model|模型/i.test(d))) return { ok: false, message: t('模型名可能不对（{model}）：{why}', { model: tg.model, why: d.slice(0, 120) }) }
        return { ok: false, message: err.message }
      }
    },
    async listModels(t) {
      const preset = presetOf(t.providerId)
      const fallback = { models: preset?.models ?? [], source: 'preset' as const }
      if (!t.baseUrl || (!t.apiKey && (preset?.needsKey ?? false))) return fallback
      const fl = flavorOf(t.providerId)
      const hdrs = mergePresetHeaders(t.providerId, unmaskTargetHeaders(app.config.get().provider, t.baseUrl, t.headers, t.profileId))
      try {
        const j = await once(modelsUrl(fl, t.baseUrl), headersFor(fl, t.apiKey, hdrs, sessionId), undefined, undefined, 15_000)
        const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : []
        const skip = /embed|tts|whisper|dall-e|moderation|rerank|transcribe|realtime|audio|image-gen|-image|imagen|veo|speech/i
        const models: ModelInfo[] = []
        for (const x of list) {
          const id = String(x?.id ?? x?.name ?? '')
          if (!id || skip.test(id)) continue
          const known = preset?.models.find((k) => k.id === id)
          const info: ModelInfo = { ...known, id }
          const name = x.display_name ?? x.name
          if (name && name !== id && !info.name) info.name = String(name)
          const ctx = Number(x.context_length ?? x.max_input_tokens ?? x.context_window ?? x.max_context_length ?? 0)
          if (ctx > 0 && !info.contextTokens) info.contextTokens = ctx
          const mods = x.architecture?.input_modalities ?? x.input_modalities
          if (info.vision === undefined && Array.isArray(mods)) info.vision = mods.includes('image')
          if (info.vision === undefined && typeof x.capabilities?.image_input?.supported === 'boolean') info.vision = x.capabilities.image_input.supported
          models.push(info)
        }
        if (!models.length) return fallback
        const rank = (mm: ModelInfo) => {
          const i = preset?.models.findIndex((k) => k.id === mm.id) ?? -1
          return i < 0 ? 1000 : i
        }
        models.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
        kvSet(app.db, `models.${t.providerId}`, JSON.stringify(models.slice(0, 500)))
        return { models, source: 'live' }
      } catch (e) {
        app.log('llm', `取模型列表失败（${t.providerId}），用内置列表`, { detail: (e as LlmError).detail?.slice(0, 200) ?? String(e) })
        return fallback
      }
    },
    modelInfo(providerId, model) {
      return findModel({ id: providerId, model }) ?? knownModels(providerId).find((x) => x.id === model)
    },
    contextShape,
    stats() {
      const rows = app.db.prepare("SELECT prompt, hit FROM usage WHERE purpose = 'chat' ORDER BY id DESC LIMIT 20").all() as { prompt: number; hit: number }[]
      const p = rows.reduce((a, r) => a + r.prompt, 0)
      const total = app.db.prepare('SELECT COALESCE(SUM(prompt + completion), 0) AS n FROM usage').get() as { n: number }
      return { cacheHitRate: p ? rows.reduce((a, r) => a + r.hit, 0) / p : 0, tokensTotal: total.n }
    },
  }
  return llm
}
