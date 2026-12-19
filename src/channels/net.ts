// HTTP for bot APIs: through the user's proxy field, else the system proxy (env / macOS), else direct.
// Unlike src/tools/net.ts (her web browsing) any host is allowed: these are fixed bot API hosts, and tests use 127.0.0.1.
// URLs are never logged or put into errors (Telegram puts the token in the path).
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import net from 'node:net'
import zlib from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { systemProxy } from '../tools/net.ts'
import type { ChannelHttpOpts, ChannelHttpResp } from './types.ts'

export class HttpFailure extends Error {
  code: string
  constructor(code: string, msg: string) {
    super(msg)
    this.code = code // 'timeout' | 'proxy' | 'network' | 'aborted' | 'too_big'
  }
}

/** The proxy field: 'http://host:port', 'host:port' or ''. Only plain http proxies (CONNECT for https). */
export function parseProxy(v: unknown): URL | null {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s) return null
  try {
    const u = new URL(s.includes('://') ? s : 'http://' + s)
    return u.protocol === 'http:' && u.hostname ? u : null
  } catch {
    return null
  }
}
export const validProxy = (v: unknown) => !(typeof v === 'string' && v.trim()) || !!parseProxy(v)

function noProxy(host: string): boolean {
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return true // local (tests): only the account's own proxy field applies
  const list = (process.env.NO_PROXY || process.env.no_proxy || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
  return list.some((d) => d === '*' || host === d.replace(/^\./, '') || host.endsWith(d.startsWith('.') ? d : '.' + d))
}

function multipart(form: NonNullable<ChannelHttpOpts['form']>): { body: Buffer; type: string } {
  const b = '----openfish' + randomBytes(12).toString('hex')
  const parts: Buffer[] = []
  for (const [k, v] of Object.entries(form)) {
    if (typeof v === 'string') parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`))
    else {
      const name = v.name.replace(/["\r\n]/g, '_')
      parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"; filename="${name}"\r\nContent-Type: ${v.mime}\r\n\r\n`), v.data, Buffer.from('\r\n'))
    }
  }
  parts.push(Buffer.from(`--${b}--\r\n`))
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${b}` }
}

function tunnel(proxy: URL, host: string, port: number, signal: AbortSignal): Promise<net.Socket> {
  const auth = proxy.username ? { 'proxy-authorization': 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64') } : {}
  return new Promise((resolve, reject) => {
    const req = http.request({ host: proxy.hostname, port: proxy.port || 80, method: 'CONNECT', path: `${host}:${port}`, headers: { host: `${host}:${port}`, ...auth }, signal })
    req.on('connect', (res, socket) => {
      if (res.statusCode === 200) resolve(socket)
      else {
        socket.destroy()
        reject(new HttpFailure('proxy', `proxy CONNECT ${res.statusCode}`))
      }
    })
    req.on('error', (e) => reject(new HttpFailure((e as Error).name === 'AbortError' ? 'aborted' : 'proxy', 'proxy: ' + ((e as NodeJS.ErrnoException).code ?? 'error'))))
    req.end()
  })
}

/** One request. proxy: the account's own proxy (wins), else the system proxy. */
export async function channelHttp(url: string, o: ChannelHttpOpts = {}, proxyField?: URL | null): Promise<ChannelHttpResp> {
  const u = new URL(url)
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 15_000)
  const signal = o.signal ? AbortSignal.any([timeout, o.signal]) : timeout
  let body: Buffer | undefined
  const headers: Record<string, string> = { 'user-agent': 'OpenFish', accept: 'application/json, */*', 'accept-encoding': 'gzip, deflate', ...o.headers }
  if (o.form) {
    const m = multipart(o.form)
    body = m.body
    headers['content-type'] = m.type
  } else if (o.json !== undefined) {
    body = Buffer.from(JSON.stringify(o.json))
    headers['content-type'] = 'application/json'
  } else if (o.body !== undefined) body = Buffer.isBuffer(o.body) ? o.body : Buffer.from(o.body)
  if (body) headers['content-length'] = String(body.length)
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const proxy = proxyField ?? (noProxy(host.toLowerCase()) ? null : systemProxy())
  const secure = u.protocol === 'https:'
  let opts: https.RequestOptions = { method: o.method ?? (body ? 'POST' : 'GET'), headers, signal }
  let target: URL | string = u
  if (proxy) {
    if (secure) {
      const socket = await tunnel(proxy, host, Number(u.port) || 443, signal)
      const t = tls.connect({ socket, servername: net.isIP(host) ? undefined : host })
      opts = { ...opts, createConnection: () => t } as https.RequestOptions
    } else {
      const auth = proxy.username ? { 'proxy-authorization': 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64') } : {}
      opts = { ...opts, host: proxy.hostname, port: proxy.port || 80, path: u.href, headers: { ...headers, host: u.host, ...auth } }
      target = ''
    }
  } else if (o.timeoutMs && o.timeoutMs >= 25_000) {
    // Long-poll calls (e.g. WeChat getupdates): avoid reusing half-closed idle keep-alive sockets.
    opts.agent = false
  }
  const max = o.maxBytes ?? 20 * 1024 * 1024
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (err: Error | null, resp?: ChannelHttpResp) => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve(resp!)
    }
    const mod = secure ? https : http
    const onRes = (res: http.IncomingMessage) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > max) {
          res.destroy()
          done(new HttpFailure('too_big', 'response too big'))
        } else chunks.push(c)
      })
      res.on('aborted', () => done(new HttpFailure(signal.aborted ? (timeout.aborted ? 'timeout' : 'aborted') : 'network', 'aborted')))
      res.on('error', (e) => done(new HttpFailure(signal.aborted ? (timeout.aborted ? 'timeout' : 'aborted') : 'network', String((e as NodeJS.ErrnoException).code ?? 'error'))))
      res.on('end', () => {
        if (settled) return
        if (!res.complete) return done(new HttpFailure(signal.aborted ? (timeout.aborted ? 'timeout' : 'aborted') : 'network', 'aborted'))
        let raw = Buffer.concat(chunks)
        const enc = String(res.headers['content-encoding'] || '').toLowerCase()
        try {
          if (enc === 'gzip' || enc === 'x-gzip') raw = zlib.gunzipSync(raw)
          else if (enc === 'deflate') raw = zlib.inflateSync(raw)
        } catch {
          return done(new HttpFailure('network', 'bad encoding'))
        }
        done(null, {
          status: res.statusCode ?? 0,
          headers: res.headers as ChannelHttpResp['headers'],
          body: raw,
          text: () => raw.toString('utf8'),
          json: () => JSON.parse(raw.toString('utf8')),
        })
      })
    }
    const req = target === '' ? http.request(opts, onRes) : mod.request(target, opts, onRes)
    req.on('error', (e) => {
      const code = signal.aborted ? (timeout.aborted ? 'timeout' : 'aborted') : proxy ? 'proxy' : 'network'
      done(new HttpFailure(code, String((e as NodeJS.ErrnoException).code ?? (e as Error).name ?? 'error')))
    })
    if (body) req.write(body)
    req.end()
  })
}
