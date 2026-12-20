import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent, type CoreAgent } from '../../src/core/agent.ts'
import { exportPetBackup, importPetBackup } from '../../src/core/backup.ts'
import { createConfig, defaultConfig } from '../../src/core/config.ts'
import { createHub, type CoreHub, type PetHandle } from '../../src/core/hub.ts'
import { startServer } from '../../src/core/server.ts'
import { createLife } from '../../src/life/index.ts'
import { createMemory } from '../../src/memory/index.ts'
import { createTools } from '../../src/tools/index.ts'
import type { App, WireEvent } from '../../src/types.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'of-backup-'))

function makeHub(home: string): CoreHub {
  const hub = createHub(home, {
    quiet: true,
    makePet({ dir, petId, config }): PetHandle {
      const app = createBaseApp(dir, { quiet: true, config, petId }) as App
      app.tools = createTools(app)
      const mem = createMemory(app)
      app.memory = mem
      app.life = createLife(app)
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

test('1. defaultConfig().server.lan defaults to false while preserving saved true', () => {
  const freshHome = tmp()
  assert.equal(defaultConfig(freshHome).server.lan, false)
  assert.equal(createConfig(freshHome).get().server.lan, false)

  const existingHome = tmp()
  writeFileSync(join(existingHome, 'config.json'), JSON.stringify({ server: { port: 5210, lan: true } }))
  assert.equal(createConfig(existingHome).get().server.lan, true)
})

test('2. exportPetBackup -> importPetBackup roundtrip, deduplication, createNew, and validation', async () => {
  const srcHub = makeHub(tmp())
  const dstHub = makeHub(tmp())
  try {
    const src = srcHub.pet('main')
    src.config.patch({ provider: { apiKey: 'sk-super-secret-999999' } })

    // Unhatched pet refuses export with clear message
    assert.throws(() => exportPetBackup(src), /还没有孵化/)

    // Hatch, edit persona verbatim, set lang/knowledge, add memories and bubbles
    await src.life.hatch({ name: '海盐团子', species: 'dafeifish', userName: '小鱼干', lang: 'en', knowledge: 'ai' })
    const customPersona = 'You are Sea Salt Dumpling.\nKeep every line verbatim — even 123 & special symbols!'
    src.life.editPersona(customPersona)
    src.life.setAvatar?.('/art/avatars/whale.webp')
    const mem1 = src.memory.add({ kind: 'preference', text: 'Loves iced oolong tea', importance: 8, pinned: true })
    src.db.prepare('UPDATE mem_item SET slot = ? WHERE id = ?').run('drink.fav', mem1.id)
    src.memory.add({ kind: 'promise', text: 'Watch meteor shower together', importance: 9, eventAt: 1_760_000_000_000 })
    const oldMem = src.memory.add({ kind: 'event', text: 'Superseded old memory', importance: 3 })
    src.db.prepare('UPDATE mem_item SET superseded_by = ? WHERE id = ?').run(mem1.id, oldMem.id)

    const ins = src.db.prepare(
      'INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id, proactive, client_id, consumed, thinking, activity_id, care, via) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    ins.run('b1', 'user', 'Good morning!', '[]', null, 1_700_000_001_000, 't1', 0, null, 1, null, null, null, null)
    ins.run('b2', 'pet', 'Morning! Ready for tea?', '[]', 'hug', 1_700_000_002_000, 't1', 0, null, 1, 'secret thought', null, null, null)
    ins.run('b3', 'user', '   ', '[]', null, 1_700_000_003_000, 't2', 0, null, 1, null, null, null, null) // empty text must be skipped

    const backup = exportPetBackup(src)
    assert.equal(backup.format, 'openfish-save-v1')
    assert.equal(typeof backup.exportedAt, 'number')
    assert.equal(typeof backup.appVersion, 'string')
    assert.equal(backup.pet.profile.name, '海盐团子')
    assert.equal(backup.pet.profile.avatar, '/art/avatars/whale.webp')
    assert.equal(backup.pet.persona, customPersona)
    assert.equal(backup.pet.lang, 'en')
    assert.equal(backup.pet.knowledge, 'ai')
    assert.equal(backup.memories.length, 2)
    assert.ok(backup.memories.some((m) => m.text === 'Loves iced oolong tea' && m.slot === 'drink.fav' && m.pinned === true))
    assert.ok(!backup.memories.some((m) => m.text === 'Superseded old memory'))
    assert.deepEqual(backup.messages, [
      { role: 'user', text: 'Good morning!', ts: 1_700_000_001_000 },
      { role: 'assistant', text: 'Morning! Ready for tea?', ts: 1_700_000_002_000, sticker: 'hug' },
    ])
    // Ensure no API key leaked anywhere in serialized backup
    assert.ok(!JSON.stringify(backup).includes('sk-super-secret-999999'))

    // Import into dstHub's main pet
    const events: WireEvent[] = []
    const off = dstHub.on((e) => events.push(e))
    const dstMain = dstHub.pet('main')
    const r1 = await importPetBackup(dstHub, dstMain, backup)
    off()

    assert.equal(r1.petId, 'main')
    assert.equal(r1.profile.name, '海盐团子')
    assert.equal(r1.profile.userName, '小鱼干')
    assert.equal(r1.profile.avatar, '/art/avatars/whale.webp')
    assert.equal(r1.importedMemories, 2)
    assert.equal(r1.importedMessages, 2)
    assert.equal(dstMain.config.get().onboarded, true)
    assert.equal(dstMain.life.lang?.(), 'en')
    assert.equal(dstMain.life.knowledge?.(), 'ai')
    assert.equal(dstMain.life.persona(), customPersona)
    assert.equal(dstMain.life.profile()?.tagline, backup.pet.profile.tagline)

    const hist = (dstMain.agent as CoreAgent).history(undefined, 50)
    assert.equal(hist.length, 2)
    assert.equal(hist[0].role, 'user')
    assert.equal(hist[0].text, 'Good morning!')
    assert.equal(hist[1].role, 'pet')
    assert.equal(hist[1].text, 'Morning! Ready for tea?')
    assert.equal(hist[1].sticker, 'hug')

    assert.ok(events.some((e) => e.type === 'pets'))
    assert.ok(events.some((e) => e.type === 'status'))
    assert.ok(events.some((e) => e.type === 'memory'))

    // Re-importing the exact same backup must not crash or duplicate memories/messages
    const r2 = await importPetBackup(dstHub, dstMain, backup)
    assert.equal(r2.importedMemories, 0)
    assert.equal(r2.importedMessages, 0)
    assert.equal((dstMain.agent as CoreAgent).history(undefined, 50).length, 2)
    assert.equal(dstMain.memory.list().filter((m) => !m.supersededBy).length, 2)

    // Importing with createNew creates a separate pet
    const r3 = await importPetBackup(dstHub, dstMain, backup, { createNew: true })
    assert.notEqual(r3.petId, 'main')
    assert.equal(r3.importedMemories, 2)
    assert.equal(r3.importedMessages, 2)
    const created = dstHub.pet(r3.petId)
    assert.equal(created.life.persona(), customPersona)
    assert.equal(created.life.profile()?.name, '海盐团子')

    // Rejects invalid backup formats cleanly
    for (const bad of [null, 'nope', {}, { format: 'wrong', pet: { profile: { name: 'a' }, persona: 'p' } }, { format: 'openfish-save-v1', pet: { profile: { name: '' }, persona: 'p' } }, { format: 'openfish-save-v1', pet: { profile: { name: 'a' }, persona: 123 } }]) {
      await assert.rejects(() => importPetBackup(dstHub, dstMain, bad), /不是有效的 OpenFish 存档文件/)
    }
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})

test('3. HTTP routes GET /api/backup and POST /api/backup/import', async () => {
  const hub = makeHub(tmp())
  const srv = await startServer(hub, { port: 0, host: '127.0.0.1' })
  const base = `http://127.0.0.1:${srv.port}`
  try {
    // Unhatched -> 400
    const unhatched = await fetch(`${base}/api/backup`)
    assert.equal(unhatched.status, 400)

    const main = hub.pet('main')
    await main.life.hatch({ name: '云朵鲸', species: 'dafeifish', userName: '阿明' })
    main.life.editPersona('我是云朵鲸，保持原样。')
    main.memory.add({ kind: 'profile', text: '阿明住在杭州', importance: 7 })

    const expRes = await fetch(`${base}/api/backup`)
    assert.equal(expRes.status, 200)
    const backup = (await expRes.json()) as any
    assert.equal(backup.format, 'openfish-save-v1')
    assert.equal(backup.pet.profile.name, '云朵鲸')

    const impRes = await fetch(`${base}/api/backup/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ backup, createNew: true }),
    })
    assert.equal(impRes.status, 200)
    const imported = (await impRes.json()) as any
    assert.notEqual(imported.petId, 'main')
    assert.equal(imported.profile.name, '云朵鲸')
    assert.equal(imported.importedMemories, 1)

    const badRes = await fetch(`${base}/api/backup/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ backup: { format: 'bad' } }),
    })
    assert.equal(badRes.status, 400)
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srv.close()
    await hub.shutdown()
  }
})
