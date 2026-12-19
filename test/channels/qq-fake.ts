// A fake of the official QQ bot API (the parts OpenFish uses), for tests. No real AppID exists here and none is asked for.
// Shapes follow the official docs (read 2026-12-18); every fixture names its source page.
// It enforces the rules the adapter must keep: token in every call, msg_id valid for 60 minutes and 4 replies, msg_seq not
// repeated, active messages allowed / refused / switched off by the user, recall (is_wakeup) once per period.
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { acceptKey, encodeFrame, FrameReader, MessageAssembler } from '../../src/channels/qq/ws.ts'

const DAY = 24 * 3600_000

// https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html (示例1)
export const C2C_EXAMPLE = {
  id: 'ROBOT1.0_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  author: { id: 'A1B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4', user_openid: 'A1B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4', union_openid: '', username: '', bot: false },
  content: '你好，今天有什么推荐的活动吗？',
  message_type: 0,
  message_scene: { source: 'default', ext: ['msg_idx=REFIDX_xxxxxxxxxxxxxxx=='] },
  timestamp: '2026-07-21T10:00:00+08:00',
}
// https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html (示例3, a quoted message)
export const C2C_QUOTE_EXAMPLE = {
  id: 'ROBOT1.0_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
  author: { id: 'C3D4E5F6A1B2C3D4E5F6A1B2C3D4E5F6', user_openid: 'C3D4E5F6A1B2C3D4E5F6A1B2C3D4E5F6', union_openid: '', username: '', bot: false },
  content: '这个建议很有帮助，谢谢你！',
  message_type: 103,
  msg_elements: [{ msg_idx: 'REFIDX_aaaaaaaaaaaaaaa==', message_type: 103, content: '每天坚持阅读半小时，一个月后你会发现自己的变化' }],
  message_scene: { source: 'default', ext: ['ref_msg_idx=REFIDX_aaaaaaaaaaaaaaa==', 'msg_idx=REFIDX_zzzzzzzzzzzzzzz=='] },
  timestamp: '2026-07-21T10:02:00+08:00',
}
// https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html (返回示例: expires_in is a string there)
export const TOKEN_EXAMPLE = { access_token: 'ACCESS_TOKEN', expires_in: '7200' }
// https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html (失败)
export const TOKEN_FAIL_EXAMPLE = { code: 100016, message: 'invalid appid or secret' }
// https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html (响应示例)
export const SENT_EXAMPLE = { id: 'ROBOT1.0_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', timestamp: '2026-07-21T10:30:00+08:00' }
// https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_files.post.html (上传成功)
export const UPLOAD_EXAMPLE = { file_uuid: 'uuid_a1b2c3d4e5f6', file_info: 'AE86C5D3F0E14B238C656C0F6DD1D0479C', ttl: 300 }
// https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/api-call-guide.html (失败响应示例)
export const ERROR_EXAMPLE = { err_code: 40034005, message: '回复消息msg_id已过期', trace_id: '4a8a61565b909f199b1ec169fdd6f49e' }
// https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html (Hello / READY / RESUMED)
export const HELLO_EXAMPLE = { op: 10, d: { heartbeat_interval: 45000 } }
export const READY_EXAMPLE = { op: 0, s: 1, t: 'READY', d: { version: 1, session_id: '082ee18c-0be3-491b-9d8b-fbd95c51673a', user: { id: '6158788878435714165', username: '群pro测试机器人', bot: true }, shard: [0, 0] } }

export interface Sent { path: string; openid: string; body: any; auth: string; at: number; ok: boolean; err?: number }
interface Inbound { at: number; replies: number; seqs: Set<number> }
interface Peer { userOff: boolean; lastUserAt?: number; wakeUsed: Set<number> }
interface WsClient { sock: Socket; identified: boolean; session: string }

export interface FakeQQ {
  url: string
  appId: string; secret: string; botName: string
  /** Test clock shared with the adapter's ctx.now(). */
  now: () => number
  tokens: string[] // every token handed out, in order
  tokenRequests: number
  tokenTtl: number // seconds
  failToken: 0 | 100016 | 'down' | 'ipwall'
  activePolicy: 'allow' | 'deny' | 'rate'
  wakePolicy: 'allow' | 'deny'
  sent: Sent[]
  uploads: { openid: string; body: any; data: Buffer }[]
  identifies: any[]; resumes: any[]; heartbeats: any[]
  images: Map<string, Buffer>
  /** The user writes to the bot privately. Returns the message id. */
  userSays(openid: string, text: string, o?: { image?: string; username?: string; face?: boolean; raw?: any }): string
  /** A member @-mentions the bot in a QQ group. Returns the message id. */
  groupSays(groupOpenid: string, memberOpenid: string, text: string, o?: { username?: string; groupName?: string; image?: string }): string
  dispatch(t: string, d: any): void
  /** Every msg_id so far is past its 60 minutes (for runs on the real clock). */
  expireAll(): void
  /** The platform forgets the current token (the next call with it gets 401). */
  revokeToken(): void
  /** Cut every websocket without a close frame (network drop). */
  drop(): void
  /** Send an opcode to the client (7 reconnect, 9 invalid session). */
  op(op: number, d?: unknown): void
  wsClients(): number
  waitFor(pred: () => boolean, ms?: number): Promise<void>
  close(): Promise<void>
}

