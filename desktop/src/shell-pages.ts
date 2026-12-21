// Her browser's own small shell pages (the status bar and the live view) are served from a tiny custom scheme
// instead of file://: packaged builds turn off Electron's file-protocol extra privileges, which keeps file:// from
// reading pages inside app.asar. Custom schemes are the Electron-recommended way and keep the security fuse on.
import { protocol } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const SHELL_SCHEME = 'openfish-shell'
const FILES = new Set(['bar.html', 'viewer.html', 'loading.html'])
protocol.registerSchemesAsPrivileged([{ scheme: SHELL_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }])
let served = false

export function shellPageUrl(file: string, query?: Record<string, string | undefined>): string {
  const u = new URL(`${SHELL_SCHEME}://shell/${file}`)
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined) u.searchParams.set(k, v)
    }
  }
  return u.toString()
}

export function serveShellPages(assets: string): void {
  if (served) return
  served = true
  protocol.handle(SHELL_SCHEME, async (request) => {
    const url = new URL(request.url)
    const file = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    if (url.host !== 'shell' || !FILES.has(file)) return new Response('Not found', { status: 404 })
    try {
      const html = await readFile(join(assets, file))
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}
