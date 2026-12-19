// Bridge for the live view of her offscreen page: frames come in, the owner's input goes out.
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('herView', {
  input: (ev: unknown) => ipcRenderer.send('herview:input', ev),
  onFrame: (fn: (f: { data: string; w: number; h: number }) => void) => ipcRenderer.on('herview:frame', (_e, f) => fn(f)),
})
