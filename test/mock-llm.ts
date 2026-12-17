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

function validate(body: any, thinkingOutputs: Set<string>): string | null {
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
      if (body.tools?.length && body.thinking?.type === 'enabled' && !m.reasoning_content && thinkingOutputs.has(sha(JSON.stringify(m.tool_calls ?? m.content))))
        return 'The reasoning_content in the thinking mode must be passed back to the API.'
    }
  }
  if (open.length) return `An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'.`
  return null
}

function argsFor(tool: Tool, words: string): Record<string, unknown> {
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
  const imgs = imagesOf(last.content)
  if (imgs) return { content: `哇//你发的${imgs > 1 ? imgs + '张图' : '图'}我看到了//看起来挺好玩的` }
  if (!words) return { content: pick(['在吗在吗//我刚睡醒', '我刚吃了一大口海苔//好咸', '今天好冷啊//你那边呢'], lastText) }
  if (/[?？吗呢]$/.test(words)) return { content: pick(['嗯……我想想//应该是吧//不过我也不太确定诶', '这个我不知道哎//你查查？', '我觉得不是//但你要是坚持的话也行吧'], words) }
  return { content: pick(['嗯嗯//我在呢', '哈哈哈哈//好的好的', '唔……//我刚在啃海苔//你说啥来着', '真的假的//那你后来呢', '好耶', '哼//才不要'], words) }
}

export function startMock(opts: MockOptions = {}): Promise<MockServer> {
  const history: string[] = [] // rendered prompts of earlier requests, for cache simulation
  const failedOnce = new Set<string>()
  const thinkingOutputs = new Set<string>()
  let forced: { status: number; times: number; message: string } | null = null
  const requests: MockServer['requests'] = []
  const ctxLimit = opts.ctxLimit ?? Number(process.env.MOCK_CTX_LIMIT || 1_000_000)

  const server: Server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const err = (status: number, message: string) => send(status, { error: { message, type: 'invalid_request_error', code: status } })
    const url = req.url ?? '/'
    if (req.method === 'GET' && /\/models$/.test(url)) return send(200, { object: 'list', data: [{ id: 'deepseek-flash', object: 'model' }, { id: 'deepseek-v4-pro', object: 'model' }] })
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
    const problem = validate(body, thinkingOutputs)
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
    const thinking = body.thinking ? body.thinking.type === 'enabled' : true
    if (thinking) {
      message.reasoning_content = '嗯，让我想想怎么回比较好……'
      thinkingOutputs.add(sha(JSON.stringify(reply.tool_calls ?? reply.content)))
    }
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
