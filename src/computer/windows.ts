// The real Windows screen through PowerShell + user32 (primary monitor only). UNTESTED: written without a Windows machine.
// Each step is one short PowerShell call; before every action the cursor and Esc are checked, so taking the mouse stops her.
import { execFile } from 'node:child_process'
import { readFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageSize } from '../core/files.ts'
import type { ScreenAction } from '../types.ts'
import { t } from '../i18n/index.ts'
import type { DesktopDriver } from './index.ts'

const PRELUDE = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class U {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k);
  [DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int d, int e);
  public struct POINT { public int X; public int Y; }
}
"@
[U]::SetProcessDPIAware() | Out-Null
`

const ps = (script: string, timeout = 20_000) =>
  new Promise<string>((res, rej) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PRELUDE + script], { timeout, maxBuffer: 1 << 20, windowsHide: true }, (e, out, err) =>
      e ? rej(new Error(String(err || e.message).trim().slice(0, 300))) : res(String(out).trim())),
  )

const KEYS: Record<string, string> = {
  arrowdown: '{DOWN}', arrowup: '{UP}', arrowleft: '{LEFT}', arrowright: '{RIGHT}', escape: '{ESC}', esc: '{ESC}', enter: '{ENTER}', return: '{ENTER}',
  tab: '{TAB}', space: ' ', pagedown: '{PGDN}', pageup: '{PGUP}', home: '{HOME}', end: '{END}', backspace: '{BACKSPACE}', delete: '{DEL}', f5: '{F5}',
}
/** 'ctrl+l' -> '^l' for SendKeys. */
export function sendKeys(combo: string): string {
  let mods = ''
  let key = ''
  for (const p of combo.toLowerCase().replace(/\s+/g, '').split('+')) {
    if (p === 'ctrl' || p === 'control' || p === 'cmd' || p === 'meta') mods += '^'
    else if (p === 'alt' || p === 'option') mods += '%'
    else if (p === 'shift') mods += '+'
    else key = KEYS[p] ?? (p.length === 1 ? escapeText(p) : '')
  }
  if (!key) throw new Error(t('不认识的按键 {k}', { k: combo }))
  return mods + key
}
export const escapeText = (s: string) => s.replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`)
const q = (s: string) => `'${s.replace(/'/g, "''")}'`

export function windowsDriver(): DesktopDriver {
  const listeners = new Set<(why: string) => void>()
  let expected: { x: number; y: number } | null = null

  /** The person took over since our last action? */
  async function guard() {
    const r = await ps(`$p = New-Object U+POINT; [U]::GetCursorPos([ref]$p) | Out-Null; "$($p.X) $($p.Y) $([U]::GetAsyncKeyState(0x1B))"`)
    const [x, y, esc] = r.split(' ').map(Number)
    if (esc & 1 || esc < 0) throw interrupt(t('按了 Esc，她停下了'))
    if (expected && Math.hypot(x - expected.x, y - expected.y) > 6) throw interrupt(t('你动了鼠标，她停下了'))
  }
  function interrupt(why: string) {
    for (const fn of listeners) fn(why)
    return new Error(why)
  }
  const click = (x: number, y: number, n: number, right = false) =>
    `[U]::SetCursorPos(${x}, ${y}) | Out-Null; Start-Sleep -Milliseconds 40; for ($i = 0; $i -lt ${n}; $i++) { [U]::mouse_event(${right ? 0x08 : 0x02}, 0, 0, 0, 0); [U]::mouse_event(${right ? 0x10 : 0x04}, 0, 0, 0, 0); Start-Sleep -Milliseconds 60 }`

  return {
    kind: 'desktop',
    async available() {
      if (process.platform !== 'win32') return { ok: false, why: t('不是 Windows') }
      try {
        await ps('"ok"', 10_000)
        return { ok: true, why: t('Windows 上的屏幕操作还没在真机上测过') }
      } catch (e) {
        return { ok: false, why: t('PowerShell 用不了：{e}', { e: (e as Error).message.slice(0, 100) }) }
      }
    },
    async open(url) {
      if (url) await ps(`Start-Process ${q(url)}`)
    },
    async screenshot() {
      const dir = mkdtempSync(join(tmpdir(), 'of-shot-'))
      const file = join(dir, 's.jpg')
      try {
        await ps(`$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height; $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $bmp.Save(${q(file)}, [System.Drawing.Imaging.ImageFormat]::Jpeg)`)
        const data = readFileSync(file)
        const s = imageSize(data, 'image/jpeg')
        return { data, mime: 'image/jpeg', width: s.width ?? 0, height: s.height ?? 0 }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    async act(a: ScreenAction) {
      if (a.type === 'wait') return new Promise((r) => setTimeout(r, Math.min(a.ms, 30_000)))
      await guard()
      let script = ''
      switch (a.type) {
        case 'click': script = click(a.x, a.y, 1); break
        case 'double_click': script = click(a.x, a.y, 2); break
        case 'right_click': script = click(a.x, a.y, 1, true); break
        case 'move': script = `[U]::SetCursorPos(${a.x}, ${a.y}) | Out-Null`; break
        case 'drag': script = `[U]::SetCursorPos(${a.x}, ${a.y}) | Out-Null; [U]::mouse_event(0x02,0,0,0,0); Start-Sleep -Milliseconds 80; [U]::SetCursorPos(${a.toX}, ${a.toY}) | Out-Null; Start-Sleep -Milliseconds 80; [U]::mouse_event(0x04,0,0,0,0)`; break
        case 'scroll': script = `[U]::SetCursorPos(${a.x}, ${a.y}) | Out-Null; [U]::mouse_event(0x0800, 0, 0, ${-Math.round((a.dy / 100) * 120)}, 0)`; break
        case 'key': script = `[System.Windows.Forms.SendKeys]::SendWait(${q(sendKeys(a.keys))})`; break
        case 'type': script = `[System.Windows.Forms.SendKeys]::SendWait(${q(escapeText(a.text))})`; break
      }
      await ps(script)
      if ('x' in a) expected = a.type === 'drag' ? { x: a.toX, y: a.toY } : { x: a.x, y: a.y }
    },
    async at(x, y) {
      const r = await ps(`Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $e = [System.Windows.Automation.AutomationElement]::FromPoint((New-Object System.Windows.Point ${x}, ${y})); if ($e) { $c = $e.Current; @{ tag = $c.ControlType.ProgrammaticName; role = $(if ($c.IsPassword) { 'password' } else { $c.ControlType.ProgrammaticName }); label = "$($c.Name) $($c.HelpText)".Trim(); text = ''; editable = ($c.ControlType -eq [System.Windows.Automation.ControlType]::Edit) } | ConvertTo-Json -Compress } else { 'null' }`)
      return r && r !== 'null' ? JSON.parse(r) : null
    },
    async info() {
      return { title: t('电脑屏幕') }
    },
    async close() {
      expected = null
    },
    onInterrupt(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
  }
}
