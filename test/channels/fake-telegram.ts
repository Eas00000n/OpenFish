// A small fake of the Telegram Bot API (the parts OpenFish uses), for tests. No real token exists here and none is needed:
// bots are made up per test. Also a tiny HTTP forward proxy that counts what goes through it.
import { createServer, request as httpRequest, type Server, type IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'

export interface Call { method: string; params: Record<string, any>; files: Record<string, { name: string; mime: string; data: Buffer }>; at: number }
interface Bot { token: string; id: number; username: string; updates: any[]; nextUpdate: number; nextMsg: number; calls: Call[]; waiters: (() => void)[]; offsetSeen: number }
export interface FakeUser { id: number; first_name: string; last_name?: string; username?: string }

export interface FakeTelegram {
  url: string
  bot(token: string, username: string): void
  calls(token: string, method?: string): Call[]
  /** The user writes to the bot in a private chat (or a group when chat is given). */
  send(token: string, from: FakeUser, m: { text?: string; photo?: Buffer; sticker?: { emoji: string; data: Buffer; animated?: boolean }; voice?: boolean; editOf?: number; replyTo?: { message_id: number; text: string; fromBot?: boolean }; chat?: { id: number; type: 'group' | 'supergroup'; title: string } }): number
  press(token: string, from: FakeUser, messageId: number, data: string): string
  addToGroup(token: string, by: FakeUser, chat: { id: number; title: string }): void
  waitCall(token: string, method: string, pred?: (c: Call) => boolean, ms?: number): Promise<Call>
  /** Network down: every request is cut off; up again restores. */
  down(): void
  up(): void
  floodNext(method: string, times: number, retryAfter: number): void
  requests: number // all requests seen
  paths: string[] // every request path (the tokens are in there, as on the real API)
  close(): Promise<void>
}

function parseMultipart(body: Buffer, type: string) {
  const b = /boundary=(.+)$/.exec(type)?.[1]
  const params: Record<string, any> = {}
  const files: Call['files'] = {}
  if (!b) return { params, files }
  const sep = Buffer.from('--' + b)
  let i = body.indexOf(sep)
  while (i >= 0) {
    const next = body.indexOf(sep, i + sep.length)
    if (next < 0) break
    const part = body.subarray(i + sep.length + 2, next - 2)
    const headEnd = part.indexOf('\r\n\r\n')
    const head = part.subarray(0, headEnd).toString()
    const data = part.subarray(headEnd + 4)
    const name = /name="([^"]+)"/.exec(head)?.[1] ?? ''
    const filename = /filename="([^"]*)"/.exec(head)?.[1]
    if (filename !== undefined) files[name] = { name: filename, mime: /Content-Type: (\S+)/i.exec(head)?.[1] ?? '', data: Buffer.from(data) }
    else params[name] = data.toString()
    i = next
  }
  return { params, files }
}

const read = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const c: Buffer[] = []
    req.on('data', (d) => c.push(d))
    req.on('end', () => resolve(Buffer.concat(c)))
    req.on('error', () => resolve(Buffer.concat(c)))
  })

