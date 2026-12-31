import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { t } from '../i18n/index.ts'
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { extname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import qrcode from 'qrcode-generator'
import type { App, Config, CustomSticker, ExplicitRoomStyle, Lang, PetSummary, RoomStyle } from '../types.ts'
import type { CoreHub, CorePets } from './hub.ts'
import { getLang, resolveLang, setLang } from '../i18n/index.ts'
import type { CoreAgent } from './agent.ts'
import { resolveTarget, type CoreLlm } from './llm.ts'
import { isMasked, maskedConfig, parseBoolEnv } from './config.ts'
import { SERVER_VERSION } from './version.ts'
import { FileError, MAX_IMAGE_BYTES, readFileRef, saveFile } from './files.ts'
import { isProviderId, keySlot, presetList, presetOf } from './providers.ts'
import { SettingsError, onSettingsApplied, updateSettings } from './settings.ts'
import { userSticker } from './stickers.ts'
import { addCustomSticker, loadCustomStickers, removeCustomSticker, renameCustomSticker } from './custom-stickers.ts'
import { exportPetBackup, importPetBackup } from './backup.ts'
import { checkForUpdate, dismissUpdate } from './update.ts'
import { handleLifeApi } from '../life/http.ts'
import { tokenStats } from '../stats/http.ts'
import { handleWeatherApi } from '../weather/http.ts'
import { isExplicitRoomStyle, resolveRoomStyle } from '../weather/wardrobe.ts'
import { handleChannelsApi } from '../channels/http.ts'
import { handleMcpApi } from '../tools/mcp.ts'
import { attachLocalVideosFromText, buildVideoStoryboard } from '../tools/x.ts'
import {
  addMomentComment,
  deleteDiary,
  deleteMoment,
  generateDiary,
  generateMoment,
  listDiaries,
  listMoments,
  startSocialScheduler,
  toggleLikeMoment,
} from '../social/index.ts'

const WEB_DIST = resolve(fileURLToPath(new URL('../../web/dist', import.meta.url)))
const WEB_PUBLIC = resolve(fileURLToPath(new URL('../../web/public', import.meta.url)))
const THINKING = ['off', 'low', 'medium', 'high']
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

export interface LanCandidate { ip: string; name: string }

const VIRTUAL_IFACE = /^(utun|tun|tap|wg|tailscale|zt|docker|br-|veth|vmnet|vboxnet|lo|awdl|llw|bridge|anpi|gif|stf|clash|mihomo|sing|meta|vEthernet|WSL|Hyper-V|Loopback|Npcap)/i
const PREFERRED_IFACE = /^(en0|en1|eth\d*|enp\d+|wlp\d+|wlan\d*|wi-?fi|以太网|以太網|ethernet)/i

function isExcludedLanIp(ip: string): boolean {
  return ip.startsWith('169.254.') || /^198\.1[89]\./.test(ip)
}

function ipRank(ip: string): number {
  return ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3
}

function candidateRank(c: LanCandidate): number {
  const ir = ipRank(c.ip)
  return (ir < 3 ? 0 : 10) + (PREFERRED_IFACE.test(c.name) ? 0 : 4) + ir
}

export function lanCandidates(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): LanCandidate[] {
  const list: LanCandidate[] = []
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (VIRTUAL_IFACE.test(name)) continue
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal && !isExcludedLanIp(a.address)) list.push({ ip: a.address, name })
    }
  }
  list.sort((a, b) => candidateRank(a) - candidateRank(b))
  const seen = new Set<string>()
  return list.filter((c) => (seen.has(c.ip) ? false : (seen.add(c.ip), true)))
}

export function lanAddresses(): string[] {
  return lanCandidates().map((c) => c.ip)
}

function isPrivateLanHost(hostname: string): boolean {
  return hostname.startsWith('192.168.') || hostname.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
}

function isAllowedCorsOrigin(origin: string | undefined, lan: boolean): boolean {
  if (!origin || !lan) return false
  try {
    const u = new URL(origin)
    if (u.protocol === 'capacitor:' && u.hostname === 'localhost') return true
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]') return true
    return isPrivateLanHost(u.hostname)
  } catch {
    return false
  }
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

export function resolveListenHost(optsHost: string | undefined, lan: boolean, env: NodeJS.ProcessEnv = process.env): string {
  if (optsHost) return optsHost
  const envHost = env.OPENFISH_HOST?.trim()
  if (envHost) return envHost
  const envLan = parseBoolEnv(env.OPENFISH_LAN)
  return (envLan ?? lan) ? '::' : '127.0.0.1'
}

/** Checks whether `file` is inside `root` and whether it lives under `<root>/assets/` (Vite hashed bundle). */
export function inspectStaticFile(root: string, file: string): { inside: boolean; hashed: boolean } {
  const rel = relative(root, file)
  if (rel.startsWith('..') || isAbsolute(rel)) return { inside: false, hashed: false }
  return { inside: true, hashed: rel.split(/[\\/]/)[0] === 'assets' }
}

export interface StartedServer { server: Server; port: number; close(): Promise<void> }

/** The server works on a whole hub (all pets) or, in tests, on one app (as the only pet 'main'). */
type ServerHub = Pick<CoreHub, 'home' | 'config' | 'db' | 'pets' | 'rooms' | 'defaultPet' | 'pet' | 'windowOwner' | 'on' | 'emit' | 'log'>
const isHub = (x: App | CoreHub): x is CoreHub => typeof (x as CoreHub).pet === 'function' && !!(x as CoreHub).pets

function soloHub(app: App): ServerHub {
  const no = () => {
    throw new HttpError(400, t('这里只有一条鱼'))
  }
  const summary = (): PetSummary => ({ id: 'main', profile: app.life.profile(), status: app.life.status(), onboarded: app.config.get().onboarded, createdAt: 0, order: 0, muted: false, unread: 0, awake: true })
  return {
    home: app.home, config: app.config, db: app.db, rooms: app.hub?.rooms,
    pets: { list: () => [summary()], ids: () => ['main'], get: (id) => (id === 'main' ? app : null), summary: (id) => (id === 'main' ? summary() : null), awake: () => true, loaded: () => [app], create: no, remove: no, patch: no, read: () => summary() },
    defaultPet: () => 'main',
    pet: (id) => {
      if (id && id !== 'main' && id !== app.petId) throw new HttpError(404, t('没有这条鱼，可能已经送走了'))
      return app
    },
    windowOwner: () => null,
    emit: () => {},
    on: (fn) => app.bus.on((e) => fn({ ...e, petId: 'main' })),
    log: (scope, msg, extra) => app.log(scope, msg, extra),
  }
}

