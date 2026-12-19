import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface, type Interface as ReadlineInterface } from 'node:readline'
import { t } from '../i18n/index.ts'
import type { App, McpServerConfig, Tool, ToolResult } from '../types.ts'
import { HEADER_NAME, isMasked, maskMcpServer } from '../core/config.ts'
import { sameOrigin } from '../core/providers.ts'
import { SettingsError, updateSettings } from '../core/settings.ts'
import { cleanEnv } from './command.ts'
import { clip, errText, expandHome, workspaceDir } from './util.ts'

const INIT_TIMEOUT_MS = 15_000
const CALL_TIMEOUT_MS = 60_000
const MAX_MCP_OUT = 20_000
const PROTOCOL_VERSION = '2025-03-26'

export class McpApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface McpToolInfo {
  name: string
  regName: string
  description: string
}

export interface McpServerStatus {
  id: string
  name: string
  transport: 'stdio' | 'http'
  enabled: boolean
  state: 'off' | 'connecting' | 'ok' | 'error'
  error?: string
  tools: McpToolInfo[]
  config: McpServerConfig
}

export interface McpTestResult {
  ok: boolean
  message: string
  tools: McpToolInfo[]
}

export interface McpManager {
  start(): void
  reload(force?: boolean): Promise<void>
  stop(): void
  status(): McpServerStatus[]
  testServer(cfg: McpServerConfig): Promise<McpTestResult>
}

interface RawMcpTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

interface RpcClient {
  connect(): Promise<RawMcpTool[]>
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult>
  stop(): void
}

const safePart = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '') || 'tool'

/** Safe tool name registered into app.tools: `mcp__<serverId>__<toolName>`, restricted to `[a-zA-Z0-9_-]`. */
export function mcpToolName(serverId: string, toolName: string): string {
  const prefix = `mcp__${safePart(serverId).slice(0, 24)}__`
  const rest = safePart(toolName).slice(0, Math.max(8, 64 - prefix.length))
  return prefix + rest
}

function sanitizeHttpHeaders(extra?: Record<string, string>, sessionId?: string): Record<string, string> {
  const h: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  const blocked = new Set(['content-type', 'accept', 'content-length', 'host', 'transfer-encoding', 'connection'])
  if (extra) {
    for (const [rawK, rawV] of Object.entries(extra)) {
      const k = rawK.trim()
      if (!k || !HEADER_NAME.test(k) || typeof rawV !== 'string' || isMasked(rawV)) continue
      const lower = k.toLowerCase()
      if (blocked.has(lower)) continue
      const val = rawV.replace(/[\r\n\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, ' ').trim().replace(/\{\{uuid\}\}/gi, () => randomUUID())
      if (!val || /[^\x20-\x7e\x80-\xff]/.test(val)) continue
      for (const existing of Object.keys(h)) if (existing.toLowerCase() === lower) delete h[existing]
      h[k] = val
    }
  }
  if (sessionId) h['mcp-session-id'] = sessionId
  return h
}

function formatCallResult(res: any): ToolResult {
  const blocks: any[] = Array.isArray(res?.content) ? res.content : []
  const parts: string[] = []
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
    else if (b.type === 'resource' && b.resource && typeof b.resource.text === 'string') parts.push(b.resource.text)
    else if (b.type === 'image') parts.push(t('[图片输出]'))
    else parts.push(JSON.stringify(b))
  }
  if (!parts.length && res?.structuredContent !== undefined) parts.push(JSON.stringify(res.structuredContent, null, 2))
  const text = clip(parts.join('\n').trim(), MAX_MCP_OUT)
  if (res?.isError) return { text: text || t('MCP 工具返回了错误。'), isError: true }
  return { text: text || t('（执行完成，没有返回内容）') }
}

