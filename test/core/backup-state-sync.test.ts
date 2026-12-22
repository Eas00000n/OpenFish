import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { exportPetBackup, importPetBackup } from '../../src/core/backup.ts'
import { createHub, type CoreHub, type PetHandle } from '../../src/core/hub.ts'
import { createLife } from '../../src/life/index.ts'
import { createMemory } from '../../src/memory/index.ts'
import { createTools } from '../../src/tools/index.ts'
import type { App, OpenFishPetBackup, WireEvent } from '../../src/types.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'of-backup-state-'))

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

function readStateKv(app: App): Record<string, unknown> | null {
  const row = app.db.prepare("SELECT v FROM life_kv WHERE k = 'state'").get() as { v: string } | undefined
  return row ? (JSON.parse(row.v) as Record<string, unknown>) : null
}

test('Issue #36: Android-style backup with pet.state restores affection=100, body().closeness=100, and survives createLife() restart', async () => {
  const home = tmp()
  let hub = makeHub(home)
  try {
    const androidBackup: OpenFishPetBackup = {
      format: 'openfish-save-v1',
      exportedAt: 1_760_000_000_000,
      appVersion: '0.1.0-android',
      pet: {
        profile: {
          name: '大肥鱼',
          species: '大肥鱼',
          avatar: '/art/avatar.webp',
          tagline: '爱吃海苔的大肥鱼',
          userName: '小鱼干',
          bornAt: 1_750_000_000_000,
          roomStyle: 'dafeifish',
        },
        persona: '你是大肥鱼，已经和主人很亲近了。',
        roomStyle: 'dafeifish',
        lang: 'zh-CN',
        state: {
          affection: 100,
          closeness: 100,
          fullness: 88,
          energy: 76,
          moodScore: 1.5,
          lastUserTs: 1_759_999_000_000,
          lastPetTs: 1_759_999_500_000,
        },
      },
      memories: [{ kind: 'relationship', text: '我们已经认识很久了', importance: 9 }],
      messages: [{ role: 'user', text: '贴贴', ts: 1_759_999_000_000 }],
    }

    const events: WireEvent[] = []
    const off = hub.on((e) => events.push(e))
    const target = hub.pet('main')
    await importPetBackup(hub, target, androidBackup)
    off()

    // Immediate in-memory reflection
    assert.equal(target.life.status().affection, 100)
    assert.equal(target.life.body?.().closeness, 100)
    assert.ok(events.some((e) => e.type === 'status' && e.status.affection === 100))

    // Persisted in SQLite life_kv('state')
    const saved = readStateKv(target)
    assert.ok(saved)
    assert.equal(saved!.affection, 100)
    assert.equal(saved!.mood, 15)
    assert.equal(saved!.lastUserTs, 1_759_999_000_000)
    assert.equal(saved!.lastPetTs, 1_759_999_500_000)

    // Survives a fresh createLife() instance on the same DB
    const freshLife = createLife(target)
    assert.equal(freshLife.status().affection, 100)
    assert.equal(freshLife.body?.().closeness, 100)
    freshLife.stop()

    // Also works when importing with createNew: true
    const createdRes = await importPetBackup(hub, target, androidBackup, { createNew: true })
    const createdPet = hub.pet(createdRes.petId)
    assert.equal(createdPet.life.status().affection, 100)
    assert.equal(createdPet.life.body?.().closeness, 100)

    // Survives full hub shutdown and reopen from disk
    await new Promise((r) => setTimeout(r, 20))
    await hub.shutdown()
    hub = makeHub(home)
    const reopenedMain = hub.pet('main')
    assert.equal(reopenedMain.life.status().affection, 100)
    assert.equal(reopenedMain.life.body?.().closeness, 100)
    const reopenedCreated = hub.pet(createdRes.petId)
    assert.equal(reopenedCreated.life.status().affection, 100)
    assert.equal(reopenedCreated.life.body?.().closeness, 100)
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await hub.shutdown()
  }
})

test('Issue #36: Server exportPetBackup -> importPetBackup roundtrip preserves affection, lastUserTs, lastPetTs, and moodScore', async () => {
  const srcHub = makeHub(tmp())
  const dstHub = makeHub(tmp())
  try {
    const src = srcHub.pet('main')
    await src.life.hatch({ name: '圆滚滚', species: 'dafeifish', userName: '阿明' })
    src.life.restoreState?.({
      affection: 92,
      moodScore: 1.25,
      lastUserTs: 1_760_123_456_000,
      lastPetTs: 1_760_123_499_000,
    })

    const backup = exportPetBackup(src)
    assert.ok(backup.pet.state)
    assert.equal(backup.pet.state!.affection, 92)
    assert.equal(backup.pet.state!.closeness, 92)
    assert.equal(backup.pet.state!.moodScore, 1.25)
    assert.equal(backup.pet.state!.lastUserTs, 1_760_123_456_000)
    assert.equal(backup.pet.state!.lastPetTs, 1_760_123_499_000)
    assert.equal(typeof backup.pet.state!.fullness, 'number')
    assert.equal(typeof backup.pet.state!.energy, 'number')

    // Overwrite an existing hatched pet with lower affection
    const dst = dstHub.pet('main')
    await dst.life.hatch({ name: '旧鱼', species: 'dafeifish', userName: '旧主人' })
    assert.notEqual(dst.life.status().affection, 92)

    await importPetBackup(dstHub, dst, backup)
    assert.equal(dst.life.status().affection, 92)
    assert.equal(dst.life.body?.().closeness, 92)

    const reExported = exportPetBackup(dst)
    assert.equal(reExported.pet.state?.affection, 92)
    assert.equal(reExported.pet.state?.closeness, 92)
    assert.equal(reExported.pet.state?.moodScore, 1.25)
    assert.equal(reExported.pet.state?.lastUserTs, 1_760_123_456_000)
    assert.equal(reExported.pet.state?.lastPetTs, 1_760_123_499_000)
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await srcHub.shutdown()
    await dstHub.shutdown()
  }
})

