import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, statSync } from 'node:fs'
import { fakeApp } from './fake-app.ts'

const DIR = new URL('../../web/public/art/avatars/', import.meta.url)

test('avatar art: 11 small 512 px webp files with Chinese names, the old one first, each usable by setAvatar', async () => {
  const list = JSON.parse(readFileSync(new URL('index.json', DIR), 'utf8')) as { id: string; name: string }[]
  assert.equal(list.length, 11)
  assert.equal(list[0].id, 'classic')
  assert.equal(new Set(list.map(a => a.id)).size, 11)
  const { life } = fakeApp()
  await life.hatch({})
  for (const a of list) {
    assert.match(a.id, /^[\w-]+$/)
    assert.match(a.name, /^[一-鿿]{1,4}$/, a.id)
    const file = new URL(`${a.id}.webp`, DIR)
    assert.ok(statSync(file).size < 60_000, `${a.id} too big`)
    const b = readFileSync(file)
    assert.equal(b.toString('ascii', 0, 4) + b.toString('ascii', 8, 12), 'RIFFWEBP', a.id)
    assert.equal(b.toString('ascii', 12, 16), 'VP8 ', a.id) // lossy; its frame header holds the size
    assert.deepEqual([b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff], [512, 512], a.id)
    assert.equal(life.setAvatar(`/art/avatars/${a.id}.webp`).avatar, `/art/avatars/${a.id}.webp`)
  }
})