async function discoverTools(request: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<any>, notify: (method: string, params?: Record<string, unknown>) => Promise<void> | void): Promise<RawMcpTool[]> {
  await request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'OpenFish', version: '0.3.1' },
  }, INIT_TIMEOUT_MS)
  await notify('notifications/initialized')
  const out: RawMcpTool[] = []
  let cursor: string | undefined
  for (let page = 0; page < 5; page++) {
    const res = await request('tools/list', cursor ? { cursor } : {}, INIT_TIMEOUT_MS)
    const list: any[] = Array.isArray(res?.tools) ? res.tools : []
    for (const item of list) {
      if (!item || typeof item.name !== 'string' || !item.name.trim()) continue
      out.push({
        name: item.name.trim(),
        description: typeof item.description === 'string' ? item.description.trim() : undefined,
        inputSchema: item.inputSchema && typeof item.inputSchema === 'object' && !Array.isArray(item.inputSchema) ? item.inputSchema : undefined,
      })
      if (out.length >= 200) return out
    }
    if (typeof res?.nextCursor === 'string' && res.nextCursor && res.nextCursor !== cursor) cursor = res.nextCursor
    else break
  }
  return out
}

function createStdioClient(cfg: McpServerConfig, defaultCwd: () => string): RpcClient {
  let child: ChildProcess | null = null
  let rl: ReadlineInterface | null = null
  let nextId = 1
  let stopped = false
  let stderrTail = ''
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; cleanup?: () => void }>()

  const rejectAll = (why: string) => {
    for (const [, p] of pending) {
      clearTimeout(p.timer)
      p.cleanup?.()
      p.reject(new Error(why))
    }
    pending.clear()
  }

  const stop = () => {
    stopped = true
    rejectAll(t('MCP 服务已停止'))
    try { rl?.close() } catch {}
    rl = null
    const proc = child
    child = null
    if (proc) {
      try { proc.stdin?.end() } catch {}
      try { proc.kill('SIGTERM') } catch {}
      setTimeout(() => {
        try { if (proc.exitCode === null) proc.kill('SIGKILL') } catch {}
      }, 1500).unref()
    }
  }

  const sendLine = (msg: Record<string, unknown>) => {
    if (!child?.stdin || child.exitCode !== null || child.killed) throw new Error(t('MCP 进程没有运行'))
    child.stdin.write(JSON.stringify(msg) + '\n')
  }

  const request = (method: string, params?: Record<string, unknown>, timeoutMs = CALL_TIMEOUT_MS, signal?: AbortSignal) =>
    new Promise<any>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error(t('被叫停了')))
      const id = nextId++
      const onAbort = () => {
        const cur = pending.get(id)
        if (!cur) return
        pending.delete(id)
        clearTimeout(cur.timer)
        try { sendLine({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } }) } catch {}
        reject(new Error(t('被叫停了')))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const cleanup = () => signal?.removeEventListener('abort', onAbort)
      const timer = setTimeout(() => {
        pending.delete(id)
        cleanup()
        reject(new Error(t('等待 MCP 服务响应超时（{method}）', { method })))
      }, timeoutMs)
      timer.unref?.()
      pending.set(id, { resolve, reject, timer, cleanup })
      try {
        sendLine({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })
      } catch (e) {
        pending.delete(id)
        clearTimeout(timer)
        cleanup()
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })

  const notify = (method: string, params?: Record<string, unknown>) => {
    sendLine({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })
  }

  const spawnProcess = () => {
    const rawCmd = (cfg.command ?? '').trim()
    if (!rawCmd) throw new Error(t('没有填启动命令'))
    const win = process.platform === 'win32'
    const cmd = win && /^(npx|npm|pnpm|yarn|uvx)$/i.test(rawCmd) ? `${rawCmd}.cmd` : rawCmd
    const cwd = cfg.cwd?.trim() ? expandHome(cfg.cwd.trim()) : defaultCwd()
    const env = { ...cleanEnv(), ...(cfg.env ?? {}) }
    stderrTail = ''
    stopped = false
    const proc = spawn(cmd, cfg.args ?? [], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    child = proc
    proc.stderr?.on('data', (b: Buffer) => {
      stderrTail = (stderrTail + b.toString('utf8')).slice(-1500)
    })
    proc.on('error', (err) => {
      if (child === proc) child = null
      rejectAll(t('启动失败：{msg}', { msg: err.message }))
    })
    proc.on('close', (code) => {
      if (child === proc) child = null
      const tail = stderrTail.trim()
      if (!stopped) rejectAll(tail ? t('进程退出了（退出码 {code}）：{why}', { code: String(code ?? '?'), why: tail.slice(0, 240) }) : t('进程退出了（退出码 {code}）', { code: String(code ?? '?') }))
    })
    rl = createInterface({ input: proc.stdout!, crlfDelay: Infinity })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return
      let parsed: any
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        return
      }
      const items = Array.isArray(parsed) ? parsed : [parsed]
      for (const msg of items) {
        if (!msg || typeof msg !== 'object' || msg.id === undefined || msg.id === null) continue
        const p = pending.get(Number(msg.id))
        if (!p) continue
        pending.delete(Number(msg.id))
        clearTimeout(p.timer)
        p.cleanup?.()
        if (msg.error) p.reject(new Error(String(msg.error?.message ?? JSON.stringify(msg.error))))
        else p.resolve(msg.result)
      }
    })
  }

  return {
    async connect() {
      stop()
      spawnProcess()
      return await discoverTools((m, p, ms) => request(m, p, ms), notify)
    },
    async callTool(name, args, signal) {
      if (!child || child.exitCode !== null) {
        spawnProcess()
        await discoverTools((m, p, ms) => request(m, p, ms), notify)
      }
      const res = await request('tools/call', { name, arguments: args }, CALL_TIMEOUT_MS, signal)
      return formatCallResult(res)
    },
    stop,
  }
}

