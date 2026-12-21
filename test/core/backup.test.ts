import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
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
import { Store } from '../../src/memory/store.ts'
import { createContext } from '../../src/core/context.ts'
import { hideArchiveRows, rowsAfter } from '../../src/memory/archive.ts'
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

test('4. Full memory restoration (501 & 2,001 memories) with metadata preservation, FTS search, and disk restart check', async () => {
  const srcHome = tmp()
  const dstHome = tmp()
  const srcHub = makeHub(srcHome)
  let dstHub = makeHub(dstHome)
  try {
    const src = srcHub.pet('main')
    await src.life.hatch({ name: '记忆鲸', species: 'dafeifish', userName: '林深' })
    src.life.editPersona('我是记忆鲸，记得每一条往事。')

    // Insert 501 distinct memories first (crosses the old 500 cap) with distinct metadata
    const insMem = src.db.prepare(
      `INSERT INTO mem_item(id, kind, text, slot, importance, confidence, created_at, updated_at, event_at, pinned, source)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    )
    const baseTs = 1_700_000_000_000
    for (let i = 0; i < 501; i++) {
      const id = `m501_${i}`
      const createdAt = baseTs + i * 1000
      const updatedAt = createdAt + 500
      const eventAt = i % 5 === 0 ? createdAt + 86_400_000 : null
      const pinned = i === 0 || i === 500 ? 1 : 0
      const slot = i === 500 ? 'milestone.501' : ''
      const confidence = i === 500 ? 0.77 : 0.91
      insMem.run(id, i % 2 === 0 ? 'event' : 'preference', `记忆条目编号-${i}-海风星光`, slot, (i % 10) + 1, confidence, createdAt, updatedAt, eventAt, pinned, '[]')
    }

    const backup501 = exportPetBackup(src)
    assert.equal(backup501.memories.length, 501)

    const dstMain = dstHub.pet('main')
    const res501 = await importPetBackup(dstHub, dstMain, backup501)
    assert.equal(res501.importedMemories, 501)
    assert.equal(res501.duplicateMemories, 0)
    assert.equal(res501.skippedMemories, 0)
    assert.equal(res501.failedMemories, 0)

    const restored501 = dstMain.memory.list().filter((m) => !m.supersededBy)
    assert.equal(restored501.length, 501)
    const last501 = restored501.find((m) => m.text === '记忆条目编号-500-海风星光')
    assert.ok(last501, '501st memory must not be truncated')
    assert.equal(last501!.pinned, true)
    assert.equal(last501!.confidence, 0.77)
    assert.equal(last501!.createdAt, baseTs + 500 * 1000)
    assert.equal(last501!.updatedAt, baseTs + 500 * 1000 + 500)
    assert.equal(last501!.eventAt, baseTs + 500 * 1000 + 86_400_000)
    const slotRow = dstMain.db.prepare('SELECT slot FROM mem_item WHERE id = ?').get(last501!.id) as { slot: string } | undefined
    assert.equal(slotRow?.slot, 'milestone.501')

    // FTS search must find the restored 501st memory immediately
    const searchHits = dstMain.memory.list('记忆条目编号-500')
    assert.ok(searchHits.some((m) => m.text === '记忆条目编号-500-海风星光'), 'restored memory must be FTS-searchable')

    // Now test 2,001 distinct memories (including duplicates & invalid entries for accounting)
    const bigBackup = {
      ...backup501,
      memories: [
        ...Array.from({ length: 2001 }, (_, i) => ({
          kind: (i % 2 === 0 ? 'event' : 'profile') as 'event' | 'profile',
          text: `超长记忆-${i}-珊瑚礁`,
          importance: (i % 10) + 1,
          confidence: 0.85,
          pinned: i === 2000,
          ...(i === 2000 ? { slot: 'deep.2001', eventAt: baseTs + 9_999_000 } : {}),
          createdAt: baseTs + i * 100,
          updatedAt: baseTs + i * 100 + 50,
        })),
        { kind: 'event' as const, text: '超长记忆-0-珊瑚礁', importance: 5 }, // duplicate within backup
        { kind: 'event' as const, text: '   ', importance: 5 }, // empty -> skipped
      ],
    }

    const res2001 = await importPetBackup(dstHub, dstMain, bigBackup, { createNew: true })
    assert.equal(res2001.importedMemories, 2001)
    assert.equal(res2001.duplicateMemories, 1)
    assert.equal(res2001.skippedMemories, 1)
    assert.equal(res2001.failedMemories, 0)
    assert.equal(
      (res2001.importedMemories ?? 0) + (res2001.duplicateMemories ?? 0) + (res2001.skippedMemories ?? 0),
      bigBackup.memories.length,
    )

    const newPetId = res2001.petId
    const newPet = dstHub.pet(newPetId)
    assert.equal(newPet.memory.list().filter((m) => !m.supersededBy).length, 2001)

    // Restart check: shut down dstHub and reopen from disk
    await new Promise((r) => setTimeout(r, 20))
    await dstHub.shutdown()
    dstHub = makeHub(dstHome)
    const reopened = dstHub.pet(newPetId)
    assert.equal(reopened.life.profile()?.name, '记忆鲸')
    assert.equal(reopened.life.persona(), '我是记忆鲸，记得每一条往事。')
    const reopenedMems = reopened.memory.list().filter((m) => !m.supersededBy)
    assert.equal(reopenedMems.length, 2001)
    const m2000 = reopenedMems.find((m) => m.text === '超长记忆-2000-珊瑚礁')
    assert.ok(m2000)
    assert.equal(m2000!.pinned, true)
    assert.equal(m2000!.createdAt, baseTs + 2000 * 100)
    assert.equal(m2000!.updatedAt, baseTs + 2000 * 100 + 50)
    assert.equal(m2000!.eventAt, baseTs + 9_999_000)
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})

test('5. Atomic rollback on mid-memory failure and last-bubble failure leaves original state untouched', async () => {
  const srcHub = makeHub(tmp())
  const dstHub = makeHub(tmp())
  try {
    const src = srcHub.pet('main')
    await src.life.hatch({ name: '新角色', species: 'hakimi', userName: '新主人', lang: 'en', knowledge: 'ai' })
    src.life.editPersona('New imported persona')
    src.memory.add({ kind: 'event', text: 'new-mem-1', importance: 7 })
    src.memory.add({ kind: 'event', text: 'new-mem-2-boom', importance: 7 })
    src.memory.add({ kind: 'event', text: 'new-mem-3', importance: 7 })
    const ins = src.db.prepare(
      'INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id, proactive, client_id, consumed, thinking, activity_id, care, via) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    ins.run('sb1', 'user', 'hello-1', '[]', null, 1_700_000_001_000, 't1', 0, null, 1, null, null, null, null)
    ins.run('sb2', 'pet', 'hello-2-boom', '[]', null, 1_700_000_002_000, 't1', 0, null, 1, null, null, null, null)
    const backup = exportPetBackup(src)

    // Prepare destination pet with known original state
    const dst = dstHub.pet('main')
    await dst.life.hatch({ name: '原角色', species: 'dafeifish', userName: '原主人', lang: 'zh-CN', knowledge: 'normal' })
    dst.life.editPersona('Original untouched persona')
    dst.memory.add({ kind: 'profile', text: 'orig-mem', importance: 8 })
    dst.db.prepare(
      'INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id, proactive, client_id, consumed, thinking, activity_id, care, via) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run('ob1', 'user', 'orig-bubble', '[]', null, 1_699_000_000_000, 't0', 0, null, 1, null, null, null, null)

    const snapshot = () => ({
      name: dst.life.profile()?.name,
      persona: dst.life.persona(),
      lang: dst.life.lang?.(),
      knowledge: dst.life.knowledge?.(),
      mems: dst.memory.list().filter((m) => !m.supersededBy).map((m) => m.text),
      bubbles: (dst.db.prepare('SELECT text FROM bubbles ORDER BY ts').all() as { text: string }[]).map((r) => r.text),
    })
    const before = snapshot()

    // Case A: Mid-memory write failure via SQLite trigger on mem_item
    dst.db.exec(`
      CREATE TRIGGER fail_mid_mem BEFORE INSERT ON mem_item
      WHEN NEW.text = 'new-mem-2-boom'
      BEGIN SELECT RAISE(ABORT, 'simulated_mid_memory_failure'); END;
    `)
    const eventsA: WireEvent[] = []
    const offA = dstHub.on((e) => eventsA.push(e))
    await assert.rejects(() => importPetBackup(dstHub, dst, backup), /simulated_mid_memory_failure/)
    offA()
    dst.db.exec('DROP TRIGGER fail_mid_mem')

    assert.deepEqual(snapshot(), before, 'mid-memory failure must roll back profile, persona, lang, knowledge, memories, and bubbles')
    assert.equal(eventsA.filter((e) => e.type === 'memory' || e.type === 'status' || e.type === 'pets').length, 0)

    // Case B: Last-bubble write failure via SQLite trigger on bubbles
    dst.db.exec(`
      CREATE TRIGGER fail_last_bubble BEFORE INSERT ON bubbles
      WHEN NEW.text = 'hello-2-boom'
      BEGIN SELECT RAISE(ABORT, 'simulated_last_bubble_failure'); END;
    `)
    const eventsB: WireEvent[] = []
    const offB = dstHub.on((e) => eventsB.push(e))
    await assert.rejects(() => importPetBackup(dstHub, dst, backup), /simulated_last_bubble_failure/)
    offB()
    dst.db.exec('DROP TRIGGER fail_last_bubble')

    assert.deepEqual(snapshot(), before, 'last-bubble failure must roll back ALL changes including memories written earlier')
    assert.equal(eventsB.filter((e) => e.type === 'memory' || e.type === 'status' || e.type === 'pets').length, 0)
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})

test('6. createNew: true failing mid-import cleans up orphan pet from hub and disk', async () => {
  const srcHub = makeHub(tmp())
  const dstHome = tmp()
  const dstHub = makeHub(dstHome)
  try {
    const src = srcHub.pet('main')
    await src.life.hatch({ name: '测试鱼', species: 'dafeifish', userName: '阿明' })
    src.memory.add({ kind: 'event', text: 'boom-trigger', importance: 7 })
    const backup = exportPetBackup(src)

    const dstMain = dstHub.pet('main')
    await dstMain.life.hatch({ name: '主鱼', species: 'dafeifish', userName: '阿明' })
    const petsBefore = dstHub.pets.list().map((p) => p.id)

    // Wrap hub.pets.create so the newly created pet has a failing trigger on mem_item
    const origCreate = dstHub.pets.create.bind(dstHub.pets)
    let createdId = ''
    const patchedHub = {
      ...dstHub,
      pets: {
        ...dstHub.pets,
        async create() {
          const summary = await origCreate()
          createdId = summary.id
          const app = dstHub.pet(summary.id)
          app.db.exec(`
            CREATE TRIGGER fail_new_pet_mem BEFORE INSERT ON mem_item
            WHEN NEW.text = 'boom-trigger'
            BEGIN SELECT RAISE(ABORT, 'simulated_create_new_failure'); END;
          `)
          return summary
        },
      },
    }

    await assert.rejects(() => importPetBackup(patchedHub, dstMain, backup, { createNew: true }), /simulated_create_new_failure/)
    assert.ok(createdId, 'create() should have been invoked')
    assert.deepEqual(dstHub.pets.list().map((p) => p.id), petsBefore, 'failed createNew must leave zero orphan pet in hub.pets.list()')
    assert.equal(existsSync(join(dstHome, 'pets', createdId)), false, 'failed createNew must leave zero orphan pet dir on disk')
    const petsDir = join(dstHome, 'pets')
    if (existsSync(petsDir)) {
      assert.equal(readdirSync(petsDir).includes(createdId), false)
    }
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})

test('7. Pre-validation rejects oversized/invalid payloads before any writes (unit & HTTP 413)', async () => {
  const hub = makeHub(tmp())
  const srv = await startServer(hub, { port: 0, host: '127.0.0.1' })
  const base = `http://127.0.0.1:${srv.port}`
  try {
    const main = hub.pet('main')
    await main.life.hatch({ name: '稳如泰山', species: 'dafeifish', userName: '阿明' })
    main.life.editPersona('Untouched persona')
    const petsBefore = hub.pets.list().map((p) => p.id)

    // Invalid memories/messages types & over-limit counts must fail BEFORE creating a new pet
    const badPayloads: unknown[] = [
      { format: 'openfish-save-v1', pet: { profile: { name: 'A' }, persona: 'P' }, memories: 'not-array' },
      { format: 'openfish-save-v1', pet: { profile: { name: 'A' }, persona: 'P' }, messages: 'not-array' },
      {
        format: 'openfish-save-v1',
        pet: { profile: { name: 'A' }, persona: 'P', syncId: 'bad sync id with spaces / <script>' },
        memories: [],
        messages: [],
      },
      {
        format: 'openfish-save-v1',
        pet: { profile: { name: 'A' }, persona: 'P' },
        memories: Array.from({ length: 20_001 }, (_, i) => ({ kind: 'event', text: `m${i}`, importance: 5 })),
        messages: [],
      },
      {
        format: 'openfish-save-v1',
        pet: { profile: { name: 'A' }, persona: 'P' },
        memories: [],
        messages: Array.from({ length: 5_001 }, (_, i) => ({ role: 'user', text: `b${i}`, ts: i })),
      },
    ]
    for (const bad of badPayloads) {
      await assert.rejects(() => importPetBackup(hub, main, bad, { createNew: true }))
    }
    assert.deepEqual(hub.pets.list().map((p) => p.id), petsBefore, 'pre-validation failure must not create any pet')
    assert.equal(main.life.profile()?.name, '稳如泰山')

    // HTTP oversized payload (> 5MB) -> 413 and zero writes
    const hugeText = 'x'.repeat(5_100_000)
    const res413 = await fetch(`${base}/api/backup/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        backup: { format: 'openfish-save-v1', pet: { profile: { name: 'Huge' }, persona: hugeText }, memories: [], messages: [] },
        createNew: true,
      }),
    })
    assert.equal(res413.status, 413)
    assert.deepEqual(hub.pets.list().map((p) => p.id), petsBefore)
    assert.equal(main.life.profile()?.name, '稳如泰山')
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srv.close()
    await hub.shutdown()
  }
})

test('8. Cross-device syncId stability on export, preservation on import, and legacy v1 compatibility', async () => {
  const srcHub = makeHub(tmp())
  const dstHub = makeHub(tmp())
  try {
    const src = srcHub.pet('main')
    await src.life.hatch({ name: '同步鲸', species: 'dafeifish', userName: '小鱼' })
    const exp1 = exportPetBackup(src)
    const exp2 = exportPetBackup(src)

    assert.equal(typeof exp1.pet.syncId, 'string')
    assert.ok(exp1.pet.syncId!.length >= 8)
    assert.equal(exp1.pet.syncId, exp2.pet.syncId, 'repeated exports must return the exact same syncId')

    // Importing preserves syncId
    const dstMain = dstHub.pet('main')
    const imp = await importPetBackup(dstHub, dstMain, exp1)
    assert.equal(imp.syncId, exp1.pet.syncId)
    assert.equal(exportPetBackup(dstMain).pet.syncId, exp1.pet.syncId)

    // Legacy v1 save without syncId remains 100% readable and keeps existing/generated syncId
    const legacy = structuredClone(exp1)
    delete legacy.pet.syncId
    const impLegacy = await importPetBackup(dstHub, dstMain, legacy)
    assert.equal(impLegacy.syncId, exp1.pet.syncId, 'importing legacy save without syncId keeps existing target syncId')

    // Legacy v1 save into brand-new pet generates a valid syncId
    const impLegacyNew = await importPetBackup(dstHub, dstMain, legacy, { createNew: true })
    assert.equal(typeof impLegacyNew.syncId, 'string')
    assert.ok(impLegacyNew.syncId!.length >= 8)
    assert.equal(exportPetBackup(dstHub.pet(impLegacyNew.petId)).pet.syncId, impLegacyNew.syncId)
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})

test('9. B1: Imported backup chat messages are searchable in archive, deduped on re-import, excluded from LLM context & extractor, and obey hideArchiveRows', async () => {
  const srcHub = makeHub(tmp())
  const dstHub = makeHub(tmp())
  try {
    const src = srcHub.pet('main')
    await src.life.hatch({ name: '甜点鲸', species: 'dafeifish', userName: '小鱼' })
    const ins = src.db.prepare(
      'INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id, proactive, client_id, consumed, thinking, activity_id, care, via) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    ins.run('m1', 'user', '昨晚我们一起吃了月桂摩卡桂花糕，超级好吃！', '[]', null, 1_710_000_001_000, 't1', 0, null, 1, null, null, null, null)
    ins.run('m2', 'pet', '我也最喜欢那家的月桂摩卡桂花糕啦', '[]', null, 1_710_000_002_000, 't1', 0, null, 1, null, null, null, null)

    const backup = exportPetBackup(src)
    const dst = dstHub.pet('main')
    await importPetBackup(dstHub, dst, backup)

    // 1. agent.history() has the imported messages
    const hist = (dst.agent as CoreAgent).history(undefined, 50)
    assert.equal(hist.length, 2)
    assert.ok(hist.some((m) => m.text.includes('月桂摩卡桂花糕')))

    // 2. archive table has the imported rows with turn_id='backup' and llm_json IS NULL
    const archRows = dst.db.prepare("SELECT id, turn_id, role, text, llm_json, hidden FROM archive WHERE turn_id = 'backup' ORDER BY seq").all() as {
      id: string; turn_id: string; role: string; text: string; llm_json: string | null; hidden: number
    }[]
    assert.equal(archRows.length, 2)
    assert.equal(archRows[0].role, 'user')
    assert.equal(archRows[1].role, 'assistant')
    assert.equal(archRows[0].llm_json, null)
    assert.equal(archRows[1].llm_json, null)

    // 3. memory.searchArchive finds imported chat messages
    const hits1 = dst.memory.searchArchive('月桂摩卡桂花糕')
    assert.equal(hits1.length, 2)
    const userHit = dst.memory.searchArchive('昨晚我们一起吃了月桂摩卡桂花糕')
    assert.ok(userHit.length >= 1)
    assert.ok(userHit[0].text.includes('月桂摩卡桂花糕'))

    // 4. Re-importing the exact same backup must NOT duplicate archive rows or search hits
    await importPetBackup(dstHub, dst, backup)
    const archRowsAfterReimport = dst.db.prepare("SELECT id FROM archive WHERE turn_id = 'backup'").all() as { id: string }[]
    assert.equal(archRowsAfterReimport.length, 2)
    const hits2 = dst.memory.searchArchive('月桂摩卡桂花糕')
    assert.equal(hits2.length, 2)

    // 5. Context must NEVER load imported backup archive rows into LLM messages or crash JSON.parse
    const ctx = createContext(dst)
    assert.deepEqual(ctx.messages(), [])
    assert.equal(ctx.rows().length, 0)

    // 6. Extractor's rowsAfter() must skip turn_id='backup' rows
    assert.deepEqual(rowsAfter(dst, 0, 999999, 100), [])

    // 7. hideArchiveRows() hides imported backup rows from searchArchive()
    const store = new Store(dst.db)
    hideArchiveRows(dst, store, archRows.map((r) => r.id))
    const hitsAfterHide = dst.memory.searchArchive('月桂摩卡桂花糕')
    assert.equal(hitsAfterHide.length, 0)
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})
