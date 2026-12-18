import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'

const LIVE = new URL('../../web/public/art/live/', import.meta.url)
const CARE = new URL('../../web/public/art/care/', import.meta.url)

interface Index { keys: string[]; faces: Record<string, string[]>; outfits: string[]; flat?: string[]; bg?: Record<string, string> }
interface Lay { faces: string[]; foot: [number, number]; ar: number; z: { w: number; h: number; r: string } }
const index = JSON.parse(readFileSync(new URL('index.json', LIVE), 'utf8')) as Index
const layout = JSON.parse(readFileSync(new URL('layout.json', LIVE), 'utf8')) as Record<string, Lay>

/** width and height of a WebP file (lossy VP8, lossless VP8L or extended VP8X); null when it is not a WebP. */
function webpSize(b: Buffer): { w: number; h: number; alpha: boolean } | null {
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null
  const kind = b.toString('ascii', 12, 16)
  if (kind === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3), alpha: (b[20] & 0x10) !== 0 }
  if (kind === 'VP8L') { const v = b.readUInt32LE(21); return { w: 1 + (v & 0x3fff), h: 1 + ((v >> 14) & 0x3fff), alpha: ((v >> 28) & 1) === 1 } }
  if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff, alpha: false }
  return null
}

const SITE_DAY = ['anime', 'cook', 'eat', 'game_pc', 'game_tv', 'music', 'phone', 'plant', 'snack', 'sticker', 'tidy', 'window']
const NIGHT = ['sleep', 'wake', 'grumpy', 'sick']

test('room art: the 28 scenes of the site in three outfits are all there', () => {
  for (const s of SITE_DAY) for (const o of ['snowcape', 'tophat']) assert.ok(index.keys.includes(`${s}-${o}`), `${s}-${o}`)
  for (const s of NIGHT) assert.ok(index.keys.includes(`${s}-pj`), `${s}-pj`)
  for (const o of ['snowcape', 'tophat', 'pj']) assert.ok(index.outfits.includes(o), o)
  assert.deepEqual([...new Set(index.keys)].sort(), [...index.keys].sort(), 'no key twice')
  assert.deepEqual(index.outfits, [...new Set(index.keys.map(k => k.split('-')[1]))].sort(), 'outfits = the outfits of the keys')
  // an outfit the site never drew (summer, hoodie…) is only ever made for day scenes; the night scenes stay in pyjamas
  for (const k of index.keys) assert.ok(k.endsWith('-pj') ? NIGHT.includes(k.split('-')[0]) : SITE_DAY.includes(k.split('-')[0]), k)
})

test('room art: every layered key has its room, her and each face at 1280×720; flat ones are one picture', () => {
  const flat = new Set(index.flat ?? [])
  for (const k of index.keys) {
    if (flat.has(k)) {
      const s = webpSize(readFileSync(new URL(`${k}.webp`, LIVE)))
      assert.deepEqual(s && [s.w, s.h], [1280, 720], k)
      continue
    }
    assert.ok(layout[k], `layout for ${k}`)
    assert.deepEqual(index.faces[k] ?? [], layout[k].faces, `faces of ${k}`)
    const share = index.bg?.[k] // a new outfit in the same room uses that key's room picture instead of a copy
    if (share) assert.ok(index.keys.includes(share) && !index.bg?.[share] && share.split('-')[0] === k.split('-')[0], `${k} shares the room of ${share}`)
    const bg = webpSize(readFileSync(new URL(`${share ?? k}.bg.webp`, LIVE)))
    assert.deepEqual(bg && [bg.w, bg.h], [1280, 720], `${k}.bg`)
    for (const p of ['base', ...layout[k].faces]) {
      const s = webpSize(readFileSync(new URL(`${k}.${p}.webp`, LIVE)))
      assert.ok(s, `${k}.${p} is a webp`)
      assert.deepEqual([s.w, s.h, s.alpha], [1280, 720, true], `${k}.${p} is a 1280×720 cut-out`)
    }
  }
  // nothing on disk that the index does not know about
  const known = new Set(['index.json', 'layout.json'])
  for (const k of index.keys) {
    if (flat.has(k)) known.add(`${k}.webp`)
    else for (const p of [...(index.bg?.[k] ? [] : ['bg']), 'base', ...layout[k].faces]) known.add(`${k}.${p}.webp`)
  }
  for (const f of readdirSync(LIVE)) assert.ok(known.has(f), `stray file ${f}`)
})

