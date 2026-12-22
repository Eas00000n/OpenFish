import { randomUUID } from 'node:crypto'
import type { App, BackupImportResult, KnowledgeLevel, Lang, MemoryItem, MemoryKind, OpenFishPetBackup, PetBackupState, PetProfile } from '../types.ts'
import { t } from '../i18n/index.ts'
import type { CoreAgent } from './agent.ts'
import { tx } from './db.ts'
import type { CoreHub } from './hub.ts'
import { readAppVersion } from './update.ts'
import { isExplicitRoomStyle, resolveRoomStyle } from '../weather/wardrobe.ts'

const MAX_EXPORT_MESSAGES = 500
export const MAX_IMPORT_MEMORIES = 20_000
export const MAX_IMPORT_MESSAGES = 5_000
export const MAX_IMPORT_BYTES = 5_000_000
const VALID_LANGS: readonly Lang[] = ['zh-CN', 'zh-TW', 'en', 'ja']
const VALID_KNOWLEDGE: readonly KnowledgeLevel[] = ['kid', 'normal', 'ai']
const VALID_KINDS: readonly MemoryKind[] = ['profile', 'preference', 'event', 'relationship', 'promise', 'self', 'skill']
const SYNC_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isLang = (v: unknown): v is Lang => typeof v === 'string' && (VALID_LANGS as readonly string[]).includes(v)
const isKnowledge = (v: unknown): v is KnowledgeLevel => typeof v === 'string' && (VALID_KNOWLEDGE as readonly string[]).includes(v)
const isKind = (v: unknown): v is MemoryKind => typeof v === 'string' && (VALID_KINDS as readonly string[]).includes(v)
const clampNum = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

