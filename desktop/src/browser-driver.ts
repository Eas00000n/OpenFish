// The `browser` ScreenDriver: her own window with its own persistent profile, separate from the user's browser.
// Runs in Electron's main process. Screenshots are JPEG in CSS pixels of the page (about 1280 wide);
// all coordinates she sends are in the pixels of the latest screenshot.
//
// Hidden mode (computer.browserHidden): her page is rendered offscreen inside a window that is never shown, so it
// works with the screen locked and nothing appears on the owner's screen. When someone has to see or use the page
// (login, captcha, the owner asked to watch), her window shows a live mirror of the same page (CDP screencast) and
// forwards what the owner clicks or types to it: the page itself is never reloaded or recreated.
import { getLang, t } from '../../src/i18n/index.ts'
import { BaseWindow, clipboard, ipcMain, session, WebContentsView, type WebContents, type Rectangle } from 'electron'
import { join } from 'node:path'
import type { Activity, ScreenAction, ScreenDriver } from '../../src/types.ts'
import { keyEvents, parseChord } from './keys.ts'

export const PARTITION = 'persist:fish-browser'
const BAR_H = 40
const PAGE_W = 1280, PAGE_H = 800
const SHOT_W = 1280
const OSR_FPS = 30 // hidden mode: frames for her screenshots and the page's animations (video decoding is not tied to it)
const SCREENCAST_QUALITY = 80 // hidden mode live view: JPEG quality of the frames sent to her window
const IDLE_CLOSE_MS = 10 * 60_000 // hidden mode: a page nobody uses any more is closed (it has no window to close)

export type BarCommand = 'pause' | 'continue' | 'stop' | 'resume' | 'sound'
export interface BrowserDriverOptions {
  assets: string // folder with bar.html, viewer.html, bar-preload.cjs and viewer-preload.cjs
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
   * 'wait': she needs a login or captcha (shown without the keyboard; in hidden mode the live view closes again when
   * she carries on). */
  reveal(focus?: boolean, why?: 'user' | 'wait'): boolean
  /** computer.browserHidden: she browses in an offscreen page that is never on screen; her window shows a live view
   * of that same page when it is revealed. */
  setHidden(on: boolean): void
  readonly paused: boolean
  setPaused(p: boolean): void
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const jitter = (a: number, b: number) => a + Math.random() * (b - a)

export function createBrowserDriver(o: BrowserDriverOptions): BrowserDriver {
  let win: BaseWindow | null = null // her window (hidden mode off): the page itself plus the bar
  let host: BaseWindow | null = null // hidden mode: never shown, it only holds the offscreen page and gives it its size
  let bar: WebContentsView | null = null // bar of `win`
  let page: WebContentsView | null = null // her page: offscreen in hidden mode, drawn into `win` otherwise
  let offscreen = false // the page renders into memory instead of into a window
  let barIpc = false
  let viewerIpc = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let shot = { w: SHOT_W, cssW: PAGE_W } // scale of the latest screenshot
  let paused = false
  let waiters: { ok: () => void; no: (e: Error) => void }[] = []
  let activity: Activity | null = null
  let sessionReady = false
  let hiddenPref = !!o.defaultHidden?.() // computer.browserHidden
  let soundPref = !!o.defaultSound?.() // computer.browserSound
  let revealed: false | 'user' | 'wait' = false // hidden mode: why her live-view window is on screen
  let viewerWin: BaseWindow | null = null // hidden mode: the live-view window the owner sees (bar + mirrored page)
  let viewerBar: WebContentsView | null = null
  let viewerView: WebContentsView | null = null // canvas that shows the offscreen page's frames
  let screencastToken = 0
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
    const a = activity && !['done', 'stopped', 'error'].includes(activity.state) ? activity : null
    const state = {
      name: o.name?.() || t('大肥鱼'),
      lang: getLang(),
      active: !!a,
      paused,
      waiting: a?.state === 'waiting_user' ? a.note || t('等你在这个窗口里登录，好了点「我好了」') : '',
      activityId: a?.id,
      sound: page && !page.webContents.isDestroyed() ? !page.webContents.isAudioMuted() : soundPref,
    }
    for (const b of [bar, viewerBar]) if (b && !b.webContents.isDestroyed()) b.webContents.send('fishbar:state', state)
  }

