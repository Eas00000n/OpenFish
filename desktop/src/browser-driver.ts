// The `browser` ScreenDriver: her own window with its own persistent profile, separate from the user's browser.
// Runs in Electron's main process. Screenshots are JPEG in CSS pixels of the page (about 1280 wide);
// all coordinates she sends are in the pixels of the latest screenshot.
import { getLang, t } from '../../src/i18n/index.ts'
import { BaseWindow, WebContentsView, ipcMain, session, type WebContents, type Rectangle } from 'electron'
import { join } from 'node:path'
import type { Activity, ScreenAction, ScreenDriver } from '../../src/types.ts'
import { keyEvents, parseChord } from './keys.ts'

export const PARTITION = 'persist:fish-browser'
const BAR_H = 40
const PAGE_W = 1280, PAGE_H = 800
const SHOT_W = 1280
const OSR_FPS = 30 // hidden mode: frames for her screenshots and the page's animations (video decoding is not tied to it)
const IDLE_CLOSE_MS = 10 * 60_000 // hidden mode: a page nobody uses any more is closed (it has no window to close)

export type BarCommand = 'pause' | 'continue' | 'stop' | 'resume' | 'sound'
export interface BrowserDriverOptions {
  assets: string // folder with bar.html and bar-preload.cjs
  name?: () => string // her name for the bar
  icon?: string
  defaultSound?: () => boolean // initial audio state (from computer.browserSound)
  defaultHidden?: () => boolean // hidden mode from the start (computer.browserHidden)
  idleCloseMs?: number // hidden mode: close a page nobody has used for this long (default 10 minutes)
  onCommand?: (cmd: BarCommand, activityId?: string, value?: boolean) => void // 停下 / 我登录好了 / 声音 from the bar
  log?: (msg: string, extra?: unknown) => void
}
export interface BrowserDriver extends ScreenDriver {
  setActivity(a: Activity | null): void
  setSound(on: boolean): void
  refreshBar(): void
  window(): BaseWindow | null
  /** Shows her window. 'user': the owner asked (it stays up until her session ends; focus = also take the keyboard);
   * 'wait': she needs a login or captcha (shown without the keyboard; in hidden mode she goes back out of sight after). */
  reveal(focus?: boolean, why?: 'user' | 'wait'): boolean
  /** computer.browserHidden: she browses in a page that is never on screen, until her window is revealed. */
  setHidden(on: boolean): void
  readonly paused: boolean
  setPaused(p: boolean): void
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const jitter = (a: number, b: number) => a + Math.random() * (b - a)

export function createBrowserDriver(o: BrowserDriverOptions): BrowserDriver {
  let win: BaseWindow | null = null // her window with the bar, on screen
  let host: BaseWindow | null = null // hidden mode: never shown, it only holds the offscreen page
  let bar: WebContentsView | null = null
  let page: WebContentsView | null = null
  let offscreen = false // the page renders into memory (hidden mode) instead of into her window
  let barIpc = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let shot = { w: SHOT_W, cssW: PAGE_W } // scale of the latest screenshot
  let paused = false
  let waiters: { ok: () => void; no: (e: Error) => void }[] = []
  let activity: Activity | null = null
  let sessionReady = false
  let hiddenPref = !!o.defaultHidden?.() // computer.browserHidden
  let revealed: false | 'user' | 'wait' = false // why her window is on screen although hidden mode is on
  const wantHidden = () => hiddenPref && !revealed
  const active = () => !!activity && !['done', 'stopped', 'error'].includes(activity.state)
  const title = () => t('{name}的浏览器', { name: o.name?.() || t('大肥鱼') })
  const log = o.log ?? (() => {})

  function setupSession() {
    if (sessionReady) return
    sessionReady = true
    const s = session.fromPartition(PARTITION)
    s.on('will-download', (e, item) => {
      e.preventDefault()
      log(`拒绝下载 ${item.getFilename()}`)
    })
    // Only what a video site needs to look right; no camera, mic, location or notifications.
    const allowed = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock'])
    s.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)))
    s.setPermissionCheckHandler((_wc, perm) => allowed.has(perm))
  }

  function barState() {
    if (!bar || bar.webContents.isDestroyed()) return
    const a = activity && !['done', 'stopped', 'error'].includes(activity.state) ? activity : null
    bar.webContents.send('fishbar:state', {
      name: o.name?.() || t('大肥鱼'),
      lang: getLang(),
      active: !!a,
      paused,
      waiting: a?.state === 'waiting_user' ? a.note || t('等你在这个窗口里登录，好了点「我好了」') : '',
      activityId: a?.id,
      sound: page ? !page.webContents.isAudioMuted() : !!o.defaultSound?.(),
    })
  }

  function layout() {
    if (!win || !bar || !page) return
    const { width, height } = win.getContentBounds()
    bar.setBounds({ x: 0, y: 0, width, height: BAR_H })
    page.setBounds({ x: 0, y: BAR_H, width, height: Math.max(100, height - BAR_H) })
  }

  /** BaseWindow does not close the pages of its views: without this her page goes on playing after her window is gone. */
  function closePages(...views: (WebContentsView | null)[]) {
    for (const v of views) if (v && !v.webContents.isDestroyed()) v.webContents.close()
  }

  /** Her page. Offscreen (hidden mode) it paints into memory, so it never shows and keeps working while the screen is
   * locked or her window could not be drawn; on screen it is drawn into her window. A page cannot switch between the two. */
  function makePage(off: boolean, muted: boolean): WebContentsView {
    const view = new WebContentsView({
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false, ...(off ? { offscreen: true } : {}) },
    })
    const wc = view.webContents
    if (off) wc.setFrameRate(OSR_FPS)
    wc.setAudioMuted(muted)
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void wc.loadURL(url).catch(() => {})
      return { action: 'deny' }
    })
    wc.on('will-navigate', (e) => {
      if (!/^(https?|about|data|blob):/i.test(e.url)) e.preventDefault() // app links such as bytedance://
    })
    wc.on('will-redirect', (e) => {
      if (!/^https?:/i.test(e.url)) e.preventDefault()
    })
    wc.on('page-title-updated', (_e, pageTitle) => {
      if (page === view) win?.setTitle(title() + ' · ' + pageTitle)
    })
    wc.on('render-process-gone', (_e, d) => log(`她的浏览器页面崩了：${d.reason}`))
    wc.on('audio-state-changed', barState)
    return view
  }

  /** Her window with the bar, around the page. */
  function openWindow(view: WebContentsView) {
    win = new BaseWindow({
      width: PAGE_W, height: PAGE_H + BAR_H, useContentSize: true, minWidth: 480, minHeight: 360,
      title: title(), show: false, backgroundColor: '#ffffff', icon: o.icon,
    })
    bar = new WebContentsView({
      webPreferences: { preload: join(o.assets, 'bar-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
    })
    win.contentView.addChildView(view)
    win.contentView.addChildView(bar)
    layout()
    win.on('resize', layout)
    if (!barIpc) {
      ipcMain.on('fishbar:cmd', onBar) // onBar only answers the current bar
      barIpc = true
    }
    const bwc = bar.webContents
    bwc.on('did-finish-load', barState)
    void bwc.loadFile(join(o.assets, 'bar.html'))
    bwc.setWindowOpenHandler(() => ({ action: 'deny' }))
    bwc.on('will-navigate', (e) => e.preventDefault())
    const self = win
    win.on('closed', () => {
      if (win !== self) return // closed by close() or by a switch to hidden mode
      // the owner closed her window: her page goes with it, and so does what she was doing
      const wasActive = active()
      const v = page, b = bar
      win = bar = page = null
      revealed = false
      closePages(v, b)
      release(new Error(t('她的浏览器窗口被关掉了')))
      if (wasActive) o.onCommand?.('stop', activity?.id)
    })
  }

  /** Hidden mode: a window that is never shown holds the offscreen page and gives it its size (the full window size). */
  function openHost(view: WebContentsView) {
    host = new BaseWindow({ width: PAGE_W, height: PAGE_H, show: false, frame: false, title: title() })
    host.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width: PAGE_W, height: PAGE_H })
  }

  /** Opens her page again in the other kind (offscreen or in her window), at the same address. */
  function switchTo(hidden: boolean, reload = true) {
    if (!page || page.webContents.isDestroyed() || offscreen === hidden) return
    const url = page.webContents.getURL()
    const muted = page.webContents.isAudioMuted()
    const oldPage = page, oldBar = bar, oldWin = win, oldHost = host
    win = host = bar = page = null // the old window's 'closed' must not stop what she is doing
    offscreen = hidden
    page = makePage(hidden, muted)
    if (hidden) openHost(page)
    else openWindow(page)
    closePages(oldPage, oldBar)
    if (oldWin && !oldWin.isDestroyed()) oldWin.destroy()
    if (oldHost && !oldHost.isDestroyed()) oldHost.destroy()
    if (reload && url && url !== 'about:blank') void page.webContents.loadURL(url).catch(() => {})
    touch()
    barState()
  }

  function showWindow(focus = false) {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    if (focus) win.show()
    else if (!win.isVisible()) win.showInactive() // without taking the keyboard away from the owner
  }

  /** Hidden mode: her page has no window the owner could close, so one that nobody has used for a while is closed. */
  function touch() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    if (!offscreen || !page) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (active()) return touch()
      log('她的后台网页没人用了，关掉')
      void driver.close()
    }, o.idleCloseMs ?? IDLE_CLOSE_MS)
    idleTimer.unref?.()
  }

  function onBar(e: Electron.IpcMainEvent, cmd: BarCommand) {
    if (!bar || e.sender !== bar.webContents) return
    if (cmd === 'pause') setPaused(true)
    else if (cmd === 'continue') setPaused(false)
    else if (cmd === 'sound' && page) {
      const next = page.webContents.isAudioMuted()
      page.webContents.setAudioMuted(!next)
      o.onCommand?.('sound', activity?.id, next)
    } else if (cmd === 'stop') {
      setPaused(false)
      o.onCommand?.('stop', activity?.id)
    } else if (cmd === 'resume') o.onCommand?.('resume', activity?.id)
    barState()
  }

  function ensure(): WebContents {
    if (page && !page.webContents.isDestroyed()) return page.webContents
    setupSession()
    offscreen = wantHidden()
    page = makePage(offscreen, !o.defaultSound?.())
    if (offscreen) openHost(page)
    else openWindow(page)
    touch()
    return page.webContents
  }

  function setSound(on: boolean) {
    if (page && !page.webContents.isDestroyed()) {
      page.webContents.setAudioMuted(!on)
    }
    barState()
  }
  function setPaused(p: boolean) {
    paused = p
    if (!p) {
      for (const w of waiters) w.ok()
      waiters = []
    }
    barState()
  }
  function release(e: Error) {
    paused = false
    for (const w of waiters) w.no(e)
    waiters = []
  }
  const notPaused = () => (paused ? new Promise<void>((ok, no) => waiters.push({ ok, no })) : Promise.resolve())

  function pageSize(): Rectangle {
    return page!.getBounds()
  }
  /** Screenshot pixels -> CSS pixels of the page. */
  const css = (x: number, y: number) => {
    const k = shot.cssW / shot.w
    return { x: Math.round(x * k), y: Math.round(y * k) }
  }

  async function mouse(wc: WebContents, a: { x: number; y: number }, button: 'left' | 'right', clickCount: number) {
    const p = css(a.x, a.y)
    wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y })
    await sleep(jitter(30, 80))
    wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button, clickCount })
    await sleep(jitter(40, 110))
    wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button, clickCount })
  }

  async function loadAndWait(wc: WebContents, url: string) {
    const done = wc.loadURL(url).catch((e: Error & { code?: string }) => {
      if (!/ERR_ABORTED/.test(String(e.code ?? e.message))) throw new Error(t('打不开这个网址：{url}（{why}）', { url, why: String(e.code ?? e.message) }))
    })
    await Promise.race([done, sleep(20_000)])
  }

  const driver: BrowserDriver = {
    kind: 'browser',
    get paused() {
      return paused
    },
    window: () => win,
    setPaused,
    setSound,
    refreshBar: barState,
    setActivity(a) {
      activity = a
      const ended = !!a && ['done', 'stopped', 'error'].includes(a.state)
      if (ended) setPaused(false)
      if (ended || a?.state === 'starting') revealed = false // the next session starts out of sight again
      else if (revealed === 'wait' && a?.state === 'running') {
        revealed = false // the owner logged in or got past the check for her: she carries on out of sight
        if (hiddenPref) switchTo(true)
      }
      touch()
      barState()
    },
    reveal(focus = false, why: 'user' | 'wait' = 'user') {
      if (!page || page.webContents.isDestroyed()) return false
      if (revealed !== 'user') revealed = why
      switchTo(false) // hidden mode: her page opens again in her window, at the same address
      showWindow(focus)
      return !!win
    },
    setHidden(on: boolean) {
      hiddenPref = !!on
      if (revealed) return // a window the owner sees stays until her session ends
      switchTo(on)
      if (!on) showWindow()
    },
    async available() {
      return { ok: true }
    },
    async open(url) {
      switchTo(wantHidden(), !url)
      const wc = ensure()
      if (!offscreen) showWindow()
      touch()
      if (url) await loadAndWait(wc, url)
      else if (!wc.getURL()) await loadAndWait(wc, 'about:blank')
    },
    async screenshot() {
      const wc = ensure()
      const { width, height } = pageSize()
      touch()
      let img = await wc.capturePage(undefined, { stayHidden: false, stayAwake: true })
      if (img.isEmpty()) throw new Error(t('截不到她浏览器的画面（窗口可能被最小化了）'))
      const w = Math.min(SHOT_W, width)
      const h = Math.round((height * w) / width)
      img = img.resize({ width: w, height: h, quality: 'good' })
      shot = { w, cssW: width }
      return { data: img.toJPEG(80), mime: 'image/jpeg', width: w, height: h }
    },
    async act(a: ScreenAction) {
      const wc = ensure()
      touch()
      if (a.type !== 'wait') await notPaused()
      switch (a.type) {
        case 'click':
          return mouse(wc, a, 'left', 1)
        case 'right_click':
          return mouse(wc, a, 'right', 1)
        case 'double_click':
          await mouse(wc, a, 'left', 1)
          await sleep(jitter(60, 120))
          return mouse(wc, a, 'left', 2)
        case 'move': {
          const p = css(a.x, a.y)
          wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y })
          return
        }
        case 'drag': {
          const p = css(a.x, a.y), q = css(a.toX, a.toY)
          wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y })
          wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 })
          const steps = 12
          for (let i = 1; i <= steps; i++) {
            await sleep(jitter(12, 25))
            const x = Math.round(p.x + ((q.x - p.x) * i) / steps), y = Math.round(p.y + ((q.y - p.y) * i) / steps)
            wc.sendInputEvent({ type: 'mouseMove', x, y, button: 'left', modifiers: ['leftbuttondown'] })
          }
          wc.sendInputEvent({ type: 'mouseUp', x: q.x, y: q.y, button: 'left', clickCount: 1 })
          return
        }
        case 'scroll': {
          const p = css(a.x, a.y)
          const k = shot.cssW / shot.w
          wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y })
          // A few wheel notches instead of one jump, like a hand on a mouse wheel. Positive dy scrolls down.
          const n = Math.max(1, Math.min(8, Math.ceil(Math.max(Math.abs(a.dx), Math.abs(a.dy)) * k / 120)))
          for (let i = 0; i < n; i++) {
            wc.sendInputEvent({ type: 'mouseWheel', x: p.x, y: p.y, deltaX: (-a.dx * k) / n, deltaY: (-a.dy * k) / n, canScroll: true })
            await sleep(jitter(25, 60))
          }
          return
        }
        case 'type': {
          const text = String(a.text ?? '')
          if (text.length > 200) return wc.insertText(text)
          for (const ch of text) {
            await wc.insertText(ch)
            await sleep(jitter(35, 110))
          }
          return
        }
        case 'key': {
          const k = a.keys.trim().toLowerCase().replace(/\s/g, '')
          // There is no address bar or toolbar, so the usual browser shortcuts are done here.
          if (k === 'alt+arrowleft' || k === 'cmd+[' || k === 'browserback') return void (wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack())
          if (k === 'alt+arrowright' || k === 'cmd+]') return void (wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward())
          if (k === 'cmd+r' || k === 'ctrl+r' || k === 'f5') return wc.reload()
          for (const ev of keyEvents(parseChord(a.keys))) {
            wc.sendInputEvent(ev)
            await sleep(jitter(15, 40))
          }
          return
        }
        case 'wait':
          return sleep(Math.max(0, Math.min(30_000, a.ms)))
      }
    },
    async info() {
      if (!page || page.webContents.isDestroyed()) return { title: '', url: undefined, audio: false }
      const wc = page.webContents
      return { title: wc.getTitle(), url: wc.getURL() || undefined, audio: !wc.isAudioMuted() }
    },
    async text() {
      const wc = ensure()
      return String(await wc.executeJavaScriptInIsolatedWorld(1001, [{ code: VISIBLE_TEXT }]).catch(() => ''))
    },
    async at(x, y) {
      const wc = ensure()
      const p = css(x, y)
      const r = await wc.executeJavaScriptInIsolatedWorld(1001, [{ code: `(${AT_POINT})(${p.x}, ${p.y})` }]).catch(() => null)
      return r && typeof r === 'object' ? r : null
    },
    async close() {
      release(new Error(t('她的浏览器关了')))
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = null
      const v = page, b = bar, w = win, h = host
      win = host = bar = page = null
      revealed = false
      closePages(v, b) // otherwise her page goes on playing (and can still be heard) after the session
      if (w && !w.isDestroyed()) w.destroy()
      if (h && !h.isDestroyed()) h.destroy()
    },
  }
  return driver
}

