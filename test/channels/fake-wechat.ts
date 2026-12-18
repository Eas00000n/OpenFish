// A fake of WeChat's bot interface (Tencent iLink) for tests: no real account, no real network.
// Response shapes are taken from Tencent's public protocol description and the plugin's public types:
//   https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md
//   https://github.com/Tencent/openclaw-weixin/blob/main/src/api/types.ts
// The reply rules (a context_token lasts ~24 h and ~10 messages; ret -2 after that; -14 = stale bot token) are what
// open-source hosts observed, e.g. https://github.com/epiral/weixin-bot/issues/3 and https://weilink.readthedocs.io/en/latest/usage/gotchas/
import http from 'node:http'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'

export const BOT_TOKEN = 'ilinkbot_tok_' + 'S3cr3tT0k3nV4lu3XyZ0123456789abcdef'
export const OWNER = 'o9cq80_owner@im.wechat'
export const BOT_ID = 'b0t1d@im.bot'

/** Recorded from protocol.md: the QR answer and a confirmed status. */
export const FIXTURE_QR = { qrcode: 'qr-0001', qrcode_img_content: 'https://liteapp.weixin.qq.com/q/7GiQu1?qrcode=qr-0001&bot_type=3' }
export const fixtureConfirmed = (base: string) => ({ status: 'confirmed', bot_token: BOT_TOKEN, ilink_bot_id: BOT_ID, baseurl: base, ilink_user_id: OWNER })
/** A user text message as getupdates returns it (protocol.md "WeixinMessage"). message_id is a uint64 on the wire. */
export function fixtureText(text: string, o: { from?: string; id?: string; ct?: string; group?: string } = {}) {
  return {
    seq: 1, message_id: o.id ?? '7401234567890123456', from_user_id: o.from ?? OWNER, to_user_id: BOT_ID, create_time_ms: Date.now(),
    session_id: 's1', ...(o.group ? { group_id: o.group } : {}), message_type: 1, message_state: 2,
    item_list: [{ type: 1, text_item: { text } }], context_token: o.ct ?? 'ct-' + randomBytes(6).toString('hex'),
  }
}

export const enc = (b: Buffer, k: Buffer) => { const c = createCipheriv('aes-128-ecb', k, null); return Buffer.concat([c.update(b), c.final()]) }
export const dec = (b: Buffer, k: Buffer) => { const d = createDecipheriv('aes-128-ecb', k, null); return Buffer.concat([d.update(b), d.final()]) }

export interface Req { method: string; path: string; query: URLSearchParams; headers: http.IncomingHttpHeaders; body: any; raw: Buffer }

export interface FakeWechat {
  url: string
  reqs: Req[]
  /** answers for get_qrcode_status, one per poll; when empty: 'wait' after a short hold */
  qrStatuses: any[]
  /** messages for the next getupdates */
  push(...msgs: any[]): void
  /** CDN: files to download by encrypted_query_param */
  files: Map<string, Buffer>
  uploads: { param: string; body: Buffer; filekey: string }[]
  sent: any[] // sendmessage msg objects accepted
  /** -14 on every bot call while true */
  stale: boolean
  /** connection reset on every request while true */
  down: boolean
  /** a context token accepts this many messages */
  perToken: number
  qrCount: number
  close(): Promise<void>
}

export async function startFakeWechat(o: { hold?: number } = {}): Promise<FakeWechat> {
  const hold = o.hold ?? 300
  let queue: any[] = []
  let waiter: (() => void) | null = null
  const used = new Map<string, number>()
  const known = new Set<string>()
  const f: FakeWechat = {
    url: '', reqs: [], qrStatuses: [], files: new Map(), uploads: [], sent: [], stale: false, down: false, perToken: 10, qrCount: 0,
    push(...msgs) {
      for (const m of msgs) if (m.context_token) known.add(m.context_token)
      queue.push(...msgs)
      waiter?.()
    },
    close: () => new Promise((r) => { waiter?.(); server.closeAllConnections(); server.close(() => r()) }),
  }
  const json = (res: http.ServerResponse, body: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    // uint64 ids go out as bare numbers, like the real server
    res.end(JSON.stringify(body).replace(/"message_id":"(\d{16,})"/g, '"message_id":$1'))
  }
  const authed = (r: Req) => r.headers.authorization === `Bearer ${BOT_TOKEN}` && r.headers.authorizationtype === 'ilink_bot_token'
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks)
    const u = new URL(req.url!, 'http://x')
    let body: any = null
    if ((req.headers['content-type'] ?? '').includes('json')) try { body = JSON.parse(raw.toString()) } catch {}
    const r: Req = { method: req.method!, path: u.pathname, query: u.searchParams, headers: req.headers, body, raw }
    f.reqs.push(r)
    if (f.down) return req.socket.destroy()
    const p = u.pathname
    if (p === '/ilink/bot/get_bot_qrcode') {
      f.qrCount++
      return json(res, { ...FIXTURE_QR, qrcode: 'qr-000' + f.qrCount })
    }
    if (p === '/ilink/bot/get_qrcode_status') {
      const next = f.qrStatuses.shift()
      if (next) return json(res, typeof next === 'function' ? next(f.url) : next)
      await new Promise((ok) => setTimeout(ok, hold))
      return json(res, { status: 'wait' })
    }
    if (p.startsWith('/c2c/upload')) {
      const param = 'dl-' + randomBytes(4).toString('hex')
      f.uploads.push({ param, body: raw, filekey: u.searchParams.get('filekey') ?? '' })
      res.writeHead(200, { 'x-encrypted-param': param })
      return res.end()
    }
    if (p.startsWith('/c2c/download')) {
      const b = f.files.get(u.searchParams.get('encrypted_query_param') ?? '')
      if (!b) { res.writeHead(404); return res.end() }
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      return res.end(b)
    }
    if (!p.startsWith('/ilink/bot/')) { res.writeHead(404); return res.end() }
    if (f.stale || !authed(r)) return json(res, { ret: -14, errcode: -14, errmsg: 'session timeout' })
    switch (p) {
      case '/ilink/bot/getupdates': {
        if (!queue.length) await new Promise<void>((ok) => { waiter = ok; setTimeout(ok, hold) })
        waiter = null
        const msgs = queue
        queue = []
        return json(res, { ret: 0, msgs, get_updates_buf: 'cur-' + f.reqs.length, longpolling_timeout_ms: hold })
      }
      case '/ilink/bot/sendmessage': {
        const m = body?.msg
        const ct = m?.context_token
        if (!ct || !known.has(ct)) return json(res, { ret: -2, errmsg: 'invalid context' })
        const n = (used.get(ct) ?? 0) + 1
        if (n > f.perToken) return json(res, { ret: -2, errmsg: 'quota' })
        used.set(ct, n)
        f.sent.push(m)
        return json(res, { ret: 0, errmsg: '', message_id: String(9000000000000000000n + BigInt(f.sent.length)) })
      }
      case '/ilink/bot/getuploadurl':
        return json(res, { upload_param: 'up-' + body.filekey })
      case '/ilink/bot/getconfig':
        return json(res, { ret: 0, typing_ticket: Buffer.from('ticket-' + body.ilink_user_id).toString('base64') })
      case '/ilink/bot/sendtyping':
      case '/ilink/bot/msg/notifystart':
      case '/ilink/bot/msg/notifystop':
        return json(res, { ret: 0, errmsg: '' })
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  f.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return f
}
