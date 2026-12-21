// HTTP client for the web tools: only public addresses (checked on every hop and after DNS), size and time limits.
import { t } from '../i18n/index.ts'
import { execFileSync } from 'node:child_process'
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import zlib from 'node:zlib'

export const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

/** Tests put their own local server's address here. */
export const netPolicy = { allow: new Set<string>() }

const blocked = new net.BlockList()
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(a, n, 'ipv4')
// 198.18.0.0/15 stays allowed on purpose: proxy tools in fake-ip mode (common in China) resolve every name there
for (const [a, n] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) blocked.addSubnet(a, n, 'ipv6')

export function isPrivateIp(ip: string): boolean {
  if (netPolicy.allow.has(ip)) return false
  const v = net.isIP(ip)
  if (!v) return true
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (m) return blocked.check(m[1], 'ipv4')
  return blocked.check(ip, v === 4 ? 'ipv4' : 'ipv6')
}

export class NetError extends Error {}

function safeLookup(hostname: string, options: dns.LookupOptions, cb: (...a: any[]) => void): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err)
    const list = addrs as dns.LookupAddress[]
    if (list.some((x) => isPrivateIp(x.address))) return cb(new NetError(t('{host} 指向内网或本机地址，不能访问。', { host: hostname })))
    if (options.all) cb(null, list)
    else cb(null, list[0].address, list[0].family)
  })
}

// Many owners in mainland China reach foreign sites only through a local proxy (Clash and the like):
// use HTTP(S)_PROXY, or the macOS system proxy. Only plain http proxies; socks is ignored.
let proxyCache: URL | null | undefined
export function systemProxy(): URL | null {
  if (proxyCache !== undefined) return proxyCache
  const e = process.env
  let p = e.HTTPS_PROXY || e.https_proxy || e.HTTP_PROXY || e.http_proxy || ''
  if (!p && process.platform === 'darwin') {
    try {
      const out = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 2000 })
      const host = /HTTPSProxy : (\S+)/.exec(out)?.[1], port = /HTTPSPort : (\d+)/.exec(out)?.[1]
      if (/HTTPSEnable : 1/.test(out) && host && port) p = `http://${host}:${port}`
    } catch {}
  }
  if (!p && process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { encoding: 'utf8', timeout: 2000 })
      if (/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out)) {
        const raw = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(out)?.[1]?.trim() ?? ''
        if (raw) {
          const entry = raw.includes('=')
            ? raw.split(';').map((s) => s.trim()).find((s) => /^https=/i.test(s))?.replace(/^https=/i, '') ??
              raw.split(';').map((s) => s.trim()).find((s) => /^http=/i.test(s))?.replace(/^http=/i, '') ?? ''
            : raw
          if (entry) p = entry.includes('://') ? entry : `http://${entry}`
        }
      }
    } catch {}
  }
  try {
    const u = p ? new URL(p.includes('://') ? p : 'http://' + p) : null
    proxyCache = u && u.protocol === 'http:' ? u : null
  } catch {
    proxyCache = null
  }
  return proxyCache
}
export function setProxy(u: URL | null): void {
  proxyCache = u
}

function bypassProxy(host: string): boolean {
  const list = (process.env.NO_PROXY || process.env.no_proxy || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
  return list.some((d) => d === '*' || host === d.replace(/^\./, '') || host.endsWith(d.startsWith('.') ? d : '.' + d))
}

async function checkHost(host: string): Promise<void> {
  if (net.isIP(host)) return
  let list: dns.LookupAddress[]
  try {
    list = await dns.promises.lookup(host, { all: true })
  } catch {
    throw new NetError(t('找不到 {host} 这个网站。', { host }))
  }
  if (list.some((x) => isPrivateIp(x.address))) throw new NetError(t('{host} 指向内网或本机地址，不能访问。', { host }))
}

function tunnel(proxy: URL, host: string, port: number, signal: AbortSignal): Promise<net.Socket> {
  const auth = proxy.username ? { 'proxy-authorization': 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64') } : {}
  return new Promise((resolve, reject) => {
    const req = http.request({ host: proxy.hostname, port: proxy.port || 80, method: 'CONNECT', path: `${host}:${port}`, headers: { host: `${host}:${port}`, ...auth }, signal })
    req.on('connect', (res, socket) => {
      if (res.statusCode === 200) resolve(socket)
      else {
        socket.destroy()
        reject(new NetError(t('代理连不上这个网站（{code}）', { code: String(res.statusCode) })))
      }
    })
    req.on('error', reject)
    req.end()
  })
}

/** How to reach u: directly with a checked DNS lookup, or through the proxy after checking DNS ourselves. */
async function route(u: URL, signal: AbortSignal): Promise<{ url: URL | string; opts: https.RequestOptions }> {
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const proxy = systemProxy()
  if (!proxy || bypassProxy(host.toLowerCase())) return { url: u, opts: { lookup: safeLookup as any } }
  await checkHost(host)
  if (u.protocol === 'http:') {
    return { url: u, opts: { host: proxy.hostname, port: proxy.port || 80, path: u.href, headers: { host: u.host } } as https.RequestOptions }
  }
  const socket = await tunnel(proxy, host, Number(u.port) || 443, signal)
  const secure = tls.connect({ socket, servername: net.isIP(host) ? undefined : host })
  return { url: u, opts: { createConnection: () => secure } as https.RequestOptions }
}

export interface Resp { status: number; url: string; headers: http.IncomingHttpHeaders; body: Buffer; truncated: boolean }
export interface ReqOpts { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; maxBytes?: number; timeoutMs?: number; maxRedirects?: number }

export async function request(url: string, o: ReqOpts = {}): Promise<Resp> {
  const signal = AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? 15_000), ...(o.signal ? [o.signal] : [])])
  let method = o.method ?? 'GET', body = o.body
  let cur = new URL(url)
  for (let hop = 0; ; hop++) {
    if (cur.protocol !== 'http:' && cur.protocol !== 'https:') throw new NetError(t('只能打开 http/https 网址。'))
    if (cur.username || cur.password) throw new NetError(t('网址里不能带账号密码。'))
    const host = cur.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) && isPrivateIp(host)) throw new NetError(t('这是内网或本机地址，不能访问。'))
    const r = await once(cur, method, body, o, signal)
    const loc = r.headers.location
    if (r.status >= 300 && r.status < 400 && loc) {
      if (hop >= (o.maxRedirects ?? 5)) throw new NetError(t('跳转次数太多了。'))
      cur = new URL(loc, cur)
      if (r.status === 303 || ((r.status === 301 || r.status === 302) && method === 'POST')) (method = 'GET'), (body = undefined)
      continue
    }
    return { ...r, url: cur.href }
  }
}

