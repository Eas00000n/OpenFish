import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { exportPetBackup, importPetBackup } from '../../src/core/backup.ts'
import { createHub, type CoreHub, type PetHandle } from '../../src/core/hub.ts'
import { startServer } from '../../src/core/server.ts'
import { createLife } from '../../src/life/index.ts'
import { createMemory } from '../../src/memory/index.ts'
import { createTools } from '../../src/tools/index.ts'
import { createWardrobe } from '../../src/weather/wardrobe.ts'
import type { App } from '../../src/types.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'of-backup-hakimi-'))

function makeHub(home: string): CoreHub {
  const hub = createHub(home, {
    quiet: true,
    makePet({ dir, petId, config }): PetHandle {
      const app = createBaseApp(dir, { quiet: true, config, petId }) as App
      app.tools = createTools(app)
      const mem = createMemory(app)
      app.memory = mem
      app.life = createLife(app)
      app.wardrobe = createWardrobe(app)
      const agent = createAgent(app)
      app.agent = agent
      return {
        app,
        async stop() {
          app.life.stop()
          app.tools.stop?.()
          mem.close()
          await agent.shutdown()
          app.db.close()
        },
      }
    },
  })
  hub.start()
  return hub
}

function readSheet(app: App): Record<string, unknown> {
  const row = app.db.prepare("SELECT v FROM life_kv WHERE k = 'sheet'").get() as { v: string } | undefined
  assert.ok(row, 'life_kv.sheet must exist')
  return JSON.parse(row.v) as Record<string, unknown>
}