function parseSseEvent(block: string): any[] {
  const dataLines: string[] = []
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''))
  }
  if (!dataLines.length) return []
  try {
    const j = JSON.parse(dataLines.join('\n'))
    return Array.isArray(j) ? j : [j]
  } catch {
    return []
  }
}

function createHttpClient(cfg: McpServerConfig): RpcClient {
  let sessionId = ''
  let nextId = 1
  let ready = false
  const active = new Set<AbortController>()

  const stop = () => {
    ready = false
    sessionId = ''
    for (const ctl of active) ctl.abort()
    active.clear()
  }

  const sendRpc = async (msg: Record<string, unknown>, reqId: number | null, timeoutMs: number, signal?: AbortSignal): Promise<any> => {
    const url = (cfg.url ?? '').trim()
    if (!url) throw new Error(t('没有填服务地址'))
    const ctl = new AbortController()
    active.add(ctl)
    const onAbort = () => ctl.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => ctl.abort('timeout'), timeoutMs)
    timer.unref?.()
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: sanitizeHttpHeaders(cfg.headers, sessionId || undefined),
        body: JSON.stringify(msg),
        signal: ctl.signal,
      })
      const sid = res.headers.get('mcp-session-id')
      if (sid) sessionId = sid
      if (reqId === null) {
        if (!res.ok) {
          const errBody = (await res.text().catch(() => '')).slice(0, 200)
          throw Object.assign(new Error(t('HTTP {status}：{why}', { status: res.status, why: errBody || res.statusText })), { httpStatus: res.status })
        }
        try { await res.body?.cancel() } catch {}
        return null
      }
      if (!res.ok) {
        const errBody = (await res.text().catch(() => '')).slice(0, 240)
        throw Object.assign(new Error(t('HTTP {status}：{why}', { status: res.status, why: errBody || res.statusText })), { httpStatus: res.status })
      }
      const ct = (res.headers.get('content-type') ?? '').toLowerCase()
      if (ct.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buf = ''
        const checkMsg = (item: any) => item && typeof item === 'object' && Number(item.id) === reqId
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (value) buf += decoder.decode(value, { stream: true })
            let sep: RegExpExecArray | null
            const re = /\r?\n\r?\n/
            while ((sep = re.exec(buf)) !== null) {
              const block = buf.slice(0, sep.index)
              buf = buf.slice(sep.index + sep[0].length)
              const found = parseSseEvent(block).find(checkMsg)
              if (found) {
                await reader.cancel().catch(() => {})
                if (found.error) throw new Error(String(found.error?.message ?? JSON.stringify(found.error)))
                return found.result
              }
            }
            if (done) {
              buf += decoder.decode()
              if (buf.trim()) {
                const found = parseSseEvent(buf).find(checkMsg)
                if (found) {
                  if (found.error) throw new Error(String(found.error?.message ?? JSON.stringify(found.error)))
                  return found.result
                }
              }
              break
            }
          }
        } finally {
          reader.releaseLock()
        }
        throw new Error(t('MCP 服务返回的事件流里没有响应结果'))
      }
      const text = await res.text()
      const trimmed = text.trim()
      if (trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
        for (const block of trimmed.split(/\r?\n\r?\n/)) {
          const found = parseSseEvent(block).find((x) => x && Number(x.id) === reqId)
          if (found) {
            if (found.error) throw new Error(String(found.error?.message ?? JSON.stringify(found.error)))
            return found.result
          }
        }
      }
      let parsed: any
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        throw new Error(t('MCP 服务返回的不是合法 JSON'))
      }
      const item = Array.isArray(parsed) ? parsed.find((x) => x && Number(x.id) === reqId) : parsed
      if (!item) throw new Error(t('MCP 服务返回里没有匹配的响应'))
      if (item.error) throw new Error(String(item.error?.message ?? JSON.stringify(item.error)))
      return item.result
    } catch (e) {
      if (signal?.aborted) throw new Error(t('被叫停了'))
      if (ctl.signal.aborted) throw new Error(t('连接 MCP 服务超时'))
      throw e instanceof Error ? e : new Error(String(e))
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      active.delete(ctl)
    }
  }

  const request = (method: string, params?: Record<string, unknown>, timeoutMs = CALL_TIMEOUT_MS, signal?: AbortSignal) => {
    const id = nextId++
    return sendRpc({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }, id, timeoutMs, signal)
  }
  const notify = async (method: string, params?: Record<string, unknown>) => {
    await sendRpc({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }, null, INIT_TIMEOUT_MS)
  }

  return {
    async connect() {
      sessionId = ''
      const tools = await discoverTools((m, p, ms) => request(m, p, ms), notify)
      ready = true
      return tools
    },
    async callTool(name, args, signal) {
      if (!ready) {
        sessionId = ''
        await discoverTools((m, p, ms) => request(m, p, ms), notify)
        ready = true
      }
      try {
        const res = await request('tools/call', { name, arguments: args }, CALL_TIMEOUT_MS, signal)
        return formatCallResult(res)
      } catch (e) {
        if ((e as { httpStatus?: number })?.httpStatus === 404 && sessionId) {
          // Streamable HTTP session expired: re-initialize once
          sessionId = ''
          await discoverTools((m, p, ms) => request(m, p, ms), notify)
          ready = true
          const res = await request('tools/call', { name, arguments: args }, CALL_TIMEOUT_MS, signal)
          return formatCallResult(res)
        }
        throw e
      }
    },
    stop,
  }
}

