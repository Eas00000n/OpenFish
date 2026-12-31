// OpenFish desktop shell: starts the server in a utility process, shows the web UI in a window,
// keeps her alive in the menu bar / tray, shows system notifications and gives her her own browser window.
import { DEFAULT_WORKSPACE, HOME, USER_DATA, customHome, testRun } from './identity.ts' // first: name, app id and folders are settled before anything else runs
import {
  app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, nativeTheme, screen, session, shell, utilityProcess,
  type MenuItemConstructorOptions, type UtilityProcess, type WebContents,
} from 'electron'
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { Activity } from '../../src/types.ts'
import { createBrowserDriver, type BrowserDriver } from './browser-driver.ts'
import { serveShellPages, SHELL_SCHEME, shellPageUrl } from './shell-pages.ts'
import { SERVER_VERSION } from '../../src/core/version.ts'
import { setLang, t } from '../../src/i18n/index.ts'
import { migrateConfig } from '../../src/core/config.ts'
import type { ShellEvent, ShellInfo, ShellPet, ShellRoom } from './shell-types.ts'

const mac = process.platform === 'darwin'
const win32 = process.platform === 'win32'
const linux = process.platform === 'linux'
const wayland = linux && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY)
const OUT = __dirname
const ASSETS = join(OUT, 'assets')
const BG: Record<string, string> = { light: '#ffffff', dark: '#171717', navy: '#071330' }
// Windows: the page draws its own title strip (web/src/styles.css, --surface / --text of each theme); the window
// buttons sit on it as an overlay in the same colours. Height 31 + the strip's 1px line = --titlebar-inset 32px.
const CAPTION: Record<string, { color: string; symbolColor: string }> = {
  light: { color: '#f7f7f6', symbolColor: '#17181b' },
  dark: { color: '#1d1d1d', symbolColor: '#efefef' },
  navy: { color: '#06112c', symbolColor: '#f2f6ff' },
}
const CAPTION_H = 31

// name, Windows app id (notifications and the taskbar belong to the Start menu shortcut the installer made, same id as
// build.appId) and folders: src/identity.ts; a test run gets its own.
/** Whether system notifications may be shown: never in a test run (see identity.ts: on Windows the first one would rewrite
 * the Start menu shortcut of an OpenFish installed on the same computer). */
const notifyOk = () => !testRun && Notification.isSupported()

// ---------- small helpers ----------
mkdirSync(join(HOME, 'logs'), { recursive: true })
function log(msg: string, extra?: unknown) {
  let line = `${new Date().toISOString()} [desktop] ${msg}`
  if (extra !== undefined) line += ' ' + (extra instanceof Error ? (extra.stack ?? extra.message) : typeof extra === 'string' ? extra : JSON.stringify(extra))
  try {
    appendFileSync(join(HOME, 'logs', 'desktop.log'), line.replace(/\b(sk-[A-Za-z0-9_-]{6,}|Bearer\s+\S+)/g, '[已隐藏]') + '\n') // i18n-ok: log file
  } catch {}
}

interface ShellState {
  bounds?: { x: number; y: number; width: number; height: number }
  maximized?: boolean
  theme?: string // resolved theme the page showed last: light | dark | navy
  themePref?: string | null // the page's own choice; 'system' or null means follow the OS
  proactiveBefore?: Record<string, string> // each pet's level before the tray paused them all
  proactivePaused?: boolean
  trayHintShown?: boolean
}
const stateFile = () => join(app.getPath('userData'), 'shell-state.json')
let state: ShellState = {}
function loadState() {
  try {
    state = JSON.parse(readFileSync(stateFile(), 'utf8'))
  } catch {}
}
let saveTimer: NodeJS.Timeout | undefined
function saveState(now = false) {
  clearTimeout(saveTimer)
  const write = () => {
    try {
      mkdirSync(app.getPath('userData'), { recursive: true })
      writeFileSync(stateFile(), JSON.stringify(state, null, 2))
    } catch (e) {
      log('保存窗口状态失败', e)
    }
  }
  if (now) write()
  else saveTimer = setTimeout(write, 400)
}
const themeNow = () =>
  !state.themePref || state.themePref === 'system' || !state.theme ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : state.theme
const bgNow = () => BG[themeNow()] ?? BG.light
const captionNow = () => ({ ...(CAPTION[themeNow()] ?? CAPTION.light), height: CAPTION_H })
/** Windows keeps 「开机时自动打开」 under the exe path plus its arguments: ask with the same ones it was set with. */
const LOGIN_ARGS = win32 ? ['--hidden'] : undefined
const linuxAutostartPath = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'autostart', 'openfish.desktop')
export function isLinuxAutostartEnabled(desktopContent: string): boolean {
  if (/^\s*Hidden\s*=\s*true\s*$/im.test(desktopContent)) return false
  if (/^\s*X-GNOME-Autostart-enabled\s*=\s*false\s*$/im.test(desktopContent)) return false
  return true
}
function openAtLoginNow(): boolean {
  if (testRun) return false
  if (linux) {
    if (!app.isPackaged) return false
    const p = linuxAutostartPath()
    if (!existsSync(p)) return false
    try {
      return isLinuxAutostartEnabled(readFileSync(p, 'utf8'))
    } catch {
      return false
    }
  }
  return app.getLoginItemSettings(LOGIN_ARGS ? { args: LOGIN_ARGS } : undefined).openAtLogin
}

// ---------- single instance ----------
// `OpenFish --quit` asks the running copy to quit the normal way (Windows has no SIGTERM for that; tests and scripts use it).
const quitRunning = process.argv.includes('--quit')
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else if (quitRunning) {
  app.exit(0) // nothing was running
} else {
  app.on('second-instance', (_e, argv) => (argv.includes('--quit') ? app.quit() : showWindow()))
  void app.whenReady().then(boot)
}

