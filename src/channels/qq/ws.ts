// A small WebSocket client (RFC 6455) for the QQ bot gateway. Node's built-in WebSocket cannot go through an http proxy,
// and owners behind Clash and the like need that; so this one opens the socket itself (directly, or through CONNECT on
// the proxy) and speaks the frame format. Text frames only matter here (the gateway sends JSON); ping is answered.
// The frame codec is exported so the tests' fake gateway uses the same, checked against Node's own WebSocket client.
import net from 'node:net'
import tls from 'node:tls'
import http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
export const MAX_MESSAGE = 16 * 1024 * 1024

export function acceptKey(key: string): string {
  return createHash('sha1').update(key + GUID).digest('base64')
}

/** One frame. Clients mask, servers do not. */
export function encodeFrame(opcode: number, payload: Buffer, mask: boolean): Buffer {
  const len = payload.length
  const head: number[] = [0x80 | opcode]
  const m = mask ? 0x80 : 0
  if (len < 126) head.push(m | len)
  else if (len < 65536) head.push(m | 126, len >> 8, len & 255)
  else {
    head.push(m | 127)
    const b = Buffer.alloc(8)
    b.writeBigUInt64BE(BigInt(len))
    head.push(...b)
  }
  if (!mask) return Buffer.concat([Buffer.from(head), payload])
  const key = randomBytes(4)
  const out = Buffer.alloc(payload.length)
  for (let i = 0; i < payload.length; i++) out[i] = payload[i] ^ key[i & 3]
  return Buffer.concat([Buffer.from(head), key, out])
}

export interface Frame { fin: boolean; opcode: number; payload: Buffer }

/** Collects bytes and yields whole frames (masked or not). */
export class FrameReader {
  private buf: Buffer = Buffer.alloc(0)
  push(chunk: Buffer): Frame[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    const out: Frame[] = []
    for (;;) {
      const b = this.buf
      if (b.length < 2) break
      const fin = (b[0] & 0x80) !== 0
      const opcode = b[0] & 0x0f
      const masked = (b[1] & 0x80) !== 0
      let len = b[1] & 0x7f
      let off = 2
      if (len === 126) {
        if (b.length < 4) break
        len = b.readUInt16BE(2)
        off = 4
      } else if (len === 127) {
        if (b.length < 10) break
        const big = b.readBigUInt64BE(2)
        if (big > BigInt(MAX_MESSAGE)) throw new Error('frame too big')
        len = Number(big)
        off = 10
      }
      if (len > MAX_MESSAGE) throw new Error('frame too big')
      const key = masked ? b.subarray(off, off + 4) : null
      if (masked) off += 4
      if (b.length < off + len) break
      let payload = Buffer.from(b.subarray(off, off + len))
      if (key) for (let i = 0; i < payload.length; i++) payload[i] ^= key[i & 3]
      out.push({ fin, opcode, payload })
      this.buf = b.subarray(off + len)
    }
    return out
  }
}

export interface AssemblerHandlers { message(data: Buffer, binary: boolean): void; ping(p: Buffer): void; pong?(p: Buffer): void; close(code: number, reason: string): void }

/** Joins fragmented messages; calls back for text/binary messages, ping, pong and close. */
export class MessageAssembler {
  private parts: Buffer[] = []
  private size = 0
  private op = 0
  private on: AssemblerHandlers
  constructor(on: AssemblerHandlers) {
    this.on = on
  }
  feed(f: Frame): void {
    if (f.opcode === 0x8) {
      const code = f.payload.length >= 2 ? f.payload.readUInt16BE(0) : 1005
      this.on.close(code, f.payload.subarray(2).toString('utf8'))
      return
    }
    if (f.opcode === 0x9) return this.on.ping(f.payload)
    if (f.opcode === 0xa) return this.on.pong?.(f.payload)
    if (f.opcode === 0x1 || f.opcode === 0x2) {
      this.op = f.opcode
      this.parts = []
      this.size = 0
    } else if (f.opcode !== 0x0) return
    this.parts.push(f.payload)
    this.size += f.payload.length
    if (this.size > MAX_MESSAGE) throw new Error('message too big')
    if (f.fin) {
      const data = Buffer.concat(this.parts)
      this.parts = []
      this.size = 0
      this.on.message(data, this.op === 0x2)
    }
  }
}

export interface WsOptions { proxy?: URL | null; signal?: AbortSignal; timeoutMs?: number; headers?: Record<string, string> }
export interface WsConn {
  send(text: string): void
  close(code?: number): void
  onMessage: (text: string) => void
  onClose: (code: number, reason: string) => void
  readonly open: boolean
}

export class WsError extends Error {
  code: 'network' | 'proxy' | 'handshake' | 'timeout' | 'aborted'
  status?: number
  constructor(code: WsError['code'], msg: string, status?: number) {
    super(msg)
    this.code = code
    this.status = status
  }
}