interface Entry {
  cfg: McpServerConfig
  cfgJson: string
  client: RpcClient
  state: 'off' | 'connecting' | 'ok' | 'error'
  error?: string
  rawTools: RawMcpTool[]
}

interface Attached {
  app: App
  registered: Set<string>
}

interface Pool {
  entries: Map<string, Entry>
  attached: Set<Attached>
  reloading: Promise<void> | null
}

const pools = new WeakMap<object, Pool>()
function poolOf(app: App): Pool {
  const key = (app.hub as object | undefined) ?? app
  let p = pools.get(key)
  if (!p) {
    p = { entries: new Map(), attached: new Set(), reloading: null }
    pools.set(key, p)
  }
  return p
}

function buildTool(cfg: McpServerConfig, raw: RawMcpTool, entry: Entry): Tool {
  const regName = mcpToolName(cfg.id, raw.name)
  const displayName = `${cfg.name} / ${raw.name}`
  const schema = raw.inputSchema && typeof raw.inputSchema === 'object' ? { type: 'object', ...raw.inputSchema } : { type: 'object', properties: {} }
  return {
    name: regName,
    description: `[MCP: ${cfg.name}] ${raw.description || raw.name}`,
    parameters: schema,
    label: () => t('MCP：{name}', { name: displayName }),
    approval(args, app2) {
      if (app2.config.get().tools.approval === 'auto') return null
      const argStr = args && typeof args === 'object' && Object.keys(args).length ? JSON.stringify(args, null, 2).slice(0, 600) : t('（无参数）')
      return {
        title: t('想调用 MCP 工具：{name}', { name: displayName }),
        detail: t('服务：{server}\n工具：{tool}', { server: `${cfg.name} (${cfg.transport === 'stdio' ? cfg.command : cfg.url})`, tool: raw.name }) + '\n\n' + argStr,
        risk: 'outside',
      }
    },
    async run(args, c) {
      return await entry.client.callTool(raw.name, (args ?? {}) as Record<string, unknown>, c.signal)
    },
  }
}

