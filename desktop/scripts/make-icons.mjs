// Makes every app icon, tray icon, web icon and the loading-page logo from the hand-written SVGs in design/logo/.
//
//   node desktop/scripts/make-icons.mjs              remake everything from the chosen design (design/logo/chosen)
//   node desktop/scripts/make-icons.mjs bubble       switch to another design (a folder in design/logo/) and remake everything
//   node desktop/scripts/make-icons.mjs --sheet out.png   also draw a comparison sheet of all designs (old icon from git for contrast)
//
// Each design folder has: tile.svg (the square tile, 100×100, full bleed: background and mark), small.svg (the same tile
// simplified for 16–32 px), mark.svg (the mark alone in black, 100×100, for the macOS menu bar). The platform framing
// (macOS rounded square with its margin and shadow, Windows rounded tile, web) is added here, so the designs stay simple.
// Needs playwright-core (npm --prefix desktop install) and, for icon.icns, macOS's iconutil.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, loadPlaywright } from '../../web/scripts/browser.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const designs = join(root, 'design/logo')
const assets = join(root, 'desktop/assets')
const webIcons = join(root, 'web/public/art/icons')
const loading = join(root, 'desktop/src/loading.html')

const args = process.argv.slice(2)
const sheetAt = args.includes('--sheet') ? resolve(args[args.indexOf('--sheet') + 1]) : null
const named = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--sheet')[0]
const all = readdirSync(designs, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()
const chosenFile = join(designs, 'chosen')
const chosen = named ?? readFileSync(chosenFile, 'utf8').trim()
if (!all.includes(chosen)) { console.error(`没有这个设计：${chosen}（有：${all.join('、')}）`); process.exit(2) }

// ---------- SVG pieces ----------
const read = (name, file) => readFileSync(join(designs, name, file), 'utf8')
const inner = (svg) => svg.slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>'))
/** Gives every id in a piece of SVG a prefix, so two pieces on one page cannot clash. */
const scope = (svg, p) => svg.replace(/id="([^"]+)"/g, `id="${p}$1"`).replace(/url\(#([^)]+)\)/g, `url(#${p}$1)`).replace(/href="#([^"]+)"/g, `href="#${p}$1"`)
const art = (name, px) => inner(read(name, px <= 40 && existsSync(join(designs, name, 'small.svg')) ? 'small.svg' : 'tile.svg'))

/** Apple's rounded square (a superellipse, close to the continuous corner of the macOS icon grid) as a path. */
function squircle(x, y, s, n = 5) {
  const pts = []
  for (let i = 0; i < 360; i++) {
    const a = (i / 360) * Math.PI * 2, c = Math.cos(a), si = Math.sin(a)
    const px = Math.sign(c) * Math.abs(c) ** (2 / n), py = Math.sign(si) * Math.abs(si) ** (2 / n)
    pts.push(`${(x + s / 2 + (px * s) / 2).toFixed(2)} ${(y + s / 2 + (py * s) / 2).toFixed(2)}`)
  }
  return 'M' + pts.join('L') + 'Z'
}