function proxyTunnel(proxy: URL, host: string, port: number, signal: AbortSignal): Promise<net.Socket> {
  const auth = proxy.username ? { 'proxy-authorization': 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64') } : {}
  return new Promise((resolve, reject) => {
    const req = http.request({ host: proxy.hostname, port: proxy.port || 80, method: 'CONNECT', path: `${host}:${port}`, headers: { host: `${host}:${port}`, ...auth }, signal })
    req.on('connect', (res, socket) => {
      if (res.statusCode === 200) resolve(socket)
      else {
        socket.destroy()
        reject(new WsError('proxy', `proxy CONNECT ${res.statusCode}`))
      }
    })
    req.on('error', () => reject(new WsError(signal.aborted ? 'aborted' : 'proxy', 'proxy unreachable')))
    req.end()
  })
}

/** Opens a websocket. Resolves after the 101 handshake; never logs the URL. */
export async function connectWs(url: string, o: WsOptions = {}): Promise<WsConn> {
  const u = new URL(url)
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') throw new WsError('handshake', 'not a websocket url')
  const secure = u.protocol === 'wss:'
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const port = Number(u.port) || (secure ? 443 : 80)
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 15_000)
  const signal = o.signal ? AbortSignal.any([timeout, o.signal]) : timeout
  let raw: net.Socket
  try {
    raw = o.proxy ? await proxyTunnel(o.proxy, host, port, signal) : await new Promise<net.Socket>((resolve, reject) => {
      const s = net.connect({ host, port })
      const fail = () => { s.destroy(); reject(new WsError(signal.aborted ? (timeout.aborted ? 'timeout' : 'aborted') : 'network', 'connect failed')) }
      s.once('connect', () => { signal.removeEventListener('abort', fail); resolve(s) })
      s.once('error', fail)
      signal.addEventListener('abort', fail, { once: true })
    })
  } catch (e) {
    if (e instanceof WsError) throw e
    throw new WsError(signal.aborted ? 'timeout' : 'network', 'connect failed')
  }
  const sock: net.Socket = secure ? tls.connect({ socket: raw, servername: net.isIP(host) ? undefined : host }) : raw
  const key = randomBytes(16).toString('base64')
  const path = (u.pathname || '/') + u.search
  const extra = Object.entries(o.headers ?? {}).map(([k, v]) => `${k}: ${v}\r\n`).join('')
  sock.write(`GET ${path} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nUser-Agent: OpenFish\r\n${extra}\r\n`)

  return new Promise<WsConn>((resolve, reject) => {
    let head = Buffer.alloc(0)
    let done = false
    const fail = (e: WsError) => {
      if (done) return
      done = true
      sock.destroy()
      reject(e)
    }
    const onAbort = () => fail(new WsError(timeout.aborted ? 'timeout' : 'aborted', 'handshake timed out'))
    signal.addEventListener('abort', onAbort, { once: true })
    sock.on('error', () => fail(new WsError('network', 'socket error')))
    sock.on('close', () => fail(new WsError('network', 'closed during handshake')))
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) {
        if (head.length > 16384) fail(new WsError('handshake', 'bad handshake'))
        return
      }
      sock.off('data', onData)
      signal.removeEventListener('abort', onAbort)
      const lines = head.subarray(0, end).toString('latin1').split('\r\n')
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(lines[0])?.[1] ?? 0)
      const hdr = new Map(lines.slice(1).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()] as [string, string] }))
      if (status !== 101 || hdr.get('sec-websocket-accept') !== acceptKey(key)) return fail(new WsError('handshake', `handshake ${status}`, status))
      done = true
      sock.removeAllListeners('close')
      sock.removeAllListeners('error')
      resolve(wrap(sock, head.subarray(end + 4)))
    }
    sock.on('data', onData)
  })
}

function wrap(sock: net.Socket, rest: Buffer): WsConn {
  const reader = new FrameReader()
  let open = true
  let closed = false
  const conn: WsConn = {
    onMessage: () => {},
    onClose: () => {},
    get open() { return open },
    send(text: string) {
      if (!open) return
      sock.write(encodeFrame(0x1, Buffer.from(text, 'utf8'), true))
    },
    close(code = 1000) {
      if (!open) return finish(code, '')
      open = false
      const p = Buffer.alloc(2)
      p.writeUInt16BE(code)
      try { sock.write(encodeFrame(0x8, p, true)) } catch {}
      setTimeout(() => sock.destroy(), 500).unref()
      finish(code, '')
    },
  }
  const finish = (code: number, reason: string) => {
    if (closed) return
    closed = true
    open = false
    conn.onClose(code, reason)
  }
  const asm = new MessageAssembler({
    message: (data, binary) => { if (!binary) conn.onMessage(data.toString('utf8')) },
    ping: (p) => { if (open) sock.write(encodeFrame(0xa, p, true)) },
    close: (code, reason) => {
      if (open) {
        open = false
        const p = Buffer.alloc(2)
        p.writeUInt16BE(code === 1005 ? 1000 : code)
        try { sock.write(encodeFrame(0x8, p, true)) } catch {}
      }
      sock.end()
      finish(code, reason)
    },
  })
  const onData = (chunk: Buffer) => {
    try {
      for (const f of reader.push(chunk)) asm.feed(f)
    } catch {
      sock.destroy()
      finish(1009, 'too big')
    }
  }
  sock.on('data', onData)
  sock.on('error', () => {})
  sock.on('close', () => finish(1006, ''))
  if (rest.length) setImmediate(() => onData(rest)) // after the caller attached its handlers
  return conn
}