function syncToolsToApp(att: Attached, entries: Map<string, Entry>) {
  const reg = att.app.tools as App['tools'] & { unregister?: (name: string) => void }
  const nextNames = new Set<string>()
  for (const entry of entries.values()) {
    if (!entry.cfg.enabled || entry.state !== 'ok') continue
    for (const raw of entry.rawTools) {
      const tool = buildTool(entry.cfg, raw, entry)
      nextNames.add(tool.name)
      reg.register(tool)
    }
  }
  for (const old of att.registered) {
    if (!nextNames.has(old)) reg.unregister?.(old)
  }
  att.registered = nextNames
}

export function createMcpManager(app: App): McpManager {
  const att: Attached = { app, registered: new Set() }

  const makeClient = (cfg: McpServerConfig): RpcClient =>
    cfg.transport === 'stdio' ? createStdioClient(cfg, () => workspaceDir(app)) : createHttpClient(cfg)

  const syncAll = (pool: Pool) => {
    for (const a of pool.attached) syncToolsToApp(a, pool.entries)
  }

  const doReload = async (pool: Pool, force = false) => {
    const list = app.config.get().tools.mcpServers ?? []
    const wanted = new Map(list.map((s) => [s.id, s]))
    for (const [id, entry] of [...pool.entries]) {
      const next = wanted.get(id)
      if (!next || !next.enabled || JSON.stringify(next) !== entry.cfgJson || (force && entry.state === 'error')) {
        entry.client.stop()
        pool.entries.delete(id)
      }
    }
    syncAll(pool)
    const tasks: Promise<void>[] = []
    for (const cfg of list) {
      if (!cfg.enabled || pool.entries.has(cfg.id)) continue
      const entry: Entry = {
        cfg,
        cfgJson: JSON.stringify(cfg),
        client: makeClient(cfg),
        state: 'connecting',
        rawTools: [],
      }
      pool.entries.set(cfg.id, entry)
      tasks.push(
        entry.client
          .connect()
          .then((tools) => {
            if (pool.entries.get(cfg.id) !== entry) return
            entry.rawTools = tools
            entry.state = 'ok'
            delete entry.error
            syncAll(pool)
          })
          .catch((e) => {
            if (pool.entries.get(cfg.id) !== entry) return
            entry.state = 'error'
            entry.error = errText(e).slice(0, 240)
            entry.client.stop()
            app.log('mcp', `连接 MCP 服务 ${cfg.name} (${cfg.id}) 失败`, entry.error)
            syncAll(pool)
          }),
      )
    }
    if (tasks.length) await Promise.allSettled(tasks)
  }

  const mgr: McpManager = {
    start() {
      const pool = poolOf(app)
      pool.attached.add(att)
      syncToolsToApp(att, pool.entries)
      const list = app.config.get().tools.mcpServers ?? []
      if (list.some((s) => s.enabled)) void mgr.reload()
    },
    async reload(force = false) {
      const pool = poolOf(app)
      pool.attached.add(att)
      const run = (pool.reloading ?? Promise.resolve()).then(() => doReload(pool, force))
      pool.reloading = run.catch(() => {})
      await run
    },
    stop() {
      const pool = poolOf(app)
      pool.attached.delete(att)
      const reg = app.tools as App['tools'] & { unregister?: (name: string) => void }
      for (const old of att.registered) reg.unregister?.(old)
      att.registered.clear()
      if (pool.attached.size === 0) {
        for (const entry of pool.entries.values()) entry.client.stop()
        pool.entries.clear()
      }
    },
    status(): McpServerStatus[] {
      const pool = poolOf(app)
      const list = app.config.get().tools.mcpServers ?? []
      return list.map((s) => {
        const entry = pool.entries.get(s.id)
        const tools: McpToolInfo[] = (entry?.rawTools ?? []).map((raw) => ({
          name: raw.name,
          regName: mcpToolName(s.id, raw.name),
          description: raw.description ?? '',
        }))
        return {
          id: s.id,
          name: s.name,
          transport: s.transport,
          enabled: s.enabled,
          state: !s.enabled ? 'off' : (entry?.state ?? 'off'),
          ...(entry?.error ? { error: entry.error } : {}),
          tools,
          config: maskMcpServer(s),
        }
      })
    },
    async testServer(rawCfg: McpServerConfig): Promise<McpTestResult> {
      const existing = (app.config.get().tools.mcpServers ?? []).find((x) => x.id === rawCfg.id)
      const cfg = unmaskMcpSecrets(rawCfg, existing)
      const client = makeClient(cfg)
      try {
        const rawTools = await client.connect()
        const tools: McpToolInfo[] = rawTools.map((raw) => ({
          name: raw.name,
          regName: mcpToolName(cfg.id || 'mcp', raw.name),
          description: raw.description ?? '',
        }))
        return { ok: true, message: t('连上了，发现 {n} 个工具', { n: tools.length }), tools }
      } catch (e) {
        return { ok: false, message: errText(e).slice(0, 240), tools: [] }
      } finally {
        client.stop()
      }
    },
  }
  return mgr
}