/** macOS: 1024 canvas, 824 tile in the middle, soft drop shadow, a faint light rim at the top (no gloss). */
function macIcon(content, px, p = 'm') {
  const sq = squircle(100, 100, 824)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 1024 1024">
  <defs>
    <filter id="${p}sh" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${px >= 256 ? 14 : 8}"/></filter>
    <clipPath id="${p}cl"><path d="${sq}"/></clipPath>
    <linearGradient id="${p}rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".28"/><stop offset=".12" stop-color="#fff" stop-opacity="0"/><stop offset=".85" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".10"/></linearGradient>
  </defs>
  <path d="${sq}" transform="translate(0 12)" fill="#000" opacity=".28" filter="url(#${p}sh)"/>
  <g clip-path="url(#${p}cl)"><svg x="100" y="100" width="824" height="824" viewBox="0 0 100 100">${scope(content, p)}</svg></g>
  <path d="${sq}" fill="none" stroke="url(#${p}rim)" stroke-width="6"/>
  <path d="${sq}" fill="none" stroke="#000" stroke-opacity=".08" stroke-width="2"/>
</svg>`
}

/** Windows (and Linux, the web): a rounded tile that nearly fills the square, with a hairline edge so a light tile still shows on a light taskbar. */
function tileIcon(content, px, p = 'w') {
  const inset = px <= 20 ? 0 : px <= 48 ? 1 : px / 32
  const s = px - inset * 2, r = s * (px <= 24 ? 0.22 : 0.2)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${px} ${px}">
  <defs><clipPath id="${p}cl"><rect x="${inset}" y="${inset}" width="${s}" height="${s}" rx="${r}"/></clipPath></defs>
  <g clip-path="url(#${p}cl)"><svg x="${inset}" y="${inset}" width="${s}" height="${s}" viewBox="0 0 100 100">${scope(content, p)}</svg></g>
  <rect x="${inset + 0.5}" y="${inset + 0.5}" width="${s - 1}" height="${s - 1}" rx="${r - 0.5}" fill="none" stroke="#000" stroke-opacity="${px <= 32 ? 0.22 : 0.12}"/>
</svg>`
}

/** Full bleed, no corners: for platforms that cut their own shape (iOS home screen, Android maskable). */
const squareIcon = (content, px, p = 'q') => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 100 100">${scope(content, p)}</svg>`

/** The mark alone, black on transparent: the macOS menu bar turns it white or black by itself. */
const templateIcon = (name, px) => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 100 100">${inner(read(name, 'mark.svg'))}</svg>`

