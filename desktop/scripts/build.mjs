// Builds the shell into desktop/out and stages the web UI next to it:
//   out/main.cjs, out/*-preload.cjs, out/*.html                       Electron main side
//   out/server/server.mjs (+ boot.mjs)                               the whole TypeScript server, one file
//   web/dist                                                          copy of ../web/dist (server.ts finds it at ../../web/dist)
// Usage: node scripts/build.mjs [--no-web] [--demo]   rebuilds the web UI by default (--web kept as a no-op)
import { build } from 'esbuild'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const root = resolve(here, '..')
const out = join(here, 'out')
const args = new Set(process.argv.slice(2))

if (!args.has('--no-web') || !existsSync(join(root, 'web/dist/index.html'))) {
  console.log('构建网页界面……')
  execSync('npm run build -w web', { cwd: root, stdio: 'inherit' })
}

rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'server'), { recursive: true })

const common = { bundle: true, platform: 'node', target: 'node24', sourcemap: 'linked', logLevel: 'warning', legalComments: 'none' }

// Electron side (CommonJS, electron stays external)
await build({
  ...common,
  entryPoints: { main: 'src/main.ts', preload: 'src/preload.ts', 'bar-preload': 'src/bar-preload.ts', 'viewer-preload': 'src/viewer-preload.ts', ...(args.has('--demo') ? { 'driver-demo': 'scripts/driver-demo.ts' } : {}) },
  outdir: out, outExtension: { '.js': '.cjs' }, format: 'cjs', external: ['electron'], absWorkingDir: here,
})
for (const f of ['bar.html', 'viewer.html', 'loading.html']) cpSync(join(here, 'src', f), join(out, f))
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
// src/channels/registry.ts imports each chat app (src/channels/<kind>/index.ts) by a computed URL, which a bundle cannot
// follow: in the app there were no chat apps at all ("没有这个聊天软件"). Give the bundler one plain import per folder.
const channelsPlugin = {
  name: 'openfish-channels',
  setup(b) {
    b.onLoad({ filter: /[/\\]src[/\\]channels[/\\]registry\.ts$/ }, (a) => {
      let code = readFileSync(a.path, 'utf8')
      const kinds = readdirSync(join(root, 'src/channels'), { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(root, 'src/channels', d.name, 'index.ts'))).map((d) => d.name)
      const table = `const BUNDLED_CHANNELS: Record<string, () => Promise<any>> = { ${kinds.map((k) => `${JSON.stringify(k)}: () => import('./${k}/index.ts')`).join(', ')} }\n`
      const before = code
      code = code.replace(/const path = new URL\(`\.\/\$\{kind\}\/index\.ts`, import\.meta\.url\)\.href/, "const path = `./${kind}/index.ts`")
        .replace(/await import\(path\)/, "await (BUNDLED_CHANNELS[kind] ?? (() => { throw Object.assign(new Error(`Cannot find ${kind}/index.ts`), { code: 'ERR_MODULE_NOT_FOUND' }) }))()")
      if (code.split('\n').length !== before.split('\n').length || !code.includes('BUNDLED_CHANNELS[kind]') || code.includes('import.meta.url).href')) throw new Error('src/channels/registry.ts 变了：聊天软件不会被打包，请更新 desktop/scripts/build.mjs 的 channelsPlugin')
      return { contents: table + code, loader: 'ts' }
    })
  },
}
// In the package the web pages are web/dist only (vite copies web/public into it): files the server reads from
// web/public (the stickers it sends to chat apps) are read from web/dist.
const webPublicPlugin = {
  name: 'openfish-web-public',
  setup(b) {
    b.onLoad({ filter: /[/\\]src[/\\].*\.ts$/ }, (a) => {
      const code = readFileSync(a.path, 'utf8')
      if (!code.includes("'../../web/public")) return undefined
      return { contents: code.replaceAll("'../../web/public", "'../../web/dist"), loader: 'ts' }
    })
  },
}
await build({
  ...common,
  entryPoints: [join(here, 'src/server-host.ts')],
  outfile: join(out, 'server/server.mjs'), format: 'esm', absWorkingDir: root, plugins: [activityPlugin, channelsPlugin, webPublicPlugin],
  external: ['electron'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
// server.mjs must not be the process entry: src/main.ts runs its CLI main() when it is.
writeFileSync(join(out, 'server/boot.mjs'), "await import('./server.mjs')\n")

// Files the server finds next to its own code (new URL('./x', import.meta.url)): in the bundle that is out/server/, so
// they have to be copied there. Without the built-in skills she has no help pages at all in the app (use_skill fails).
const besideServer = { 'src/skills/builtin': 'builtin' }
for (const [from, to] of Object.entries(besideServer)) cpSync(join(root, from), join(out, 'server', to), { recursive: true })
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

const requiredWebAssets = [
  'index.html',
  'art/stickers/hi.webp',
  'art/hakimi/stickers/hi.webp',
  'art/hakimi/live/index.json',
]
for (const rel of requiredWebAssets) {
  if (!existsSync(join(here, 'web/dist', rel))) {
    throw new Error(`桌面版构建缺少必需的静态资源：web/dist/${rel}`)
  }
}

// (after web/dist is copied) Every file the bundle finds by its own position must be in the package: out/** or web/dist/** (asar root = desktop/).
const bundled = readFileSync(join(out, 'server/server.mjs'), 'utf8')
for (const m of bundled.matchAll(/new URL\((["'`])([^"'`]*)\1, import\.meta\.url\)/g)) {
  const rel = m[2]
  if (rel.includes('${')) throw new Error(`server.mjs 用算出来的路径找文件（${rel}），打包工具跟不过去：在 desktop/scripts/build.mjs 里给它一个插件`)
  const at = resolve(out, 'server', rel)
  const inPkg = relative(here, at).replace(/\\/g, '/')
  const packaged = inPkg === '' || inPkg === 'package.json' || /^out\//.test(inPkg) || /^web\/dist(\/|$)/.test(inPkg)
  if (inPkg !== '' && (!packaged || !existsSync(at))) throw new Error(`server.mjs 要找 ${inPkg}，但它不在安装包里：在 desktop/scripts/build.mjs 里放进去（besideServer）`)
}

console.log('桌面版构建好了：desktop/out')
