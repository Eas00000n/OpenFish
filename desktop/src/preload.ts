// Preload of the main window. Marks the page as running in the desktop app and offers a few shell functions.
import { contextBridge, ipcRenderer } from 'electron'

const mac = process.platform === 'darwin'
const win32 = process.platform === 'win32'

function mark() {
  const html = document.documentElement
  if (!html) return false
  html.dataset.shell = 'desktop'
  html.dataset.platform = process.platform
  // macOS: room for the traffic lights; Windows: the strip the window buttons sit on (main.ts CAPTION_H + 1px line)
  html.style.setProperty('--titlebar-inset', mac || win32 ? '32px' : '0px')
  // The window background follows the page theme, so nothing flashes on the next start.
  const report = () => {
    let pref: string | null = null
    try {
      pref = localStorage.getItem('openfish:theme')
    } catch {}
    ipcRenderer.send('shell:theme', html.dataset.theme ?? '', pref)
  }
  new MutationObserver(report).observe(html, { attributes: true, attributeFilter: ['data-theme'] })
  // the page may have set its theme before this ran (boot.js in <head>): report what is there now and once it has loaded
  if (html.dataset.theme) report()
  document.addEventListener('DOMContentLoaded', report, { once: true })
  return true
}
if (!mark()) document.addEventListener('readystatechange', mark, { once: true })

// Windows: the title bar is drawn here, on every page of the window (first run, chat, error pages alike): a strip in the
// theme's colours that the window can be dragged by; the minimize / maximize / close buttons sit on its right end
// (main.ts CAPTION, same colours). It hangs off <html>, outside the page's React tree.
function titleBar() {
  if (document.getElementById('openfish-titlebar')) return
  const bar = document.createElement('div')
  bar.id = 'openfish-titlebar'
  bar.setAttribute('aria-hidden', 'true')
  bar.textContent = 'OpenFish'
  bar.style.cssText = [
    'position:fixed', 'top:0', 'left:0', 'right:0', 'height:32px', 'box-sizing:border-box', 'padding:0 0 0 12px', 'margin:0',
    'font:12px/31px "Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif', 'color:var(--text-2,#888)',
    'background:var(--surface,transparent)', 'border-bottom:1px solid var(--line,transparent)', 'user-select:none',
    '-webkit-app-region:drag', 'z-index:86', // over the group sheet (80) and the new-egg layer (85), under dialogs (90)
  ].join(';')
  document.documentElement.appendChild(bar)
}
if (win32) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', titleBar, { once: true })
  else titleBar()
}

// The tray or a notification asks to show one chat: the page follows #pet=<id> / #room=<id>.
ipcRenderer.on('shell:open', (_e, hash: unknown) => {
  if (typeof hash === 'string' && /^#(pet|room)=[\w%-]+$/.test(hash)) location.hash = hash
})

const { version } = ipcRenderer.sendSync('shell:info') as { version: string }

const openAtLogin = {
  get: (): Promise<boolean> => ipcRenderer.invoke('shell:login:get'),
  set: (on: boolean): Promise<boolean> => ipcRenderer.invoke('shell:login:set', !!on),
}

contextBridge.exposeInMainWorld('openfishShell', {
  platform: process.platform,
  version,
  openAtLogin,
  getOpenAtLogin: openAtLogin.get,
  setOpenAtLogin: openAtLogin.set,
  /** kind: 'screen' (屏幕录制) or 'accessibility' (辅助功能). Opens the right page of the system settings. */
  openPrivacySettings: (kind: 'screen' | 'accessibility'): Promise<boolean> => ipcRenderer.invoke('shell:privacy', String(kind)),
  /** Opens her work folder in Finder / Explorer. */
  revealWorkspace: (): Promise<boolean> => ipcRenderer.invoke('shell:workspace'),
  /** Opens an http(s) link in the normal browser. */
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('shell:external', String(url)),
  /** Shows her own browser window (if she has one open). */
  showHerBrowser: (): Promise<boolean> => ipcRenderer.invoke('shell:her-browser'),
  /** Saves a backup JSON file via the native save dialog. */
  saveFile: (filename: string, content: string): Promise<{ saved: boolean; canceled?: boolean; path?: string }> =>
    ipcRenderer.invoke('shell:save-file', String(filename), String(content)),
})