// Runs in an isolated world of the page: the page's own scripts cannot see or change it. Text for the model. i18n-ok
const VISIBLE_TEXT = `(() => {
  const vw = innerWidth, vh = innerHeight, out = []
  let n = 0
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let t = walker.nextNode(); t && n < 4000; t = walker.nextNode()) {
    const s = t.nodeValue.replace(/\\s+/g, ' ').trim()
    if (!s) continue
    const el = t.parentElement
    if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue
    range.selectNodeContents(t)
    const r = range.getBoundingClientRect()
    if (r.width === 0 || r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.opacity === '0') continue
    out.push(s)
    n += s.length + 1
  }
  // Visible frames (e.g. a captcha) by host and path only, so she can tell the user instead of acting.
  const frames = []
  for (const f of document.querySelectorAll('iframe')) {
    const r = f.getBoundingClientRect()
    if (r.width < 20 || r.height < 20 || r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue
    try {
      const u = new URL(f.src, location.href)
      if (/^https?:$/.test(u.protocol)) frames.push(u.host + u.pathname)
    } catch {}
  }
  const tail = frames.length ? '\\n[页面里的框架] ' + frames.slice(0, 8).join(' ') : ''
  return ((document.title ? document.title + '\\n' : '') + out.join('\\n')).slice(0, 4000 - tail.length) + tail
})()`

