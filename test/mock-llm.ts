// A local OpenAI-compatible server that acts like a small DeepSeek chat model, for tests and offline play.
// Run: npm run mock  (prints how to point OpenFish at it)
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

type Msg = { role: string; content: any; tool_calls?: any[]; tool_call_id?: string; reasoning_content?: string }
type Tool = { type: string; function: { name: string; description?: string; parameters?: any } }
export interface MockOptions { port?: number; host?: string; ctxLimit?: number; delayMs?: number; quiet?: boolean }
export interface MockServer {
  url: string // base URL to put in OpenFish config, e.g. http://127.0.0.1:5299
  port: number
  requests: { body: any; raw: string; hit: number; prompt: number }[]
  /** every credential that reached this server (Authorization or x-api-key), for key-isolation tests */
  keys: string[]
  /** The next `times` requests fail with this HTTP status (and an OpenAI-style error body). */
  failNext(status: number, times?: number, message?: string): void
  close(): Promise<void>
}

const tok = (s: string) => Math.ceil(s.length / 2)
const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 12)

function textOf(content: any): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((p) => (p.type === 'text' ? p.text : '')).join('')
  return ''
}
const imagesOf = (content: any) => (Array.isArray(content) ? content.filter((p) => p.type === 'image_url').length : 0)
// What the user actually typed: drop note blocks such as <备注>…</备注> that the harness appends.
const userWords = (s: string) => s.replace(/<([^>\s]+)>[\s\S]*?<\/\1>/g, '').trim()

/** Rendering used for token counts and prefix matching: system, tools, then the rest, like DeepSeek's template. */
function render(body: any): string {
  const msgs: Msg[] = body.messages ?? []
  const one = (m: Msg) =>
    JSON.stringify({ ...m, content: Array.isArray(m.content) ? m.content.map((p: any) => (p.type === 'image_url' ? { img: sha(p.image_url?.url ?? '') } : p)) : m.content })
  let i = 0
  let out = ''
  while (i < msgs.length && msgs[i].role === 'system') out += one(msgs[i++])
  out += JSON.stringify(body.tools ?? [])
  for (; i < msgs.length; i++) out += one(msgs[i])
  return out
}
function lcp(a: string, b: string) {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++
  return i
}
const pick = <T>(arr: T[], seed: string) => arr[parseInt(sha(seed).slice(0, 6), 16) % arr.length]

function validate(body: any): string | null {
  const msgs: Msg[] = body.messages
  if (!Array.isArray(msgs) || !msgs.length) return 'messages must be a non-empty array'
  let open: string[] = []
  for (const m of msgs) {
    if (!['system', 'user', 'assistant', 'tool'].includes(m.role)) return `unknown role ${m.role}`
    if (m.role === 'tool') {
      if (!open.includes(m.tool_call_id!)) return "Messages with role 'tool' must be a response to a preceding message with 'tool_calls'"
      open = open.filter((x) => x !== m.tool_call_id)
      continue
    }
    if (open.length) return `An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'. (insufficient tool messages following tool_calls message)`
    if (m.role === 'assistant') {
      if (m.tool_calls?.length) open = m.tool_calls.map((c) => c.id)
      else if (typeof m.content !== 'string') return 'assistant content must be a string'
      // DeepSeek docs: with thinking on and tools present, reasoning_content must be passed back on every assistant message
      if (body.tools?.length && body.thinking?.type !== 'disabled' && typeof m.reasoning_content !== 'string' && flavourOf(String(body.model ?? '')) === 'deepseek')
        return 'The reasoning_content in the thinking mode must be passed back to the API.'
    }
  }
  if (open.length) return `An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'.`
  return null
}

function argsFor(tool: Tool, words: string): Record<string, unknown> {
  // [mock:args:{"setting":"context_length","value":"512k"}] gives the arguments exactly
  const forced = words.match(/\[mock:args:(\{.*?\})\]/)
  if (forced) try { return JSON.parse(forced[1]) } catch {}
  if (tool.function.name === 'use_skill') return { name: 'openfish-help', file: words.slice(0, 40) } // questions about herself
  const props = tool.function.parameters?.properties ?? {}
  const need = new Set<string>([...(tool.function.parameters?.required ?? []), ...Object.keys(props).filter((k) => /query|path|content|url|text/.test(k))])
  const q = words.replace(/^(帮我|你|麻烦)?(搜一下|搜搜|搜索|查一下|查查|写个文件|写文件|读一下|读文件)[，,：: ]*/, '').slice(0, 40) || '今天的新闻'
  const out: Record<string, unknown> = {}
  for (const k of need) {
    const p = props[k] ?? { type: 'string' }
    if (p.enum) out[k] = p.enum[0]
    else if (p.type === 'number' || p.type === 'integer') out[k] = 5
    else if (p.type === 'boolean') out[k] = false
    else if (p.type === 'array') out[k] = []
    else if (/url/i.test(k)) out[k] = 'https://example.com'
    else if (/path|file|name/i.test(k)) out[k] = 'notes/鱼的笔记.txt'
    else if (/content|body|data/i.test(k)) out[k] = `主人让我写的：${q}\n`
    else out[k] = q
  }
  return out
}

