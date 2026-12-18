// What the desktop tests need to know about the system they run on (macOS or Windows): where the packaged app's
// executable is, which processes belong to it, how to ask it to quit, and (Windows only) pictures: of the whole screen on CI,
// of our own windows only on someone's own PC (OPENFISH_SHOT_ROOT, set by scripts/win-lan-remote.mjs).
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const win32 = process.platform === 'win32'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Imports a module by path (Windows paths need a file:// URL). */
export const importPath = (p) => import(pathToFileURL(p).href)

/** The packaged app: macOS release/mac-arm64/OpenFish.app, Windows the install folder or release/win-unpacked. */
export function packagedApp(arg, here) {
  const appPath = resolve(arg ?? join(here, win32 ? 'release/win-unpacked' : 'release/mac-arm64/OpenFish.app'))
  // OPENFISH_APP_EXE: the separately named test build of the installer checks (scripts/win-installer-test.mjs)
  const exe = win32 ? join(appPath, process.env.OPENFISH_APP_EXE || 'OpenFish.exe') : join(appPath, 'Contents/MacOS/OpenFish')
  if (!existsSync(exe)) throw new Error('找不到打包好的程序：' + exe)
  return { appPath, exe }
}

const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`

/** Process ids of everything running from the app's folder (main, renderers, GPU, her server). */
export function appPids(appPath) {
  try {
    if (win32) {
      const out = ps(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(${psq(appPath + '\\')}, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.ProcessId }`)
      return out.split(/\s+/).filter(Boolean).map(Number)
    }
    return execFileSync('pgrep', ['-f', appPath]).toString().trim().split('\n').filter(Boolean).map(Number)
  } catch {
    return []
  }
}

/** Asks the running app to quit the normal way: SIGTERM on macOS, `OpenFish.exe --quit` on Windows (no SIGTERM there). */
export async function quitApp(child, exe, env, appPath) {
  if (win32) spawn(exe, ['--quit'], { env, stdio: 'ignore' })
  else child.kill('SIGTERM')
  for (let i = 0; i < 80 && appPids(appPath).length; i++) await sleep(250)
}

// OPENFISH_SHOT_ROOT=<folder> (the LAN build on someone's own PC): only the windows of programs inside that folder, each
// drawn by itself (PrintWindow), so nothing else on that person's screen ends up in a picture.
const WINDOWS_OF = `Add-Type @'
using System; using System.Runtime.InteropServices;
public static class OfWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
}
'@`

/** Windows: a picture of the whole screen (window frame, taskbar, tray) on CI, or of our own windows only (OPENFISH_SHOT_ROOT).
 * Elsewhere nothing: never someone's real Mac. */
