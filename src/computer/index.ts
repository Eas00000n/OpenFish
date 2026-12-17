// ScreenDriver for the real desktop. Off by default (config.computer.desktop), asked once per session,
// and it stops at once when the person moves the mouse, presses Esc or clicks 停下.
import type { App, ScreenDriver } from '../types.ts'
import { macDriver } from './mac.ts'
import { windowsDriver } from './windows.ts'

export type DesktopDriver = ScreenDriver & { onInterrupt(fn: (why: string) => void): () => void }

export function createDesktopDriver(_app?: App): DesktopDriver | null {
  if (process.platform === 'darwin') return macDriver()
  if (process.platform === 'win32') return windowsDriver()
  return null
}