let win: BrowserWindow | null = null
let tray: Tray | null = null
let child: UtilityProcess | null = null
let serverUrl = ''
let attached = false // showing another running OpenFish (same data folder) instead of our own server
let quitting = false
let childGone = true
let restarts = 0
let info: Partial<ShellInfo> = {}
let pets: ShellPet[] = []
let rooms: ShellRoom[] = []
let windowPet = '' // the pet using her browser window
let browserSound = false // persisted computer.browserSound setting
let browserHidden = false // persisted computer.browserHidden setting
const petOf = (id: string) => pets.find((p) => p.id === id)
const petName = (id?: string) => (id && petOf(id)?.name) || info.mainName || t('大肥鱼')
let driver: BrowserDriver
const startHidden = process.argv.includes('--hidden') || (mac && app.getLoginItemSettings().wasOpenedAtLogin)

async function boot() {
  loadState()
  try {
    const cfg = migrateConfig(JSON.parse(readFileSync(join(HOME, 'config.json'), 'utf8')))
    setLang(cfg.ui?.language ?? 'system')
    browserSound = !!cfg.computer?.browserSound
    browserHidden = !!cfg.computer?.browserHidden
  } catch {
    setLang('system')
  }
  log(`启动 ${app.getVersion()}，数据在 ${HOME}，壳数据在 ${USER_DATA}`)
  lockDownSessions()
  serveShellPages(OUT)
  Menu.setApplicationMenu(buildMenu())
  driver = createBrowserDriver({
    assets: OUT,
    name: () => petName(windowPet),
    icon: win32 ? join(ASSETS, 'icon.ico') : mac ? undefined : join(ASSETS, 'icon.png'),
    defaultSound: () => browserSound,
    defaultHidden: () => browserHidden,
    log: (m, e) => log(m, e),
    onCommand: (cmd, id, value) => {
      if (cmd === 'stop') void call('stopActivity', id).catch((e) => log('停下活动失败', e))
      if (cmd === 'resume' && id) void call('resumeActivity', id).catch((e) => log('继续活动失败', e))
      if (cmd === 'sound' && typeof value === 'boolean') {
        browserSound = value
        void call('setBrowserSound', value).catch((e) => log('保存浏览器声音设置失败', e))
      }
    },
  })
  createWindow()
  createTray()
  // Another OpenFish on the same data: open it if it is this version, otherwise ask to close it (an old terminal copy
  // would show the old UI in this window) and try again.
  for (;;) {
    const other = await findOtherInstance(HOME)
    if (!other) break
    const version = other.port ? await serverVersion(other.port) : undefined
    const same = version === SERVER_VERSION
    log(`同一个数据文件夹已经有 OpenFish 在运行（pid ${other.pid ?? '?'}，端口 ${other.port ?? '?'}，版本 ${version ?? '旧'}，这里是 ${SERVER_VERSION}）`)
    const preset = process.env.OPENFISH_SHELL_DIALOG_ANSWER // automated tests answer without a modal box
    if (preset) await sleep(1500)
    const { response } = preset
      ? { response: Number(preset) }
      : await dialog.showMessageBox({
          type: same ? 'info' : 'warning',
          message: same ? t('她已经在别的地方醒着了') : t('她还在另一个版本的 OpenFish 里'),
          detail: same
            ? t('同一份数据（{home}）已经有一个 OpenFish 在运行，可能是你用终端或者另一个窗口打开的。\n\n同时开两个会把她的记忆搞乱，所以这里不会再启动一个。要直接打开正在运行的那个吗？', { home: HOME })
            : (version === undefined || version < SERVER_VERSION
                ? t('同一份数据（{home}）正被一个旧版本的 OpenFish 用着，多半是以前用终端打开的那个。', { home: HOME })
                : t('同一份数据（{home}）正被另一个版本的 OpenFish 用着，多半是以前用终端打开的那个。', { home: HOME })) +
              '\n\n' + t('请先关掉运行它的那个终端窗口（或者在那个窗口里按 Ctrl+C），然后点「重试」。\n她的记忆和聊天都在，不会丢。'),
          buttons: same ? [t('打开那个'), t('退出')] : [t('重试'), t('退出')],
          defaultId: 0,
          cancelId: 1,
        })
    if (response !== 0) return app.quit()
    if (same && other.port) {
      attached = true
      serverUrl = `http://localhost:${other.port}`
      showApp()
      updateTray()
      return
    }
  }
  startServer()
}

// ---------- server in a utility process ----------
const calls = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
let callSeq = 0
function call<T = unknown>(fn: string, ...args: unknown[]): Promise<T> {
  if (!child || childGone) return Promise.reject(new Error(t('服务没在运行')))
  return new Promise((ok, no) => {
    const id = ++callSeq
    calls.set(id, { ok, no })
    child!.postMessage({ t: 'call', id, fn, args })
  })
}

function helperPath() {
  const p = app.isPackaged ? join(process.resourcesPath, 'helper', win32 ? 'openfish-screen.exe' : 'openfish-screen') : join(OUT, 'helper', 'openfish-screen')
  return existsSync(p) ? p : undefined
}

