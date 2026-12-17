import type { App, Llm, LlmMessage, LlmPart, LlmRequest, LlmResult, LlmUsage, ModelInfo, ThinkingLevel } from '../types.ts'
import { PROVIDERS } from './providers.ts'
import { dataUrl, fileInfo } from './files.ts'
import { kvGet, kvSet } from './db.ts'

export type LlmErrorCode = 'no_key' | 'auth' | 'balance' | 'rate' | 'network' | 'timeout' | 'server' | 'context' | 'bad_request' | 'aborted'
const MESSAGES: Record<LlmErrorCode, string> = {
  no_key: '还没有填 API key，去「设置」里填一下就能聊天啦',
  auth: 'API key 不对，去「设置」里检查一下（是不是复制漏了字？）',
  balance: 'API 账户余额不足了，去 DeepSeek 开放平台充值一下吧',
  rate: '请求太频繁，被限速了，过一会儿再试',
  network: '连不上模型服务器，检查一下网络或者「接口地址」',
  timeout: '模型太久没回应，超时了',
  server: '模型服务器那边出问题了，过一会儿再试',
  context: '对话太长，超过了模型能看的上限',
  bad_request: '请求被模型服务器拒绝了',
  aborted: '已经停下了',
}
export class LlmError extends Error {
  code: LlmErrorCode
  status?: number
  detail?: string
  constructor(code: LlmErrorCode, detail?: string, status?: number) {
    super(MESSAGES[code] + (code === 'bad_request' && detail ? `：${detail.slice(0, 200)}` : ''))
    this.code = code
    this.detail = detail
    this.status = status
  }
  get retryable() {
    return this.code === 'rate' || this.code === 'network' || this.code === 'server' || this.code === 'timeout'
  }
}