const AT_POINT = `function (x, y) {
  let el = document.elementFromPoint(x, y)
  while (el && el.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y)
    if (!inner || inner === el) break
    el = inner
  }
  if (!el || el === document.documentElement || el === document.body) return null
  const hit = el.closest('a,button,input,textarea,select,label,summary,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=switch],[onclick],[contenteditable=""],[contenteditable=true],[tabindex]') || el
  // Sites such as Douyin put no text on their like/follow buttons, only data-e2e on an ancestor, and the hit is an svg path:
  // collect aria-label, title and data-e2e from the hit and up to 6 ancestors.
  const seen = []
  for (let n = el, i = 0; n && n.nodeType === 1 && i <= 6; n = n.parentElement, i++) {
    for (const a of ['aria-label', 'title', 'data-e2e']) {
      const v = (n.getAttribute(a) || '').trim()
      if (v && !seen.includes(v)) seen.push(v)
    }
  }
  const label = seen.join(' ')
  const text = ((hit.innerText || hit.value || hit.alt || '') + '').replace(/\\s+/g, ' ').trim().slice(0, 200)
  const editable = hit.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(hit.tagName) || undefined
  const r = { tag: hit.tagName.toLowerCase(), text }
  if (label) r.label = label.slice(0, 200)
  const role = hit.tagName === 'INPUT' && (hit.type || '').toLowerCase() === 'password' ? 'password' : hit.getAttribute('role')
  if (role) r.role = role
  if (typeof hit.href === 'string' && hit.href) r.href = hit.href.slice(0, 300)
  if (editable) r.editable = true
  return r
}`