function startServer() {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), OPENFISH_HOME: HOME }
  if (customHome && !env.OPENFISH_WORKSPACE) env.OPENFISH_WORKSPACE = DEFAULT_WORKSPACE
  const helper = helperPath()
  if (helper) env.OPENFISH_SCREEN_HELPER = helper
  child = utilityProcess.fork(join(OUT, 'server', 'boot.mjs'), [], { serviceName: 'OpenFish 服务' /* i18n-ok: process name the tests look for */, stdio: 'pipe', env })
  childGone = false
  const pipe = (s: NodeJS.ReadableStream | null) => s?.on('data', (d: Buffer) => log('服务输出：' + d.toString().trim()))
  pipe(child.stdout)
  pipe(child.stderr)
  child.on('message', onChildMessage)
  child.on('exit', (code) => {
    childGone = true
    for (const c of calls.values()) c.no(new Error(t('服务停了')))
    calls.clear()
    if (quitting) return
    log(`服务意外退出（${code}）`)
    if (restarts++ < 2) {
      setTimeout(startServer, 1000)
    } else showError(t('她的服务停下来了，重启了几次都没成功。\n可以退出 OpenFish 再打开试试；如果还不行，日志在：\n{dir}', { dir: join(HOME, 'logs') }))
  })
  child.postMessage({ t: 'start', home: HOME, ...(customHome && !process.env.OPENFISH_WORKSPACE ? { workspace: DEFAULT_WORKSPACE } : {}) })
}

function onChildMessage(m: any) {
  switch (m.t) {
    case 'ready':
      serverUrl = m.url
      if (typeof m.browserSound === 'boolean') {
        browserSound = m.browserSound
        driver.setSound(browserSound)
      }
      if (typeof m.browserHidden === 'boolean') {
        browserHidden = m.browserHidden
        driver.setHidden(browserHidden)
      }
      setInfo(m.info)
      log(`服务启动好了：${serverUrl}`)
      showApp()
      updateTray()
      return
    case 'browserSound':
      browserSound = !!m.sound
      driver.setSound(browserSound)
      return
    case 'browserHidden':
      browserHidden = !!m.hidden
      driver.setHidden(browserHidden)
      return
    case 'fail':
      log('服务启动失败：' + m.message)
      quitChild()
      return showError(t('启动失败：{msg}\n\n日志在：{dir}', { msg: m.message, dir: join(HOME, 'logs') }))
    case 'event':
      return onEvent(m.e as ShellEvent)
    case 'info':
      return setInfo(m.info)
    case 'screen': {
      const fn = (driver as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[m.m]
      Promise.resolve()
        .then(() => fn.apply(driver, m.a))
        .then(
          (v) => child?.postMessage({ t: 'screen:r', id: m.id, ok: true, v }),
          (e: Error) => child?.postMessage({ t: 'screen:r', id: m.id, ok: false, e: e?.message ?? String(e) }),
        )
      return
    }
    case 'r': {
      const c = calls.get(m.id)
      calls.delete(m.id)
      if (m.ok) c?.ok(m.v)
      else c?.no(new Error(m.e))
      return
    }
  }
}

function quitChild(): Promise<void> {
  const c = child
  if (!c || childGone) return Promise.resolve()
  return new Promise((done) => {
    const t = setTimeout(() => {
      log('服务 8 秒内没停下，强制结束')
      c.kill()
    }, 8000)
    c.once('exit', () => {
      clearTimeout(t)
      done()
    })
    c.postMessage({ t: 'stop' })
  })
}

// ---------- events from the server ----------
function setInfo(next: ShellInfo | null | undefined) {
  if (!next) return
  const langBefore = info.language
  info = { ...info, ...next }
  pets = next.pets ?? pets
  rooms = next.rooms ?? rooms
  if (info.language !== langBefore) {
    setLang(info.language ?? 'system')
    Menu.setApplicationMenu(buildMenu())
    driver?.refreshBar()
  }
  setBadge()
  updateTray()
}

/** A notification per chat: several bubbles of one reply become one notification. */
const notes = new Map<string, { title: string; lines: string[]; icon: string; petId: string; hash: string; timer?: NodeJS.Timeout; shown?: Notification }>()
function onEvent(e: ShellEvent) {
  if (e.type === 'pets') {
    pets = e.pets
    setBadge()
    updateTray()
  } else if (e.type === 'rooms') {
    rooms = e.rooms
    setBadge()
    updateTray()
  } else if (e.type === 'activity') {
    windowPet = e.petId
    driver.setActivity(e.activity as Activity)
    if (e.activity.state === 'waiting_user' && !wayland) driver.reveal(false, 'wait') // without the keyboard; hidden mode: only while she waits (skip on Wayland where showInactive steals focus)
  } else if (e.type === 'message') {
    const p = petOf(e.petId)
    if (p?.muted) return
    queueNote(`pet:${e.petId}`, petName(e.petId), bodyOf(e), e.petId, `#pet=${encodeURIComponent(e.petId)}`)
  } else if (e.type === 'room_message') {
    const r = rooms.find((x) => x.id === e.roomId)
    if (!r || r.muted) return
    queueNote(`room:${e.roomId}`, `${r.name} · ${petName(e.from)}`, bodyOf(e), e.from, `#room=${encodeURIComponent(e.roomId)}`)
  }
}
const bodyOf = (m: { text: string; sticker?: string; images: number }) => m.text || (m.sticker ? t('[表情]') : m.images ? t('[图片]') : '…')
function queueNote(key: string, title: string, line: string, petId: string, hash: string) {
  const front = win && win.isVisible() && win.isFocused() && !win.isMinimized()
  if (front) return
  const n = notes.get(key) ?? { title, lines: [], icon: petOf(petId)?.avatar ?? '', petId, hash }
  n.title = title
  n.lines.push(line)
  clearTimeout(n.timer)
  n.timer = setTimeout(() => void flushNote(key), 1500)
  notes.set(key, n)
}
async function flushNote(key: string) {
  const n = notes.get(key)
  if (!n || !n.lines.length) return
  const lines = n.lines
  n.lines = []
  if (info.notifications === false) return
  if (testRun) return log('通知（测试运行，没交给系统）：' + n.title)
  if (!notifyOk()) return
  n.shown?.close()
  const icon = await avatarImage(n.petId, n.icon)
  const note = new Notification({ title: n.title, body: lines.join('\n').slice(0, 300), silent: info.sound === false, ...(icon ? { icon } : {}) })
  note.on('click', () => openChat(n.hash))
  // Windows shows a toast only for a program it knows (Start menu shortcut with our app id): say in the log what happened
  note.on('show', () => log('通知显示了：' + n.title))
  note.on('failed', (_e, err) => log('通知没显示出来', err))
  note.show()
  n.shown = note
}
/** Her avatar as an image for a notification (an emoji avatar gives none). */
const avatarCache = new Map<string, Electron.NativeImage | null>()
async function avatarImage(petId: string, avatar: string): Promise<Electron.NativeImage | undefined> {
  if (!serverUrl || !avatar.startsWith('/')) return undefined
  const url = `${serverUrl}${avatar}${avatar.startsWith('/files/') ? `?pet=${encodeURIComponent(petId)}` : ''}`
  if (!avatarCache.has(url)) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2000) })
      const img = r.ok ? nativeImage.createFromBuffer(Buffer.from(await r.arrayBuffer())) : null
      avatarCache.set(url, img && !img.isEmpty() ? img.resize({ width: 128, height: 128 }) : null)
    } catch {
      avatarCache.set(url, null)
    }
  }
  return avatarCache.get(url) ?? undefined
}
/** Unread over all chats that are not muted. */
const unreadAll = () => pets.reduce((a, p) => a + (p.muted ? 0 : p.unread), 0) + rooms.reduce((a, r) => a + (r.muted ? 0 : r.unread), 0)
function setBadge() {
  const n = unreadAll()
  ;(globalThis as { __openfishUnread?: number }).__openfishUnread = n // tests read it where the system has no badge count
  if (win32) {
    // Windows: a red dot on the taskbar button and a flash while there is something unread
    if (win && !win.isDestroyed()) {
      win.setOverlayIcon(n > 0 ? redDot() : null, n > 0 ? t('OpenFish：{n} 条新消息', { n }) : '')
      win.flashFrame(n > 0 && !win.isFocused())
    }
  } else app.setBadgeCount(n)
}
let dot: Electron.NativeImage | undefined
/** A small red disc (32x32 BGRA) for the Windows taskbar overlay. */
function redDot() {
  if (dot) return dot
  const s = 32, r = 13, buf = Buffer.alloc(s * s * 4)
  for (let y = 0; y < s; y++)
    for (let x = 0; x < s; x++) {
      const d = Math.hypot(x + 0.5 - s / 2, y + 0.5 - s / 2)
      const a = Math.max(0, Math.min(1, r + 0.5 - d)), ring = Math.max(0, Math.min(1, r + 2.5 - d)) - a
      const i = (y * s + x) * 4
      // B G R A, premultiplied: red inside, a thin white ring so it shows on dark taskbars
      buf[i] = Math.round(0x3b * a + 255 * ring); buf[i + 1] = Math.round(0x30 * a + 255 * ring); buf[i + 2] = Math.round(0xff * a + 255 * ring); buf[i + 3] = Math.round(255 * (a + ring))
    }
  return (dot = nativeImage.createFromBitmap(buf, { width: s, height: s }))
}
/** Shows the window on one chat (the page follows #pet=<id> / #room=<id>). */
function openChat(hash: string) {
  showWindow()
  if (serverUrl && win && !attached) win.webContents.send('shell:open', hash)
}