function chooseTool(tools: Tool[], words: string): Tool | null {
  const find = (re: RegExp) => tools.find((t) => re.test(t.function.name)) ?? null
  const forced = words.match(/\[mock:tool:([\w-]+)\]/)
  if (forced) return tools.find((t) => t.function.name === forced[1]) ?? null
  if (/(以前|之前|上次|还记得).*(说|聊|讲)|翻.*聊天记录/.test(words)) return find(/recall|history|archive/)
  if (/上下文|脑容量|腦容量|怎么改|怎麼改|在哪里改|在哪改|你的设置|context length|how do i change/i.test(words)) return find(/^use_skill$/)
  if (/搜一下|搜搜|搜索|查一下|查查|上网/.test(words)) return find(/^web_search$/) ?? find(/search/)
  if (/写个文件|写文件|写一个文件|存成文件|记到文件/.test(words)) return find(/^write_file$/) ?? find(/write/)
  if (/读一下|读文件|打开文件|看看文件/.test(words)) return find(/^read_file$/) ?? find(/read/)
  if (/有哪些文件|列一下文件/.test(words)) return find(/list/)
  return null
}

/** Plausible JSON for the utility prompts of memory/life/compaction: fill the first JSON example found in the prompt. */
function jsonReply(msgs: Msg[]): string {
  const prompt = msgs.map((m) => textOf(m.content)).join('\n')
  const users = msgs.filter((m) => m.role === 'user').map((m) => userWords(textOf(m.content))).filter(Boolean)
  const said = users.length ? users[users.length - 1].slice(0, 60) : '主人今天来聊天了'
  const example = findJson(msgs.filter((m) => m.role !== 'assistant').map((m) => textOf(m.content)).reverse().join('\n'))
  const fill = (v: any, depth = 0): any => {
    if (Array.isArray(v)) return v.length ? [fill(v[0], depth + 1)] : []
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /^(text|content|fact|summary|memory|note)$/.test(k) && typeof x === 'string' ? `主人说过：${said}` : fill(x, depth + 1)]))
    return v
  }
  if (example !== undefined) return JSON.stringify(fill(example))
  if (/memories/.test(prompt)) return JSON.stringify({ memories: [{ kind: 'event', text: `主人说过：${said}`, importance: 5 }] })
  if (/facts/.test(prompt)) return JSON.stringify({ facts: [`主人说过：${said}`] })
  return JSON.stringify({ ok: true, text: `主人说过：${said}` })
}
function findJson(s: string): any {
  for (let i = s.indexOf('{'); i >= 0; i = s.indexOf('{', i + 1)) {
    let depth = 0
    for (let j = i; j < s.length; j++) {
      if (s[j] === '{') depth++
      else if (s[j] === '}' && --depth === 0) {
        try {
          return JSON.parse(s.slice(i, j + 1))
        } catch {
          break
        }
      }
    }
  }
  return undefined
}

