import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import qrcode from 'qrcode-generator'
import type { App, Config } from '../types.ts'
import type { CoreAgent } from './agent.ts'
import type { CoreLlm } from './llm.ts'
import { defaultConfig, isMasked, maskedConfig } from './config.ts'
import { SERVER_VERSION } from './version.ts'
import { FileError, MAX_IMAGE_BYTES, readFileRef, saveFile } from './files.ts'
import { PROVIDERS, keySlot, presetList } from './providers.ts'

const WEB_DIST = resolve(fileURLToPath(new URL('../../web/dist', import.meta.url)))
const WEB_PUBLIC = resolve(fileURLToPath(new URL('../../web/public', import.meta.url)))
const THINKING = ['off', 'low', 'medium', 'high']
const THEMES = ['system', 'light', 'dark', 'navy']
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg',
}
const PIN_TTL = 10 * 60_000
const COOKIE = 'of_pair'

class HttpError extends Error {
  status: number
  extra?: object
  constructor(status: number, message: string, extra?: object) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

export function lanAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces()))
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push(a.address)
  const rank = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3)
  return out.sort((a, b) => rank(a) - rank(b))
}

const isLoopback = (a?: string) => !!a && (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || a.startsWith('127.'))
const hostName = (host?: string) => {
  try {
    return new URL(`http://${host}`).hostname
  } catch {
    return ''
  }
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export interface StartedServer { server: Server; port: number; close(): Promise<void> }

export async function startServer(app: App, opts: { port?: number; host?: string } = {}): Promise<StartedServer> {
  const agent = app.agent as CoreAgent
  const llm = app.llm as CoreLlm
  let pairing: { pin: string; exp: number } | null = null
  const fails = new Map<string, number[]>()
  const sse = new Set<ServerResponse>()
  let port = 0

  const unsubscribe = app.bus.on((e) => {
    const line = `data: ${JSON.stringify(e)}\n\n`
    for (const res of sse) res.write(line)
  })
  const heartbeat = setInterval(() => {
    for (const res of sse) res.write(': ping\n\n')
  }, 15_000)
  heartbeat.unref()

  function access(req: IncomingMessage) {
    const host = req.headers.host
    const origin = req.headers.origin
    const sameOrigin = !origin || (() => {
      try {
        return new URL(origin).host === host
      } catch {
        return false
      }
    })()
    const local = isLoopback(req.socket.remoteAddress) && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostName(host)) && sameOrigin
    const token = parseCookies(req.headers.cookie)[COOKIE]
    let paired = false
    if (!local && token && sameOrigin) {
      const h = sha(token)
      const r = app.db.prepare('SELECT token_hash FROM devices WHERE token_hash = ?').get(h)
      if (r) {
        paired = true
        app.db.prepare('UPDATE devices SET last_seen = ? WHERE token_hash = ?').run(Date.now(), h)
      }
    }
    return { local, paired, sameOrigin, ok: local || paired }
  }

  async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
    const len = Number(req.headers['content-length'] || 0)
    if (len > limit) throw new HttpError(413, '内容太大了')
    const chunks: Buffer[] = []
    let n = 0
    for await (const c of req) {
      n += (c as Buffer).length
      if (n > limit) throw new HttpError(413, '内容太大了')
      chunks.push(c as Buffer)
    }
    return Buffer.concat(chunks)
  }
  async function json(req: IncomingMessage): Promise<any> {
    const b = await body(req, 1_000_000)
    if (!b.length) return {}
    try {
      return JSON.parse(b.toString('utf8'))
    } catch {
      throw new HttpError(400, '请求内容不是合法的 JSON')
    }
  }
  const send = (res: ServerResponse, status: number, data: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(data))
  }

  function pairInfo() {
    if (!pairing || pairing.exp < Date.now()) pairing = { pin: String(randomInt(0, 1_000_000)).padStart(6, '0'), exp: Date.now() + PIN_TTL }
    const ip = lanAddresses()[0]
    const lan = app.config.get().server.lan
    const url = ip && lan ? `http://${ip}:${port}/#pair=${pairing.pin}` : null
    let svg = ''
    if (url) {
      const qr = qrcode(0, 'M')
      qr.addData(url)
      qr.make()
      svg = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true })
    }
    return {
      url, pin: pairing.pin, svg, expiresAt: pairing.exp,
      message: !lan ? '「局域网访问」关着，先在设置里打开它' : !ip ? '这台电脑好像没连上局域网' : '用手机扫码，或者在手机上打开地址后输入配对码',
    }
  }

  function tryPair(req: IncomingMessage, res: ServerResponse, pin: unknown) {
    const ip = req.socket.remoteAddress ?? '?'
    const now = Date.now()
    const recent = (k: string) => (fails.get(k) ?? []).filter((t) => now - t < PIN_TTL)
    if (recent(ip).length >= 5 || recent('*').length >= 30) throw new HttpError(429, '试错太多次了，10 分钟后再试')
    const good = pairing && pairing.exp > now && typeof pin === 'string' && pin.length === pairing.pin.length && timingSafeEqual(Buffer.from(pin), Buffer.from(pairing.pin))
    if (!good) {
      fails.set(ip, [...recent(ip), now])
      fails.set('*', [...recent('*'), now])
      throw new HttpError(403, pairing && pairing.exp > now ? '配对码不对' : '配对码过期了，在电脑上重新打开配对页面')
    }
    const token = randomBytes(32).toString('hex')
    app.db.prepare('INSERT INTO devices(token_hash, name, created_at, last_seen) VALUES(?,?,?,?)').run(sha(token), String(req.headers['user-agent'] ?? '').slice(0, 120), now, now)
    res.setHeader('set-cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${3600 * 24 * 365}`)
    app.log('server', `新设备配对成功（${ip}）`)
    send(res, 200, { ok: true })
  }

  /** Only known keys with the same type as the defaults; empty or masked keys mean "unchanged". */
  function cleanSettings(p: any, def: any = defaultConfig(app.home)): any {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return undefined
    const out: any = {}
    for (const [k, v] of Object.entries(p)) {
      if (!(k in def) || k === 'keys') continue
      const d = def[k]
      if (d && typeof d === 'object' && !Array.isArray(d)) {
        const sub = cleanSettings(v, d)
        if (sub && Object.keys(sub).length) out[k] = sub
      } else if (Array.isArray(d) ? Array.isArray(v) && v.every((x) => typeof x === 'string') : typeof v === typeof d) {
        if ((k === 'apiKey' || k === 'searchKey') && (v === '' || isMasked(v))) continue
        if (typeof v === 'number' && !Number.isFinite(v)) continue
        if (k === 'thinking' && !THINKING.includes(v as string)) continue
        if (k === 'theme' && !THEMES.includes(v as string)) continue
        if (k === 'fontScale') {
          out[k] = Math.min(1.6, Math.max(0.7, v as number))
          continue
        }
        out[k] = typeof v === 'string' ? v.trim() : v
      }
    }
    return out
  }

  function needActivity() {
    if (!app.activity) throw new HttpError(503, '电脑操作功能还没装好')
    return app.activity
  }

  /** {providerId, baseUrl?, apiKey?} -> where to ask and with which key. A stored key is only used for its own host. */
  function target(b: any) {
    const c = app.config.get().provider
    const providerId = typeof b.providerId === 'string' && (PROVIDERS[b.providerId] || b.providerId === 'custom') ? b.providerId : c.id
    const baseUrl = String((typeof b.baseUrl === 'string' && b.baseUrl.trim()) || (providerId === c.id ? c.baseUrl : PROVIDERS[providerId]?.baseUrl) || '').trim()
    const typed = typeof b.apiKey === 'string' && b.apiKey.trim() && !isMasked(b.apiKey) ? b.apiKey.trim() : ''
    const apiKey = typed || storedKey(c, providerId, baseUrl)
    return { providerId, baseUrl, apiKey }
  }
  function storedKey(c: Config['provider'], id: string, baseUrl: string) {
    const slot = keySlot(id, baseUrl)
    if (c.keys?.[slot]) return c.keys[slot]
    // a key set only by env var or by an old config: valid for exactly the current provider and URL
    return id === c.id && baseUrl === c.baseUrl ? c.apiKey : ''
  }

  /**
   * Provider changes: model, vision and context limit follow the model. (The key follows provider and host in config.patch.)
   */
  function settingsPatch(before: Config, p: any) {
    const pv = p.provider
    if (pv) {
      const id = typeof pv.id === 'string' && (PROVIDERS[pv.id] || pv.id === 'custom') ? pv.id : before.provider.id
      if (id !== before.provider.id && pv.baseUrl === undefined) pv.baseUrl = PROVIDERS[id]?.baseUrl ?? ''
      pv.id = id
      if (id !== before.provider.id && pv.model === undefined) pv.model = PROVIDERS[id]?.models[0]?.id ?? ''
      if (pv.model !== undefined && pv.model !== before.provider.model) {
        if (pv.utilityModel === undefined) pv.utilityModel = pv.model
        const info = llm.modelInfo(id, pv.model)
        if (pv.vision === undefined && info?.vision !== undefined) pv.vision = info.vision
        const max = info?.contextTokens
        const cur = p.context?.maxTokens ?? before.context.maxTokens
        if (max && cur > max) p.context = { ...p.context, maxTokens: max }
      }
    }
    if (p.context?.maxTokens !== undefined) p.context = { ...p.context, ...contextSizes(p.context.maxTokens, { ...before.provider, ...pv }) }
    return p
  }
  function contextSizes(max: number, prov: Config['provider']) {
    const limit = llm.modelInfo(prov.id, prov.model)?.contextTokens ?? 2_000_000
    const m = Math.round(Math.min(limit, Math.max(16_000, max)))
    return { maxTokens: m, ...llm.contextShape(m) }
  }

  async function avatars(): Promise<{ id: string; url: string; name: string }[]> {
    for (const dir of [WEB_DIST, WEB_PUBLIC]) {
      try {
        const list = JSON.parse(await readFile(join(dir, 'art', 'avatars', 'index.json'), 'utf8'))
        if (Array.isArray(list))
          return list.filter((x) => x && typeof x.id === 'string' && /^[\w-]+$/.test(x.id)).map((x) => ({ id: x.id, name: String(x.name ?? x.id), url: `/art/avatars/${x.id}.webp` }))
      } catch {}
    }
    return []
  }

  function boot(a: { local: boolean }) {
    const c = app.config.get()
    return {
      onboarded: c.onboarded && !!app.life.profile(),
      hasKey: llm.hasKey(),
      profile: app.life.profile(),
      status: app.life.status(),
      config: maskedConfig(c),
      knowledge: app.life.knowledge?.(),
      context: agent.context(),
      approvals: agent.pendingApprovals(),
      local: a.local,
      version: SERVER_VERSION,
    }
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams, a: ReturnType<typeof access>) {
    const m = req.method ?? 'GET'
    if (path === '/api/pair' && m === 'POST') return tryPair(req, res, (await json(req)).pin)
    if (!a.ok) throw new HttpError(401, '这台设备还没配对。在电脑上打开 OpenFish →「设置」→「手机配对」，扫码或输入配对码', { needPair: true })
    if (m !== 'GET' && m !== 'HEAD' && !a.sameOrigin) throw new HttpError(403, '来源不对，拒绝了这个请求')
    const seg = path.split('/').filter(Boolean) // ['api', ...]
    const fixed = path === '/api/context/compact' || path === '/api/settings/test-key' || path === '/api/life/today'
    const route = fixed ? `${m} ${path}` : `${m} /${seg.slice(0, 2).join('/')}${seg.length > 2 ? '/:id' : ''}`
    const id = seg[2] ? decodeURIComponent(seg[2]) : ''
    switch (route) {
      case 'GET /api/boot':
        return send(res, 200, boot(a))
      case 'GET /api/messages': {
        const before = Number(q.get('before')) || undefined
        return send(res, 200, agent.history(before, Number(q.get('limit')) || 50))
      }
      case 'POST /api/messages': {
        const b = await json(req)
        const text = typeof b.text === 'string' ? b.text : ''
        const images = Array.isArray(b.images) ? b.images.filter((x: unknown) => typeof x === 'string').slice(0, 9) : []
        if (!text.trim() && !images.length) throw new HttpError(400, '消息是空的')
        return send(res, 200, agent.send({ text, images, clientId: typeof b.clientId === 'string' ? b.clientId.slice(0, 80) : undefined }))
      }
      case 'POST /api/uploads': {
        const ct = String(req.headers['content-type'] ?? '')
        if (!ct.startsWith('image/')) throw new HttpError(415, '只能上传图片')
        try {
          return send(res, 200, saveFile(app, await body(req, MAX_IMAGE_BYTES), ct))
        } catch (e) {
          if (e instanceof FileError) throw new HttpError(400, e.message)
          throw e
        }
      }
      case 'POST /api/typing':
        agent.userTyping(!!(await json(req)).active)
        return send(res, 200, { ok: true })
      case 'POST /api/stop':
        agent.stop()
        return send(res, 200, { ok: true })
      case 'GET /api/settings':
        return send(res, 200, { ...maskedConfig(app.config.get()), knowledge: app.life.knowledge?.() })
      case 'PUT /api/knowledge': {
        const level = (await json(req)).level
        if (!['kid', 'normal', 'ai'].includes(level)) throw new HttpError(400, '认知档位只有三种：傻子、正常人、AI 助手')
        if (!app.life.setKnowledge) throw new HttpError(503, '这个版本还不能改认知档位')
        const r = app.life.setKnowledge(level) as unknown
        agent.personaChanged()
        return send(res, 200, { knowledge: app.life.knowledge?.() ?? level, ...(typeof r === 'string' ? { note: r } : {}) })
      }
      case 'PATCH /api/settings': {
        const before = app.config.get()
        const next = app.config.patch(settingsPatch(before, cleanSettings(await json(req)) ?? {}))
        if (next.provider.apiKey !== before.provider.apiKey || next.provider.baseUrl !== before.provider.baseUrl) agent.kick()
        if (next.provider.id !== before.provider.id || next.provider.model !== before.provider.model || next.context.maxTokens !== before.context.maxTokens) agent.settingsChanged?.()
        return send(res, 200, maskedConfig(next))
      }
      case 'GET /api/providers':
        return send(res, 200, presetList())
      case 'POST /api/models': {
        const t = target(await json(req))
        return send(res, 200, await llm.listModels(t))
      }
      case 'POST /api/settings/test-key': {
        const b = await json(req)
        const t = target(b)
        const c = app.config.get().provider
        const thinking = THINKING.includes(b.thinking) ? b.thinking : app.config.get().human.thinking
        return send(res, 200, await llm.testKey({ ...t, model: String(b.model || (t.providerId === c.id ? c.model : PROVIDERS[t.providerId]?.models[0]?.id) || ''), thinking }))
      }
      case 'GET /api/avatars':
        return send(res, 200, await avatars())
      case 'PUT /api/avatar': {
        const b = await json(req)
        let url = ''
        if (typeof b.id === 'string') {
          if (!(await avatars()).some((x) => x.id === b.id)) throw new HttpError(404, '没有这个头像')
          url = `/art/avatars/${b.id}.webp`
        } else if (typeof b.fileId === 'string') {
          const f = readFileRef(app, b.fileId)
          if (!f || !f.mime.startsWith('image/')) throw new HttpError(400, '头像只能用图片')
          url = `/files/${b.fileId}`
        } else if (typeof b.emoji === 'string') url = b.emoji // checked by life.setAvatar
        else throw new HttpError(400, '要选一个头像，或者先上传一张图片')
        if (!app.life.setAvatar) throw new HttpError(503, '这个版本还不能换头像')
        try {
          return send(res, 200, app.life.setAvatar(url))
        } catch (e) {
          throw new HttpError(400, (e as Error).message || '换头像失败了')
        }
      }
      case 'GET /api/computer': {
        const act = needActivity()
        return send(res, 200, act.computerStatus ? await act.computerStatus() : { browser: { ok: false, why: '还没准备好' }, desktop: { ok: false, why: '还没准备好' } })
      }
      case 'GET /api/activity': {
        const act = app.activity
        return send(res, 200, { current: act?.current() ?? null, recent: act?.recent?.(10) ?? [] })
      }
      case 'POST /api/activity': {
        const b = await json(req)
        const kinds = ['douyin', 'browse', 'desktop']
        if (!kinds.includes(b.kind)) throw new HttpError(400, '不知道要做什么')
        const goal = typeof b.goal === 'string' ? b.goal.slice(0, 500) : ''
        return send(res, 200, await needActivity().start({ kind: b.kind, goal, ...(typeof b.url === 'string' && b.url ? { url: b.url } : {}) }))
      }
      case 'POST /api/activity/:id': {
        const act = needActivity()
        if (seg[3] === 'stop') await act.stop(id)
        else if (seg[3] === 'resume') await act.resume(id)
        else throw new HttpError(404, '没有这个接口')
        return send(res, 200, { current: act.current() })
      }
      case 'GET /api/activity/:id': {
        if (id !== 'frame') break
        const f = app.activity?.frame?.()
        if (!f) throw new HttpError(404, '现在没有画面')
        res.writeHead(200, { 'content-type': f.mime, 'cache-control': 'no-store', 'content-length': f.data.length })
        return res.end(f.data)
      }
      case 'GET /api/onboarding':
        return send(res, 200, app.life.questions())
      case 'POST /api/onboarding': {
        const b = await json(req)
        const r = await app.life.hatch(b.answers && typeof b.answers === 'object' ? b.answers : {})
        app.config.patch({ onboarded: true })
        agent.personaChanged()
        send(res, 200, r)
        if (r.intro) agent.greet(r.intro).catch((e) => app.log('server', '打招呼失败', e))
        return
      }
      case 'GET /api/persona':
        return send(res, 200, { text: app.life.persona() })
      case 'PUT /api/persona': {
        const b = await json(req)
        if (typeof b.text !== 'string') throw new HttpError(400, '人设要是一段文字')
        app.life.editPersona(b.text)
        agent.personaChanged()
        return send(res, 200, { text: app.life.persona() })
      }
      case 'GET /api/memory':
        return send(res, 200, app.memory.list(q.get('q') ?? undefined))
      case 'POST /api/memory': {
        const b = await json(req)
        if (typeof b.text !== 'string' || !b.text.trim()) throw new HttpError(400, '记忆内容不能是空的')
        return send(res, 200, app.memory.add({ ...b, kind: b.kind || 'event' }))
      }
      case 'PATCH /api/memory/:id':
        return send(res, 200, app.memory.update(id, await json(req)))
      case 'DELETE /api/memory/:id':
        app.memory.remove(id)
        return send(res, 200, { ok: true })
      case 'GET /api/archive':
        return send(res, 200, app.memory.searchArchive(q.get('q') ?? '', { limit: Math.min(100, Number(q.get('limit')) || 50) }))
      case 'GET /api/context':
        return send(res, 200, agent.context())
      case 'POST /api/context/compact':
        try {
          await agent.compact()
        } catch (e) {
          throw new HttpError(502, `整理失败了，原来的对话都还在：${(e as Error).message}`)
        }
        return send(res, 200, agent.context())
      case 'GET /api/status':
        return send(res, 200, app.life.status())
      case 'GET /api/life/today':
        return send(res, 200, app.life.today())
      case 'POST /api/approvals/:id': {
        const d = (await json(req)).decision
        agent.decide(id, d === 'allow' ? 'allow' : 'deny')
        return send(res, 200, { ok: true })
      }
      case 'GET /api/pair':
        if (!a.local) throw new HttpError(403, '配对码只能在电脑本机上看')
        return send(res, 200, pairInfo())
      case 'GET /api/events': {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
        res.write('retry: 3000\n\n')
        sse.add(res)
        req.on('close', () => sse.delete(res))
        return
      }
    }
    throw new HttpError(404, '没有这个接口')
  }

  async function serveFile(res: ServerResponse, id: string) {
    const f = readFileRef(app, id)
    if (!f) throw new HttpError(404, '图片找不到了')
    res.writeHead(200, { 'content-type': f.mime, 'cache-control': 'private, max-age=31536000, immutable', 'content-length': f.bytes.length })
    res.end(f.bytes)
  }

  async function serveStatic(req: IncomingMessage, res: ServerResponse, path: string) {
    let file = normalize(join(WEB_DIST, decodeURIComponent(path)))
    if (!file.startsWith(WEB_DIST)) throw new HttpError(403, '不允许')
    let st = await stat(file).catch(() => null)
    if (st?.isDirectory()) {
      file = join(file, 'index.html')
      st = await stat(file).catch(() => null)
    }
    if (!st) {
      if (extname(path) && !path.endsWith('.html')) throw new HttpError(404, '文件不存在')
      file = join(WEB_DIST, 'index.html') // SPA fallback
      st = await stat(file).catch(() => null)
    }
    if (!st) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(`<!doctype html><meta charset="utf-8"><title>OpenFish</title><body style="font:20px/1.6 sans-serif;background:#0b1b3a;color:#eef4ff;padding:2em">
        <h1>🐋 OpenFish 在运行</h1><p>不过网页界面还没构建。在项目文件夹里运行 <code>npm run build -w web</code>（或者直接 <code>npm start</code>），再刷新这个页面。</p>`)
    }
    const hashed = /\/assets\//.test(file)
    res.writeHead(200, {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'content-length': st.size,
    })
    if (req.method === 'HEAD') return res.end()
    res.end(await readFile(file))
  }

  const server = createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('x-frame-options', 'DENY')
    const url = new URL(req.url ?? '/', 'http://x')
    const path = url.pathname
    try {
      if (path.startsWith('/api/')) return await api(req, res, path, url.searchParams, access(req))
      if (path.startsWith('/files/')) {
        if (!access(req).ok) throw new HttpError(401, '这台设备还没配对', { needPair: true })
        return await serveFile(res, path.slice(7))
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '不支持')
      return await serveStatic(req, res, path)
    } catch (e) {
      if (res.headersSent) return res.end()
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...e.extra })
      app.log('server', `${req.method} ${path} 出错`, e)
      const msg = e instanceof Error && /[一-鿿]/.test(e.message) ? e.message : '服务器出了点问题，看看日志'
      send(res, 500, { error: msg })
    }
  })
  server.keepAliveTimeout = 65_000

  const want = opts.port ?? app.config.get().server.port
  const host = opts.host ?? (app.config.get().server.lan ? '::' : '127.0.0.1')
  for (let p = want, tries = 0; ; p++, tries++) {
    try {
      await new Promise<void>((ok, fail) => {
        const onErr = (e: NodeJS.ErrnoException) => {
          server.off('listening', onOk)
          fail(e)
        }
        const onOk = () => {
          server.off('error', onErr)
          ok()
        }
        server.once('error', onErr)
        server.once('listening', onOk)
        server.listen(p, host)
      })
      port = (server.address() as { port: number }).port
      break
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EADDRINUSE' && tries < 20 && want !== 0) continue
      if ((code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL') && host === '::') return startServer(app, { ...opts, host: '0.0.0.0' })
      throw e
    }
  }
  return {
    server,
    port,
    close: () =>
      new Promise<void>((r) => {
        unsubscribe()
        clearInterval(heartbeat)
        for (const res of sse) res.end()
        sse.clear()
        server.close(() => r())
        server.closeIdleConnections()
        setTimeout(() => server.closeAllConnections(), 2000).unref()
      }),
  }
}

function parseCookies(h?: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (h ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

export type { Config }