// ---------- window ----------
function createWindow() {
  const s = validBounds(state.bounds)
  // first start: 1120x780, but never bigger than the screen (small Windows laptops at 125-150 % or 800x480 Linux displays)
  const wa = screen.getPrimaryDisplay().workArea
  const first = { width: Math.max(320, Math.min(1120, wa.width - 24)), height: Math.max(240, Math.min(780, wa.height - 24)) }
  const nativeTitleBar = mac && process.env.OPENFISH_NATIVE_TITLEBAR === '1'
  win = new BrowserWindow({
    ...(s ?? first),
    minWidth: Math.min(360, first.width), minHeight: Math.min(520, first.height), show: false, title: 'OpenFish', backgroundColor: bgNow(),
    // macOS: traffic lights over the page (unless OPENFISH_NATIVE_TITLEBAR=1). Windows: no grey system title bar; the page's own strip with the window buttons on it.
    ...(mac && !nativeTitleBar ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 12 } } : win32 ? { titleBarStyle: 'hidden' as const, titleBarOverlay: captionNow() } : {}),
    autoHideMenuBar: !mac, icon: win32 ? join(ASSETS, 'icon.ico') : mac ? undefined : join(ASSETS, 'icon.png'),
    webPreferences: {
      preload: join(OUT, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, spellcheck: false, navigateOnDragDrop: false,
    },
  })
  // Windows at 125-150 % with the hidden title bar: a window made with a size comes out a few pixels wider than asked,
  // so it grew at every start (1004 -> 1007 -> 1011 ...). Setting the content size after it exists comes back exact.
  if (win32 && s) win.setContentBounds({ ...win.getContentBounds(), ...s })
  if (state.maximized) win.maximize()
  showLoading()
  win.once('ready-to-show', () => {
    if (startHidden) return
    if (process.env.OPENFISH_SHELL_NOFOCUS) win?.showInactive() // for automated tests on someone's working Mac
    else win?.show()
  })
  lockDownContents(win.webContents)
  guardHistory(win.webContents)
  const remember = () => {
    if (!win || win.isMinimized() || win.isFullScreen()) return
    state.maximized = win.isMaximized()
    if (!state.maximized) state.bounds = win32 ? win.getContentBounds() : win.getBounds()
    saveState()
  }
  win.on('resize', remember)
  win.on('move', remember)
  win.on('focus', () => setBadge())
  if (win32) {
    // the hidden title bar also hides the menu bar, so its keys are handled here
    win.webContents.on('before-input-event', (e, i) => {
      if (i.type !== 'keyDown' || !i.control || i.alt || i.meta) return
      const k = i.key.toLowerCase()
      if (k === 'q' && !i.shift) { e.preventDefault(); app.quit() }
      else if (k === 'w' && !i.shift) { e.preventDefault(); win?.close() }
    })
  }
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault() // she stays alive in the tray and can write first
    if (win?.isFullScreen()) {
      win.once('leave-full-screen', () => win?.hide())
      win.setFullScreen(false)
    } else win?.hide()
    if (!state.trayHintShown && notifyOk()) {
      state.trayHintShown = true
      saveState()
      new Notification({
        title: t('{name}还在', { name: petName() }),
        body: mac ? t('窗口关了她也醒着，会主动找你。点屏幕右上角的小鲸鱼可以打开或退出。') : t('窗口关了她也醒着，会主动找你。点右下角托盘里的小鲸鱼可以打开或退出。'),
        silent: true,
      }).show()
    }
  })
}