/** Core-only extras on top of the shared LlmRequest. */
export type CoreLlmRequest = Omit<LlmRequest, 'thinking'> & { thinking?: ThinkingLevel; toolChoice?: 'auto' | 'none'; temperature?: number; timeoutMs?: number }
/** thinking: the model's raw reasoning text of this call, for display only ('' or missing when none). */
export type CoreLlmResult = LlmResult & { thinking?: string }
export type CoreLlm = Omit<Llm, 'chat'> & {
  chat(r: CoreLlmRequest): Promise<CoreLlmResult>
  /** The exact JSON body that would be sent (images expanded): used by tests and the context builder. */
  body(r: CoreLlmRequest): string
  testKey(p: { providerId?: string; apiKey: string; baseUrl: string; model: string; thinking?: ThinkingLevel }): Promise<{ ok: boolean; message: string }>
  listModels(p: { providerId: string; apiKey: string; baseUrl: string }): Promise<{ models: ModelInfo[]; source: 'live' | 'preset' }>
  /** reserve and keepRecent for a context size */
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
const CJK = /[⺀-鿿가-힯豈-﫿＀-￯　-〿]/g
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

export function createLlm(app: LlmApp): CoreLlm {
  let calib = Number(kvGet(app.db, 'llm.calib') ?? 1) || 1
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

  const expand = (m: LlmMessage, vision: boolean): LlmMessage => {
    if (!Array.isArray(m.content)) return m
    return {
      ...m,
      content: m.content.map((p): LlmPart => {
        if (p.type !== 'image_url' || !p.image_url.url.startsWith('/files/')) return p
        if (!vision) return { type: 'text', text: '[一张图片，当前模型看不了图]' }
        const url = dataUrl(app, p.image_url.url.slice(7))
        return url ? { type: 'image_url', image_url: { url } } : { type: 'text', text: '[一张图片，文件已经丢失]' }
      }),
    }
  }

  const buildBody = (r: CoreLlmRequest, model: string, vision: boolean) => {
    // Fixed key order: the same request must always serialize to the same bytes.
    const b: Record<string, unknown> = { model, messages: r.messages.map((m) => expand(m, vision)) }
    if (r.tools?.length) {
      b.tools = r.tools
      if (r.toolChoice) b.tool_choice = r.toolChoice
    }
    if (r.maxTokens) b.max_tokens = r.maxTokens
    if (r.json) b.response_format = { type: 'json_object' }
    if (r.temperature !== undefined) b.temperature = r.temperature
    const thinking = r.thinking ?? 'off'
    if (/^deepseek/i.test(model)) {
      b.thinking = { type: thinking === 'off' ? 'disabled' : 'enabled' }
      if (thinking !== 'off') b.reasoning_effort = thinking
    } else if (thinking !== 'off') b.reasoning_effort = thinking
    b.stream = false
    return JSON.stringify(b)
  }

  async function once(url: string, key: string, body: string, signal: AbortSignal | undefined, timeoutMs: number) {
    const ctl = new AbortController()
    const onAbort = () => ctl.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => ctl.abort('timeout'), timeoutMs)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body,
        signal: ctl.signal,
      })
      const text = await res.text()
      if (!res.ok) throw httpError(res.status, text, res.headers.get('retry-after'))
      try {
        return JSON.parse(text)
      } catch {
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
      detail = JSON.parse(text)?.error?.message ?? text
    } catch {}
    const e =
      status === 401 || status === 403 ? new LlmError('auth', detail, status)
      : status === 402 ? new LlmError('balance', detail, status)
      : status === 429 ? new LlmError('rate', detail, status)
      : status >= 500 ? new LlmError('server', detail, status)
      : /context|too long|maximum.*tokens|token limit/i.test(detail) ? new LlmError('context', detail, status)
      : new LlmError('bad_request', detail, status)
    if (retryAfter && Number(retryAfter) > 0) (e as LlmError & { waitMs?: number }).waitMs = Math.min(30_000, Number(retryAfter) * 1000)
    return e
  }

  const endpoint = (baseUrl: string) => baseUrl.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '') + '/chat/completions'

  const llm: CoreLlm = {
    hasKey: () => !!app.config.get().provider.apiKey,
    body(r) {
      const c = app.config.get().provider
      return buildBody(r, r.model ?? c.model, c.vision)
    },
    async chat(r: CoreLlmRequest) {
      const c = app.config.get().provider
      if (!c.apiKey) throw new LlmError('no_key')
      const model = r.model ?? c.model
      const body = buildBody(r, model, c.vision)
      const est = rawCount(r.messages) + (r.tools ? rawTextTokens(JSON.stringify(r.tools)) : 0)
      const t0 = Date.now()
      const waits = [1000, 3000, 7000, 15000]
      for (let attempt = 0; ; attempt++) {
        try {
          const j = await once(endpoint(c.baseUrl), c.apiKey, body, r.signal, r.timeoutMs ?? 240_000)
          const choice = j?.choices?.[0]
          if (!choice?.message) throw new LlmError('server', '返回里没有回复')
          const u = j.usage ?? {}
          const prompt = u.prompt_tokens ?? 0
          const hit = u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0
          const usage: LlmUsage = { prompt, completion: u.completion_tokens ?? 0, cacheHit: hit, cacheMiss: u.prompt_cache_miss_tokens ?? Math.max(0, prompt - hit) }
          insertUsage.run(Date.now(), r.purpose, model, usage.prompt, usage.completion, usage.cacheHit, usage.cacheMiss, Date.now() - t0, est)
          if (prompt > 200 && est > 200) {
            calib = Math.min(2, Math.max(0.5, calib * 0.8 + (prompt / est) * 0.2))
            kvSet(app.db, 'llm.calib', calib.toFixed(4))
          }
          const message = normalize(choice.message)
          return { message, usage, finish: choice.finish_reason ?? 'stop', thinking: message.reasoning_content || undefined }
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
    async testKey(p) {
      const key = p.apiKey || app.config.get().provider.apiKey
      if (!key) return { ok: false, message: MESSAGES.no_key }
      const body = buildBody({ purpose: 'test', messages: [{ role: 'user', content: '你好' }], maxTokens: 1 }, p.model, false)
      try {
        await once(endpoint(p.baseUrl), key, body, undefined, 30_000)
        return { ok: true, message: '连上了，key 可以用 ✓' }
      } catch (e) {
        const err = e as LlmError
        return { ok: false, message: err.code === 'bad_request' && /model/i.test(err.detail ?? '') ? `模型名可能不对：${err.detail?.slice(0, 120)}` : err.message }
      }
    },
    async listModels(p) {
      return { models: PROVIDERS[p.providerId]?.models ?? [], source: 'preset' }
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

/** Reserve (reply + compaction room) and the verbatim tail kept by compaction scale with the window, within sane bounds. */
export function contextShape(max: number) {
  return {
    reserveTokens: Math.round(Math.min(24_000, Math.max(3_000, max * 0.094))),
    keepRecentTokens: Math.round(Math.min(32_000, Math.max(2_500, max * 0.125))),
  }
}

/** The assistant message exactly as we will send it back later. */
function normalize(m: any): LlmMessage {
  const out: LlmMessage = { role: 'assistant', content: typeof m.content === 'string' ? m.content : null }
  if (Array.isArray(m.tool_calls) && m.tool_calls.length)
    out.tool_calls = m.tool_calls.map((c: any, i: number) => ({
      id: String(c.id || `call_${i}`),
      type: 'function' as const,
      function: { name: String(c.function?.name ?? ''), arguments: typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {}) },
    }))
  else if (out.content === null) out.content = ''
  if (typeof m.reasoning_content === 'string') out.reasoning_content = m.reasoning_content
  return out
}