/** The pet's name from her persona (first system message): 你是「名字」 / 你是「名字」 / You are "Name". */
function petName(msgs: Msg[]): string {
  const sys = msgs.find((m) => m.role === 'system')
  const s = sys ? textOf(sys.content) : ''
  return s.match(/你是「([^」]{1,20})」/)?.[1] ?? s.match(/You(?: are|'re) [“"]([^”"]{1,20})[”"]/)?.[1] ?? ''
}

function chatReply(msgs: Msg[], tools: Tool[]): { content: string; tool_calls?: any[] } {
  const last = msgs[msgs.length - 1]
  const lastText = textOf(last.content)
  if (last.role === 'tool') {
    const t = lastText.replace(/\s+/g, ' ').slice(0, 60)
    if (/没同意|拒绝|denied|没有执行/.test(lastText)) return { content: '好吧//那我不弄了' }
    return { content: `弄好啦//${t}//就是这样` }
  }
  const words = userWords(lastText)
  if (/\[mock:skip\]/.test(lastText) || (/SKIP/.test(lastText) && /\[mock:quiet\]/.test(lastText))) return { content: 'SKIP' }
  // Compaction prompts: summarise the conversation / list facts the summary missed.
  if (/漏掉|遗漏|漏了/.test(words) && /事实|总结/.test(words)) {
    const nums = msgs.flatMap((m) => (m.role === 'user' ? userWords(textOf(m.content)).match(/\d[\d.:：-]*/g) ?? [] : []))
    return { content: nums.length ? nums.slice(0, 5).map((n) => `- 主人提到过数字 ${n}`).join('\n') : '无' }
  }
  if (/总结|摘要|整理/.test(words) && words.length > 40) {
    const lines = msgs.filter((m) => m.role === 'user').map((m) => userWords(textOf(m.content))).filter((s) => s && !/总结|摘要/.test(s))
    return { content: `## 关于主人\n${lines.slice(0, 12).map((l) => `- 主人说：${l.slice(0, 50)}`).join('\n') || '- 没什么特别的'}\n## 还没做完的事\n- 无\n## 心情\n- 挺开心的` }
  }
  const tool = last.role === 'user' ? chooseTool(tools, words) : null
  if (tool) {
    const id = 'call_' + sha(lastText + Date.now() + Math.random())
    return {
      content: pick(['等我查一下', '我看看', '稍等哦', ''], words),
      tool_calls: [{ id, type: 'function', function: { name: tool.function.name, arguments: JSON.stringify(argsFor(tool, words)) } }],
    }
  }
  // several pets share one mock: each answers with the name her persona gives her
  const me = petName(msgs)
  if (me && /你是谁|你叫什么|你的名字|妳是誰|妳叫什麼|你是誰|你叫什麼|who are you|your name/i.test(words)) return { content: /[a-z]/i.test(words) && !/[\u4e00-\u9fff]/.test(words) ? `I'm ${me}//obviously` : `我是${me}呀//这都不记得了？` }
  if (me && /\[mock:name\]/.test(lastText)) return { content: `${me}在呢//怎么啦` }
  // [mock:reply:text] answers exactly this text; {…} stands for […] (e.g. {表情：抱抱} becomes a sticker)
  const exact = lastText.match(/\[mock:reply:([^\]]+)\]/)
  if (exact) return { content: exact[1].replace(/\{/g, '[').replace(/\}/g, ']') }
  const imgs = imagesOf(last.content)
  if (imgs) return { content: `哇//你发的${imgs > 1 ? imgs + '张图' : '图'}我看到了//看起来挺好玩的` }
  if (!words) return { content: pick(['在吗在吗//我刚睡醒', '我刚吃了一大口海苔//好咸', '今天好冷啊//你那边呢'], lastText) }
  if (/[?？吗呢]$/.test(words)) return { content: pick(['嗯……我想想//应该是吧//不过我也不太确定诶', '这个我不知道哎//你查查？', '我觉得不是//但你要是坚持的话也行吧'], words) }
  return { content: pick(['嗯嗯//我在呢', '哈哈哈哈//好的好的', '唔……//我刚在啃海苔//你说啥来着', '真的假的//那你后来呢', '好耶', '哼//才不要'], words) }
}

// ---- provider flavours, picked by model name (see the comments in each check) ----
type Flavour = 'deepseek' | 'openai' | 'kimi' | 'openrouter' | 'gemini'
const flavourOf = (model: string): Flavour =>
  /^gpt-/.test(model) ? 'openai' : /^kimi/.test(model) ? 'kimi' : model.includes('/') ? 'openrouter' : /^gemini/.test(model) ? 'gemini' : 'deepseek'
const sig = (s: string) => 'sig_' + sha('mock-secret' + s)

/** Rules the real providers enforce that our adapters must respect. */
function flavourProblem(f: Flavour, body: any): string | null {
  const msgs: Msg[] = body.messages
  const assistants = msgs.filter((m: any) => m.role === 'assistant')
  if (f === 'openai') {
    if (body.max_tokens !== undefined) return "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."
    if (assistants.some((m: any) => 'reasoning_content' in m || 'reasoning' in m)) return "Additional properties are not allowed ('reasoning_content' was unexpected)"
    if (body.thinking) return "Unrecognized request argument supplied: thinking"
  }
  if (f === 'kimi') {
    if (body.temperature !== undefined) return 'temperature must not be set for this model'
    for (const m of assistants as any[]) if (m.tool_calls?.length && typeof m.reasoning_content !== 'string') return 'reasoning_content is missing in assistant tool call message'
  }
  if (f === 'openrouter') {
    for (const m of assistants as any[])
      if (m.tool_calls?.length && m.reasoning_details && !m.reasoning_details.every((d: any) => d.signature === sig(d.text))) return 'reasoning_details were modified'
      else if (m.tool_calls?.length && String(m.tool_calls[0].id).startsWith('call_or') && !m.reasoning_details) return 'reasoning_details missing for tool call turn'
  }
  if (f === 'gemini') {
    if (assistants.some((m: any) => 'reasoning_content' in m)) return 'Invalid JSON payload received. Unknown name "reasoning_content"'
    for (const m of assistants as any[])
      for (const c of m.tool_calls ?? []) if (String(c.id).startsWith('call_gm') && !c.extra_content?.google?.thought_signature) return 'Function call is missing a thought_signature in functionCall parts.'
  }
  return null
}

/** Anthropic Messages request -> the OpenAI-like messages chatReply understands. */
function fromAnthropic(body: any): Msg[] {
  const out: Msg[] = []
  const sys = Array.isArray(body.system) ? body.system.map((b: any) => b.text).join('\n') : body.system
  if (sys) out.push({ role: 'system', content: sys })
  for (const m of body.messages ?? []) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content
    if (m.role === 'assistant') {
      const calls = blocks.filter((b: any) => b.type === 'tool_use').map((b: any) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) } }))
      out.push({ role: 'assistant', content: blocks.filter((b: any) => b.type === 'text').map((b: any) => b.text).join(''), ...(calls.length ? { tool_calls: calls } : {}) })
    } else {
      for (const b of blocks) if (b.type === 'tool_result') out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.content ?? []).map((x: any) => x.text ?? '').join('') })
      const rest = blocks.filter((b: any) => b.type !== 'tool_result').map((b: any) => (b.type === 'image' ? { type: 'image_url', image_url: { url: b.source?.data ?? b.source?.url } } : b))
      if (rest.length) out.push({ role: 'user', content: rest })
    }
  }
  return out
}
function anthropicProblem(body: any, headers: Record<string, any>): string | null {
  if (!headers['anthropic-version']) return 'anthropic-version header is required'
  if (body.temperature !== undefined || body.top_p !== undefined) return 'temperature: not supported on this API version'
  if (typeof body.max_tokens !== 'number') return 'max_tokens: Field required'
  if (/opus-5-5/.test(body.model) && body.thinking && body.thinking.type !== 'adaptive') return 'thinking: this model does not support disabling thinking'
  if (/sonnet-5-5/.test(body.model) && body.thinking?.type === 'disabled') return "thinking.type 'disabled' is not supported for this model; use 'between_tools'"
  if (body.response_format) return 'response_format: Extra inputs are not permitted'
  const msgs = body.messages ?? []
  if (msgs[0]?.role !== 'user') return 'messages: first message must use the "user" role'
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (b.type === 'text' && !b.text) return 'messages: text content blocks must be non-empty'
      if (b.type === 'thinking' && b.signature !== sig(b.thinking)) return 'messages: thinking block signature is invalid (blocks must be passed back unchanged)'
    }
    if (m.role === 'assistant') {
      const uses = (m.content ?? []).filter((b: any) => b.type === 'tool_use').map((b: any) => b.id)
      if (uses.length) {
        const next = msgs[i + 1]
        const got = new Set((next?.content ?? []).filter((b: any) => b.type === 'tool_result').map((b: any) => b.tool_use_id))
        if (!uses.every((id: string) => got.has(id))) return 'messages: tool_use ids were found without tool_result blocks immediately after'
      }
    }
  }
  return null
}

