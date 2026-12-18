import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startOpenFish } from '../../src/main.ts'

// On an English system the first egg exists before the first-run screen asks for the language.
test('the first pet speaks the language picked on the first-run screen, not the system language', async () => {
  const home = mkdtempSync(join(tmpdir(), 'openfish-egg-'))
  const old = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL }
  process.env.LANG = process.env.LC_ALL = 'en_US.UTF-8'
  const s = await startOpenFish({ home, port: 0, quiet: true })
  const call = async (path: string, method: string, body: unknown) =>
    (await fetch(s.url + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>
  try {
    await call('/api/settings', 'PATCH', { ui: { language: 'zh-CN' } })
    await call('/api/onboarding', 'POST', { answers: { userName: '小明' } })
    assert.equal((s.app.config.get() as { lang?: string }).lang, 'zh-CN')
    assert.equal(s.app.life.profile()?.name, '大肥鱼')
  } finally {
    await s.stop()
    for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    rmSync(home, { recursive: true, force: true })
  }
})

test('a later egg keeps the language it was given, whatever the UI language is', async () => {
  const home = mkdtempSync(join(tmpdir(), 'openfish-egg2-'))
  const s = await startOpenFish({ home, port: 0, quiet: true })
  const call = async (path: string, method: string, body: unknown) =>
    (await fetch(s.url + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>
  try {
    await call('/api/settings', 'PATCH', { ui: { language: 'zh-CN' } })
    await call('/api/onboarding', 'POST', { answers: { userName: '小明' } })
    const made = await call('/api/pets', 'POST', {})
    const id = made.id ?? made.pet?.id
    await call('/api/pets/' + id, 'PATCH', { lang: 'en' })
    await call('/api/onboarding?pet=' + id, 'POST', { answers: { userName: '小明' } })
    const pets = await (await fetch(s.url + '/api/pets')).json() as any
    const p = (pets.pets ?? pets).find((x: any) => x.id === id)
    assert.equal(p.lang, 'en')
    assert.equal(p.profile?.name ?? p.name, 'Big Fat Fish')
  } finally {
    await s.stop()
    rmSync(home, { recursive: true, force: true })
  }
})

test('the first egg keeps a language that was set for her, even if the UI is in another one', async () => {
  const home = mkdtempSync(join(tmpdir(), 'openfish-egg3-'))
  const s = await startOpenFish({ home, port: 0, quiet: true })
  const call = async (path: string, method: string, body: unknown) =>
    (await fetch(s.url + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>
  try {
    await call('/api/settings', 'PATCH', { ui: { language: 'en' } })
    await call('/api/pets/main', 'PATCH', { lang: 'zh-CN' })
    await call('/api/onboarding', 'POST', { answers: { userName: '小明' } })
    assert.equal((s.app.config.get() as { lang?: string }).lang, 'zh-CN')
    assert.equal(s.app.life.profile()?.name, '大肥鱼')
  } finally {
    await s.stop()
    rmSync(home, { recursive: true, force: true })
  }
})
