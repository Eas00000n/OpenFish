// Test-only ScreenDriver over the Chrome DevTools Protocol: a real Chromium (Playwright's headless shell) without a window.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ScreenAction, ScreenDriver } from '../../src/types.ts'

export function findChromium(): string | null {
  if (process.env.OPENFISH_TEST_CHROME && existsSync(process.env.OPENFISH_TEST_CHROME)) return process.env.OPENFISH_TEST_CHROME
  const base = join(homedir(), 'Library/Caches/ms-playwright')
  try {
    for (const d of readdirSync(base).filter((x) => x.startsWith('chromium_headless_shell')).sort().reverse())
      for (const sub of readdirSync(join(base, d))) {
        const p = join(base, d, sub, 'chrome-headless-shell')
        if (existsSync(p)) return p
      }
  } catch {}
  return null
}

const KEYS: Record<string, { key: string; code: string; vk: number }> = {
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 }, arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 }, enter: { key: 'Enter', code: 'Enter', vk: 13 }, space: { key: ' ', code: 'Space', vk: 32 },
}

export async function launchCdp(w = 1280, h = 800): Promise<ScreenDriver & { eval(js: string): Promise<any>; quit(): Promise<void> }> {
  const bin = findChromium()
  if (!bin) throw new Error('no chromium')
  const dir = mkdtempSync(join(tmpdir(), 'of-chrome-'))
  const proc: ChildProcess = spawn(bin, ['--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--mute-audio', `--window-size=${w},${h}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const wsUrl = await new Promise<string>((res, rej) => {
    let buf = ''
    const t = setTimeout(() => rej(new Error('chromium did not start')), 15000)
    proc.stderr!.on('data', (d) => {
      buf += d
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/)
      if (m) { clearTimeout(t); res(m[1]) }
    })
  })
  const port = new URL(wsUrl).port
  const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as any[]
  const ws = new WebSocket(list.find((x) => x.type === 'page').webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0
  const pending = new Map<number, (m: any) => void>()
  const events: ((m: any) => void)[] = []
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data))
    if (m.id) pending.get(m.id)?.(m), pending.delete(m.id)
    else for (const f of events) f(m)
  }
  const send = (method: string, params: object = {}) =>
    new Promise<any>((res, rej) => {
      const n = ++id
      pending.set(n, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)))
      ws.send(JSON.stringify({ id: n, method, params }))
    })
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false })
  const evaluate = async (js: string) => (await send('Runtime.evaluate', { expression: js, returnByValue: true, awaitPromise: true })).result?.value
  const mouse = async (type: string, x: number, y: number, extra: object = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra })
  return {
    kind: 'browser',
    available: async () => ({ ok: true }),
    async open(url) {
      if (!url) return
      const loaded = new Promise<void>((r) => events.push((m) => m.method === 'Page.loadEventFired' && r()))
      await send('Page.navigate', { url })
      await Promise.race([loaded, new Promise((r) => setTimeout(r, 5000))])
    },
    async screenshot() {
      const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 })
      return { data: Buffer.from(r.data, 'base64'), mime: 'image/jpeg', width: w, height: h }
    },
    async act(a: ScreenAction) {
      switch (a.type) {
        case 'click':
        case 'double_click':
          await mouse('mouseMoved', a.x, a.y)
          await mouse('mousePressed', a.x, a.y, { clickCount: 1 })
          await mouse('mouseReleased', a.x, a.y, { clickCount: 1 })
          return
        case 'scroll':
          await mouse('mouseWheel', a.x, a.y, { deltaX: a.dx, deltaY: a.dy })
          return
        case 'type':
          await send('Input.insertText', { text: a.text })
          return
        case 'key': {
          const k = KEYS[a.keys.toLowerCase()] ?? { key: a.keys, code: `Key${a.keys.toUpperCase()}`, vk: a.keys.toUpperCase().charCodeAt(0) }
          await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, ...(k.key.length === 1 ? { text: k.key } : {}) })
          await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk })
          return
        }
        case 'wait':
          await new Promise((r) => setTimeout(r, a.ms))
          return
        default:
          await mouse('mouseMoved', (a as any).x, (a as any).y)
      }
    },
    async info() {
      return { title: await evaluate('document.title'), url: await evaluate('location.href') }
    },
    async text() {
      return evaluate(`document.body.innerText + [...document.querySelectorAll('iframe')].filter(f => f.offsetWidth > 100).map(f => '\\n[iframe] ' + f.src).join('')`)
    },
    // Same idea as the desktop driver's hit test, plus data-e2e markers of the ancestors (real douyin buttons have no aria-label).
    async at(x, y) {
      return evaluate(`(() => {
        const el = document.elementFromPoint(${x}, ${y}); if (!el) return null
        const hit = el.closest('a,button,input,textarea,[role=button],[tabindex],[data-e2e]') || el
        const marks = []; for (let c = el, i = 0; c && i < 7; c = c.parentElement, i++) { for (const a of ['aria-label', 'title', 'data-e2e']) { const v = c.getAttribute && c.getAttribute(a); if (v) marks.push(v) } }
        const r = { tag: hit.tagName.toLowerCase(), text: ((hit.innerText || hit.value || '') + '').trim().slice(0, 200), label: marks.join(' ') }
        if (hit.type === 'password') r.role = 'password'
        if (hit.isContentEditable || /^(INPUT|TEXTAREA)$/.test(hit.tagName)) { r.editable = true; r.label += ' ' + (hit.placeholder || '') }
        return r })()`)
    },
    async close() {},
    eval: evaluate,
    async quit() {
      ws.close()
      proc.kill()
      await new Promise((r) => setTimeout(r, 200))
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