// ---------- loading page -> app page ----------
// The window starts on loading.html and goes to the server's page once it answers. The page must never get back to
// loading.html through its own history (a history.back() too many left the window on 「正在叫醒她……」 for good):
// once the app page has loaded, the history is cleared, and a history step onto loading.html goes straight back to the app.
let loadingWanted = true
function showLoading(error?: string) {
  if (!win || win.isDestroyed()) return
  loadingWanted = true
  void win.loadURL(shellPageUrl('loading.html', { theme: themeNow(), ...(error ? { error } : {}) }))
}
function showApp() {
  if (!win || win.isDestroyed() || !serverUrl) return
  loadingWanted = false
  void win.loadURL(serverUrl)
}
function guardHistory(wc: WebContents) {
  wc.on('did-navigate', (_e, url) => {
    if (isLoadingUrl(url)) {
      if (!loadingWanted && serverUrl) {
        log('窗口退回了加载页，回到她的页面')
        showApp()
      }
    } else if (isOurPage(url)) wc.navigationHistory.clear() // nothing left to go back to
  })
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow()
  if (win!.isMinimized()) win!.restore()
  win!.show()
  win!.focus()
  setBadge()
}

function validBounds(b?: ShellState['bounds']) {
  if (!b || b.width < 320 || b.height < 240) return undefined
  const d = screen.getDisplayMatching(b).workArea
  const clamped = { width: Math.min(b.width, d.width), height: Math.min(b.height, d.height) }
  const visible = b.x < d.x + d.width - 80 && b.x + b.width > d.x + 80 && b.y >= d.y - 10 && b.y < d.y + d.height - 80
  return visible ? { ...b, ...clamped } : clamped
}

function showError(text: string) {
  if (!win) return
  showLoading(text)
  if (!startHidden || !win.isVisible()) win.show()
}

// ---------- security ----------
const isLoadingUrl = (url: string) => {
  try {
    const u = new URL(url)
    if (u.protocol === `${SHELL_SCHEME}:` && u.host === 'shell' && u.pathname === '/loading.html') return true
    return u.protocol === 'file:' && u.pathname.endsWith('/loading.html')
  } catch {
    return false
  }
}
const isOurPage = (url: string) => {
  try {
    const u = new URL(url)
    if (u.protocol === `${SHELL_SCHEME}:` && u.host === 'shell') return true
    if (u.protocol === 'file:') return u.pathname.endsWith('/loading.html')
    return !!serverUrl && u.origin === new URL(serverUrl).origin
  } catch {
    return false
  }
}
function openOutside(url: string) {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
}

function lockDownContents(wc: WebContents) {
  wc.on('will-navigate', (e) => {
    if (isOurPage(e.url)) return
    e.preventDefault()
    openOutside(e.url)
  })
  wc.on('will-redirect', (e) => {
    if (!isOurPage(e.url)) e.preventDefault()
  })
  wc.setWindowOpenHandler(({ url }) => {
    openOutside(url)
    return { action: 'deny' }
  })
  wc.on('will-attach-webview', (e) => e.preventDefault())
  wc.on('context-menu', (_e, p) => {
    const items: MenuItemConstructorOptions[] = []
    if (p.isEditable) {
      items.push(
        { label: t('剪切'), role: 'cut', enabled: p.editFlags.canCut },
        { label: t('复制'), role: 'copy', enabled: p.editFlags.canCopy },
        { label: t('粘贴'), role: 'paste', enabled: p.editFlags.canPaste },
        { type: 'separator' },
        { label: t('全选'), role: 'selectAll' },
      )
    } else if (p.selectionText.trim()) items.push({ label: t('复制'), role: 'copy' })
    if (p.linkURL && /^https?:/i.test(p.linkURL) && !isOurPage(p.linkURL)) items.push({ label: t('在浏览器里打开链接'), click: () => openOutside(p.linkURL) })
    if (items.length) Menu.buildFromTemplate(items).popup()
  })
  wc.on('render-process-gone', (_e, d) => {
    log(`界面进程崩了：${d.reason}`)
    if (d.reason !== 'clean-exit' && serverUrl) setTimeout(() => showApp(), 500)
  })
}