test('Issue #36: Legacy openfish-save-v1 backup without pet.state imports cleanly', async () => {
  const hub = makeHub(tmp())
  try {
    const legacyBackup: OpenFishPetBackup = {
      format: 'openfish-save-v1',
      exportedAt: 1_750_000_000_000,
      appVersion: '0.0.9',
      pet: {
        profile: {
          name: '老存档鱼',
          species: '大肥鱼',
          avatar: '/art/avatar.webp',
          tagline: '旧版本存档',
          userName: '阿明',
          bornAt: 1_740_000_000_000,
        },
        persona: '我是旧版本存档里的大肥鱼。',
      },
      memories: [{ kind: 'profile', text: '旧记忆', importance: 7 }],
      messages: [],
    }

    const dst = hub.pet('main')
    const res = await importPetBackup(hub, dst, legacyBackup)
    assert.equal(res.profile.name, '老存档鱼')
    assert.equal(res.importedMemories, 1)
    assert.equal(typeof dst.life.status().affection, 'number')
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await hub.shutdown()
  }
})

test('Issue #36: Out-of-range pet.state values are safely clamped to valid bounds', async () => {
  const hub = makeHub(tmp())
  try {
    const baseBackup: OpenFishPetBackup = {
      format: 'openfish-save-v1',
      exportedAt: Date.now(),
      appVersion: '0.1.0',
      pet: {
        profile: {
          name: '边界测试鱼',
          species: '大肥鱼',
          avatar: '/art/avatar.webp',
          tagline: '',
          userName: '阿明',
          bornAt: Date.now(),
        },
        persona: '测试边界值。',
        state: {
          affection: 999,
          moodScore: 99,
        },
      },
      memories: [],
      messages: [],
    }

    const dst = hub.pet('main')
    await importPetBackup(hub, dst, baseBackup)
    assert.equal(dst.life.status().affection, 100)
    assert.equal(dst.life.body?.().closeness, 100)
    assert.equal(readStateKv(dst)?.mood, 20)

    // Negative closeness fallback when affection is absent
    const lowBackup: OpenFishPetBackup = {
      ...baseBackup,
      pet: {
        ...baseBackup.pet,
        state: {
          closeness: -20,
          moodScore: -99,
        },
      },
    }
    await importPetBackup(hub, dst, lowBackup)
    assert.equal(dst.life.status().affection, 0)
    assert.equal(dst.life.body?.().closeness, 0)
    assert.equal(readStateKv(dst)?.mood, -20)
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await hub.shutdown()
  }
})

test('Issue #36: Atomic rollback on mid-import error rolls back life_kv.state and leaves original affection untouched', async () => {
  const hub = makeHub(tmp())
  try {
    const dst = hub.pet('main')
    await dst.life.hatch({ name: '原鱼', species: 'dafeifish', userName: '阿明' })
    dst.life.restoreState?.({ affection: 66, moodScore: 0.5 })
    assert.equal(dst.life.status().affection, 66)

    dst.db.exec(`
      CREATE TRIGGER fail_state_rollback BEFORE INSERT ON mem_item
      WHEN NEW.text = 'boom-state-test'
      BEGIN SELECT RAISE(ABORT, 'simulated_state_rollback'); END;
    `)

    const failingBackup: OpenFishPetBackup = {
      format: 'openfish-save-v1',
      exportedAt: Date.now(),
      appVersion: '0.1.0',
      pet: {
        profile: {
          name: '新鱼',
          species: 'dafeifish',
          avatar: '/art/avatar.webp',
          tagline: '',
          userName: '阿明',
          bornAt: Date.now(),
        },
        persona: '新的人设。',
        state: { affection: 100, closeness: 100, moodScore: 2 },
      },
      memories: [{ kind: 'event', text: 'boom-state-test', importance: 5 }],
      messages: [],
    }

    await assert.rejects(() => importPetBackup(hub, dst, failingBackup), /simulated_state_rollback/)
    dst.db.exec('DROP TRIGGER fail_state_rollback')

    assert.equal(dst.life.status().affection, 66)
    assert.equal(readStateKv(dst)?.affection, 66)
    assert.equal(readStateKv(dst)?.mood, 5)
  } finally {
    await new Promise((r) => setTimeout(r, 20))
    await hub.shutdown()
  }
})