// ---------- rendering ----------
const { chromium } = loadPlaywright()
const browser = await launch(chromium)
const page = await browser.newPage({ deviceScaleFactor: 1 })
async function png(svg, px) {
  await page.setViewportSize({ width: px, height: px })
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`)
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: px, height: px } })
}

/** A .ico with PNG images inside (Windows Vista and later read these at every size). */
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length)
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4)
  let off = head.length
  images.forEach(({ px, data }, i) => {
    const e = 6 + 16 * i
    head.writeUInt8(px >= 256 ? 0 : px, e); head.writeUInt8(px >= 256 ? 0 : px, e + 1)
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6)
    head.writeUInt32LE(data.length, e + 8); head.writeUInt32LE(off, e + 12)
    off += data.length
  })
  return Buffer.concat([head, ...images.map(i => i.data)])
}

async function install(name) {
  const tile = (px) => art(name, px)
  // macOS app icon
  const tmp = mkdtempSync(join(tmpdir(), 'openfish-icons-'))
  const iconset = join(tmp, 'icon.iconset')
  mkdirSync(iconset)
  for (const s of [16, 32, 128, 256, 512]) {
    writeFileSync(join(iconset, `icon_${s}x${s}.png`), await png(macIcon(tile(s * 0.8), s), s))
    writeFileSync(join(iconset, `icon_${s}x${s}@2x.png`), await png(macIcon(tile(s * 1.6), s * 2), s * 2))
  }
  if (process.platform === 'darwin') execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(assets, 'icon.icns')])
  else console.warn('不是 macOS，没有 iconutil：icon.icns 没有重做')
  rmSync(tmp, { recursive: true, force: true })
  writeFileSync(join(assets, 'icon.png'), await png(macIcon(tile(824), 1024), 1024)) // Linux window icon
  // Windows: app, taskbar, Start menu, title bar and tray (the tray reads the 16/20/24/32 px images of the .ico)
  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
  const images = []
  for (const px of sizes) images.push({ px, data: await png(tileIcon(tile(px), px), px) })
  writeFileSync(join(assets, 'icon.ico'), ico(images))
  writeFileSync(join(assets, 'tray.png'), await png(tileIcon(tile(32), 32), 32)) // Linux tray
  // macOS menu bar: 18 pt template image
  writeFileSync(join(assets, 'trayTemplate.png'), await png(templateIcon(name, 18), 18))
  writeFileSync(join(assets, 'trayTemplate@2x.png'), await png(templateIcon(name, 36), 36))
  // web: tab icon, home-screen icons, install icons
  writeFileSync(join(webIcons, 'favicon.png'), await png(tileIcon(tile(64), 64), 64))
  writeFileSync(join(webIcons, 'apple-touch-icon.png'), await png(squareIcon(tile(180), 180), 180))
  writeFileSync(join(webIcons, 'icon-192.png'), await png(tileIcon(tile(192), 192), 192))
  writeFileSync(join(webIcons, 'icon-512.png'), await png(tileIcon(tile(512), 512), 512))
  writeFileSync(join(webIcons, 'icon-maskable-512.png'), await png(squareIcon(tile(512), 512), 512))
  // the desktop app's loading page shows the icon itself (inline: that page allows no files)
  const html = readFileSync(loading, 'utf8')
  const logo = tileIcon(tile(72), 72, 'l').replace('<svg ', '<svg class="logo" aria-hidden="true" ').replace(/\n\s*/g, '')
  const next = html.replace(/<!--logo-->[\s\S]*?<!--\/logo-->/, `<!--logo-->${logo}<!--/logo-->`)
  if (next === html && !html.includes(logo)) throw new Error('loading.html 里没有 <!--logo--><!--/logo--> 记号')
  writeFileSync(loading, next)
  writeFileSync(chosenFile, name + '\n')
  console.log(`图标换成了「${name}」：desktop/assets、web/public/art/icons、desktop/src/loading.html`)
}

// ---------- comparison sheet ----------
async function sheet(out) {
  const url = (buf) => 'data:image/png;base64,' + buf.toString('base64')
  let old = null
  try { old = execFileSync('git', ['show', 'e446987:desktop/assets/icon.png'], { cwd: root, maxBuffer: 1 << 26 }) } catch { /* no history */ }
  // plain neutral tiles standing in for other apps
  const mocks = [
    ['#f2f2f4', '#d9d9de', '<circle cx="50" cy="50" r="22" fill="#8e8e96"/>'],
    ['#3d8bfd', '#2f6fe0', '<rect x="28" y="30" width="44" height="40" rx="6" fill="#fff"/><rect x="28" y="30" width="44" height="10" rx="4" fill="#d6e6ff"/>'],
    ['#34c759', '#26a64a', '<path d="M30 70 L50 30 L70 70Z" fill="#fff"/>'],
    ['#ffffff', '#ececef', '<rect x="26" y="26" width="48" height="48" rx="10" fill="none" stroke="#ff9f0a" stroke-width="7"/>'],
    ['#ff9f0a', '#f07e00', '<circle cx="50" cy="50" r="20" fill="none" stroke="#fff" stroke-width="8"/>'],
    ['#2c2c2e', '#1c1c1e', '<rect x="28" y="40" width="44" height="7" rx="3" fill="#fff"/><rect x="28" y="54" width="30" height="7" rx="3" fill="#8e8e93"/>'],
  ].map(([a, b, shape]) => `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/>${shape}`)
  const mac = async (c, px) => url(await png(macIcon(c, px), px))
  const win = async (c, px) => url(await png(tileIcon(c, px), px))
  const img = (src, px, cls = '') => `<img src="${src}" width="${px}" height="${px}" class="${cls}">`
  const oldImg = old ? url(old) : null
  let body = ''
  for (const name of all) {
    const dock = async (px) => { const m = []; for (const [i, c] of mocks.entries()) { if (i === 3) m.push(await mac(art(name, px * 0.8), px), oldImg ? img(oldImg, px) : ''); m.push(await mac(c, px)) } return m }
    const taskbar = async (px) => { const m = []; for (const [i, c] of mocks.entries()) { if (i === 3) m.push(await win(art(name, px), px)); m.push(await win(c, px)) } return m }
    const d128 = await dock(128), d32 = await dock(32), t24 = await taskbar(24)
    const tray16 = await win(art(name, 16), 16)
    const tmpl = url(await png(templateIcon(name, 36), 36))
    const big = await mac(art(name, 824), 1024)
    const sizes = []
    for (const px of [128, 32, 16]) sizes.push(img(await mac(art(name, px * 0.8), px), px))
    const zoom = []
    for (const px of [32, 16]) zoom.push(img(await mac(art(name, px * 0.8), px), px * 4, 'px'))
    const row = (list, px) => list.map(s => (s.startsWith('<img') || !s ? s : img(s, px))).join('')
    body += `<section><h2>${name}${name === chosen ? ' ✓' : ''}</h2>
      <div class="top"><img src="${big}" width="384" height="384"><div class="col"><div class="sizes">${sizes.join('')}<span>128 · 32 · 16</span></div><div class="sizes">${zoom.join('')}<span>32, 16 放大 4×</span></div>
      <div class="menubar light"><span>Finder&nbsp; 文件</span><img src="${tmpl}" width="18" height="18" class="tmpl-light"><span>⌁ ◔ 12:30</span></div>
      <div class="menubar dark"><span>Finder&nbsp; 文件</span><img src="${tmpl}" width="18" height="18" class="tmpl-dark"><span>⌁ ◔ 12:30</span></div>
      <div class="tb light">${row(t24, 24)}<i></i>${img(tray16, 16)}</div><div class="tb dark">${row(t24, 24)}<i></i>${img(tray16, 16)}</div></div></div>
      <div class="dock light">${row(d128, 128)}</div><div class="dock dark">${row(d128, 128)}</div>
      <div class="list light">${row(d32, 32)}</div><div class="list dark">${row(d32, 32)}</div></section>`
  }
  const html = `<html><head><style>
    body { margin: 0; padding: 24px; background: #fff; font: 15px -apple-system, "PingFang SC", sans-serif; width: 1360px; }
    section { margin-bottom: 36px; } h2 { margin: 0 0 8px; }
    .top { display: flex; gap: 24px; align-items: flex-start; } .col { display: flex; flex-direction: column; gap: 14px; }
    .sizes { display: flex; gap: 18px; align-items: flex-end; background: #f5f5f7; padding: 12px; border-radius: 10px; } .sizes span { color: #888; font-size: 12px; }
    .px { image-rendering: pixelated; }
    .dock, .list { display: flex; gap: 10px; padding: 12px 16px; border-radius: 18px; margin-top: 10px; align-items: center; }
    .dock img { width: 112px; height: 112px; } .list { gap: 22px; border-radius: 10px; }
    .light { background: #e9eaee; } .dark { background: #26272b; }
    .dock.light { background: linear-gradient(#f4f4f6, #dcdde2); } .dock.dark { background: linear-gradient(#3a3b40, #1f2024); }
    .menubar { display: flex; gap: 16px; align-items: center; height: 26px; padding: 0 12px; font-size: 13px; border-radius: 6px; }
    .menubar.light { background: #ececec; color: #000; } .menubar.dark { background: #2b2b2f; color: #fff; }
    .tmpl-light { filter: brightness(0); opacity: .85 } .tmpl-dark { filter: brightness(0) invert(1); }
    .tb { display: flex; gap: 14px; align-items: center; height: 44px; padding: 0 14px; border-radius: 6px; } .tb i { flex: 1; }
    .tb.light { background: #eef1f5; } .tb.dark { background: #1c1c1c; }
  </style></head><body>${body}</body></html>`
  await page.setViewportSize({ width: 1408, height: 800 })
  await page.setContent(html)
  await page.screenshot({ path: out, fullPage: true })
  console.log('对比图：' + out)
}

try {
  if (sheetAt) await sheet(sheetAt)
  if (!args.includes('--sheet-only')) await install(chosen)
} finally {
  await browser.close()
}