export async function startServer(base: App | CoreHub, opts: { port?: number; host?: string } = {}): Promise<StartedServer> {
  const hub: ServerHub = isHub(base) ? base : soloHub(base)
  /** The shared side (config, LAN, pairing); a pet's own data goes through pet(). */
  const app = { log: (scope: string, msg: string, extra?: unknown) => base.log(scope, msg, extra), config: hub.config }
  let pairing: { pin: string; exp: number } | null = null
  const fails = new Map<string, number[]>()
  const sse = new Set<ServerResponse>()
  let port = 0

  const unsubscribe = hub.on((e) => {
    const line = `data: ${JSON.stringify(e)}\n\n`
    for (const res of sse) res.write(line)
  })
  const heartbeat = setInterval(() => {
    for (const res of sse) res.write(': ping\n\n')
  }, 15_000)
  heartbeat.unref()

  function extractToken(req: IncomingMessage, url: URL): string {
    const auth = req.headers.authorization
    if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) return auth.slice(auth.indexOf(' ') + 1).trim()
    if (url.pathname === '/api/events' || url.pathname.startsWith('/files/')) {
      const qt = url.searchParams.get('token')?.trim()
      if (qt) return qt
    }
    return parseCookies(req.headers.cookie)[COOKIE] ?? ''
  }

  function access(req: IncomingMessage, url: URL) {
    const host = req.headers.host
    const origin = req.headers.origin
    const lan = app.config.get().server.lan
    const sameOrigin = !origin || (() => {
      try {
        return new URL(origin).host === host
      } catch {
        return false
      }
    })()
    const corsAllowed = isAllowedCorsOrigin(origin, lan)
    const originOk = sameOrigin || corsAllowed
    const local = isLoopback(req.socket.remoteAddress) && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostName(host)) && sameOrigin
    const token = extractToken(req, url)
    let paired = false
    if (!local && token && originOk) {
      const h = sha(token)
      const r = hub.db.prepare('SELECT token_hash FROM devices WHERE token_hash = ?').get(h)
      if (r) {
        paired = true
        hub.db.prepare('UPDATE devices SET last_seen = ? WHERE token_hash = ?').run(Date.now(), h)
      }
    }
    const lanOff = !local && !lan
    return { local, paired: paired && !lanOff, sameOrigin, corsAllowed, originOk, lanOff, ok: local || (paired && !lanOff) }
  }

  async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
    const len = Number(req.headers['content-length'] || 0)
    if (len > limit) throw new HttpError(413, t('内容太大了'))
    const chunks: Buffer[] = []
    let n = 0
    for await (const c of req) {
      n += (c as Buffer).length
      if (n > limit) throw new HttpError(413, t('内容太大了'))
      chunks.push(c as Buffer)
    }
    return Buffer.concat(chunks)
  }
  async function json(req: IncomingMessage, limit = 1_000_000): Promise<any> {
    const b = await body(req, limit)
    if (!b.length) return {}
    try {
      return JSON.parse(b.toString('utf8'))
    } catch {
      throw new HttpError(400, t('请求内容不是合法的 JSON'))
    }
  }
  const send = (res: ServerResponse, status: number, data: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(data))
  }

  function makeQrSvg(data: string): string {
    const qr = qrcode(0, 'M')
    qr.addData(data)
    qr.make()
    return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true })
  }

  function pairInfo(refresh = false) {
    if (refresh || !pairing || pairing.exp < Date.now()) pairing = { pin: String(randomInt(0, 1_000_000)).padStart(6, '0'), exp: Date.now() + PIN_TTL }
    const lan = app.config.get().server.lan
    const urls = lan
      ? lanCandidates().map(({ ip, name }) => {
          const url = `http://${ip}:${port}/#pair=${pairing!.pin}`
          return { ip, name, url, svg: makeQrSvg(url) }
        })
      : []
    const first = urls[0] ?? null
    return {
      url: first?.url ?? null,
      pin: pairing.pin,
      svg: first?.svg ?? '',
      urls,
      port,
      expiresAt: pairing.exp,
      note: t('手机打不开时：确认和电脑连同一个 Wi-Fi，检查 Windows 防火墙是否放行，并暂时关闭 Clash / VPN 的 TUN 模式。'),
      message: !lan ? t('「局域网访问」关着，先在设置里打开它') : !first ? t('这台电脑好像没连上局域网') : t('用手机扫码，或者在手机上打开地址后输入配对码'),
    }
  }

  function tryPair(req: IncomingMessage, res: ServerResponse, pin: unknown) {
    const ip = req.socket.remoteAddress ?? '?'
    const now = Date.now()
    const recent = (k: string) => (fails.get(k) ?? []).filter((t) => now - t < PIN_TTL)
    if (recent(ip).length >= 5 || recent('*').length >= 30) throw new HttpError(429, t('试错太多次了，10 分钟后再试'))
    const good = pairing && pairing.exp > now && typeof pin === 'string' && pin.length === pairing.pin.length && timingSafeEqual(Buffer.from(pin), Buffer.from(pairing.pin))
    if (!good) {
      fails.set(ip, [...recent(ip), now])
      fails.set('*', [...recent('*'), now])
      throw new HttpError(403, pairing && pairing.exp > now ? t('配对码不对') : t('配对码过期了，在电脑上重新打开配对页面'))
    }
    const token = randomBytes(32).toString('hex')
    const dev = [sha(token), String(req.headers['user-agent'] ?? '').slice(0, 120), now, now] as const
    hub.db.prepare('INSERT INTO devices(token_hash, name, created_at, last_seen) VALUES(?,?,?,?)').run(...dev)
    // also in the first pet's own database, where an older version looks for it
    const main = hub.pets.awake('main') ? hub.pets.get('main') : null
    if (main && main.db !== hub.db) {
      try {
        main.db.prepare('INSERT OR IGNORE INTO devices(token_hash, name, created_at, last_seen) VALUES(?,?,?,?)').run(...dev)
      } catch {}
    }
    res.setHeader('set-cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${3600 * 24 * 365}`)
    app.log('server', `新设备配对成功（${ip}）`)
    send(res, 200, { ok: true, token })
  }

  /** Settings that act at once here: the LAN switch rebinds the server, the language changes server messages. */
  // whoever changed the settings (this page, her change_setting tool), 「允许手机连接」 re-listens here
  let inSettingsReq = false
  let pendingRebind: string | null = null
  const offSettings = onSettingsApplied(async (before, next) => {
    if (next.server.lan !== before.server.lan && !opts.host && !process.env.OPENFISH_HOST?.trim()) {
      const targetHost = next.server.lan ? '::' : '127.0.0.1'
      if (inSettingsReq) pendingRebind = targetHost
      else await rebind(targetHost)
    }
  })

  /** {providerId, baseUrl?, apiKey?, headers?, profileId?} -> where to ask and with which key/headers. */
  const target = (b: any) => resolveTarget(app.config.get().provider, b)

  const isHakimiApp = (a: App | null): boolean => {
    try {
      const p = a?.life?.profile?.()
      if (!p) return false
      return resolveRoomStyle(p) === 'hakimi'
    } catch { return false }
  }

  async function avatars(character: 'whale' | 'hakimi' = 'whale'): Promise<{ id: string; url: string; name: string }[]> {
    const sub = character === 'hakimi' ? ['art', 'hakimi', 'avatars'] : ['art', 'avatars']
    const urlBase = character === 'hakimi' ? '/art/hakimi/avatars' : '/art/avatars'
    for (const dir of [WEB_DIST, WEB_PUBLIC]) {
      try {
        const list = JSON.parse(await readFile(join(dir, ...sub, 'index.json'), 'utf8'))
        if (Array.isArray(list))
          return list.filter((x) => x && typeof x.id === 'string' && /^[\w-]+$/.test(x.id)).map((x) => ({ id: x.id, name: String(x.name ?? x.id), url: `${urlBase}/${x.id}.webp` }))
      } catch {}
    }
    return []
  }

  function windowInfo() {
    const o = hub.windowOwner()
    return o ? { petId: o.petId, name: o.name, activityId: o.activity.id, title: o.activity.title } : null
  }

  function langOf(req: IncomingMessage): Lang {
    const pref = hub.config.get().ui.language
    if (pref && pref !== 'system') return pref
    const al = String(req.headers['accept-language'] ?? '').split(',')[0]?.trim() ?? ''
    return al ? (/^zh[-_](TW|HK|MO|Hant)/i.test(al) ? 'zh-TW' : /^zh/i.test(al) ? 'zh-CN' : /^ja/i.test(al) ? 'ja' : 'en') : resolveLang('system')
  }

  function boot(app: App, a: { local: boolean }, req: IncomingMessage) {
    const agent = app.agent as CoreAgent
    const llm = app.llm as CoreLlm
    const c = app.config.get()
    return {
      pet: app.petId ?? 'main',
      pets: hub.pets.list(),
      rooms: hub.rooms?.list() ?? [],
      language: langOf(req),
      onboarded: c.onboarded && !!app.life.profile(),
      hasKey: llm.hasKey(),
      profile: app.life.profile(),
      status: app.life.status(),
      config: maskedConfig(c),
      knowledge: app.life.knowledge?.(),
      context: agent.context(),
      approvals: agent.pendingApprovals(),
      local: a.local,
      window: windowInfo(),
      version: SERVER_VERSION,
      customStickers: loadCustomStickers(hub.home),
    }
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams, a: ReturnType<typeof access>) {
    const m = req.method ?? 'GET'
    let cur: App | null = null
    const pet = () => (cur ??= hub.pet(q.get('pet')))
    const ag = () => pet().agent as CoreAgent
    if (path === '/api/ping' && m === 'GET') return send(res, 200, { ok: true, app: 'openfish', version: SERVER_VERSION, lan: app.config.get().server.lan })
    if (path === '/api/pair' && m === 'POST' && !a.lanOff) {
      if (!a.originOk) throw new HttpError(403, t('来源不对，拒绝了这个请求'))
      return tryPair(req, res, (await json(req)).pin)
    }
    if (a.lanOff) throw new HttpError(403, t('电脑上的 OpenFish 关掉了「允许手机连接」，要在电脑上打开「设置 → 手机配对」重新允许'))
    if (!a.ok) throw new HttpError(401, t('这台设备还没配对。在电脑上打开 OpenFish →「设置」→「手机配对」，扫码或输入配对码'), { needPair: true })
    if (m !== 'GET' && m !== 'HEAD' && !a.originOk) throw new HttpError(403, t('来源不对，拒绝了这个请求'))
    const seg = path.split('/').filter(Boolean) // ['api', ...]
    const fixed =
      path === '/api/context/compact' ||
      path === '/api/settings/test-key' ||
      path === '/api/life/today' ||
      path === '/api/onboarding/import' ||
      path === '/api/backup/import' ||
      path === '/api/update' ||
      path === '/api/update/dismiss' ||
      path === '/api/diary/generate' ||
      path === '/api/uploads/video-storyboard'
    const route = fixed ? `${m} ${path}` : `${m} /${seg.slice(0, 2).join('/')}${seg.length > 2 ? '/:id' : ''}`
    const id = seg[2] ? decodeURIComponent(seg[2]) : ''
    const rethrowClient = (e: unknown): never => {
      if (typeof (e as { status?: unknown })?.status === 'number') throw e
      const msg = String((e as Error)?.message ?? '')
      if (msg && (e as Error).constructor === Error) throw new HttpError(400, msg)
      throw e
    }
    const needActivity = () => {
      if (!pet().activity) throw new HttpError(503, t('电脑操作功能还没装好'))
      return pet().activity!
    }
    const rooms = () => {
      if (!hub.rooms) throw new HttpError(503, t('群聊功能还没装好'))
      return hub.rooms
    }
    const skills = () => {
      if (!pet().skills) throw new HttpError(503, t('技能功能还没装好'))
      return pet().skills!
    }
    switch (route) {
      // ---- pets ----
      case 'GET /api/pets':
        return send(res, 200, hub.pets.list())
      case 'POST /api/pets':
        return send(res, 200, await hub.pets.create())
      case 'PATCH /api/pets/:id': {
        const b = await json(req)
        const p: Parameters<CorePets['patch']>[1] = {}
        if (typeof b.muted === 'boolean') p.muted = b.muted
        if (typeof b.order === 'number') p.order = b.order
        if (typeof b.lang === 'string') p.lang = b.lang
        if (b.provider !== undefined) p.provider = b.provider
        if (typeof b.name === 'string') p.name = b.name
        return send(res, 200, hub.pets.patch(id, p))
      }
      case 'DELETE /api/pets/:id':
        await hub.pets.remove(id)
        return send(res, 200, { ok: true, pets: hub.pets.list() })
      case 'POST /api/pets/:id':
        if (seg[3] !== 'read') break
        return send(res, 200, hub.pets.read(id))
      // ---- group chats (src/rooms/) ----
      case 'GET /api/rooms':
        return send(res, 200, rooms().list())
      case 'POST /api/rooms': {
        const b = await json(req)
        return send(res, 200, rooms().create({ ...(typeof b.name === 'string' ? { name: b.name } : {}), members: Array.isArray(b.members) ? b.members.filter((x: unknown) => typeof x === 'string') : [] }))
      }
      case 'PATCH /api/rooms/:id':
        return send(res, 200, rooms().patch(id, await json(req)))
      case 'DELETE /api/rooms/:id':
        rooms().remove(id)
        return send(res, 200, { ok: true })
      case 'GET /api/rooms/:id':
        if (seg[3] === 'search') return send(res, 200, rooms().search(id, String(q.get('q') ?? '').slice(0, 200), Math.min(100, Number(q.get('limit')) || 20)))
        if (seg[3] !== 'messages') break
        return send(res, 200, rooms().messages(id, { ...(q.get('before') ? { before: q.get('before')! } : {}), limit: Math.min(200, Number(q.get('limit')) || 50) }))
      case 'POST /api/rooms/:id': {
        const b = await json(req)
        if (seg[3] === 'messages') {
          const { text: rawText, sticker } = userSticker(typeof b.text === 'string' ? b.text : '', b.sticker, loadCustomStickers(hub.home))
          const rawImages = Array.isArray(b.images) ? b.images.filter((x: unknown) => typeof x === 'string').slice(0, 9) : []
          if (!rawText.trim() && !rawImages.length) throw new HttpError(400, t('消息是空的'))
          const enriched = a.local && rawText.trim()
            ? await attachLocalVideosFromText(pet(), rawText, rawImages, AbortSignal.timeout(30_000))
            : { text: rawText, images: rawImages }
          return send(res, 200, rooms().send(id, { text: enriched.text, images: enriched.images, ...(sticker ? { sticker } : {}), ...(typeof b.clientId === 'string' ? { clientId: b.clientId.slice(0, 80) } : {}), ...(typeof b.replyTo === 'string' ? { replyTo: b.replyTo } : {}) }))
        }
        if (seg[3] === 'stop') rooms().stop(id)
        else if (seg[3] === 'typing') rooms().userTyping(id, !!b.active)
        else if (seg[3] === 'read') rooms().read(id)
        else if (seg[3] === 'spark') {
          try {
            await rooms().spark?.(id, typeof b.topic === 'string' ? b.topic.slice(0, 200) : undefined)
          } catch (e) {
            const msg = String((e as Error)?.message ?? '')
            if (msg && (e as Error).constructor === Error) throw new HttpError(400, msg)
            throw e
          }
        }
        else break
        return send(res, 200, { ok: true })
      }
      // ---- skills (src/skills/) ----
      case 'GET /api/skills':
        return send(res, 200, skills().list(getLang()))
      case 'PATCH /api/skills/:id': {
        const b = await json(req)
        if (typeof b.enabled !== 'boolean') throw new HttpError(400, t('只能打开或者关掉'))
        skills().setEnabled(id, b.enabled)
        return send(res, 200, skills().list())
      }
      // ---- MCP servers (src/tools/mcp.ts) ----
      case 'GET /api/mcp':
      case 'POST /api/mcp':
      case 'PUT /api/mcp/:id':
      case 'PATCH /api/mcp/:id':
      case 'POST /api/mcp/:id':
      case 'DELETE /api/mcp/:id': {
        const out = await handleMcpApi(pet(), { method: m, seg: seg.slice(2).map(decodeURIComponent), body: m === 'GET' || m === 'DELETE' ? {} : await json(req) })
        if (out === undefined) break
        return send(res, 200, out)
      }
      case 'GET /api/boot':
        return send(res, 200, boot(pet(), a, req))
      case 'GET /api/messages': {
        const before = Number(q.get('before')) || undefined
        return send(res, 200, ag().history(before, Number(q.get('limit')) || 50))
      }
      case 'POST /api/messages': {
        const b = await json(req)
        const { text: rawText, sticker } = userSticker(typeof b.text === 'string' ? b.text : '', b.sticker, loadCustomStickers(hub.home))
        const rawImages = Array.isArray(b.images) ? b.images.filter((x: unknown) => typeof x === 'string').slice(0, 9) : []
        if (!rawText.trim() && !rawImages.length) throw new HttpError(400, t('消息是空的'))
        const enriched = a.local && rawText.trim()
          ? await attachLocalVideosFromText(pet(), rawText, rawImages, AbortSignal.timeout(30_000))
          : { text: rawText, images: rawImages }
        const replyTo = typeof b.replyTo === 'string' && b.replyTo.trim() ? b.replyTo.trim().slice(0, 80) : undefined
        return send(res, 200, ag().send({ text: enriched.text, images: enriched.images, clientId: typeof b.clientId === 'string' ? b.clientId.slice(0, 80) : undefined, ...(sticker ? { sticker } : {}), ...(replyTo ? { replyTo } : {}) }))
      }
      // ---- custom stickers (src/core/custom-stickers.ts) ----
      case 'GET /api/stickers':
        return send(res, 200, loadCustomStickers(hub.home))
      case 'POST /api/stickers': {
        const b = await json(req)
        const fileId = typeof b.fileId === 'string' ? b.fileId.trim() : ''
        const label = typeof b.label === 'string' ? b.label : ''
        if (!fileId) throw new HttpError(400, t('「{label}」格式不对', { label: t('图片') }))
        const found = findFile(fileId, q.get('pet'))
        if (!found) throw new HttpError(404, t('图片找不到了'))
        try {
          const defApp = hub.pet(null)
          if (!readFileRef(defApp, fileId)) saveFile(defApp, found.bytes, found.mime)
        } catch {}
        try {
          const created = addCustomSticker(hub.home, { fileId, label })
          emitStickers(loadCustomStickers(hub.home))
          return send(res, 200, created)
        } catch (e) {
          rethrowClient(e)
        }
      }
      case 'PATCH /api/stickers/:id': {
        if (seg.length !== 3) break
        const b = await json(req)
        try {
          const updated = renameCustomSticker(hub.home, id, typeof b.label === 'string' ? b.label : '')
          if (!updated) throw new HttpError(404, t('没有这样东西'))
          emitStickers(loadCustomStickers(hub.home))
          return send(res, 200, updated)
        } catch (e) {
          rethrowClient(e)
        }
      }
      case 'DELETE /api/stickers/:id': {
        if (seg.length !== 3) break
        const removed = removeCustomSticker(hub.home, id)
        if (!removed) throw new HttpError(404, t('没有这样东西'))
        emitStickers(loadCustomStickers(hub.home))
        return send(res, 200, { ok: true })
      }
      case 'POST /api/uploads': {
        const ct = String(req.headers['content-type'] ?? '')
        if (!ct.startsWith('image/')) throw new HttpError(415, t('只能上传图片'))
        try {
          return send(res, 200, saveFile(pet(), await body(req, MAX_IMAGE_BYTES), ct))
        } catch (e) {
          if (e instanceof FileError) throw new HttpError(400, e.message)
          throw e
        }
      }
      case 'POST /api/uploads/video-storyboard': {
        const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024
        const raw = await body(req, MAX_VIDEO_UPLOAD_BYTES)
        if (!raw.length) throw new HttpError(400, t('视频内容是空的'))
        const rawExt = String(req.headers['x-file-ext'] ?? '').trim()
        const ext = /^\.[a-z0-9]{1,8}$/i.test(rawExt) ? rawExt.toLowerCase() : '.mp4'
        const sb = await buildVideoStoryboard(raw, undefined, AbortSignal.timeout(45_000), { ext })
        if (!sb) throw new HttpError(422, t('无法解析这个视频（请确认本机已安装 ffmpeg，或换成 MP4/WebM 格式）'))
        res.writeHead(200, {
          'content-type': 'image/jpeg',
          'cache-control': 'no-store',
          'x-video-duration': String(sb.duration ? Math.round(sb.duration) : 0),
          'x-video-frames': String(sb.frames),
          'x-video-grid': `${sb.cols}x${sb.rows}`,
        })
        return res.end(sb.data)
      }
      case 'POST /api/typing':
        ag().userTyping(!!(await json(req)).active)
        return send(res, 200, { ok: true })
      case 'POST /api/stop':
        ag().stop()
        return send(res, 200, { ok: true })
      case 'GET /api/settings':
        return send(res, 200, { ...maskedConfig(pet().config.get()), knowledge: pet().life.knowledge?.() })
      case 'PUT /api/knowledge': {
        const level = (await json(req)).level
        if (!['kid', 'normal', 'ai'].includes(level)) throw new HttpError(400, t('认知档位只有三种：傻子、正常人、AI 助手'))
        if (!pet().life.setKnowledge) throw new HttpError(503, t('这个版本还不能改认知档位'))
        const r = pet().life.setKnowledge!(level) as unknown
        ag().personaChanged()
        return send(res, 200, { knowledge: pet().life.knowledge?.() ?? level, ...(typeof r === 'string' ? { note: r } : {}) })
      }
      case 'PATCH /api/settings': {
        const body = await json(req)
        let r
        inSettingsReq = true
        pendingRebind = null
        try {
          r = await updateSettings(pet(), body)
        } catch (e) {
          if (e instanceof SettingsError) throw new HttpError(400, e.message)
          throw e
        } finally {
          inSettingsReq = false
        }
        const nextHost = pendingRebind
        pendingRebind = null
        if (nextHost) {
          res.setHeader('connection', 'close')
          res.once('finish', () => {
            void rebind(nextHost).catch((e) => app.log('server', '切换局域网访问失败', e))
          })
        }
        return send(res, 200, maskedConfig(r.next))
      }
      case 'GET /api/providers':
        return send(res, 200, presetList())
      case 'POST /api/models': {
        const t = target(await json(req))
        return send(res, 200, await (pet().llm as CoreLlm).listModels(t))
      }
      case 'POST /api/settings/test-key': {
        const b = await json(req)
        const t = target(b)
        const c = pet().config.get().provider
        const thinking = THINKING.includes(b.thinking) ? b.thinking : pet().config.get().human.thinking
        return send(res, 200, await (pet().llm as CoreLlm).testKey({ ...t, model: String(b.model || (t.providerId === c.id ? c.model : presetOf(t.providerId)?.models[0]?.id) || ''), thinking }))
      }
      case 'GET /api/avatars': {
        const qc = q.get('character')
        const char: 'whale' | 'hakimi' = qc === 'hakimi' ? 'hakimi' : qc === 'whale' ? 'whale' : (isHakimiApp(q.get('pet') ? pet() : hub.pets.get(hub.defaultPet() || 'main')) ? 'hakimi' : 'whale')
        return send(res, 200, await avatars(char))
      }
      case 'PUT /api/avatar': {
        const b = await json(req)
        const roomStyle: ExplicitRoomStyle | undefined = b.roomStyle !== undefined
          ? (isExplicitRoomStyle(b.roomStyle) ? b.roomStyle : (() => { throw new HttpError(400, t('这个头像用不了，换一张试试')) })())
          : undefined
        let url = ''
        if (typeof b.id === 'string') {
          const prefixed = b.id.startsWith('hakimi:')
          const rawId = prefixed ? b.id.slice('hakimi:'.length) : b.id
          const char: 'whale' | 'hakimi' = prefixed || b.character === 'hakimi' ? 'hakimi' : b.character === 'whale' ? 'whale' : (isHakimiApp(pet()) ? 'hakimi' : 'whale')
          if (!(await avatars(char)).some((x) => x.id === rawId)) throw new HttpError(404, t('没有这个头像'))
          url = char === 'hakimi' ? `/art/hakimi/avatars/${rawId}.webp` : `/art/avatars/${rawId}.webp`
        } else if (typeof b.fileId === 'string') {
          const f = readFileRef(pet(), b.fileId)
          if (!f || !f.mime.startsWith('image/')) throw new HttpError(400, t('头像只能用图片'))
          url = `/files/${b.fileId}`
        } else if (typeof b.emoji === 'string') url = b.emoji // checked by life.setAvatar
        else if (roomStyle) {
          if (!pet().life.setRoomStyle) throw new HttpError(503, t('这个版本还不能换头像'))
          try {
            return send(res, 200, pet().life.setRoomStyle!(roomStyle))
          } catch (e) {
            throw new HttpError(400, (e as Error).message || t('换头像失败了'))
          }
        } else throw new HttpError(400, t('要选一个头像，或者先上传一张图片'))
        if (!pet().life.setAvatar) throw new HttpError(503, t('这个版本还不能换头像'))
        try {
          return send(res, 200, pet().life.setAvatar!(url, roomStyle ? { roomStyle } : undefined))
        } catch (e) {
          throw new HttpError(400, (e as Error).message || t('换头像失败了'))
        }
      }
      case 'GET /api/computer': {
        const act = needActivity()
        return send(res, 200, act.computerStatus ? await act.computerStatus() : { browser: { ok: false, why: t(t('还没准备好')) }, desktop: { ok: false, why: t(t('还没准备好')) } })
      }
      case 'GET /api/activity': {
        const act = pet().activity
        return send(res, 200, { current: act?.current() ?? null, recent: act?.recent?.(10) ?? [], window: windowInfo() })
      }
      case 'POST /api/activity': {
        const b = await json(req)
        const kinds = ['douyin', 'browse', 'desktop']
        if (!kinds.includes(b.kind)) throw new HttpError(400, t('不知道要做什么'))
        const goal = typeof b.goal === 'string' ? b.goal.slice(0, 500) : ''
        const act = needActivity()
        try {
          return send(res, 200, await act.start({ kind: b.kind, goal, ...(typeof b.url === 'string' && b.url ? { url: b.url } : {}) }))
        } catch (e) {
          // switched off, no vision model, the window busy with another pet: the owner can fix it, so it is not a server error
          const msg = String((e as Error)?.message ?? '')
          if (msg && (e as Error).constructor === Error) throw new HttpError(400, msg)
          throw e
        }
      }
      case 'POST /api/activity/:id': {
        const act = needActivity()
        if (seg[3] === 'stop') await act.stop(id)
        else if (seg[3] === 'resume') await act.resume(id)
        else if (seg[3] === 'trust') act.trustSession?.(id)
        else throw new HttpError(404, t('没有这个接口'))
        return send(res, 200, { ok: true, current: act.current() })
      }
      case 'GET /api/activity/:id': {
        if (id !== 'frame') break
        const f = pet().activity?.frame?.()
        if (!f) throw new HttpError(404, t('现在没有画面'))
        res.writeHead(200, { 'content-type': f.mime, 'cache-control': 'no-store', 'content-length': f.data.length })
        return res.end(f.data)
      }
      case 'GET /api/onboarding': {
        // in the language the page shows now (picked a moment ago on the first screen), not the one the server started in
        const ql = q.get('lang')
        return send(res, 200, pet().life.questions(ql === 'zh-CN' || ql === 'zh-TW' || ql === 'en' || ql === 'ja' ? ql : langOf(req)))
      }
      case 'POST /api/onboarding': {
        const b = await json(req)
        const r = await pet().life.hatch(b.answers && typeof b.answers === 'object' ? b.answers : {})
        pet().config.patch({ onboarded: true })
        ag().personaChanged()
        send(res, 200, r)
        if (r.intro) ag().greet(r.intro).catch((e) => pet().log('server', '打招呼失败', e))
        return
      }
      case 'POST /api/onboarding/import': {
        const b = await json(req)
        if (typeof b.persona !== 'string' || !b.persona.trim()) throw new HttpError(400, t('请先填写之前的人设内容'))
        const reqLang = b.lang === 'zh-CN' || b.lang === 'zh-TW' || b.lang === 'en' || b.lang === 'ja' ? b.lang : langOf(req)
        const roomStyle: RoomStyle | undefined =
          b.roomStyle === 'auto' || b.roomStyle === 'dafeifish' || b.roomStyle === 'hakimi' || b.roomStyle === 'none'
            ? b.roomStyle
            : undefined
        if (!pet().life.importOnboarding) throw new HttpError(503, t('没有这个接口'))
        const r = await pet().life.importOnboarding!({
          persona: b.persona,
          rawMemory: typeof b.rawMemory === 'string' ? b.rawMemory : '',
          name: typeof b.name === 'string' ? b.name.trim() : '',
          userName: typeof b.userName === 'string' ? b.userName.trim() : '',
          lang: reqLang,
          ...(roomStyle ? { roomStyle } : {}),
        })
        pet().config.patch({ onboarded: true })
        ag().personaChanged()
        send(res, 200, r)
        if (r.intro) ag().greet(r.intro).catch((e) => pet().log('server', '打招呼失败', e))
        return
      }
      case 'GET /api/backup': {
        try {
          return send(res, 200, exportPetBackup(pet()))
        } catch (e) {
          const msg = String((e as Error)?.message ?? '')
          if (msg && (e as Error).constructor === Error) throw new HttpError(400, msg)
          throw e
        }
      }
      case 'POST /api/backup/import': {
        const b = await json(req, 5_000_000)
        try {
          const result = await importPetBackup(hub, pet(), b.backup ?? b, { createNew: !!b.createNew })
          return send(res, 200, result)
        } catch (e) {
          if (typeof (e as { status?: unknown })?.status === 'number') throw e
          const code = (e as NodeJS.ErrnoException)?.code
          const msg = String((e as Error)?.message ?? '')
          if (msg && (e as Error).constructor === Error && code !== 'ERR_SQLITE_ERROR') throw new HttpError(400, msg)
          throw e
        }
      }
      case 'GET /api/persona':
        return send(res, 200, { text: pet().life.persona() })
      case 'PUT /api/persona': {
        const b = await json(req)
        if (typeof b.text !== 'string') throw new HttpError(400, t('人设要是一段文字'))
        pet().life.editPersona(b.text)
        ag().personaChanged()
        return send(res, 200, { text: pet().life.persona() })
      }
      case 'GET /api/memory': {
        const memory = pet().memory
        const query = q.get('q')?.trim()
        return send(res, 200, query && memory.search ? await memory.search(query) : memory.list(query))
      }
      case 'POST /api/memory': {
        const b = await json(req)
        if (typeof b.text !== 'string' || !b.text.trim()) throw new HttpError(400, t('记忆内容不能是空的'))
        return send(res, 200, pet().memory.add({ ...b, kind: b.kind || 'event' }))
      }
      case 'PATCH /api/memory/:id':
        if (seg.length !== 3) break
        return send(res, 200, pet().memory.update(id, await json(req)))
      case 'DELETE /api/memory/:id':
        if (seg.length !== 3) break
        pet().memory.remove(id)
        return send(res, 200, { ok: true })
      case 'POST /api/memory/:id':
      case 'POST /api/memories/:id': {
        if (seg.length !== 4 || seg[3] !== 'restore') break
        const restored = pet().memory.restoreSuperseded?.(id) ?? null
        if (!restored) throw new HttpError(404, t('没有这条记忆'))
        return send(res, 200, restored)
      }
      case 'GET /api/archive':
        return send(res, 200, pet().memory.searchArchive(q.get('q') ?? '', { limit: Math.min(100, Number(q.get('limit')) || 50) }))
      case 'GET /api/context':
        return send(res, 200, ag().context())
      case 'POST /api/context/compact':
        try {
          await ag().compact()
        } catch (e) {
          throw new HttpError(502, t('整理失败了，原来的对话都还在：{msg}', { msg: (e as Error).message }))
        }
        return send(res, 200, ag().context())
      case 'GET /api/status':
        return send(res, 200, pet().life.status())
      case 'GET /api/life/today':
        return send(res, 200, pet().life.today())
      // round 4: her body, feeding and gifts, pokes, sleep times (src/life/http.ts)
      case 'GET /api/life/:id':
      case 'POST /api/life/:id':
      case 'PUT /api/life/:id': {
        if (seg.length !== 3) break
        const out = await handleLifeApi(pet(), { method: m, id, query: q, body: m === 'GET' ? {} : await json(req) })
        if (out === undefined) break
        return send(res, 200, out)
      }
      // round 4: the shared weather place and this pet's wardrobe (src/weather/http.ts)
      case 'GET /api/weather':
      case 'PUT /api/weather':
      case 'POST /api/weather':
      case 'GET /api/weather/:id':
      case 'PUT /api/weather/:id':
      case 'POST /api/weather/:id':
      case 'GET /api/wardrobe':
      case 'PUT /api/wardrobe': {
        if (seg.length > 3) break
        const wid = seg[1] === 'wardrobe' ? 'wardrobe' : id
        const out = await handleWeatherApi(pet(), { method: m, id: wid, query: q, body: m === 'GET' ? {} : await json(req) })
        if (out === undefined) break
        return send(res, 200, out)
      }
      // chat apps: Telegram / QQ / WeChat per pet (src/channels/http.ts)
      case 'GET /api/channels':
      case 'GET /api/channels/:id':
      case 'PUT /api/channels/:id':
      case 'POST /api/channels/:id':
      case 'DELETE /api/channels/:id': {
        const petId = q.get('pet') || hub.defaultPet() || 'main'
        const out = await handleChannelsApi(hub, petId, { method: m, seg: seg.slice(2).map(decodeURIComponent), query: q, body: m === 'GET' || m === 'DELETE' ? {} : await json(req) })
        if (out === undefined) break
        return send(res, 200, out)
      }
      // round 4 (G): token use of all pets, per day (src/stats/)
      case 'GET /api/stats/:id':
        if (id !== 'tokens' || seg.length !== 3) break
        return send(res, 200, tokenStats(hub, Number(q.get('days') ?? 7)))
      case 'POST /api/approvals/:id': {
        const d = (await json(req)).decision
        // without ?pet= the approval is looked up among the awake pets
        const owner = q.get('pet') ? pet() : (hub.pets.loaded().find((x) => x.agent.pendingApprovals().some((p) => p.id === id)) ?? pet())
        owner.agent.decide(id, d === 'allow' ? 'allow' : 'deny')
        return send(res, 200, { ok: true })
      }
      // ---- update check (src/core/update.ts) ----
      case 'GET /api/update':
        return send(res, 200, await checkForUpdate(hub, { force: q.get('force') === '1' }))
      case 'POST /api/update/dismiss': {
        const b = await json(req)
        dismissUpdate(hub, String(b.version ?? ''))
        return send(res, 200, { ok: true })
      }
      // ---- social: moments & daily secret diary (src/social/) ----
      case 'GET /api/moments':
        return send(res, 200, listMoments(hub as CoreHub, Math.max(1, Math.min(100, Number(q.get('limit')) || 30))))
      case 'POST /api/moments': {
        const b = await json(req)
        try {
          return send(
            res,
            200,
            await generateMoment(hub as CoreHub, {
              petId: typeof b.petId === 'string' ? b.petId : undefined,
              prompt: typeof b.prompt === 'string' ? b.prompt.slice(0, 200) : undefined,
            }),
          )
        } catch (e) {
          rethrowClient(e)
        }
      }
      case 'POST /api/moments/:id': {
        if (seg[3] === 'like') {
          try {
            return send(res, 200, toggleLikeMoment(hub as CoreHub, id, 'user'))
          } catch (e) {
            rethrowClient(e)
          }
        }
        if (seg[3] === 'comment') {
          const b = await json(req)
          const text = typeof b.text === 'string' ? b.text.trim() : ''
          if (!text) throw new HttpError(400, t('评论内容不能是空的'))
          try {
            return send(
              res,
              200,
              await addMomentComment(hub as CoreHub, id, text.slice(0, 500), {
                authorId: 'user',
                ...(typeof b.replyToId === 'string' ? { replyToId: b.replyToId } : {}),
              }),
            )
          } catch (e) {
            rethrowClient(e)
          }
        }
        break
      }
      case 'DELETE /api/moments/:id':
        deleteMoment(hub as CoreHub, id)
        return send(res, 200, { ok: true })
      case 'GET /api/diary':
        return send(res, 200, listDiaries(pet(), Math.max(1, Math.min(90, Number(q.get('limit')) || 30))))
      case 'POST /api/diary/generate': {
        const b = await json(req)
        try {
          return send(
            res,
            200,
            await generateDiary(pet(), {
              day: typeof b.day === 'string' ? b.day : undefined,
              force: !!b.force,
            }),
          )
        } catch (e) {
          rethrowClient(e)
        }
      }
      case 'DELETE /api/diary/:id':
        deleteDiary(pet(), id)
        return send(res, 200, { ok: true })
      case 'GET /api/pair':
        if (!a.local) throw new HttpError(403, t('配对码只能在电脑本机上看'))
        return send(res, 200, pairInfo(q.get('refresh') === '1' || q.get('refresh') === 'true'))
      case 'GET /api/events': {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
        res.write('retry: 3000\n\n')
        sse.add(res)
        req.on('close', () => sse.delete(res))
        return
      }
    }
    throw new HttpError(404, t('没有这个接口'))
  }

  function emitStickers(stickers: CustomSticker[]) {
    const petId = hub.defaultPet() || 'main'
    if (isHub(base)) hub.emit({ type: 'stickers', stickers, petId } as never)
    else base.bus.emit({ type: 'stickers', stickers })
  }

  function findFile(id: string, petId: string | null) {
    const seen = new Set<App>()
    const candidates: App[] = []
    const add = (p: App | null) => {
      if (p && !seen.has(p)) {
        seen.add(p)
        candidates.push(p)
      }
    }
    if (petId) add(hub.pet(petId))
    try {
      add(hub.pet(null))
    } catch {}
    for (const p of hub.pets.loaded()) add(p)
    for (const p of candidates) {
      const f = readFileRef(p, id)
      if (f) return f
    }
    return null
  }

  async function serveFile(res: ServerResponse, id: string, petId: string | null) {
    const f = findFile(id, petId)
    if (!f) throw new HttpError(404, t('图片找不到了'))
    res.writeHead(200, { 'content-type': f.mime, 'cache-control': 'private, max-age=31536000, immutable', 'content-length': f.bytes.length })
    res.end(f.bytes)
  }

  async function serveStatic(req: IncomingMessage, res: ServerResponse, path: string) {
    let file = normalize(join(WEB_DIST, decodeURIComponent(path)))
    if (!inspectStaticFile(WEB_DIST, file).inside) throw new HttpError(403, t('不允许'))
    let st = await stat(file).catch(() => null)
    if (st?.isDirectory()) {
      file = join(file, 'index.html')
      st = await stat(file).catch(() => null)
    }
    if (!st) {
      if (extname(path) && !path.endsWith('.html')) throw new HttpError(404, t('文件不存在'))
      file = join(WEB_DIST, 'index.html') // SPA fallback
      st = await stat(file).catch(() => null)
    }
    if (!st) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      const head = '<!doctype html><meta charset="utf-8"><title>OpenFish</title><body style="font:20px/1.6 sans-serif;background:#0b1b3a;color:#eef4ff;padding:2em">'
      const title = t('🐋 OpenFish 在运行')
      const body = t('不过网页界面还没构建。在项目文件夹里运行 {cmd}（或者直接 {start}），再刷新这个页面。', { cmd: '<code>npm run build -w web</code>', start: '<code>npm start</code>' })
      return res.end(`${head}<h1>${title}</h1><p>${body}</p>`)
    }
    const { hashed } = inspectStaticFile(WEB_DIST, file)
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
    const origin = req.headers.origin
    const corsAllowed = isAllowedCorsOrigin(origin, app.config.get().server.lan)
    if (origin && corsAllowed && (path.startsWith('/api/') || path.startsWith('/files/'))) {
      res.setHeader('access-control-allow-origin', origin)
      res.setHeader('access-control-allow-credentials', 'true')
      res.setHeader('access-control-allow-headers', 'Content-Type, Authorization')
      res.setHeader('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
      res.setHeader('vary', 'Origin')
    }
    if (req.method === 'OPTIONS' && (path.startsWith('/api/') || path.startsWith('/files/'))) {
      res.writeHead(corsAllowed || !origin ? 204 : 403)
      return res.end()
    }
    try {
      if (path.startsWith('/api/')) return await api(req, res, path, url.searchParams, access(req, url))
      if (path.startsWith('/files/')) {
        const a = access(req, url)
        if (a.lanOff) throw new HttpError(403, t('电脑上的 OpenFish 关掉了「允许手机连接」'))
        if (!a.ok) throw new HttpError(401, t('这台设备还没配对'), { needPair: true })
        return await serveFile(res, path.slice(7), url.searchParams.get('pet'))
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, t('不支持'))
      return await serveStatic(req, res, path)
    } catch (e) {
      if (res.headersSent) return res.end()
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...e.extra })
      const st = (e as { status?: unknown })?.status
      if (typeof st === 'number' && st >= 400 && st < 600 && e instanceof Error) return send(res, st, { error: e.message })
      app.log('server', `${req.method} ${path} 出错`, e)
      const msg = e instanceof Error && /[一-鿿]/.test(e.message) ? e.message : t('服务器出了点问题，看看日志')
      send(res, 500, { error: msg })
    }
  })
  server.keepAliveTimeout = 65_000

  const listen = (p: number, h: string) =>
    new Promise<void>((ok, fail) => {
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
      server.listen(h === '::' ? { port: p, host: '::', ipv6Only: false } : { port: p, host: h })
    })
  /** '::' uses explicit dual-stack and falls back to IPv4 where IPv6 is missing. */
  const listenAny = async (p: number, h: string) => {
    try {
      await listen(p, h)
      return h
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if ((code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL' || code === 'EINVAL') && h === '::') return listen(p, '0.0.0.0').then(() => '0.0.0.0')
      throw e
    }
  }
  /** Same port, other interfaces. Closes SSE + active connections cleanly before re-listening. */
  let rebinding: Promise<void> = Promise.resolve()
  function rebind(h: string): Promise<void> {
    const run = async () => {
      if (h === bound || (h === '::' && bound === '0.0.0.0')) return
      const prev = bound
      for (const res of sse) res.end()
      sse.clear()
      await new Promise<void>((r) => {
        server.close(() => r())
        server.closeAllConnections?.()
      })
      try {
        bound = await listenAny(port, h)
        app.log('server', h === '127.0.0.1' ? '只让这台电脑连' : '允许局域网里的设备连')
      } catch (e) {
        app.log('server', '切换局域网访问失败，保持原样', e)
        bound = await listenAny(port, prev).catch(() => {
          throw new Error(t('切换「允许手机连接」失败了，重启 OpenFish 试试'))
        })
      }
    }
    rebinding = rebinding.then(run, run)
    return rebinding
  }

  const want = opts.port ?? app.config.get().server.port
  let bound = resolveListenHost(opts.host, app.config.get().server.lan)
  for (let p = want, tries = 0; ; p++, tries++) {
    try {
      bound = await listenAny(p, bound)
      port = (server.address() as { port: number }).port
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE' && tries < 20 && want !== 0) continue
      throw e
    }
  }
  const stopSocial = hub.db && typeof hub.db.exec === 'function' ? startSocialScheduler(hub as CoreHub) : () => {}
  return {
    server,
    port,
    close: () =>
      new Promise<void>((r) => {
        unsubscribe()
        offSettings()
        stopSocial()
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
