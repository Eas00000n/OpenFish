// 猫, 狐狸, 龙 and 兔子 are no longer offered when hatching. A pet hatched as one of them (here by an old client
// that still sends the key) keeps her persona, name and avatar through a language switch, a persona upgrade and a restart.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startOpenFish, type Started } from '../../src/main.ts'

const CJK = /[㐀-鿿]/
const kv = (s: Started, k: string) => JSON.parse((s.app.db.prepare('select v from life_kv where k=?').get(k) as { v: string }).v)

test('a pet hatched as a removed creature survives a language switch, a persona upgrade and a restart', async () => {
  const home = mkdtempSync(join(tmpdir(), 'openfish-old-species-'))
  let s: Started | null = await startOpenFish({ home, port: 0, quiet: true })
  const call = async (path: string, method = 'GET', body?: unknown) =>
    (await fetch(s!.url + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })).json() as Promise<any>
  try {
    await call('/api/settings', 'PATCH', { ui: { language: 'zh-CN' } })
    const species = (await call('/api/onboarding')).find((q: any) => q.id === 'species')
    const values = species.options.map((o: any) => o.value)
    assert.deepEqual(values, ['dafeifish', 'hakimi', 'custom'])
    assert.ok(!values.includes('cat'), 'the cat is not offered any more')
    const r = await call('/api/onboarding', 'POST', { answers: { species: 'cat', userName: 'Sam' } })
    assert.equal(r.profile.species, '猫')
    assert.equal(r.profile.avatar, '🐱')
    const persona = (await call('/api/persona')).text as string
    const profile = s.app.life.profile()
    const sheet = kv(s, 'sheet')
    assert.equal(sheet.presetKey, 'cat')
    assert.match(persona, /猫娘/)

    // her language goes to English and back
    const id = (await call('/api/pets')).find((p: any) => p.id)?.id
    await call(`/api/pets/${id}`, 'PATCH', { lang: 'en' })
    const en = (await call('/api/persona')).text as string
    assert.doesNotMatch(en, CJK)
    assert.match(en, /cat girl/)
    assert.equal(s.app.life.profile()?.species, 'Cat')
    await call(`/api/pets/${id}`, 'PATCH', { lang: 'zh-CN' })
    assert.equal((await call('/api/persona')).text, persona, 'back to zh-CN gives the same bytes')
    assert.deepEqual(s.app.life.profile(), profile)

    // a persona from the version before: the upgrade renders it again from her sheet
    s.app.db.prepare("insert or replace into life_kv(k, v) values('personaVersion', '2')").run()
    await s.stop()
    s = await startOpenFish({ home, port: 0, quiet: true })
    assert.equal((await call('/api/persona')).text, persona, 'same persona after the upgrade and restart')
    assert.deepEqual(s.app.life.profile(), profile)
    assert.deepEqual(kv(s, 'sheet'), sheet)
    assert.ok(kv(s, 'personaVersion') > 2, 'upgraded')
  } finally {
    await s?.stop()
    rmSync(home, { recursive: true, force: true })
  }
})
