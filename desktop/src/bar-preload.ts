// Bridge for the thin bar above her browser page. Only two channels, nothing else.
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('fishBar', {
  send: (cmd: string) => ipcRenderer.send('fishbar:cmd', cmd),
  onState: (fn: (s: unknown) => void) => ipcRenderer.on('fishbar:state', (_e, s) => fn(s)),
})