export async function startFakeTelegram(o: { holdMs?: number } = {}): Promise<FakeTelegram> {
  const bots = new Map<string, Bot>()
  const files = new Map<string, { path: string; data: Buffer }>()
  const sockets = new Set<Socket>()
  const flood = new Map<string, { times: number; after: number }>()
  let isDown = false
  let fileN = 0
  const hold = o.holdMs ?? 400
  const fake: Partial<FakeTelegram> = { requests: 0, paths: [] }

  const addFile = (data: Buffer, ext: string) => {
    const id = `file${++fileN}`
    files.set(id, { path: `photos/${id}.${ext}`, data })
    return id
  }
  const push = (bot: Bot, u: any) => {
    bot.updates.push({ update_id: bot.nextUpdate++, ...u })
    for (const w of bot.waiters.splice(0)) w()
  }

  const server: Server = createServer(async (req, res) => {
    fake.requests!++
    fake.paths!.push(req.url ?? '')
    if (isDown) return req.socket.destroy()
    const url = new URL(req.url ?? '/', 'http://x')
    const reply = (status: number, j: unknown) => {
      if (res.destroyed) return
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(j))
    }
    const fm = /^\/file\/bot([^/]+)\/(.+)$/.exec(url.pathname)
    if (fm) {
      const f = [...files.values()].find((x) => x.path === fm[2])
      if (!bots.has(fm[1]) || !f) return reply(404, { ok: false, error_code: 404, description: 'Not Found' })
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      return res.end(f.data)
    }
    const m = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname)
    const bot = m ? bots.get(m[1]) : undefined
    const raw = await read(req)
    if (!m || !bot) return reply(401, { ok: false, error_code: 401, description: 'Unauthorized' })
    const method = m[2]
    const type = String(req.headers['content-type'] ?? '')
    let params: Record<string, any> = {}
    let fl: Call['files'] = {}
    if (type.startsWith('multipart/')) ({ params, files: fl } = parseMultipart(raw, type))
    else if (raw.length) params = JSON.parse(raw.toString())
    const fl2 = flood.get(method)
    if (fl2 && fl2.times > 0) {
      fl2.times--
      return reply(429, { ok: false, error_code: 429, description: 'Too Many Requests: retry after ' + fl2.after, parameters: { retry_after: fl2.after } })
    }
    if (method !== 'getUpdates') bot.calls.push({ method, params, files: fl, at: Date.now() })
    const msg = (extra: object = {}) => ({ message_id: bot.nextMsg++, date: Math.floor(Date.now() / 1000), chat: { id: Number(params.chat_id), type: 'private' }, ...extra })
    switch (method) {
      case 'getMe':
        return reply(200, { ok: true, result: { id: bot.id, is_bot: true, first_name: bot.username, username: bot.username } })
      case 'deleteWebhook':
        return reply(200, { ok: true, result: true })
      case 'getUpdates': {
        const off = Number(params.offset ?? 0)
        if (off) bot.updates = bot.updates.filter((u) => u.update_id >= off)
        bot.offsetSeen = Math.max(bot.offsetSeen, off)
        if (!bot.updates.length) {
          await new Promise<void>((r) => {
            const t = setTimeout(r, Math.min(hold, Number(params.timeout ?? 0) * 1000))
            bot.waiters.push(() => (clearTimeout(t), r()))
          })
        }
        if (isDown) return req.socket.destroy()
        return reply(200, { ok: true, result: bot.updates.slice(0, 100) })
      }
      case 'sendMessage':
        return reply(200, { ok: true, result: msg({ text: params.text }) })
      case 'sendPhoto':
      case 'sendSticker':
      case 'sendDocument':
        if (!Object.keys(fl).length) return reply(400, { ok: false, error_code: 400, description: 'Bad Request: there is no file in the request' })
        return reply(200, { ok: true, result: msg() })
      case 'sendChatAction':
      case 'answerCallbackQuery':
        return reply(200, { ok: true, result: true })
      case 'editMessageText':
        return reply(200, { ok: true, result: msg({ text: params.text }) })
      case 'getFile': {
        const f = files.get(String(params.file_id))
        if (!f) return reply(400, { ok: false, error_code: 400, description: 'Bad Request: invalid file_id' })
        return reply(200, { ok: true, result: { file_id: params.file_id, file_size: f.data.length, file_path: f.path } })
      }
      default:
        return reply(404, { ok: false, error_code: 404, description: 'Not Found: method not found' })
    }
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as { port: number }).port

  Object.assign(fake, {
    url: `http://127.0.0.1:${port}`,
    bot(token: string, username: string) {
      bots.set(token, { token, id: Number(token.split(':')[0]), username, updates: [], nextUpdate: 1000, nextMsg: 1, calls: [], waiters: [], offsetSeen: 0 })
    },
    calls: (token: string, method?: string) => (bots.get(token)?.calls ?? []).filter((c) => !method || c.method === method),
    send(token: string, from: FakeUser, m: Parameters<FakeTelegram['send']>[2]) {
      const bot = bots.get(token)!
      const chat = m.chat ?? { id: from.id, type: 'private', first_name: from.first_name }
      const message: any = { message_id: bot.nextMsg++, from: { ...from, is_bot: false }, chat, date: Math.floor(Date.now() / 1000) }
      if (m.text) message[m.photo ? 'caption' : 'text'] = m.text
      if (m.photo) message.photo = [{ file_id: addFile(m.photo.subarray(0, 0), 'jpg'), width: 1, height: 1, file_size: 0 }, { file_id: addFile(m.photo, 'jpg'), width: 800, height: 600, file_size: m.photo.length }]
      if (m.sticker) {
        const id = addFile(m.sticker.data, 'webp')
        message.sticker = m.sticker.animated ? { file_id: addFile(Buffer.from('tgs'), 'tgs'), emoji: m.sticker.emoji, is_animated: true, is_video: false, thumbnail: { file_id: id, width: 128, height: 128 } } : { file_id: id, emoji: m.sticker.emoji, is_animated: false, is_video: false, width: 512, height: 512 }
      }
      if (m.voice) message.voice = { file_id: 'v1', duration: 3 }
      if (m.replyTo) message.reply_to_message = { message_id: m.replyTo.message_id, text: m.replyTo.text, from: { id: bot.id, is_bot: !!m.replyTo.fromBot }, chat, date: 0 }
      if (m.editOf) {
        message.message_id = m.editOf
        message.edit_date = Math.floor(Date.now() / 1000)
        push(bot, { edited_message: message })
      } else push(bot, { message })
      return message.message_id
    },
    press(token: string, from: FakeUser, messageId: number, data: string) {
      const bot = bots.get(token)!
      const id = String(Math.floor(Math.random() * 1e9))
      push(bot, { callback_query: { id, from: { ...from, is_bot: false }, data, message: { message_id: messageId, chat: { id: from.id, type: 'private' }, date: 0 } } })
      return id
    },
    addToGroup(token: string, by: FakeUser, chat: { id: number; title: string }) {
      const bot = bots.get(token)!
      push(bot, { my_chat_member: { chat: { ...chat, type: 'group' }, from: by, date: 0, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member', user: { id: bot.id, is_bot: true } } } })
    },
    async waitCall(token: string, method: string, pred = (_c: Call) => true, ms = 20_000) {
      const end = Date.now() + ms
      while (Date.now() < end) {
        const c = fake.calls!(token, method).find(pred)
        if (c) return c
        await new Promise((r) => setTimeout(r, 50))
      }
      throw new Error(`no ${method} call within ${ms} ms; got: ${fake.calls!(token).map((c) => c.method + ':' + (c.params.text ?? '')).join(' | ')}`)
    },
    down() {
      isDown = true
      for (const b of bots.values()) for (const w of b.waiters.splice(0)) w()
      for (const s of sockets) s.destroy()
    },
    up() {
      isDown = false
    },
    floodNext(method: string, times: number, after: number) {
      flood.set(method, { times, after })
    },
    close: () =>
      new Promise<void>((r) => {
        for (const b of bots.values()) for (const w of b.waiters.splice(0)) w()
        for (const s of sockets) s.destroy()
        server.close(() => r())
      }),
  })
  return fake as FakeTelegram
}

/** A plain HTTP forward proxy (absolute-URI requests, as used for http:// targets). Counts what goes through. */
export async function startFakeProxy(): Promise<{ url: string; port: number; count: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>()
  const p = { url: '', port: 0, count: 0, close: async () => {} }
  const server = createServer((req, res) => {
    p.count++
    let target: URL
    try {
      target = new URL(req.url ?? '')
    } catch {
      res.writeHead(400)
      return res.end()
    }
    const up = httpRequest({ host: target.hostname, port: target.port, path: target.pathname + target.search, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers)
      r.pipe(res)
    })
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    })
    req.pipe(up)
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  p.port = (server.address() as { port: number }).port
  p.url = `127.0.0.1:${p.port}`
  p.close = () =>
    new Promise<void>((r) => {
      for (const s of sockets) s.destroy()
      server.close(() => r())
    })
  return p
}