function lockDownSessions() {
  // The chat page needs nothing special; notifications come from the system (below), not from the page.
  const allowed = new Set(['clipboard-sanitized-write', 'fullscreen'])
  const s = session.defaultSession
  s.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)))
  s.setPermissionCheckHandler((_wc, perm) => allowed.has(perm))
  s.on('will-download', (e) => e.preventDefault())
  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', (ev) => ev.preventDefault())
  })
}

// ---------- bridge for the web UI ----------
function fromUs(e: { sender: WebContents; senderFrame?: Electron.WebFrameMain | null }) {
  return !!win && e.sender === win.webContents && isOurPage(e.senderFrame?.url ?? '')
}
ipcMain.on('shell:info', (e) => {
  e.returnValue = { version: app.getVersion(), dataDir: HOME }
})
let captionTheme = ''
ipcMain.on('shell:theme', (e, theme: string, pref: string | null) => {
  if (!fromUs(e) || !BG[theme]) return
  state.theme = theme
  state.themePref = pref
  win?.setBackgroundColor(BG[theme])
  if (win32 && win && theme !== captionTheme) {
    captionTheme = theme
    const c = { ...CAPTION[theme], height: CAPTION_H } // what the page shows now (it may follow the server's choice, not its own)
    win.setTitleBarOverlay(c)
    log(`标题栏按钮换成 ${theme}（${c.color}）`)
  }
  saveState()
})
ipcMain.handle('shell:login:get', (e) => fromUs(e) && openAtLoginNow())
ipcMain.handle('shell:login:set', (e, on: boolean) => {
  if (!fromUs(e)) return false
  setOpenAtLogin(on)
  return openAtLoginNow()
})
ipcMain.handle('shell:privacy', async (e, kind: string) => {
  if (!fromUs(e)) return false
  if (mac) {
    const pane = kind === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_ScreenCapture'
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
    return true
  }
  return false
})
ipcMain.handle('shell:workspace', async (e) => {
  if (!fromUs(e)) return false
  const dir = info.workspace || DEFAULT_WORKSPACE
  // (shared setting, same for every pet)
  mkdirSync(dir, { recursive: true })
  return (await shell.openPath(dir)) === ''
})
ipcMain.handle('shell:external', (e, url: string) => {
  if (!fromUs(e) || !/^https?:\/\//i.test(url)) return false
  openOutside(url)
  return true
})
ipcMain.handle('shell:her-browser', (e) => {
  if (!fromUs(e)) return false
  return driver.reveal(true)
})
const MAX_SAVE_BYTES = 50 * 1024 * 1024
ipcMain.handle('shell:save-file', async (e, filename: unknown, content: unknown) => {
  if (!fromUs(e)) return { saved: false }
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_SAVE_BYTES) return { saved: false }
  if (!win || win.isDestroyed()) return { saved: false }
  const raw = typeof filename === 'string' ? filename.trim() : ''
  const cleaned = raw.split(/[/\\]/).pop()?.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').trim().slice(0, 80) ?? ''
  const safeName = cleaned
    ? (cleaned.toLowerCase().endsWith('.json') ? cleaned : `${cleaned.slice(0, 75)}.json`)
    : 'openfish-save.json'
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: join(app.getPath('downloads'), safeName),
    filters: [{ name: 'OpenFish Backup (JSON)', extensions: ['json'] }],
  })
  if (canceled || !filePath) return { saved: false, canceled: true }
  try {
    writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 })
    return { saved: true, path: filePath }
  } catch (err) {
    log('保存导出文件失败', err)
    return { saved: false }
  }
})