function sanitizePetState(raw: unknown): PetBackupState | undefined {
  if (!isObj(raw)) return undefined
  const out: PetBackupState = {}
  const rawAff = typeof raw.affection === 'number' && Number.isFinite(raw.affection) ? raw.affection : undefined
  const rawClose = typeof raw.closeness === 'number' && Number.isFinite(raw.closeness) ? raw.closeness : undefined
  const aff = rawAff ?? rawClose
  if (aff !== undefined) {
    const clamped = Math.round(clampNum(aff, 0, 100))
    out.affection = clamped
    out.closeness = clamped
  }
  if (typeof raw.fullness === 'number' && Number.isFinite(raw.fullness)) {
    out.fullness = Math.round(clampNum(raw.fullness, 0, 100))
  }
  if (typeof raw.energy === 'number' && Number.isFinite(raw.energy)) {
    out.energy = Math.round(clampNum(raw.energy, 0, 100))
  }
  if (typeof raw.moodScore === 'number' && Number.isFinite(raw.moodScore)) {
    out.moodScore = Math.round(clampNum(raw.moodScore, -2, 2) * 100) / 100
  }
  if (typeof raw.lastUserTs === 'number' && Number.isFinite(raw.lastUserTs) && raw.lastUserTs > 0) {
    out.lastUserTs = Math.round(raw.lastUserTs)
  }
  if (typeof raw.lastPetTs === 'number' && Number.isFinite(raw.lastPetTs) && raw.lastPetTs > 0) {
    out.lastPetTs = Math.round(raw.lastPetTs)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export type BackupHub = Pick<CoreHub, 'pet'> & {
  pets: Pick<CoreHub['pets'], 'list' | 'create'> & Partial<Pick<CoreHub['pets'], 'remove'>>
} & Partial<Pick<CoreHub, 'emit'>>

function readLifeKv<T>(db: App['db'], k: string): T | null {
  try {
    const row = db.prepare('SELECT v FROM life_kv WHERE k = ?').get(k) as { v: string } | undefined
    return row ? (JSON.parse(row.v) as T) : null
  } catch {
    return null
  }
}

function writeLifeKv(db: App['db'], k: string, v: unknown): void {
  db.prepare('INSERT OR REPLACE INTO life_kv(k, v) VALUES(?, ?)').run(k, JSON.stringify(v))
}

function parseSyncId(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new Error(t('存档中的同步标识格式无效'))
  const trimmed = v.trim()
  if (!trimmed || !SYNC_ID_RE.test(trimmed)) throw new Error(t('存档中的同步标识格式无效'))
  return trimmed
}

/**
 * Return the pet's stable cross-device syncId (stored in `life_kv.syncId`), generating and persisting a UUID if absent.
 */
export function getOrCreateSyncId(app: App): string {
  app.db.exec('CREATE TABLE IF NOT EXISTS life_kv(k text primary key, v text not null)')
  const existing = readLifeKv<unknown>(app.db, 'syncId')
  if (typeof existing === 'string' && SYNC_ID_RE.test(existing.trim())) return existing.trim()
  const next = randomUUID()
  writeLifeKv(app.db, 'syncId', next)
  return next
}

/**
 * Export a pet's portable save (profile, persona, active memories, and recent user/assistant chat bubbles).
 * Never includes API keys, secrets, provider tokens, or tool/system dumps.
 */
export function exportPetBackup(app: App): OpenFishPetBackup {
  const profile = app.life.profile()
  if (!profile) throw new Error(t('当前角色还没有孵化，暂时无法导出存档'))

  const persona = app.life.persona()
  const lang = app.life.lang?.()
  const knowledge = app.life.knowledge?.()
  const syncId = getOrCreateSyncId(app)
  const sheet = readLifeKv<Record<string, unknown>>(app.db, 'sheet')
  const roomStyle = resolveRoomStyle(profile, sheet)
  const status = app.life.status()
  const savedState = readLifeKv<Record<string, unknown>>(app.db, 'state')
  const affection = Math.round(clampNum(status.affection, 0, 100))
  const fullness = Math.round(clampNum(status.fullness ?? 100 - status.hunger, 0, 100))
  const energy = Math.round(clampNum(status.energy, 0, 100))
  const rawMood = typeof savedState?.mood === 'number' && Number.isFinite(savedState.mood) ? savedState.mood : 0
  const moodScore = Math.round(clampNum(rawMood / 10, -2, 2) * 100) / 100
  const lastUserTs =
    typeof savedState?.lastUserTs === 'number' && Number.isFinite(savedState.lastUserTs) && savedState.lastUserTs > 0
      ? Math.round(savedState.lastUserTs)
      : undefined
  const lastPetTs =
    typeof savedState?.lastPetTs === 'number' && Number.isFinite(savedState.lastPetTs) && savedState.lastPetTs > 0
      ? Math.round(savedState.lastPetTs)
      : undefined
  const state: PetBackupState = {
    affection,
    closeness: affection,
    fullness,
    energy,
    moodScore,
    ...(lastUserTs !== undefined ? { lastUserTs } : {}),
    ...(lastPetTs !== undefined ? { lastPetTs } : {}),
  }

  const slotById = new Map<string, string>()
  try {
    const rows = app.db
      .prepare("SELECT id, slot FROM mem_item WHERE superseded_by IS NULL AND slot != ''")
      .all() as { id: string; slot: string }[]
    for (const r of rows) if (r.slot) slotById.set(r.id, r.slot)
  } catch {}

  const memories: OpenFishPetBackup['memories'] = app.memory
    .list()
    .filter((m) => !m.supersededBy)
    .map((m) => {
      const slot = slotById.get(m.id)
      return {
        kind: m.kind,
        text: m.text,
        importance: m.importance,
        ...(slot ? { slot } : {}),
        confidence: m.confidence,
        pinned: m.pinned,
        ...(m.eventAt !== undefined ? { eventAt: m.eventAt } : {}),
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      }
    })

  let bubbleRows: { role: string; text: string; ts: number; sticker: string | null }[] = []
  try {
    bubbleRows = app.db
      .prepare(
        "SELECT role, text, ts, sticker FROM bubbles WHERE role IN ('user', 'pet', 'assistant') AND text IS NOT NULL AND trim(text) != '' ORDER BY ts DESC, rowid DESC LIMIT ?",
      )
      .all(MAX_EXPORT_MESSAGES) as { role: string; text: string; ts: number; sticker: string | null }[]
  } catch {}

  const messages: OpenFishPetBackup['messages'] = bubbleRows.reverse().map((r) => ({
    role: r.role === 'user' ? 'user' : 'assistant',
    text: String(r.text),
    ts: Number(r.ts) || 0,
    ...(r.sticker ? { sticker: String(r.sticker) } : {}),
  }))

  return {
    format: 'openfish-save-v1',
    exportedAt: Date.now(),
    appVersion: readAppVersion(),
    pet: {
      profile: { ...profile, roomStyle },
      roomStyle,
      persona,
      ...(lang && isLang(lang) ? { lang } : {}),
      ...(knowledge && isKnowledge(knowledge) ? { knowledge } : {}),
      syncId,
      state,
    },
    memories,
    messages,
  }
}

/**
 * Restore a portable OpenFish save into the target pet (or into a newly created pet when `createNew` is true).
 * All validation runs upfront before any pet creation or writes, and all DB writes execute in a single atomic transaction.
 */
export async function importPetBackup(
  hub: BackupHub,
  targetApp: App,
  raw: unknown,
  opts?: { createNew?: boolean },
): Promise<BackupImportResult> {
  // Phase 1: Validate & prepare BEFORE any pet creation, DB writes, or config changes
  if (!isObj(raw) || raw.format !== 'openfish-save-v1' || !isObj(raw.pet)) {
    throw new Error(t('这不是有效的 OpenFish 存档文件'))
  }
  const rawPet = raw.pet
  if (!isObj(rawPet.profile) || typeof rawPet.profile.name !== 'string' || !rawPet.profile.name.trim() || typeof rawPet.persona !== 'string') {
    throw new Error(t('这不是有效的 OpenFish 存档文件'))
  }
  const incomingSyncId = parseSyncId(rawPet.syncId)

  if (raw.memories !== undefined && !Array.isArray(raw.memories)) {
    throw new Error(t('存档中的记忆数据格式无效'))
  }
  if (raw.messages !== undefined && !Array.isArray(raw.messages)) {
    throw new Error(t('存档中的聊天记录格式无效'))
  }
  const rawMemories = Array.isArray(raw.memories) ? raw.memories : []
  const rawMessages = Array.isArray(raw.messages) ? raw.messages : []
  if (rawMemories.length > MAX_IMPORT_MEMORIES) {
    throw new Error(t('存档中的记忆数量超过上限（最多 {max} 条）', { max: MAX_IMPORT_MEMORIES }))
  }
  if (rawMessages.length > MAX_IMPORT_MESSAGES) {
    throw new Error(t('存档中的聊天记录数量超过上限（最多 {max} 条）', { max: MAX_IMPORT_MESSAGES }))
  }
  if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > MAX_IMPORT_BYTES) {
    throw new Error(t('存档文件过大，无法导入'))
  }

  const rawProfile = rawPet.profile
  const name = rawPet.profile.name.trim().slice(0, 40)
  const species = typeof rawProfile.species === 'string' ? rawProfile.species.trim().slice(0, 40) : ''
  const rawAvatar = typeof rawProfile.avatar === 'string' ? rawProfile.avatar.trim() : ''
  const avatarOk =
    (/^\/(art|files)\/[\w./-]{1,200}$/.test(rawAvatar) && !rawAvatar.includes('..')) ||
    (rawAvatar.length > 0 && rawAvatar.length <= 16 && !/[<>"'\s/]/.test(rawAvatar))
  const restoredProfile: PetProfile = {
    name,
    species,
    avatar: avatarOk ? rawAvatar : '/art/avatar.webp',
    tagline: typeof rawProfile.tagline === 'string' ? rawProfile.tagline.trim().slice(0, 120) : '',
    userName: typeof rawProfile.userName === 'string' ? rawProfile.userName.trim().slice(0, 40) : '',
    bornAt: typeof rawProfile.bornAt === 'number' && Number.isFinite(rawProfile.bornAt) && rawProfile.bornAt > 0 ? Math.round(rawProfile.bornAt) : Date.now(),
  }
  const explicitRoomStyle = isExplicitRoomStyle(rawPet.roomStyle)
    ? rawPet.roomStyle
    : isExplicitRoomStyle(rawProfile.roomStyle)
      ? rawProfile.roomStyle
      : undefined
  const resolvedRoomStyle = explicitRoomStyle ?? resolveRoomStyle({ avatar: restoredProfile.avatar, species: restoredProfile.species })
  restoredProfile.roomStyle = resolvedRoomStyle
  const persona = rawPet.persona
  const lang = isLang(rawPet.lang) ? rawPet.lang : undefined
  const knowledge = isKnowledge(rawPet.knowledge) ? rawPet.knowledge : undefined
  const sanitizedState = sanitizePetState(rawPet.state)

  // Phase 2: Optional createNew pet
  let target = targetApp
  let createdPetId: string | null = null
  if (opts?.createNew) {
    const created = await hub.pets.create()
    createdPetId = created.id
    target = hub.pet(created.id)
  }

  // Phase 3: Single atomic SQLite transaction (no config patches or bus emits before commit)
  let importedMemories = 0
  let duplicateMemories = 0
  let skippedMemories = 0
  let importedMessages = 0
  let duplicateMessages = 0
  let skippedMessages = 0
  let resolvedSyncId = incomingSyncId ?? ''
  let lastRestoredMemory: MemoryItem | null = null

  try {
    tx(target.db, () => {
      target.db.exec('CREATE TABLE IF NOT EXISTS life_kv(k text primary key, v text not null)')

      const existingSyncId = readLifeKv<unknown>(target.db, 'syncId')
      if (!resolvedSyncId) {
        resolvedSyncId =
          typeof existingSyncId === 'string' && SYNC_ID_RE.test(existingSyncId.trim()) ? existingSyncId.trim() : randomUUID()
      }

      const existingSheet = readLifeKv<Record<string, unknown>>(target.db, 'sheet')
      if (existingSheet) {
        const isHakimi = resolvedRoomStyle === 'hakimi'
        const isWhale = resolvedRoomStyle === 'dafeifish'
        const presetKey = isHakimi ? 'hakimi' : isWhale ? 'dafeifish' : 'custom'
        const existingEmoji = typeof existingSheet.emoji === 'string' ? existingSheet.emoji.trim() : ''
        const emoji = isHakimi ? '🐱' : isWhale ? '🐳' : existingEmoji && existingEmoji !== '🐳' && existingEmoji !== '🐱' ? existingEmoji : '✨'
        const sheetSpecies = isHakimi ? '哈基米' : isWhale ? '大肥鱼' : restoredProfile.species || String(existingSheet.species ?? '') // i18n-ok: stored preset species key
        const speciesCustom = presetKey === 'custom' ? restoredProfile.species : ''
        const nextSheet: Record<string, unknown> = {
          ...existingSheet,
          name: restoredProfile.name,
          species: sheetSpecies,
          presetKey,
          roomStyle: resolvedRoomStyle,
          emoji,
          speciesCustom,
          userName: restoredProfile.userName,
          ...(knowledge ? { knowledge } : {}),
        }
        if (lang) {
          if (lang === 'zh-CN') delete nextSheet.lang
          else nextSheet.lang = lang
        }
        writeLifeKv(target.db, 'sheet', nextSheet)
      }

      writeLifeKv(target.db, 'profile', restoredProfile)
      writeLifeKv(target.db, 'persona', persona)
      writeLifeKv(target.db, 'personaEdited', true)
      writeLifeKv(target.db, 'langChecked', true)
      writeLifeKv(target.db, 'syncId', resolvedSyncId)

      if (sanitizedState) {
        const existingState = readLifeKv<Record<string, unknown>>(target.db, 'state') ?? {}
        const nextState: Record<string, unknown> = { ...existingState }
        const aff = sanitizedState.affection ?? sanitizedState.closeness
        if (aff !== undefined) nextState.affection = clampNum(aff, 0, 100)
        if (sanitizedState.moodScore !== undefined) {
          nextState.mood = Math.max(-20, Math.min(20, Math.round(sanitizedState.moodScore * 1000) / 100))
          nextState.moodAt = Date.now()
        }
        if (sanitizedState.lastUserTs !== undefined) nextState.lastUserTs = sanitizedState.lastUserTs
        if (sanitizedState.lastPetTs !== undefined) nextState.lastPetTs = sanitizedState.lastPetTs
        writeLifeKv(target.db, 'state', nextState)
      }

      // Clear stale wardrobe state only if wardrobe_kv exists (never swallow real DB errors)
      const hasWardrobe = !!target.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wardrobe_kv'").get()
      if (hasWardrobe) {
        target.db.prepare("DELETE FROM wardrobe_kv WHERE k IN ('applied', 'avatarSet', 'choice', 'pin')").run()
      }

      // Restore ALL valid non-duplicate memories (preserving metadata & FTS index)
      const existingKeys = new Set<string>()
      for (const m of target.memory.list()) {
        if (!m.supersededBy) existingKeys.add(`${m.kind}\0${m.text.trim()}`)
      }
      const now = Date.now()
      for (const item of rawMemories) {
        if (!isObj(item) || typeof item.text !== 'string') {
          skippedMemories++
          continue
        }
        const text = item.text.trim()
        if (!text) {
          skippedMemories++
          continue
        }
        const kind: MemoryKind = isKind(item.kind) ? item.kind : 'event'
        const key = `${kind}\0${text}`
        if (existingKeys.has(key)) {
          duplicateMemories++
          continue
        }
        existingKeys.add(key)
        const importance =
          typeof item.importance === 'number' && Number.isFinite(item.importance) ? Math.max(1, Math.min(10, Math.round(item.importance))) : 6
        const confidence =
          typeof item.confidence === 'number' && Number.isFinite(item.confidence) ? Math.max(0, Math.min(1, item.confidence)) : 0.95
        const eventAt = typeof item.eventAt === 'number' && Number.isFinite(item.eventAt) ? Math.round(item.eventAt) : undefined
        const pinned = typeof item.pinned === 'boolean' ? item.pinned : false
        const slot = typeof item.slot === 'string' ? item.slot.trim().slice(0, 120) : ''
        const createdAt =
          typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) && item.createdAt > 0 ? Math.round(item.createdAt) : now
        const updatedAt =
          typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) && item.updatedAt >= createdAt
            ? Math.round(item.updatedAt)
            : createdAt

        if (target.memory.restore) {
          lastRestoredMemory = target.memory.restore(
            {
              kind,
              text,
              importance,
              confidence,
              ...(eventAt !== undefined ? { eventAt } : {}),
              pinned,
              slot,
              createdAt,
              updatedAt,
            },
            { emit: false },
          )
        } else {
          const added = target.memory.add({
            kind,
            text,
            importance,
            confidence,
            ...(eventAt !== undefined ? { eventAt } : {}),
            pinned,
          })
          if (slot) target.db.prepare('UPDATE mem_item SET slot = ? WHERE id = ?').run(slot, added.id)
          target.db.prepare('UPDATE mem_item SET created_at = ?, updated_at = ? WHERE id = ?').run(createdAt, updatedAt, added.id)
          lastRestoredMemory = added
        }
        importedMemories++
      }

      // Restore ALL valid non-duplicate chat bubbles (and mirror into archive for full-text search)
      if (rawMessages.length) {
        const checkDup = target.db.prepare('SELECT 1 FROM bubbles WHERE ts = ? AND role = ? AND text = ? LIMIT 1')
        const insBubble = target.db.prepare(
          'INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id, proactive, client_id, consumed, thinking, activity_id, care, via) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        )
        const hasArchiveTable = !!target.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'archive'").get()
        const checkArchDup = hasArchiveTable
          ? target.db.prepare('SELECT 1 FROM archive WHERE ts = ? AND role = ? AND text = ? LIMIT 1')
          : null
        const insArchive = hasArchiveTable
          ? target.db.prepare('INSERT INTO archive(id, turn_id, segment, ts, role, text, llm_json, hidden) VALUES(?,?,?,?,?,?,?,?)')
          : null
        const seenBubbles = new Set<string>()
        for (const item of rawMessages) {
          if (!isObj(item) || typeof item.text !== 'string') {
            skippedMessages++
            continue
          }
          const text = item.text
          if (!text.trim()) {
            skippedMessages++
            continue
          }
          if (item.role !== 'user' && item.role !== 'assistant' && item.role !== 'pet') {
            skippedMessages++
            continue
          }
          const dbRole = item.role === 'user' ? 'user' : 'pet'
          const archiveRole = item.role === 'user' ? 'user' : 'assistant'
          const ts = typeof item.ts === 'number' && Number.isFinite(item.ts) && item.ts >= 0 ? Math.round(item.ts) : Date.now()
          const bKey = `${ts}\0${dbRole}\0${text}`
          if (seenBubbles.has(bKey)) {
            duplicateMessages++
            continue
          }
          seenBubbles.add(bKey)
          if (insArchive && checkArchDup && !checkArchDup.get(ts, archiveRole, text)) {
            insArchive.run(randomUUID(), 'backup', 0, ts, archiveRole, text, null, 0)
          }
          if (checkDup.get(ts, dbRole, text)) {
            duplicateMessages++
            continue
          }
          const sticker = typeof item.sticker === 'string' && item.sticker.trim() ? item.sticker.trim().slice(0, 64) : null
          insBubble.run(randomUUID(), dbRole, text, '[]', sticker, ts, 'backup', 0, null, 1, null, null, null, null)
          importedMessages++
        }
      }
    })
  } catch (err) {
    if (createdPetId && typeof hub.pets.remove === 'function') {
      try {
        await hub.pets.remove(createdPetId)
      } catch {}
    }
    throw err
  }

  // Phase 4: Post-commit config patch, cache reload, and event notifications
  target.config.patch({ onboarded: true, ...(lang ? { lang, langChosen: true } : {}) })
  target.life.reloadSheet?.()
  if (sanitizedState) {
    target.life.restoreState?.(sanitizedState)
  }
  ;(target.agent as CoreAgent | undefined)?.personaChanged?.()
  if (lastRestoredMemory) {
    try {
      target.bus.emit({ type: 'memory', op: 'add', memory: lastRestoredMemory })
    } catch {}
  }
  try {
    target.bus.emit({ type: 'status', status: target.life.status() })
  } catch {}
  try {
    const emit = hub.emit ?? target.hub?.emit
    emit?.({ type: 'pets', pets: hub.pets.list() })
  } catch {}

  return {
    petId: target.petId ?? 'main',
    profile: target.life.profile() ?? restoredProfile,
    importedMemories,
    importedMessages,
    duplicateMemories,
    skippedMemories,
    failedMemories: 0,
    duplicateMessages,
    skippedMessages,
    syncId: resolvedSyncId,
  }
}
