// ScreenDriver for the real desktop. Off by default (config.computer.desktop), asked once per session,
// and it stops at once when the person moves the mouse, presses Esc or clicks 停下.
// Only macOS has it for now. windows.ts (PowerShell + user32) was written without a Windows machine and never tried on
// a real desktop, so Windows does not offer it: the setting says so, her tools don't mention it, the help topic explains.
// Her own browser window (douyin, websites) is in the desktop shell and works everywhere.
import type { App, ScreenDriver } from '../types.ts'
import { macDriver } from './mac.ts'

export type DesktopDriver = ScreenDriver & { onInterrupt(fn: (why: string) => void): () => void }

/** Can she use the real screen on this kind of computer at all? */
export const desktopSupported = (platform: NodeJS.Platform = process.platform) => platform === 'darwin'

export function createDesktopDriver(_app?: App): DesktopDriver | null {
  if (desktopSupported()) return macDriver()
  return null
}