function unmaskMcpSecrets(cfg: McpServerConfig, existing?: McpServerConfig): McpServerConfig {
  const out: McpServerConfig = { ...cfg }
  if (cfg.env) {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(cfg.env)) {
      if (isMasked(v)) {
        if (existing?.env?.[k]) env[k] = existing.env[k]
      } else env[k] = v
    }
    out.env = env
  }
  if (cfg.headers) {
    const sameHost = !!existing?.url && !!cfg.url && sameOrigin(cfg.url, existing.url)
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(cfg.headers)) {
      if (isMasked(v)) {
        if (sameHost && existing?.headers?.[k]) headers[k] = existing.headers[k]
      } else headers[k] = v
    }
    out.headers = headers
  }
  return out
}

function makeServerId(rawId: unknown, rawName: unknown, existing: McpServerConfig[]): string {
  if (typeof rawId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(rawId.trim())) return rawId.trim()
  const base = safePart(typeof rawName === 'string' ? rawName : 'mcp').toLowerCase().slice(0, 32) || 'mcp'
  const ids = new Set(existing.map((s) => s.id))
  if (!ids.has(base)) return base
  for (let i = 2; ; i++) if (!ids.has(`${base}-${i}`)) return `${base}-${i}`
}

/**
 * HTTP handler for `/api/mcp` routes. Wire into `src/core/server.ts` with:
 * `const out = await handleMcpApi(pet(), { method: m, seg: seg.slice(2).map(decodeURIComponent), body })`
 */