function setOpenAtLogin(on: boolean) {
  // a test run never writes the login items (Windows: the Run key of this user, shared with a real OpenFish)
  if (testRun) {
    log('开机时自动打开（测试运行，没改系统设置）：' + on)
  } else if (linux) {
    if (!app.isPackaged) {
      log('开机时自动打开（Linux 开发运行，跳过写入 autostart）：' + on)
    } else {
      const p = linuxAutostartPath()
      try {
        if (on) {
          const execTarget = (process.env.APPIMAGE || process.execPath).replace(/["\\$`]/g, '\\$&')
          mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
          writeFileSync(
            p,
            [
              '[Desktop Entry]',
              'Type=Application',
              'Name=OpenFish',
              `Exec="${execTarget}" --hidden`,
              'X-GNOME-Autostart-enabled=true',
              'Terminal=false',
              '',
            ].join('\n'),
            { encoding: 'utf8', mode: 0o600 },
          )
        } else {
          rmSync(p, { force: true })
        }
      } catch (e) {
        log('写入 Linux 开机启动项失败', e)
      }
    }
  } else {
    app.setLoginItemSettings({ openAtLogin: !!on, args: LOGIN_ARGS })
  }
  updateTray()
  Menu.setApplicationMenu(buildMenu())
}

// ---------- tray and menus ----------
function createTray() {
  const img = mac ? nativeImage.createFromPath(join(ASSETS, 'trayTemplate.png')) : nativeImage.createFromPath(join(ASSETS, win32 ? 'icon.ico' : 'tray.png'))
  if (mac) img.setTemplateImage(true)
  tray = new Tray(img)
  if (!mac) {
    tray.on('click', () => showWindow())
    tray.on('double-click', () => showWindow())
  }
  updateTray()
}

function statusLine(p?: ShellPet) {
  if (attached) return t('在另一个 OpenFish 里运行')
  if (!serverUrl) return t('正在醒来……')
  const text = p?.status || t('在')
  return text.length > 26 ? text.slice(0, 25) + '…' : text
}

function updateTray() {
  if (!tray) return
  const paused = !!state.proactivePaused
  const count = (n: number) => (n > 0 ? `  (${n})` : '')
  const items: MenuItemConstructorOptions[] = [{ label: t('打开 OpenFish'), click: () => showWindow() }]
  const hatched = pets.filter((p) => p.onboarded)
  if (hatched.length > 1 || rooms.length) {
    items.push({ type: 'separator' })
    for (const p of hatched.slice(0, 12))
      items.push({ label: `${p.name}${p.muted ? ' 🔕' : ''}${count(p.unread)}`, sublabel: statusLine(p), click: () => openChat(`#pet=${encodeURIComponent(p.id)}`) })
    for (const r of rooms.slice(0, 12)) items.push({ label: `👥 ${r.name}${r.muted ? ' 🔕' : ''}${count(r.unread)}`, click: () => openChat(`#room=${encodeURIComponent(r.id)}`) })
  } else items.push({ label: statusLine(hatched[0]), enabled: false })
  items.push(
    { type: 'separator' },
    {
      label: pets.length > 1 ? t('暂停她们主动找你') : t('暂停她主动找你'), type: 'checkbox', checked: paused, enabled: !attached && !!serverUrl,
      click: () => void toggleProactive(!paused),
    },
    { label: t('开机时自动打开'), type: 'checkbox', checked: openAtLoginNow(), click: (i) => setOpenAtLogin(i.checked) },
    { type: 'separator' },
    { label: t('退出 OpenFish'), click: () => app.quit() },
  )
  tray.setContextMenu(Menu.buildFromTemplate(items))
  // tests read what the tray offers and where its icon is (a menu cannot be opened from a script)
  Object.assign(globalThis, { __openfishTray: { menu: items.map((i) => (i.type === 'separator' ? '-' : String(i.label ?? ''))), bounds: () => tray?.getBounds() } })
  const n = unreadAll()
  tray.setToolTip(n ? t('OpenFish：{n} 条新消息', { n }) : `OpenFish · ${statusLine(hatched[0])}`)
}

async function toggleProactive(off: boolean) {
  try {
    const was = await call<Record<string, string>>('setProactive', off, state.proactiveBefore ?? {})
    if (off) state.proactiveBefore = was
    state.proactivePaused = off
    saveState()
  } catch (e) {
    log('切换主动消息失败', e)
  }
  updateTray()
}

function buildMenu() {
  const name = 'OpenFish'
  const template: MenuItemConstructorOptions[] = []
  if (mac) {
    template.push({
      label: name,
      submenu: [
        { label: t('关于 {name}', { name }), role: 'about' },
        { type: 'separator' },
        { label: t('开机时自动打开'), type: 'checkbox', checked: openAtLoginNow(), click: (i) => setOpenAtLogin(i.checked) },
        { type: 'separator' },
        { label: t('隐藏 {name}', { name }), role: 'hide' },
        { label: t('隐藏其他'), role: 'hideOthers' },
        { label: t('全部显示'), role: 'unhide' },
        { type: 'separator' },
        { label: t('退出 {name}', { name }), accelerator: 'Cmd+Q', click: () => app.quit() },
      ],
    })
  } else {
    template.push({
      label: t('文件'),
      submenu: [
        { label: t('开机时自动打开'), type: 'checkbox', checked: openAtLoginNow(), click: (i) => setOpenAtLogin(i.checked) },
        { type: 'separator' },
        { label: t('关闭窗口'), accelerator: 'Ctrl+W', click: () => win?.close() },
        { label: t('退出'), accelerator: 'Ctrl+Q', click: () => app.quit() },
      ],
    })
  }
  template.push(
    {
      label: t('编辑'),
      submenu: [
        { label: t('撤销'), role: 'undo' },
        { label: t('重做'), role: 'redo' },
        { type: 'separator' },
        { label: t('剪切'), role: 'cut' },
        { label: t('复制'), role: 'copy' },
        { label: t('粘贴'), role: 'paste' },
        { label: t('粘贴并匹配样式'), role: 'pasteAndMatchStyle' },
        { label: t('全选'), role: 'selectAll' },
      ],
    },
    {
      label: t('显示'),
      submenu: [
        { label: t('重新载入'), role: 'reload' },
        { type: 'separator' },
        { label: t('实际大小'), role: 'resetZoom' },
        { label: t('放大'), role: 'zoomIn' },
        { label: t('缩小'), role: 'zoomOut' },
        { type: 'separator' },
        { label: t('全屏'), role: 'togglefullscreen' },
        ...(app.isPackaged && !process.env.OPENFISH_DEVTOOLS ? [] : [{ label: t('开发者工具'), role: 'toggleDevTools' } as MenuItemConstructorOptions]),
      ],
    },
    {
      label: t('窗口'),
      submenu: [
        { label: t('最小化'), role: 'minimize' },
        ...(mac ? [{ label: t('缩放'), role: 'zoom' } as MenuItemConstructorOptions] : []),
        { label: t('关闭窗口'), accelerator: mac ? 'Cmd+W' : undefined, click: () => win?.close(), visible: mac },
        { type: 'separator' },
        { label: t('聊天窗口'), accelerator: mac ? 'Cmd+1' : 'Ctrl+1', click: () => showWindow() },
        { label: t('她的浏览器'), click: () => driver.reveal(true) },
        ...(mac ? [{ type: 'separator' } as MenuItemConstructorOptions, { label: t('前置全部窗口'), role: 'front' } as MenuItemConstructorOptions] : []),
      ],
    },
    {
      label: t('帮助'),
      role: 'help',
      submenu: [
        { label: t('打开数据文件夹'), click: () => void shell.openPath(HOME) },
        { label: t('打开日志文件夹'), click: () => void shell.openPath(join(HOME, 'logs')) },
        { label: t('在浏览器里打开'), enabled: true, click: () => serverUrl && void shell.openExternal(serverUrl) },
      ],
    },
  )
  return Menu.buildFromTemplate(template)
}

// ---------- another OpenFish on the same data? ----------
function run(cmd: string, args: string[]): Promise<{ out: string; code?: string }> {
  return new Promise((ok) => execFile(cmd, args, { timeout: 4000 }, (e, out) => ok({ out: String(out ?? ''), code: (e as NodeJS.ErrnoException | null)?.code })))
}
export function realpathLoose(p: string): string {
  const abs = resolve(p)
  try {
    return realpathSync(abs)
  } catch {
    const rest: string[] = []
    let cur = abs
    while (true) {
      const parent = dirname(cur)
      if (parent === cur) return abs
      rest.unshift(basename(cur))
      cur = parent
      try {
        return join(realpathSync(cur), ...rest)
      } catch {}
    }
  }
}
export function procDbTargets(dbs: string[]): Set<string> {
  const targets = new Set<string>()
  for (const db of dbs) {
    targets.add(db)
    targets.add(realpathLoose(db))
  }
  return targets
}
export function findOtherInstanceLinuxProc(dbs: string[], procRoot = '/proc'): { pid?: number; port?: number } | null {
  const targets = procDbTargets(dbs)
  const matched: { pid: number; inodes: Set<string> }[] = []
  let entries: string[]
  try {
    entries = readdirSync(procRoot)
  } catch {
    return null
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue
    const pid = Number(name)
    if (!pid || pid === process.pid) continue
    let fds: string[]
    try {
      fds = readdirSync(`${procRoot}/${pid}/fd`)
    } catch {
      continue
    }
    let hasDb = false
    const inodes = new Set<string>()
    for (const fd of fds) {
      try {
        const target = readlinkSync(`${procRoot}/${pid}/fd/${fd}`)
        if (targets.has(target)) hasDb = true
        const m = /^socket:\[(\d+)\]$/.exec(target)
        if (m) inodes.add(m[1])
      } catch {}
    }
    if (hasDb) matched.push({ pid, inodes })
  }
  if (!matched.length) return null
  for (const { pid, inodes } of matched) {
    if (!inodes.size) continue
    for (const table of [`${procRoot}/${pid}/net/tcp`, `${procRoot}/${pid}/net/tcp6`]) {
      try {
        const lines = readFileSync(table, 'utf8').split('\n').slice(1)
        for (const line of lines) {
          const cols = line.trim().split(/\s+/)
          if (cols.length < 10 || cols[3] !== '0A' || !inodes.has(cols[9])) continue
          const portHex = cols[1].split(':')[1]
          const port = portHex ? parseInt(portHex, 16) : 0
          if (port > 0) return { pid, port }
        }
      } catch {}
    }
  }
  return { pid: matched[0].pid }
}
async function serverVersion(port: number): Promise<number | undefined> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/boot`, { signal: AbortSignal.timeout(2000) })
    const v = r.ok ? ((await r.json()) as { version?: unknown }).version : undefined
    return typeof v === 'number' ? v : undefined
  } catch {
    return undefined
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function findOtherInstance(home: string): Promise<{ pid?: number; port?: number } | null> {
  // round 3 keeps the list of pets in hub.db; an older version only opens the first pet's openfish.db
  const dbs = [join(home, 'hub.db'), join(home, 'openfish.db')].filter((f) => existsSync(f))
  if (!dbs.length) return null
  if (!win32) {
    const lsof = existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof'
    const res = await run(lsof, ['-t', '--', ...dbs])
    if (linux && res.code === 'ENOENT') return findOtherInstanceLinuxProc(dbs)
    const pids = res.out.split(/\s+/).map(Number).filter((p) => p && p !== process.pid)
    if (!pids.length) return linux && res.code ? findOtherInstanceLinuxProc(dbs) : null
    for (const pid of pids) {
      const { out } = await run(lsof, ['-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-n', '-P', '-Fn'])
      const m = out.match(/^n.*:(\d+)$/m)
      if (m) return { pid, port: Number(m[1]) }
    }
    return { pid: pids[0] }
  }
  // Windows: no lsof. SQLite keeps a -shm file while a database is open; if one exists, ask the configured port.
  const shm = dbs.filter((f) => existsSync(f + '-shm'))
  if (!shm.length) {
    log(`没有别的 OpenFish 开着这份数据（${dbs.map((f) => f.slice(home.length + 1)).join('、')} 都没有 -shm）`)
    return null
  }
  let port = 5210
  try {
    port = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).server?.port ?? port
  } catch {}
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/boot`, { signal: AbortSignal.timeout(2500) })
    if (r.ok && 'onboarded' in ((await r.json()) as object)) return { port }
    log(`数据库开着（${shm.length} 个 -shm），端口 ${port} 回了 ${r.status}`)
  } catch (e) {
    log(`数据库开着（${shm.length} 个 -shm），端口 ${port} 没回`, String((e as Error)?.message ?? e))
  }
  return null
}

// ---------- lifecycle ----------
app.on('activate', () => showWindow())
app.on('window-all-closed', () => {
  // stay in the tray
})
app.on('before-quit', (e) => {
  if (quitting && childGone) return
  e.preventDefault()
  if (quitting) return
  quitting = true
  log('退出')
  saveState(true)
  // Whatever hangs below, the app is gone within 12 s.
  setTimeout(() => {
    log('退出超时，强制结束')
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2000)
    app.exit(0)
  }, 12_000)
  void (async () => {
    await driver?.close().catch(() => {})
    await quitChild()
    log('服务已停')
    tray?.destroy()
    app.exit(0)
  })()
})