export function screenShot(file) {
  if (!win32) return false
  mkdirSync(dirname(file), { recursive: true })
  const only = process.env.OPENFISH_SHOT_ROOT
  try {
    if (only) {
      const n = ps(`Add-Type -AssemblyName System.Drawing
${WINDOWS_OF}
[void][OfWin]::SetProcessDPIAware() # real pixels (at 150 % the window is 1.5 times the size Windows would tell us)
$ids = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(${psq(resolve(only) + '\\')}, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { [uint32]$_.ProcessId })
$hs = New-Object System.Collections.ArrayList
[void][OfWin]::EnumWindows({ param($h, $l) if ([OfWin]::IsWindowVisible($h)) { $p = [uint32]0; [void][OfWin]::GetWindowThreadProcessId($h, [ref]$p); if ($ids -contains $p) { [void]$hs.Add($h) } }; $true }, [IntPtr]::Zero)
$i = 0
foreach ($h in $hs) {
  $r = New-Object OfWin+RECT; [void][OfWin]::GetWindowRect($h, [ref]$r)
  $w = $r.R - $r.L; $t = $r.B - $r.T
  if ($w -lt 80 -or $t -lt 80) { continue }
  $bmp = New-Object System.Drawing.Bitmap $w, $t
  $g = [System.Drawing.Graphics]::FromImage($bmp); $dc = $g.GetHdc(); [void][OfWin]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc)
  # without the invisible resize border around it (what you see on the screen)
  $v = New-Object OfWin+RECT
  if ([OfWin]::DwmGetWindowAttribute($h, 9, [ref]$v, 16) -eq 0 -and $v.R -gt $v.L) {
    $crop = New-Object System.Drawing.Rectangle ([Math]::Max(0, $v.L - $r.L)), ([Math]::Max(0, $v.T - $r.T)), ([Math]::Min($w, $v.R - $v.L)), ([Math]::Min($t, $v.B - $v.T))
    $bmp = $bmp.Clone($crop, $bmp.PixelFormat)
  }
  $f = ${psq(file)}; if ($i) { $f = $f -replace '\.png$', "-$i.png" }
  $bmp.Save($f, [System.Drawing.Imaging.ImageFormat]::Png); $i++
}
$i`).trim()
      console.log(`  截图（只截自己的窗口，${n} 个）${file}`)
      return Number(n) > 0
    }
    ps(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$bmp.Save(${psq(file)}, [System.Drawing.Imaging.ImageFormat]::Png)`)
    console.log('  截屏 ' + file)
    return true
  } catch (e) {
    console.log('  截屏失败：' + String(e.message).slice(0, 200))
    return false
  }
}

/** Windows: the icons as the system shows them, into <dir>: each exe's own icon (installer, app) and the icon of our
 * windows (title bar, taskbar, Alt-Tab). Never the screen around them. */
export function iconShots(dir, exes = []) {
  if (!win32) return []
  mkdirSync(dir, { recursive: true })
  try {
    const only = process.env.OPENFISH_SHOT_ROOT
    const out = ps(`Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class OfIcon {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetClassLongPtr(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[void][OfIcon]::SetProcessDPIAware()
$n = 0
foreach ($e in @(${exes.map(psq).join(', ') || "''"})) {
  if (-not $e -or -not (Test-Path $e)) { continue }
  $ic = [System.Drawing.Icon]::ExtractAssociatedIcon($e)
  $ic.ToBitmap().Save((Join-Path ${psq(dir)} ('icon-' + [IO.Path]::GetFileNameWithoutExtension($e) + '.png')), [System.Drawing.Imaging.ImageFormat]::Png); $n++
}
if (${psq(only ?? '')}) {
  $ids = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(${psq(resolve(only ?? '.') + '\\')}, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { [uint32]$_.ProcessId })
  $hs = New-Object System.Collections.ArrayList
  [void][OfIcon]::EnumWindows({ param($h, $l) if ([OfIcon]::IsWindowVisible($h)) { $p = [uint32]0; [void][OfIcon]::GetWindowThreadProcessId($h, [ref]$p); if ($ids -contains $p) { [void]$hs.Add($h) } }; $true }, [IntPtr]::Zero)
  foreach ($h in $hs) {
    $hi = [OfIcon]::SendMessage($h, 0x7F, [IntPtr]1, [IntPtr]::Zero) # WM_GETICON, ICON_BIG
    if ($hi -eq [IntPtr]::Zero) { $hi = [OfIcon]::GetClassLongPtr($h, -14) }
    if ($hi -ne [IntPtr]::Zero) { [System.Drawing.Icon]::FromHandle($hi).ToBitmap().Save((Join-Path ${psq(dir)} 'icon-window.png'), [System.Drawing.Imaging.ImageFormat]::Png); $n++; break }
  }
}
$n`).trim()
    console.log(`  图标 ${out} 个 -> ${dir}`)
    return Number(out)
  } catch (e) {
    console.log('  图标没取到：' + String(e.message).slice(0, 200))
    return 0
  }
}

/** Windows, a real desktop only: a picture of one small rectangle of the screen (in points, scaled to pixels), for
 * our tray icon: nothing outside that rectangle is taken. */
export function screenRect(file, rect, scale = 1) {
  if (!win32 || !rect?.width) return false
  mkdirSync(dirname(file), { recursive: true })
  const r = [rect.x, rect.y, rect.width, rect.height].map((v) => Math.round(v * scale))
  try {
    ps(`Add-Type -AssemblyName System.Drawing
Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();' -Name Dpi -Namespace OfRect
[void][OfRect.Dpi]::SetProcessDPIAware()
$bmp = New-Object System.Drawing.Bitmap ${r[2]}, ${r[3]}
[System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen(${r[0]}, ${r[1]}, 0, 0, $bmp.Size)
$bmp.Save(${psq(file)}, [System.Drawing.Imaging.ImageFormat]::Png)`)
    console.log('  截图（只截这一小块）' + file)
    return true
  } catch (e) {
    console.log('  截图失败：' + String(e.message).slice(0, 200))
    return false
  }
}
