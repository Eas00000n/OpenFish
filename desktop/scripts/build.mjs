// Builds the shell into desktop/out and stages the web UI next to it:
//   out/main.cjs, out/preload.cjs, out/bar-preload.cjs, out/*.html   Electron main side
//   out/server/server.mjs (+ boot.mjs)                               the whole TypeScript server, one file
//   web/dist                                                          copy of ../web/dist (server.ts finds it at ../../web/dist)
// Usage: node scripts/build.mjs [--web] [--demo]   --web rebuilds the web UI first
import { build } from 'esbuild'
import { cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const root = resolve(here, '..')
const out = join(here, 'out')
const args = new Set(process.argv.slice(2))

if (args.has('--web') || !existsSync(join(root, 'web/dist/index.html'))) {
  console.log('构建网页界面……')
  execSync('npm run build -w web', { cwd: root, stdio: 'inherit' })
}

rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'server'), { recursive: true })

const common = { bundle: true, platform: 'node', target: 'node24', sourcemap: 'linked', logLevel: 'warning', legalComments: 'none' }

// Electron side (CommonJS, electron stays external)
await build({
  ...common,
  entryPoints: { main: 'src/main.ts', preload: 'src/preload.ts', 'bar-preload': 'src/bar-preload.ts', ...(args.has('--demo') ? { 'driver-demo': 'scripts/driver-demo.ts' } : {}) },
  outdir: out, outExtension: { '.js': '.cjs' }, format: 'cjs', external: ['electron'], absWorkingDir: here,
})
for (const f of ['bar.html', 'loading.html']) cpSync(join(here, 'src', f), join(out, f))
cpSync(join(here, 'assets'), join(out, 'assets'), { recursive: true })

// src/main.ts loads ./activity/index.ts through a variable so plain Node can run without it.
// A bundler cannot follow that, so point it at the file when it exists.
const activityPlugin = {
  name: 'openfish-activity',
  setup(b) {
    b.onLoad({ filter: /[/\\]src[/\\]main\.ts$/ }, (a) => {
      let code = readFileSync(a.path, 'utf8')
      if (existsSync(join(root, 'src/activity/index.ts'))) {
        const before = code
        code = code.replace(/await import\(path\)/, "await import('./activity/index.ts')")
        if (code === before) throw new Error('src/main.ts: 找不到 await import(path)，电脑操作模块不会被打包，请更新 desktop/scripts/build.mjs')
      }
      return { contents: code, loader: 'ts' }
    })
  },
}
await build({
  ...common,
  entryPoints: [join(here, 'src/server-host.ts')],
  outfile: join(out, 'server/server.mjs'), format: 'esm', absWorkingDir: root, plugins: [activityPlugin],
  external: ['electron'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
// server.mjs must not be the process entry: src/main.ts runs its CLI main() when it is.
writeFileSync(join(out, 'server/boot.mjs'), "await import('./server.mjs')\n")

// Files the server finds next to its own code (new URL('./x', import.meta.url)): in the bundle that is out/server/, so
// they have to be copied there. Without the built-in skills she has no help pages at all in the app (use_skill fails).
const besideServer = { 'src/skills/builtin': 'builtin' }
for (const [from, to] of Object.entries(besideServer)) cpSync(join(root, from), join(out, 'server', to), { recursive: true })
const bundled = readFileSync(join(out, 'server/server.mjs'), 'utf8')
for (const m of bundled.matchAll(/new URL\("\.\/([^"]*)", import\.meta\.url\)/g)) {
  if (!existsSync(join(out, 'server', m[1]))) throw new Error(`server.mjs 要找 out/server/${m[1]}，但构建没有放进去：在 desktop/scripts/build.mjs 的 besideServer 里加上`)
}

// The macOS helper for her using the real desktop (built by the activity module's script, cached by source date).
const helperSrc = join(root, 'src/computer/helper.swift')
if (process.platform === 'darwin' && existsSync(helperSrc)) {
  const cache = join(here, 'release', '.helper')
  const bin = join(cache, 'openfish-screen')
  if (!existsSync(bin) || statSync(bin).mtimeMs < statSync(helperSrc).mtimeMs) {
    console.log('编译屏幕助手……')
    try {
      execSync(`bash "${join(root, 'src/computer/build-helper.sh')}" "${cache}"`, { stdio: 'inherit' })
    } catch {
      console.warn('屏幕助手编译失败：桌面版照样能用，只是她不能操作真正的桌面')
    }
  }
  if (existsSync(bin)) cpSync(bin, join(out, 'helper', 'openfish-screen'))
}

rmSync(join(here, 'web'), { recursive: true, force: true })
cpSync(join(root, 'web/dist'), join(here, 'web/dist'), { recursive: true })
console.log('桌面版构建好了：desktop/out')
