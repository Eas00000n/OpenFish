// The app icon: every derived file is there at the sizes each platform asks for, and comes from the chosen design in
// design/logo (made by `node desktop/scripts/make-icons.mjs`). The old icon (her portrait) must not come back anywhere.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync, readdirSync } from 'node:fs'

const root = new URL('../../', import.meta.url)
const file = (p: string) => readFileSync(new URL(p, root))
const png = (p: string) => { const b = file(p); assert.equal(b.toString('latin1', 1, 4), 'PNG', p); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), b } }

test('every design has its three SVGs, and the chosen one exists', () => {
  const designs = readdirSync(new URL('design/logo/', root), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
  assert.ok(designs.length >= 3, 'three candidates are kept')
  for (const d of designs) for (const f of ['tile.svg', 'small.svg', 'mark.svg']) {
    const svg = file(`design/logo/${d}/${f}`).toString()
    assert.match(svg, /^<svg [^>]*viewBox="0 0 100 100"/, `${d}/${f}`)
    assert.doesNotMatch(svg, /<image|href="(?!#)/, `${d}/${f} is drawn, not a picture`)
  }
  assert.ok(designs.includes(file('design/logo/chosen').toString().trim()))
})

test('Windows .ico has every size from 16 to 256 (taskbar, tray, title bar, Start menu)', () => {
  const b = file('desktop/assets/icon.ico')
  assert.equal(b.readUInt16LE(2), 1)
  const sizes = Array.from({ length: b.readUInt16LE(4) }, (_, i) => b.readUInt8(6 + 16 * i) || 256)
  for (const s of [16, 20, 24, 32, 40, 48, 64, 256]) assert.ok(sizes.includes(s), `${s} px in icon.ico`)
  // each image is a PNG of the size its entry claims
  for (let i = 0; i < sizes.length; i++) {
    const len = b.readUInt32LE(6 + 16 * i + 8), off = b.readUInt32LE(6 + 16 * i + 12)
    const img = b.subarray(off, off + len)
    assert.equal(img.toString('latin1', 1, 4), 'PNG')
    assert.equal(img.readUInt32BE(16), sizes[i])
  }
})

test('macOS icon, menu bar template and the web icons have their sizes', () => {
  const icns = file('desktop/assets/icon.icns')
  assert.equal(icns.toString('latin1', 0, 4), 'icns')
  for (const type of ['ic04', 'ic05', 'ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']) assert.ok(icns.includes(type), `${type} in icon.icns`) // 16 … 1024
  assert.deepEqual([png('desktop/assets/trayTemplate.png').w, png('desktop/assets/trayTemplate@2x.png').w], [18, 36])
  assert.equal(png('desktop/assets/icon.png').w, 1024)
  for (const [p, s] of [['favicon.png', 64], ['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512], ['icon-maskable-512.png', 512]] as const) {
    const { w, h } = png(`web/public/art/icons/${p}`)
    assert.deepEqual([w, h], [s, s], p)
  }
})

test('the web manifests point at icons that exist, with a separate maskable one', () => {
  for (const m of ['manifest.webmanifest', 'manifest.en.webmanifest', 'manifest.zh-TW.webmanifest']) {
    const icons = JSON.parse(file(`web/public/${m}`).toString()).icons as { src: string; purpose?: string }[]
    for (const i of icons) assert.ok(existsSync(new URL('web/public' + i.src, root)), `${m}: ${i.src}`)
    assert.ok(icons.some(i => i.purpose === 'maskable' && /maskable/.test(i.src)), `${m} has a full-bleed maskable icon`)
    assert.ok(!icons.some(i => /any maskable/.test(i.purpose ?? '')), `${m}: the rounded icon is not offered as maskable`)
  }
})

test('the desktop loading page shows the app icon, not the emoji', () => {
  const html = file('desktop/src/loading.html').toString()
  assert.match(html, /<!--logo--><svg class="logo"[\s\S]*?<\/svg><!--\/logo-->/)
  assert.doesNotMatch(html, /🐋/)
  assert.doesNotMatch(html, /<img|url\((?!#)/, 'the page allows no files: the icon is inline')
})