const read = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const c: Buffer[] = []
    req.on('data', (d) => c.push(d))
    req.on('end', () => resolve(Buffer.concat(c)))
    req.on('error', () => resolve(Buffer.concat(c)))
  })

export async function startFakeQQ(o: { now: () => number; appId?: string; secret?: string; botName?: string; heartbeatMs?: number }): Promise<FakeQQ> {
  const appId = o.appId ?? '102345678'
  const secret = o.secret ?? 'S3cr3tAppSecretValue0123456789ab'
  const inbound = new Map<string, Inbound>() // msg_id → replies
  const peers = new Map<string, Peer>()
  const clients = new Set<WsClient>()
  const events: { s: number; t: string; d: any }[] = []
  let s = 1
  let tokenN = 0
  let currentToken = ''
  let previousToken = ''
  let tokenUntil = 0
  let nextMsg = 1
  const peer = (id: string) => { let p = peers.get(id); if (!p) peers.set(id, (p = { userOff: false, wakeUsed: new Set() })); return p }

  const fake: FakeQQ = {
    url: '', appId, secret, botName: o.botName ?? '大肥鱼',
    now: o.now, tokens: [], tokenRequests: 0, tokenTtl: 7200, failToken: 0, activePolicy: 'allow', wakePolicy: 'allow',
    sent: [], uploads: [], identifies: [], resumes: [], heartbeats: [], images: new Map(),
    userSays(openid, text, x = {}) {
      const id = `ROBOT1.0_${(nextMsg++).toString().padStart(4, '0')}${'x'.repeat(48)}`
      inbound.set(id, { at: o.now(), replies: 0, seqs: new Set() })
      const p = peer(openid)
      p.lastUserAt = o.now()
      p.wakeUsed = new Set()
      const d = x.raw ?? {
        ...C2C_EXAMPLE,
        id,
        author: { ...C2C_EXAMPLE.author, id: openid, user_openid: openid, username: x.username ?? '' },
        content: x.face ? `${text}<faceType=1,faceId="14",ext="${Buffer.from(JSON.stringify({ text: '[微笑]' })).toString('base64')}">` : text,
        timestamp: new Date(o.now()).toISOString(),
        ...(x.image ? { attachments: [{ content_type: 'image/png', filename: x.image, url: `${fake.url}/img/${x.image}`, size: fake.images.get(x.image)?.length ?? 0, width: 2, height: 2 }] } : {}),
      }
      fake.dispatch('C2C_MESSAGE_CREATE', { ...d, id })
      return id
    },
    groupSays(groupOpenid, memberOpenid, text, x = {}) {
      const id = `ROBOT1.0_GRP_${(nextMsg++).toString().padStart(4, '0')}${'x'.repeat(44)}`
      inbound.set(id, { at: o.now(), replies: 0, seqs: new Set() })
      const p = peer('group:' + groupOpenid)
      p.lastUserAt = o.now()
      p.wakeUsed = new Set()
      const d = {
        id,
        group_openid: groupOpenid,
        ...(x.groupName ? { group_name: x.groupName } : {}),
        author: { id: memberOpenid, member_openid: memberOpenid, username: x.username ?? '', bot: false },
        content: text,
        timestamp: new Date(o.now()).toISOString(),
        ...(x.image ? { attachments: [{ content_type: 'image/png', filename: x.image, url: `${fake.url}/img/${x.image}`, size: fake.images.get(x.image)?.length ?? 0, width: 2, height: 2 }] } : {}),
      }
      fake.dispatch('GROUP_AT_MESSAGE_CREATE', d)
      return id
    },
    dispatch(t, d) {
      const ev = { s: ++s, t, d }
      events.push(ev)
      if (t === 'C2C_MSG_REJECT' || t === 'C2C_MSG_RECEIVE') peer(String(d.openid)).userOff = t === 'C2C_MSG_REJECT'
      for (const c of clients) if (c.identified) wsSend(c, { op: 0, id: 'evt_' + ev.s, ...ev })
    },
    expireAll() { for (const ib of inbound.values()) ib.at = -Infinity },
    revokeToken() { currentToken = ''; previousToken = ''; tokenUntil = 0 },
    drop() { for (const c of clients) c.sock.destroy(); clients.clear() },
    op(op, d) { for (const c of clients) wsSend(c, { op, ...(d === undefined ? {} : { d }) }) },
    wsClients: () => [...clients].filter((c) => c.identified).length,
    async waitFor(pred, ms = 8000) {
      const end = Date.now() + ms
      while (!pred()) {
        if (Date.now() > end) throw new Error('fake QQ: timed out waiting')
        await new Promise((r) => setTimeout(r, 20))
      }
    },
    close: () => new Promise((r) => { fake.drop(); server.closeAllConnections?.(); server.close(() => r()) }),
  }

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const authOk = (req: IncomingMessage) => {
    const a = String(req.headers.authorization ?? '')
    if (!a.startsWith('QQBot ')) return false
    const tok = a.slice(6)
    return (tok === currentToken && o.now() < tokenUntil) || (tok === previousToken && o.now() < tokenUntil - fake.tokenTtl * 1000 + 60_000)
  }

  function wsSend(c: WsClient, obj: unknown) {
    if (!c.sock.destroyed) c.sock.write(encodeFrame(0x1, Buffer.from(JSON.stringify(obj)), false))
  }

  const server: Server = createServer(async (req, res) => {
    const body = await read(req)
    const url = new URL(req.url ?? '/', 'http://x')
    let j: any = null
    try { j = body.length ? JSON.parse(body.toString('utf8')) : null } catch {}
    if (req.method === 'POST' && url.pathname === '/app/getAppAccessToken') {
      fake.tokenRequests++
      if (fake.failToken === 'down') return req.socket.destroy()
      if (fake.failToken === 'ipwall') return json(res, 200, { code: 11298, message: '接口访问源IP不在白名单' })
      if (fake.failToken === 100016 || j?.appId !== appId || j?.clientSecret !== secret) return json(res, 200, TOKEN_FAIL_EXAMPLE)
      // the same token until its last 60 s, then a new one (the old one keeps working for those 60 s)
      if (!currentToken || o.now() >= tokenUntil - 60_000) {
        previousToken = currentToken
        currentToken = `qq-access-token-${++tokenN}-${'k'.repeat(24)}`
        tokenUntil = o.now() + fake.tokenTtl * 1000
        fake.tokens.push(currentToken)
      }
      return json(res, 200, { ...TOKEN_EXAMPLE, access_token: currentToken, expires_in: String(Math.round((tokenUntil - o.now()) / 1000)) })
    }
    if (req.method === 'GET' && url.pathname.startsWith('/img/')) {
      const img = fake.images.get(url.pathname.slice(5))
      if (!img) { res.writeHead(404); return res.end() }
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(img)
    }
    if (!authOk(req)) return json(res, 401, { err_code: 11243, message: 'check token not pass', trace_id: 't' })
    if (req.method === 'GET' && url.pathname === '/gateway') return json(res, 200, { url: fake.url.replace('http://', 'ws://') + '/websocket/' })
    const m = /^\/v2\/(users|groups)\/([^/]+)\/(messages|files)$/.exec(url.pathname)
    if (req.method === 'POST' && m) {
      const isGrp = m[1] === 'groups'
      const rawId = decodeURIComponent(m[2])
      const openid = isGrp ? 'group:' + rawId : rawId
      if (m[3] === 'files') {
        if (typeof j?.file_data !== 'string' || j.file_type !== 1) return json(res, 400, { err_code: 850019, message: '不支持的文件格式' })
        fake.uploads.push({ openid, body: j, data: Buffer.from(j.file_data, 'base64') })
        return json(res, 200, { ...UPLOAD_EXAMPLE, file_info: 'FILEINFO_' + fake.uploads.length })
      }
      const rec: Sent = { path: url.pathname, openid, body: j, auth: String(req.headers.authorization), at: o.now(), ok: false }
      fake.sent.push(rec)
      const fail = (code: number, message: string, status = 400) => { rec.err = code; json(res, status, { err_code: code, message, trace_id: 't' }) }
      if (j?.msg_type === 7 && !String(j?.media?.file_info ?? '').startsWith('FILEINFO_')) return fail(304080, '文件信息无效')
      const p = peer(openid)
      if (j?.msg_id) {
        const ib = inbound.get(j.msg_id)
        if (!ib) return fail(40034024, '请求参数msg_id无效或越权')
        if (o.now() - ib.at > 60 * 60_000) return fail(40034005, '回复消息msg_id已过期')
        if (ib.replies >= 4) return fail(40034128, '被动回复时间或次数超限')
        const seq = Number(j.msg_seq ?? 1)
        if (ib.seqs.has(seq)) return fail(40054005, '消息被去重')
        ib.seqs.add(seq)
        ib.replies++
      } else if (j?.is_wakeup) {
        const d = p.lastUserAt === undefined ? Infinity : o.now() - p.lastUserAt
        const period = [1, 3, 7, 30].findIndex((n) => d < n * DAY)
        if (fake.wakePolicy === 'deny' || period < 0) return fail(40034123, '不支持召回消息')
        if (p.wakeUsed.has(period)) return fail(40034122, '召回消息已达区间上限')
        p.wakeUsed.add(period)
      } else {
        if (p.userOff) return fail(40054013, '用户拒收消息')
        if (fake.activePolicy === 'deny') return fail(40034105, '主动消息发送失败，无权限')
        if (fake.activePolicy === 'rate') return fail(40034100, '主动消息发送超过频控限制')
      }
      rec.ok = true
      return json(res, 200, { ...SENT_EXAMPLE, id: `ROBOT1.0_out_${fake.sent.length}` })
    }
    json(res, 404, { err_code: 404, message: 'not found' })
  })

  server.on('upgrade', (req: IncomingMessage, sock: Socket, head: Buffer) => {
    if (!req.url?.startsWith('/websocket')) return sock.destroy()
    const key = String(req.headers['sec-websocket-key'] ?? '')
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`)
    const c: WsClient = { sock, identified: false, session: '' }
    clients.add(c)
    const reader = new FrameReader()
    const asm = new MessageAssembler({
      message: (data) => {
        let p: any
        try { p = JSON.parse(data.toString('utf8')) } catch { return }
        if (p.op === 1) { fake.heartbeats.push(p); return wsSend(c, { op: 11 }) }
        if (p.op === 2) {
          fake.identifies.push(p.d)
          if (p.d?.token !== `QQBot ${currentToken}`) return closeWith(4004)
          if (p.d?.intents !== 1 << 25) return closeWith(4014)
          c.identified = true
          c.session = `session-${fake.identifies.length}`
          return wsSend(c, { ...READY_EXAMPLE, s: ++s, d: { ...READY_EXAMPLE.d, session_id: c.session, user: { ...READY_EXAMPLE.d.user, username: fake.botName } } })
        }
        if (p.op === 6) {
          fake.resumes.push(p.d)
          if (p.d?.token !== `QQBot ${currentToken}` || !String(p.d?.session_id).startsWith('session-')) return closeWith(4006)
          c.identified = true
          c.session = p.d.session_id
          for (const ev of events.filter((e) => e.s > Number(p.d.seq))) wsSend(c, { op: 0, id: 'evt_' + ev.s, ...ev }) // missed events
          return wsSend(c, { op: 0, s: ++s, t: 'RESUMED', d: '' })
        }
      },
      ping: (pl) => sock.write(encodeFrame(0xa, pl, false)),
      close: () => { clients.delete(c); sock.end() },
    })
    const closeWith = (code: number) => {
      const pl = Buffer.alloc(2)
      pl.writeUInt16BE(code)
      sock.write(encodeFrame(0x8, pl, false))
      clients.delete(c)
      sock.end()
    }
    sock.on('data', (d: Buffer) => { try { for (const f of reader.push(d)) asm.feed(f) } catch { sock.destroy() } })
    sock.on('close', () => clients.delete(c))
    sock.on('error', () => {})
    if (head.length) sock.emit('data', head)
    wsSend(c, { ...HELLO_EXAMPLE, d: { heartbeat_interval: o.heartbeatMs ?? 1000 } })
  })

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as { port: number }).port
  fake.url = `http://127.0.0.1:${port}`
  return fake
}

/** An http proxy that counts plain forwards and CONNECT tunnels (the websocket goes through CONNECT). */
export async function startCountingProxy(): Promise<{ url: string; forwards: number; tunnels: number; close(): Promise<void> }> {
  const { request } = await import('node:http')
  const { connect } = await import('node:net')
  const sockets = new Set<Socket>()
  const p = { url: '', forwards: 0, tunnels: 0, close: async () => {} }
  const server = createServer((req, res) => {
    p.forwards++
    let target: URL
    try { target = new URL(req.url ?? '') } catch { res.writeHead(400); return res.end() }
    const up = request({ host: target.hostname, port: target.port, path: target.pathname + target.search, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers)
      r.pipe(res)
    })
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
    req.pipe(up)
  })
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    p.tunnels++
    const [host, port] = String(req.url).split(':')
    const up = connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) up.write(head)
      up.pipe(client)
      client.pipe(up)
    })
    sockets.add(up)
    up.on('error', () => client.destroy())
    client.on('error', () => up.destroy())
  })
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  p.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  p.close = () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()) })
  return p
}