export async function handleMcpApi(
  app: App,
  r: { method: string; seg: string[]; body: any },
): Promise<unknown> {
  const mgr = (app.tools as App['tools'] & { mcp?: McpManager }).mcp ?? createMcpManager(app)
  const m = r.method
  const [sub] = r.seg
  if (r.seg.length === 0 && m === 'GET') return { servers: mgr.status() }
  if (r.seg.length === 1 && sub === 'test' && m === 'POST') {
    const b = r.body ?? {}
    if (!b || typeof b !== 'object') throw new McpApiError(400, t('请求格式不对'))
    const transport = b.transport === 'http' ? 'http' : 'stdio'
    const cfg: McpServerConfig = {
      id: typeof b.id === 'string' && b.id.trim() ? b.id.trim() : 'test',
      name: typeof b.name === 'string' && b.name.trim() ? b.name.trim() : 'MCP',
      transport,
      enabled: true,
      ...(transport === 'stdio'
        ? {
            command: typeof b.command === 'string' ? b.command : '',
            args: Array.isArray(b.args) ? b.args.filter((x: unknown): x is string => typeof x === 'string') : [],
            ...(b.cwd && typeof b.cwd === 'string' ? { cwd: b.cwd } : {}),
            ...(b.env && typeof b.env === 'object' && !Array.isArray(b.env) ? { env: b.env } : {}),
          }
        : {
            url: typeof b.url === 'string' ? b.url : '',
            ...(b.headers && typeof b.headers === 'object' && !Array.isArray(b.headers) ? { headers: b.headers } : {}),
          }),
    }
    return await mgr.testServer(cfg)
  }
  if (r.seg.length === 1 && sub === 'reload' && m === 'POST') {
    await mgr.reload(true)
    return { servers: mgr.status() }
  }
  const applyList = async (next: unknown[]) => {
    try {
      await updateSettings(app, { tools: { mcpServers: next } })
    } catch (e) {
      if (e instanceof SettingsError) throw new McpApiError(400, e.message)
      throw e
    }
    return { servers: mgr.status() }
  }
  if (r.seg.length === 0 && m === 'POST') {
    const b = r.body ?? {}
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new McpApiError(400, t('请求格式不对'))
    const cur = app.config.get().tools.mcpServers ?? []
    const id = makeServerId(b.id, b.name, cur)
    const idx = cur.findIndex((s) => s.id === id)
    const item = { ...(idx >= 0 ? cur[idx] : {}), ...b, id, enabled: typeof b.enabled === 'boolean' ? b.enabled : true }
    const next = idx >= 0 ? cur.map((s, i) => (i === idx ? item : s)) : [...cur, item]
    return await applyList(next)
  }
  if (r.seg.length === 1 && sub && sub !== 'test' && sub !== 'reload') {
    const cur = app.config.get().tools.mcpServers ?? []
    const idx = cur.findIndex((s) => s.id === sub)
    if (m === 'DELETE') {
      if (idx < 0) throw new McpApiError(404, t('没有找到这个 MCP 服务'))
      return await applyList(cur.filter((s) => s.id !== sub))
    }
    if (m === 'PUT' || m === 'PATCH') {
      const b = r.body ?? {}
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new McpApiError(400, t('请求格式不对'))
      if (idx < 0 && m === 'PATCH') throw new McpApiError(404, t('没有找到这个 MCP 服务'))
      const item = { ...(idx >= 0 ? cur[idx] : {}), ...b, id: sub }
      const next = idx >= 0 ? cur.map((s, i) => (i === idx ? item : s)) : [...cur, item]
      return await applyList(next)
    }
  }
  return undefined
}
