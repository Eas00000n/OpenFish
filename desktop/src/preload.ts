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
  return true
}
if (!mark()) document.addEventListener('readystatechange', mark, { once: true })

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
})