test('Issue #25: importing Hakimi backup with createNew sets presetKey=hakimi and wardrobe.kind()=hakimi', async () => {
  const srcHub = makeHub(tmp())
  const dstHub = makeHub(tmp())
  try {
    const src = srcHub.pet('main')
    await src.life.hatch({ species: 'hakimi', name: '橘猫米', userName: '阿明' })
    assert.ok(src.life.profile()?.avatar.startsWith('/art/hakimi/'))

    const backup = exportPetBackup(src)
    assert.ok(backup.pet.profile.avatar.startsWith('/art/hakimi/'))

    const dstMain = dstHub.pet('main')
    await dstMain.life.hatch({ species: 'dafeifish', name: '大肥鱼', userName: '阿明' })
    assert.equal(createWardrobe(dstMain).kind(), 'whale')

    const res = await importPetBackup(dstHub, dstMain, backup, { createNew: true })
    assert.notEqual(res.petId, 'main')
    const created = dstHub.pet(res.petId)
    const sheet = readSheet(created)
    assert.equal(sheet.presetKey, 'hakimi')
    assert.equal(sheet.emoji, '🐱')
    assert.equal(createWardrobe(created).kind(), 'hakimi')
    assert.ok(created.life.profile()?.avatar.startsWith('/art/hakimi/'))
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})

test('Issue #25: importing Whale backup onto an existing Hakimi pet updates presetKey=dafeifish and wardrobe.kind()=whale', async () => {
  const srcHub = makeHub(tmp())
  const dstHub = makeHub(tmp())
  try {
    const src = srcHub.pet('main')
    await src.life.hatch({ species: 'dafeifish', name: '小肥鲸', userName: '阿明' })
    const whaleBackup = exportPetBackup(src)

    const dstMain = dstHub.pet('main')
    await dstMain.life.hatch({ species: 'hakimi', name: '哈基米', userName: '阿明' })
    assert.equal(readSheet(dstMain).presetKey, 'hakimi')
    assert.equal(createWardrobe(dstMain).kind(), 'hakimi')

    await importPetBackup(dstHub, dstMain, whaleBackup)
    const sheet = readSheet(dstMain)
    assert.equal(sheet.presetKey, 'dafeifish')
    assert.equal(sheet.emoji, '🐳')
    assert.equal(createWardrobe(dstMain).kind(), 'whale')
    assert.ok(dstMain.life.profile()?.avatar === '/art/avatar.webp' || dstMain.life.profile()?.avatar.startsWith('/art/avatars/'))
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})

test('Issue #19: importOnboarding supports roomStyle & setAvatar enables room for already-migrated custom pets', async () => {
  const hub = makeHub(tmp())
  try {
    const pet = hub.pet('main')
    // 1. Migrating a custom character with explicit roomStyle='dafeifish' keeps custom persona/name/species and grants whale room
    const r = await pet.life.importOnboarding!({
      persona: '你是「雾岛铃」，一只嘴硬心软的银发猫娘。',
      roomStyle: 'dafeifish',
    })
    assert.equal(r.profile.name, '雾岛铃')
    assert.equal(r.profile.avatar, '/art/avatar.webp')
    assert.equal(readSheet(pet).presetKey, 'dafeifish')
    assert.equal(createWardrobe(pet).kind(), 'whale')

    // 2. Switching to emoji turns off room (presetKey='custom'), then setAvatar('/art/hakimi/avatars/classic.webp') enables Hakimi room
    pet.life.setAvatar!('✨')
    assert.equal(readSheet(pet).presetKey, 'custom')
    assert.equal(createWardrobe(pet).kind(), 'any')

    pet.life.setAvatar!('/art/hakimi/avatars/classic.webp')
    assert.equal(readSheet(pet).presetKey, 'hakimi')
    assert.equal(createWardrobe(pet).kind(), 'hakimi')
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await hub.shutdown()
  }
})

test('B2: Hakimi switches to whale avatar -> export -> import preserves whale roomStyle, wardrobe.kind()=whale, and avatar', async () => {
  const srcHub = makeHub(tmp())
  const dstHub = makeHub(tmp())
  try {
    const a = srcHub.pet('main')
    await a.life.hatch({ species: 'hakimi', name: '哈基米', userName: '阿明' })
    assert.equal(createWardrobe(a).kind(), 'hakimi')

    a.life.setAvatar!('/art/avatars/classic.webp')
    assert.equal(a.life.profile()?.roomStyle, 'dafeifish')
    assert.equal(createWardrobe(a).kind(), 'whale')

    const backup = exportPetBackup(a)
    assert.equal(backup.pet.roomStyle, 'dafeifish')
    assert.equal(backup.pet.profile.roomStyle, 'dafeifish')
    assert.equal(backup.pet.profile.avatar, '/art/avatars/classic.webp')

    const b = dstHub.pet('main')
    await importPetBackup(dstHub, b, backup)
    assert.equal(createWardrobe(b).kind(), 'whale')
    assert.equal(b.life.profile()?.roomStyle, 'dafeifish')
    assert.equal(b.life.profile()?.avatar, '/art/avatars/classic.webp')

    // Legacy backup without explicit roomStyle: avatar path MUST win over species='hakimi'
    const legacyBackup = structuredClone(backup)
    delete legacyBackup.pet.roomStyle
    delete legacyBackup.pet.profile.roomStyle
    const cRes = await importPetBackup(dstHub, b, legacyBackup, { createNew: true })
    const c = dstHub.pet(cRes.petId)
    assert.equal(createWardrobe(c).kind(), 'whale')
    assert.equal(c.life.profile()?.roomStyle, 'dafeifish')
    assert.equal(c.life.profile()?.avatar, '/art/avatars/classic.webp')
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})

test('B2: Turning room OFF (roomStyle=none) persists across app restart', async () => {
  const home = tmp()
  let hub = makeHub(home)
  try {
    const pet = hub.pet('main')
    await pet.life.hatch({ species: 'dafeifish', name: '大肥鱼', userName: '阿明' })
    assert.equal(createWardrobe(pet).kind(), 'whale')

    pet.life.setAvatar!('✨')
    assert.equal(pet.life.profile()?.roomStyle, 'none')
    assert.equal(readSheet(pet).roomStyle, 'none')
    assert.equal(createWardrobe(pet).kind(), 'any')

    await new Promise((r) => setTimeout(r, 20))
    await hub.shutdown()

    hub = makeHub(home)
    const reopened = hub.pet('main')
    assert.equal(reopened.life.profile()?.roomStyle, 'none')
    assert.equal(readSheet(reopened).roomStyle, 'none')
    assert.equal(createWardrobe(reopened).kind(), 'any')
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await hub.shutdown()
  }
})

test('B2: HTTP POST /api/onboarding/import forwards roomStyle and PUT /api/avatar supports roomStyle', async () => {
  const hub = makeHub(tmp())
  const srv = await startServer(hub, { port: 0, host: '127.0.0.1' })
  const base = `http://127.0.0.1:${srv.port}`
  try {
    // 1. POST /api/onboarding/import with roomStyle: 'hakimi'
    const res1 = await fetch(`${base}/api/onboarding/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        persona: '你是「星见遥」，一位温柔的占星师。',
        roomStyle: 'hakimi',
      }),
    })
    assert.equal(res1.status, 200)
    const body1 = (await res1.json()) as any
    assert.equal(body1.profile.roomStyle, 'hakimi')
    assert.equal(createWardrobe(hub.pet('main')).kind(), 'hakimi')

    // 2. PUT /api/avatar with roomStyle: 'none' turns room OFF
    const resOff = await fetch(`${base}/api/avatar`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomStyle: 'none' }),
    })
    assert.equal(resOff.status, 200)
    const bodyOff = (await resOff.json()) as any
    assert.equal(bodyOff.roomStyle, 'none')
    assert.equal(createWardrobe(hub.pet('main')).kind(), 'any')

    // 3. Create a second pet and POST /api/onboarding/import with roomStyle: 'none' on whale persona
    const pet2 = await hub.pets.create()
    const res2 = await fetch(`${base}/api/onboarding/import?pet=${pet2.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        persona: '你是大肥鱼，一只爱吃海苔的小鲸鱼女孩。',
        roomStyle: 'none',
      }),
    })
    assert.equal(res2.status, 200)
    const body2 = (await res2.json()) as any
    assert.equal(body2.profile.roomStyle, 'none')
    assert.equal(createWardrobe(hub.pet(pet2.id)).kind(), 'any')
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srv.close()
    await hub.shutdown()
  }
})
