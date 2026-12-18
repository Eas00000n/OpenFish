// Shared by the page checks in this folder: find playwright-core and a Chromium to drive.
// Playwright is not a dependency of the web UI: playwright-core is taken from the desktop app's devDependencies
// (npm --prefix desktop install), or from anywhere Node can find it. The browser is Playwright's Chromium, the
// installed Google Chrome, or the one in CHROME_PATH.
import { createRequire } from 'node:module'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const web = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const root = resolve(web, '..')

export function loadPlaywright() {
  for (const from of [join(web, 'package.json'), join(root, 'package.json'), join(root, 'desktop/package.json')]) {
    for (const name of ['playwright-core', 'playwright']) {
      try { return createRequire(from)(name) } catch { /* next */ }
    }
  }
  console.error('没找到 playwright-core。先运行 npm --prefix desktop install，或者 npm i -g playwright-core。')
  process.exit(2)
}

export async function launch(chromium) {
  const tries = []
  if (process.env.CHROME_PATH) tries.push({ executablePath: process.env.CHROME_PATH })
  tries.push({}, { channel: 'chrome' })
  const cache = join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright')
  if (existsSync(cache)) {
    for (const d of readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)).sort().reverse()) {
      for (const exe of [
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-win/chrome.exe', 'chrome-win64/chrome.exe',
      ]) if (existsSync(join(cache, d, exe))) tries.push({ executablePath: join(cache, d, exe) })
    }
  }
  let last
  for (const t of tries) {
    try { return await chromium.launch(t) } catch (e) { last = e }
  }
  throw last
}

/** A Vite dev server for web/ (no file watching: an edit elsewhere in the repo would reload the page mid-step). */
export async function startVite() {
  const { createServer } = await import(createRequire(join(web, 'package.json')).resolve('vite'))
  const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error', server: { port: 0, host: '127.0.0.1', strictPort: false, watch: null, hmr: false, forwardConsole: false } })
  await server.listen()
  const addr = server.httpServer.address()
  return { url: `http://127.0.0.1:${addr.port}/`, close: () => server.close() }
}