test('room art: the click zones decode to a 96×54 grid with head, feet and body on her', () => {
  for (const k of index.keys) {
    if (index.flat?.includes(k)) continue
    const { z, foot, ar } = layout[k]
    assert.equal(z.w, 96); assert.equal(z.h, 54)
    let n = 0
    const seen = new Set<string>()
    for (const m of z.r.matchAll(/(\d+)([.bhft])/g)) { n += Number(m[1]); seen.add(m[2]) }
    assert.equal(z.r.replace(/(\d+)([.bhft])/g, ''), '', `${k}: only run-length cells`)
    assert.equal(n, 96 * 54, k)
    assert.ok(seen.has('h') && seen.has('b'), `${k} has head and body`)
    assert.ok(foot[0] > 0 && foot[0] < 1 && foot[1] > 0 && foot[1] < 1, k)
    assert.ok(Math.abs(ar - 16 / 9) < 0.01, k)
  }
})

test('room art: small enough to ship', () => {
  let site = 0, all = 0
  for (const f of readdirSync(LIVE)) {
    const n = statSync(new URL(f, LIVE)).size
    all += n
    if (/-(snowcape|tophat|pj)\./.test(f)) site += n
  }
  assert.ok(site <= 9_000_000, `site scenes ${site} bytes`)
  assert.ok(all <= 15_000_000, `all room art ${all} bytes`)
})

test('care stickers: one small 48×48 svg per menu item, same stroke style, no text or links', () => {
  const ids = ['rice', 'egg', 'yam', 'cookie', 'chestnut', 'coriander', 'melon', 'milk', 'cola', 'coffee', 'monster',
    'token', 'sticker', 'pen', 'game', 'tape', 'cat', 'flower', 'clock']
  assert.deepEqual(readdirSync(CARE).filter(f => f.endsWith('.svg')).sort(), ids.map(i => `${i}.svg`).sort())
  for (const id of ids) {
    const s = readFileSync(new URL(`${id}.svg`, CARE), 'utf8')
    assert.ok(s.length < 2000, id)
    assert.match(s, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 48 48"/, id)
    assert.match(s, /stroke="#27305c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/, id)
    assert.doesNotMatch(s, /<text|<image|<script|href|on\w+=/i, id)
    assert.equal(s.replace('http://www.w3.org/2000/svg', '').match(/https?:/), null, id)
    // well formed: every element closed in order
    const stack: string[] = []
    for (const m of s.matchAll(/<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g)) {
      if (m[1]) assert.equal(stack.pop(), m[2], `${id}: </${m[2]}>`)
      else if (!m[3]) stack.push(m[2])
    }
    assert.deepEqual(stack, [], id)
  }
})

test('art files carry no handle, name or address of the site', () => {
  for (const f of ['index.json', 'layout.json']) assert.doesNotMatch(readFileSync(new URL(f, LIVE), 'utf8'), /bigfatfish|https?:|@/i, f)
  for (const f of readdirSync(LIVE).filter(f => f.endsWith('.webp')).slice(0, 400)) {
    const b = readFileSync(new URL(f, LIVE))
    assert.equal(b.includes('EXIF') || b.includes('XMP '), false, `${f} has metadata`)
    assert.equal(b.includes('bigfatfish'), false, f)
  }
})

test('room art: every outfit in the wardrobe of 大肥鱼 has its room pictures, so the wardrobe offers all seven', async () => {
  const { OUTFITS, artFromIndex, outfitsFor } = await import('../../src/weather/outfits.ts')
  const { has } = await import('../../src/i18n/index.ts')
  const have = outfitsFor('whale', artFromIndex(index)).map(o => o.id)
  assert.deepEqual(have, OUTFITS.filter(o => o.for === 'whale').map(o => o.id))
  for (const o of OUTFITS) for (const l of ['en', 'zh-TW'] as const) assert.ok(has(l, o.name), `${o.name} in ${l}`)
})