async function once(u: URL, method: string, body: string | undefined, o: ReqOpts, signal: AbortSignal): Promise<Omit<Resp, 'url'>> {
  const max = o.maxBytes ?? 5 * 1024 * 1024
  const how = await route(u, signal)
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' && !(how.opts as { path?: string }).path ? https : http
    const req = mod.request(how.url, {
      ...how.opts, method, signal,
      headers: { 'user-agent': UA, accept: '*/*', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8', 'accept-encoding': 'gzip, deflate, br', ...how.opts.headers, ...o.headers, ...(body ? { 'content-length': String(Buffer.byteLength(body)) } : {}) },
    }, (res) => {
      const chunks: Buffer[] = []
      let size = 0, truncated = false
      res.on('data', (c: Buffer) => {
        if (truncated) return
        size += c.length
        if (size > max) {
          truncated = true
          chunks.push(c.subarray(0, c.length - (size - max)))
          res.destroy()
          finish()
        } else chunks.push(c)
      })
      res.on('end', () => finish())
      res.on('error', (e) => (truncated ? undefined : reject(e)))
      let done = false
      function finish() {
        if (done) return
        done = true
        let raw = Buffer.concat(chunks)
        const enc = String(res.headers['content-encoding'] || '').toLowerCase()
        try {
          const lim = { maxOutputLength: max * 4, finishFlush: zlib.constants.Z_SYNC_FLUSH }
          if (enc === 'gzip' || enc === 'x-gzip') raw = zlib.gunzipSync(raw, lim)
          else if (enc === 'br') raw = zlib.brotliDecompressSync(raw, { maxOutputLength: max * 4, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })
          else if (enc === 'deflate') {
            try {
              raw = zlib.inflateSync(raw, lim)
            } catch {
              raw = zlib.inflateRawSync(raw, lim)
            }
          }
        } catch (e) {
          if (!truncated) return reject(new NetError(t('网页内容解压失败。')))
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: raw, truncated })
      }
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

/** Decodes a response body using the header charset, then <meta charset>, else UTF-8 (GBK/GB2312 read as GB18030). */
export function decodeBody(r: Resp): string {
  const ct = String(r.headers['content-type'] || '')
  let cs = /charset=["']?([\w-]+)/i.exec(ct)?.[1]
  if (!cs) {
    const head = r.body.subarray(0, 4096).toString('latin1')
    cs = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] || /encoding=["']([\w-]+)/i.exec(head)?.[1]
  }
  let label = (cs || 'utf-8').toLowerCase()
  if (['gbk', 'gb2312', 'gb_2312-80', 'x-gbk', 'cp936'].includes(label)) label = 'gb18030'
  try {
    return new TextDecoder(label).decode(r.body)
  } catch {
    return new TextDecoder('utf-8').decode(r.body)
  }
}

const BOT_WALL = /captcha|anomaly\.js|安全验证|验证码|人机验证|unusual traffic|are you a robot|challenge-form|cf-chl/i
/** A CAPTCHA or bot check instead of real content: the caller moves on, never tries to get around it. */
export function isBotWall(r: Resp, text: string): boolean {
  return BOT_WALL.test(r.url) || r.status === 429 || (text.length < 60_000 && BOT_WALL.test(text.slice(0, 20_000)))
}