  function layout() {
    if (!win || !bar || !page) return
    const { width, height } = win.getContentBounds()
    bar.setBounds({ x: 0, y: 0, width, height: BAR_H })
    page.setBounds({ x: 0, y: BAR_H, width, height: Math.max(100, height - BAR_H) })
  }

  function layoutViewer() {
    if (!viewerWin || !viewerBar || !viewerView) return
    const { width, height } = viewerWin.getContentBounds()
    viewerBar.setBounds({ x: 0, y: 0, width, height: BAR_H })
    viewerView.setBounds({ x: 0, y: BAR_H, width, height: Math.max(100, height - BAR_H) })
  }

  /** BaseWindow does not close the pages of its views: without this her page goes on playing after her window is gone. */
  function closePages(...views: (WebContentsView | null)[]) {
    for (const v of views) if (v && !v.webContents.isDestroyed()) v.webContents.close()
  }

  /** Her page. Offscreen (hidden mode) it paints into memory, so it never shows and keeps working while the screen is
   * locked or her window could not be drawn; on screen it is drawn into her window. A page cannot switch between the two. */
  function makePage(off: boolean): WebContentsView {
    const view = new WebContentsView({
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false, ...(off ? { offscreen: true } : {}) },
    })
    const wc = view.webContents
    if (off) wc.setFrameRate(OSR_FPS)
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
      if (page !== view) return
      const label = title() + (pageTitle ? ' · ' + pageTitle : '')
      win?.setTitle(label)
      viewerWin?.setTitle(label)
    })
    wc.on('render-process-gone', (_e, d) => log(`她的浏览器页面崩了：${d.reason}`))
    wc.on('audio-state-changed', barState)
    return view
  }

  /** Her window with the bar, around the page (hidden mode off). */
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
      ipcMain.on('fishbar:cmd', onBar) // onBar only answers a bar of this driver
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

  /** Hidden mode: a window that is never shown holds the offscreen page and gives it its size. */
  function openHost(view: WebContentsView) {
    host = new BaseWindow({ width: PAGE_W, height: PAGE_H, show: false, frame: false, title: title() })
    host.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width: PAGE_W, height: PAGE_H })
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

  /**
   * Hidden mode: her audio only plays when the live-view window is on screen, so nothing can be heard while her page
   * is out of sight. The sound setting is what it will be when the window is shown.
   */
  function applyAudio() {
    if (!page || page.webContents.isDestroyed()) return
    page.webContents.setAudioMuted(!soundPref || (offscreen && !viewerWin))
    barState()
  }

  /** Hidden mode: the live view. One page, two windows around it: the never-shown host and this mirror. */
  function openViewer(focus = false): boolean {
    if (!offscreen || !page || page.webContents.isDestroyed()) return false
    if (!viewerWin || viewerWin.isDestroyed()) {
      const pt = page.webContents.getTitle()
      viewerWin = new BaseWindow({
        width: PAGE_W, height: PAGE_H + BAR_H, useContentSize: true, minWidth: 480, minHeight: 360,
        title: title() + (pt ? ' · ' + pt : ''), show: false, backgroundColor: '#111111', icon: o.icon,
      })
      viewerBar = new WebContentsView({
        webPreferences: { preload: join(o.assets, 'bar-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
      })
      viewerView = new WebContentsView({
        webPreferences: { preload: join(o.assets, 'viewer-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
      })
      viewerWin.contentView.addChildView(viewerView)
      viewerWin.contentView.addChildView(viewerBar)
      layoutViewer()
      viewerWin.on('resize', layoutViewer)
      if (!viewerIpc) {
        ipcMain.on('herview:input', onViewerInput)
        viewerIpc = true
      }
      const bwc = viewerBar.webContents
      bwc.on('did-finish-load', barState)
      void bwc.loadFile(join(o.assets, 'bar.html'))
      bwc.setWindowOpenHandler(() => ({ action: 'deny' }))
      bwc.on('will-navigate', (e) => e.preventDefault())
      const vwc = viewerView.webContents
      vwc.setWindowOpenHandler(() => ({ action: 'deny' }))
      vwc.on('will-navigate', (e) => e.preventDefault())
      vwc.on('did-finish-load', () => {
        if (viewerWin && viewerView && vwc === viewerView.webContents) void startScreencast()
      })
      // Keys typed in the live view go to the offscreen page (not to this little mirror page, which has no fields).
      vwc.on('before-input-event', (e, input) => {
        if (input.type !== 'keyDown' || !page || page.webContents.isDestroyed() || !offscreen) return
        const wc = page.webContents
        const key = input.key
        const mod = !!input.meta || !!input.control
        const alt = !!input.alt
        const lower = key.length === 1 ? key.toLowerCase() : key
        if (mod && lower === 'w') {
          e.preventDefault()
          closeViewer()
          return
        }
        if (mod && lower === 'v') {
          e.preventDefault()
          forwardViewerInput(wc, { type: 'paste' })
          touch()
          return
        }
        if (mod && ['a', 'c', 'x', 'z', 'y'].includes(lower)) {
          e.preventDefault()
          forwardViewerInput(wc, { type: 'key', key: lower, mods: { meta: input.meta, ctrl: input.control, alt, shift: input.shift } })
          touch()
          return
        }
        if (mod || alt) return // leave the app's own shortcuts (hide, quit, ...) to the app
        if (key.length === 1) {
          e.preventDefault()
          forwardViewerInput(wc, { type: 'text', text: key })
          touch()
          return
        }
        if (['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Insert'].includes(key) || /^F([1-9]|1[0-9]|2[0-4])$/.test(key)) {
          e.preventDefault()
          forwardViewerInput(wc, { type: 'key', key, mods: { shift: input.shift } })
          touch()
        }
      })
      void vwc.loadFile(join(o.assets, 'viewer.html'))
      const self = viewerWin
      viewerWin.on('closed', () => {
        if (viewerWin !== self) return // closed by closeViewer() / close()
        stopScreencast()
        const v = viewerView, b = viewerBar
        viewerWin = viewerBar = viewerView = null
        revealed = false
        closePages(v, b)
        applyAudio()
      })
    }
    applyAudio()
    if (viewerWin!.isMinimized()) viewerWin!.restore()
    if (focus) viewerWin!.show()
    else if (!viewerWin!.isVisible()) viewerWin!.showInactive() // without taking the keyboard away from the owner
    if (focus && viewerView && !viewerView.webContents.isDestroyed()) viewerView.webContents.focus()
    return true
  }

  function closeViewer() {
    const w = viewerWin, v = viewerView, b = viewerBar
    viewerWin = viewerBar = viewerView = null
    revealed = false
    if (w) {
      stopScreencast()
      if (!w.isDestroyed()) w.destroy()
    }
    closePages(v, b)
    applyAudio()
  }

  /** Hidden mode: frames of the offscreen page for the live view, over CDP (what browser-automation live views use). */
  async function startScreencast() {
    const wc = page?.webContents
    if (!wc || wc.isDestroyed() || !offscreen || !viewerView || viewerView.webContents.isDestroyed()) return
    stopScreencast()
    const token = ++screencastToken
    const dbg = wc.debugger
    try {
      if (dbg.isAttached()) dbg.detach()
      dbg.attach('1.3')
      dbg.on('message', onScreencastMessage)
      await dbg.sendCommand('Page.enable')
      if (token !== screencastToken || wc.isDestroyed() || !viewerView) return // a newer open/close owns the debugger now
      await dbg.sendCommand('Page.startScreencast', { format: 'jpeg', quality: SCREENCAST_QUALITY, maxWidth: PAGE_W, maxHeight: PAGE_H, everyNthFrame: 1 })
    } catch (e) {
      if (token === screencastToken) {
        log('画面同步没开成', String((e as Error)?.message ?? e))
        try { if (dbg.isAttached()) dbg.detach() } catch {}
      }
    }
  }

  function stopScreencast() {
    screencastToken++
    const wc = page?.webContents
    if (!wc || wc.isDestroyed()) return
    const dbg = wc.debugger
    try {
      dbg.removeAllListeners('message')
      dbg.removeAllListeners('detach')
      if (dbg.isAttached()) dbg.detach()
    } catch {}
  }

  function onScreencastMessage(_e: unknown, method: string, params: any) {
    if (method !== 'Page.screencastFrame') return
    const wc = page?.webContents
    if (wc && !wc.isDestroyed() && wc.debugger.isAttached()) {
      void wc.debugger.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
    }
    if (viewerView && !viewerView.webContents.isDestroyed()) {
      viewerView.webContents.send('herview:frame', { data: params.data, w: params.metadata?.deviceWidth || PAGE_W, h: params.metadata?.deviceHeight || PAGE_H })
    }
  }

  function onViewerInput(e: Electron.IpcMainEvent, ev: any) {
    if (!viewerView || e.sender !== viewerView.webContents) return
    const wc = page?.webContents
    if (!wc || wc.isDestroyed() || !offscreen) return
    if (ev?.type === 'mouse' && ev.action === 'down' && !viewerView.webContents.isDestroyed()) viewerView.webContents.focus()
    forwardViewerInput(wc, ev)
    touch()
  }

  /** What the owner clicks, scrolls or types in the live view, sent to the offscreen page at 1280x800 coordinates. */
  function forwardViewerInput(wc: WebContents, ev: any) {
    if (!ev || typeof ev !== 'object') return
    const nx = Number(ev.x), ny = Number(ev.y)
    const ok = Number.isFinite(nx) && Number.isFinite(ny)
    const x = ok ? Math.max(0, Math.min(PAGE_W - 1, Math.round(nx * PAGE_W))) : 0
    const y = ok ? Math.max(0, Math.min(PAGE_H - 1, Math.round(ny * PAGE_H))) : 0
    switch (ev.type) {
      case 'mouse': {
        if (!ok) return
        const action = String(ev.action)
        const button = ev.button === 2 ? 'right' : ev.button === 1 ? 'middle' : 'left'
        if (action === 'move') {
          wc.sendInputEvent({ type: 'mouseMove', x, y, button, modifiers: Number(ev.buttons) & 1 ? ['leftbuttondown'] : [] } as any)
        } else if (action === 'down' || action === 'up') {
          const clickCount = Math.min(3, Math.max(1, Number(ev.clickCount) || 1))
          wc.sendInputEvent({ type: action === 'down' ? 'mouseDown' : 'mouseUp', x, y, button, clickCount })
        }
        return
      }
      case 'wheel': {
        if (!ok) return
        wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: -(Number(ev.dx) || 0), deltaY: -(Number(ev.dy) || 0), canScroll: true })
        return
      }
      case 'text': {
        const text = String(ev.text ?? '').slice(0, 5000)
        if (text) void wc.insertText(text)
        return
      }
      case 'paste': {
        void Promise.resolve(clipboard.readText())
          .then((text) => {
            const s = typeof text === 'string' ? text.slice(0, 20_000) : ''
            if (s && !wc.isDestroyed()) void wc.insertText(s)
          })
          .catch(() => {})
        return
      }
      case 'key': {
        const key = String(ev.key ?? '')
        if (!key) return
        const m = ev.mods ?? {}
        const parts: string[] = []
        if (m.meta) parts.push('cmd')
        if (m.ctrl) parts.push('ctrl')
        if (m.alt) parts.push('alt')
        if (m.shift) parts.push('shift')
        parts.push(key)
        try {
          for (const ke of keyEvents(parseChord(parts.join('+')))) wc.sendInputEvent(ke)
        } catch {}
        return
      }
    }
  }

  function onBar(e: Electron.IpcMainEvent, cmd: BarCommand) {
    const from = (bar && !bar.webContents.isDestroyed() && e.sender === bar.webContents) || (viewerBar && !viewerBar.webContents.isDestroyed() && e.sender === viewerBar.webContents)
    if (!from) return
    if (cmd === 'pause') setPaused(true)
    else if (cmd === 'continue') setPaused(false)
    else if (cmd === 'sound' && page) {
      soundPref = !soundPref
      applyAudio()
      o.onCommand?.('sound', activity?.id, soundPref)
    } else if (cmd === 'stop') {
      setPaused(false)
      o.onCommand?.('stop', activity?.id)
    } else if (cmd === 'resume') o.onCommand?.('resume', activity?.id)
    barState()
  }

  /** Opens her page again in the other kind (offscreen or drawn in her window). Only used when the setting changes,
   * because Electron fixes a page's rendering kind when it is created; revealing her window never does this. */
  function convert(toHidden: boolean, reload = true) {
    if (!page || page.webContents.isDestroyed() || offscreen === toHidden) return
    stopScreencast()
    if (!toHidden) closeViewer()
    const url = page.webContents.getURL()
    const oldPage = page, oldBar = bar, oldWin = win, oldHost = host
    win = host = bar = page = null // the old window's 'closed' must not stop what she is doing
    offscreen = toHidden
    page = makePage(toHidden)
    if (toHidden) openHost(page)
    else openWindow(page)
    closePages(oldPage, oldBar)
    if (oldWin && !oldWin.isDestroyed()) oldWin.destroy()
    if (oldHost && !oldHost.isDestroyed()) oldHost.destroy()
    if (reload && url && url !== 'about:blank') void page.webContents.loadURL(url).catch(() => {})
    applyAudio()
    touch()
    barState()
  }

  function showWindow(focus = false) {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    if (focus) win.show()
    else if (!win.isVisible()) win.showInactive() // without taking the keyboard away
  }

  function ensure(): WebContents {
    if (page && !page.webContents.isDestroyed()) return page.webContents
    setupSession()
    offscreen = hiddenPref
    page = makePage(offscreen)
    if (offscreen) openHost(page)
    else openWindow(page)
    applyAudio()
    touch()
    return page.webContents
  }

  function setSound(on: boolean) {
    soundPref = !!on
    applyAudio()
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
    window: () => win ?? viewerWin,
    setPaused,
    setSound,
    refreshBar: barState,
    setActivity(a) {
      activity = a
      const ended = !!a && ['done', 'stopped', 'error'].includes(a.state)
      if (ended) setPaused(false)
      if (hiddenPref) {
        if (ended || a?.state === 'starting') {
          if (viewerWin || revealed) closeViewer()
          revealed = false
        } else if (revealed === 'wait' && a?.state === 'running') {
          // the owner logged in or got past the check for her: she carries on out of sight
          closeViewer()
        }
      }
      touch()
      barState()
    },
    reveal(focus = false, why: 'user' | 'wait' = 'user') {
      if (!page || page.webContents.isDestroyed()) return false
      if (!hiddenPref) {
        if (!win || win.isDestroyed()) return false
        showWindow(focus)
        return true
      }
      if (revealed !== 'user') revealed = why
      return openViewer(focus)
    },
    setHidden(on: boolean) {
      on = !!on
      if (on === hiddenPref) return
      hiddenPref = on
      if (on) {
        revealed = false
        if (!offscreen && page) convert(true)
      } else {
        if (viewerWin || revealed) closeViewer()
        revealed = false
        if (offscreen && page) convert(false)
        if (win) showWindow()
      }
      applyAudio()
      touch()
      barState()
    },
    async available() {
      return { ok: true }
    },
    async open(url) {
      const hadPage = !!page && !page.webContents.isDestroyed()
      if (hadPage && offscreen !== hiddenPref) convert(hiddenPref, !url)
      const wc = ensure()
      if (!offscreen) showWindow()
      touch()
      if (url) await loadAndWait(wc, url)
      else if (!hadPage) await loadAndWait(wc, 'about:blank')
    },
    async screenshot() {
      const wc = ensure()
      const { width, height } = pageSize()
      touch()
      const img = await wc.capturePage(undefined, { stayHidden: false, stayAwake: true })
      if (img.isEmpty()) throw new Error(t('截不到她浏览器的画面（窗口可能被最小化了）'))
      const w = Math.min(SHOT_W, width)
      const h = Math.round((height * w) / width)
      const small = img.resize({ width: w, height: h, quality: 'good' })
      shot = { w, cssW: width }
      return { data: small.toJPEG(80), mime: 'image/jpeg', width: w, height: h }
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
      const vw = viewerWin, vv = viewerView, vb = viewerBar
      viewerWin = viewerBar = viewerView = null
      revealed = false
      stopScreencast()
      closePages(vv, vb)
      if (vw && !vw.isDestroyed()) vw.destroy()
      const v = page, b = bar, w = win, h = host
      win = host = bar = page = null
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