export function startMock(opts: MockOptions = {}): Promise<MockServer> {
  const history: string[] = [] // rendered prompts of earlier requests, for cache simulation
  const failedOnce = new Set<string>()
  let forced: { status: number; times: number; message: string } | null = null
  const requests: MockServer['requests'] = []
  const keys: string[] = []
  const ctxLimit = opts.ctxLimit ?? Number(process.env.MOCK_CTX_LIMIT || 1_000_000)

  const server: Server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const err = (status: number, message: string) => send(status, { error: { message, type: 'invalid_request_error', code: status } })
    const anthropic = async (rq: typeof req, rs: typeof res) => {
      const aerr = (status: number, message: string) => send(status, { type: 'error', error: { type: status === 401 ? 'authentication_error' : 'invalid_request_error', message } })
      const key = rq.headers['x-api-key']
      if (!key || key === 'bad') return aerr(401, 'invalid x-api-key')
      if (rq.headers.authorization) return aerr(400, 'use x-api-key, not Authorization')
      const chunks: Buffer[] = []
      for await (const c of rq) chunks.push(c as Buffer)
      const raw = Buffer.concat(chunks).toString('utf8')
      const body = JSON.parse(raw)
      const problem = anthropicProblem(body, rq.headers)
      if (problem) return aerr(400, problem)
      const msgs = fromAnthropic(body)
      const tools: Tool[] = (body.tools ?? []).map((t: any) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }))
      const prompt = render({ messages: msgs, tools })
      let best = 0
      for (const h of history) best = Math.max(best, lcp(h, prompt))
      history.push(prompt)
      const cached = raw.includes('"cache_control"') ? Math.floor(tok(prompt.slice(0, best)) / 64) * 64 : 0
      const reply = chatReply(msgs, tools)
      const content: any[] = []
      if (body.thinking?.type === 'adaptive' || (!body.thinking && /opus-5-5/.test(body.model))) content.push({ type: 'thinking', thinking: '', signature: sig('') })
      const text = reply.content.replace(/(?<!:)\/\//g, '\n//\n')
      if (text) content.push({ type: 'text', text })
      for (const c of reply.tool_calls ?? []) content.push({ type: 'tool_use', id: 'toolu_' + c.id.slice(5), name: c.function.name, input: JSON.parse(c.function.arguments) })
      const total = tok(prompt)
      requests.push({ body, raw, hit: cached, prompt: total })
      if (rs.destroyed) return
      send(200, {
        id: 'msg_' + sha(raw), type: 'message', role: 'assistant', model: body.model, content,
        stop_reason: reply.tool_calls ? 'tool_use' : 'end_turn',
        usage: { input_tokens: total - cached, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: tok(text) },
      })
    }
    const url = req.url ?? '/'
    const cred = String(req.headers['x-api-key'] ?? req.headers.authorization ?? '').replace(/^Bearer /, '')
    if (cred) keys.push(cred)
    if (req.method === 'GET' && /\/v1\/models(\?|$)/.test(url) && req.headers['x-api-key'] !== undefined) {
      if (req.headers['x-api-key'] === 'bad') return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })
      return send(200, { data: [{ type: 'model', id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', max_input_tokens: 1_000_000, capabilities: { image_input: { supported: true } } }, { type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', max_input_tokens: 1_000_000 }], has_more: false })
    }
    if (req.method === 'GET' && /\/models$/.test(url)) {
      if (req.headers.authorization === 'Bearer bad') return err(401, 'Authentication Fails, Your api key is invalid')
      return send(200, {
        object: 'list',
        data: [
          { id: 'deepseek-flash', object: 'model' }, { id: 'deepseek-v4-pro', object: 'model' },
          { id: 'mock/vision-128k', name: 'Mock Vision', context_length: 128_000, architecture: { input_modalities: ['text', 'image'] } },
          { id: 'text-embedding-3', object: 'model' },
        ],
      })
    }
    if (req.method === 'POST' && /\/v1\/messages$/.test(url)) return anthropic(req, res)
    if (req.method !== 'POST' || !/\/chat\/completions$/.test(url)) return err(404, 'not found')
    const auth = req.headers.authorization ?? ''
    if (!auth.startsWith('Bearer ') || auth === 'Bearer ' || auth === 'Bearer bad') return err(401, 'Authentication Fails, Your api key is invalid')
    if (auth === 'Bearer poor') return err(402, 'Insufficient Balance')
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    let body: any
    try {
      body = JSON.parse(raw)
    } catch {
      return err(400, 'Failed to deserialize the JSON body')
    }
    if (forced && forced.times > 0) {
      forced.times--
      const f = forced
      if (forced.times <= 0) forced = null
      return err(f.status, f.message)
    }
    const flavour = flavourOf(String(body.model ?? ''))
    const problem = validate(body) ?? flavourProblem(flavour, body)
    if (problem) return err(400, problem)
    const msgs: Msg[] = body.messages
    const lastText = textOf(msgs[msgs.length - 1].content)
    const key = sha(raw)
    for (const code of ['429', '500', '503']) {
      if (lastText.includes(`[mock:${code}]`) && !failedOnce.has(key + code)) {
        failedOnce.add(key + code)
        return err(Number(code), code === '429' ? 'Rate Limit Reached' : 'Server Error')
      }
    }
    if (lastText.includes('[mock:401]')) return err(401, 'Authentication Fails')
    if (lastText.includes('[mock:402]')) return err(402, 'Insufficient Balance')
    const prompt = render(body)
    const promptTokens = tok(prompt)
    if (lastText.includes('[mock:ctx]') || promptTokens > ctxLimit)
      return err(400, `This model's maximum context length is ${ctxLimit} tokens. However, you requested ${promptTokens} tokens. Please reduce the length of the messages.`)
    if (lastText.includes('[mock:slow]')) await new Promise((r) => setTimeout(r, 3000))
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs))
    if (res.destroyed) return

    let best = 0
    for (const h of history) best = Math.max(best, lcp(h, prompt))
    const hit = Math.floor(tok(prompt.slice(0, best)) / 64) * 64
    history.push(prompt)
    if (history.length > 200) history.shift()

    const reply = body.response_format?.type === 'json_object' ? { content: jsonReply(msgs) } : chatReply(msgs, body.tools ?? [])
    // real replies put the bubble separator on its own line
    if (body.response_format?.type !== 'json_object') reply.content = reply.content.replace(/(?<!:)\/\//g, '\n//\n')
    const message: any = { role: 'assistant', content: reply.content }
    if (reply.tool_calls) message.tool_calls = reply.tool_calls
    const thought = `嗯，让我想想怎么回比较好……（${sha(raw).slice(0, 6)}）`
    if (flavour === 'deepseek' && (body.thinking ? body.thinking.type === 'enabled' : true)) message.reasoning_content = thought
    if (flavour === 'kimi') message.reasoning_content = thought
    if (flavour === 'openrouter' && body.reasoning?.effort !== 'none') {
      message.reasoning = thought
      message.reasoning_details = [{ type: 'reasoning.text', text: thought, signature: sig(thought), format: 'mock' }]
      for (const c of message.tool_calls ?? []) c.id = 'call_or' + c.id.slice(5)
    }
    if (flavour === 'gemini') for (const c of message.tool_calls ?? []) (c.id = 'call_gm' + c.id.slice(5)), (c.extra_content = { google: { thought_signature: sig(c.id) } })
    const completion = tok(reply.content + JSON.stringify(reply.tool_calls ?? '') + (message.reasoning_content ?? ''))
    requests.push({ body, raw, hit, prompt: promptTokens })
    if (requests.length > 500) requests.shift()
    if (!opts.quiet) console.log(`[mock] ${msgs.length} 条消息，${promptTokens} tokens，命中缓存 ${hit}，回复：${JSON.stringify(reply.content).slice(0, 60)}${reply.tool_calls ? ' +工具 ' + reply.tool_calls[0].function.name : ''}`)
    send(200, {
      id: 'chatcmpl-' + sha(raw + Date.now()),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: body.model,
      choices: [{ index: 0, message, finish_reason: reply.tool_calls ? 'tool_calls' : 'stop' }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completion,
        total_tokens: promptTokens + completion,
        prompt_cache_hit_tokens: hit,
        prompt_cache_miss_tokens: promptTokens - hit,
        prompt_tokens_details: { cached_tokens: hit },
      },
    })
  })
  return new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      ok({
        url: `http://127.0.0.1:${port}`,
        port,
        requests,
        keys,
        failNext(status, times = 1, message = status === 400 ? 'Invalid request' : 'Server Error') {
          forced = { status, times, message }
        },
        close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) }),
      })
    })
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.MOCK_PORT || 5299)
  startMock({ port }).then((m) => {
    console.log(`🐟 假的大模型已经在 ${m.url} 跑起来了（不花钱、不联网）。

在另一个终端里这样启动 OpenFish，就会用这个假模型：
  OPENFISH_BASE_URL=${m.url} OPENFISH_API_KEY=mock OPENFISH_HOME=/tmp/openfish-mock npm start

可以在消息里加这些暗号来模拟各种情况：
  搜一下… / 写个文件… / 读一下…   让它调用工具
  [mock:429] [mock:500]          第一次失败、重试后成功
  [mock:401] [mock:402]          key 错误 / 余额不足
  [mock:ctx]                     上下文超长
  [mock:slow]                    慢 3 秒
  [mock:skip]                    主动消息时回 SKIP
环境变量 MOCK_PORT 改端口，MOCK_CTX_LIMIT 改上下文上限（tokens）。按 Ctrl+C 退出。`)
  })
}
