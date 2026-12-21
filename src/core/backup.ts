import { randomUUID } from 'node:crypto'
import type { App, BackupImportResult, KnowledgeLevel, Lang, MemoryKind, OpenFishPetBackup, PetProfile } from '../types.ts'
import { t } from '../i18n/index.ts'
import type { CoreAgent } from './agent.ts'
import { tx } from './db.ts'
import type { CoreHub } from './hub.ts'
import { SERVER_VERSION } from './version.ts'

const MAX_MEMORIES = 500
const MAX_MESSAGES = 500
const VALID_LANGS: readonly Lang[] = ['zh-CN', 'zh-TW', 'en', 'ja']
const VALID_KNOWLEDGE: readonly KnowledgeLevel[] = ['kid', 'normal', 'ai']
const VALID_KINDS: readonly MemoryKind[] = ['profile', 'preference', 'event', 'relationship', 'promise', 'self', 'skill']
const HAKIMI_SPECIES_RE = /^(hakimi|哈基米|ハキミ)$/i
const WHALE_SPECIES_RE = /^(dafeifish|大肥鱼|大肥魚|big fat fish|whale|whale girl|鲸鱼|鯨魚|大鲸鱼|大鯨魚|小鲸鱼|小鯨魚|鲸鱼女孩|鯨魚女孩|ビッグファットフィッシュ|おデブ魚)$/i

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isLang = (v: unknown): v is Lang => typeof v === 'string' && (VALID_LANGS as readonly string[]).includes(v)
const isKnowledge = (v: unknown): v is KnowledgeLevel => typeof v === 'string' && (VALID_KNOWLEDGE as readonly string[]).includes(v)
const isKind = (v: unknown): v is MemoryKind => typeof v === 'string' && (VALID_KINDS as readonly string[]).includes(v)

export type BackupHub = Pick<CoreHub, 'pets' | 'pet'> & Partial<Pick<CoreHub, 'emit'>>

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
      .all(MAX_MESSAGES) as { role: string; text: string; ts: number; sticker: string | null }[]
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
    appVersion: String(SERVER_VERSION),
    pet: {
      profile: { ...profile },
      persona,
      ...(lang && isLang(lang) ? { lang } : {}),
      ...(knowledge && isKnowledge(knowledge) ? { knowledge } : {}),
    },
    memories,
    messages,
  }
}

/**
 * Restore a portable OpenFish save into the target pet (or into a newly created pet when `createNew` is true).
 */
export async function importPetBackup(
  hub: BackupHub,
  targetApp: App,
  raw: unknown,
  opts?: { createNew?: boolean },
): Promise<BackupImportResult> {
  if (!isObj(raw) || raw.format !== 'openfish-save-v1' || !isObj(raw.pet)) {
    throw new Error(t('这不是有效的 OpenFish 存档文件'))
  }
  const rawPet = raw.pet
  if (!isObj(rawPet.profile) || typeof rawPet.profile.name !== 'string' || !rawPet.profile.name.trim() || typeof rawPet.persona !== 'string') {
    throw new Error(t('这不是有效的 OpenFish 存档文件'))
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
  const persona = rawPet.persona
  const lang = isLang(rawPet.lang) ? rawPet.lang : undefined
  const knowledge = isKnowledge(rawPet.knowledge) ? rawPet.knowledge : undefined

  let target = targetApp
  if (opts?.createNew) {
    const created = await hub.pets.create()
    target = hub.pet(created.id)
  }

  target.db.exec('CREATE TABLE IF NOT EXISTS life_kv(k text primary key, v text not null)')
  const setLifeKv = (k: string, v: unknown) =>
    target.db.prepare('INSERT OR REPLACE INTO life_kv(k, v) VALUES(?, ?)').run(k, JSON.stringify(v))
  const getLifeKv = <T>(k: string): T | null => {
    try {
      const row = target.db.prepare('SELECT v FROM life_kv WHERE k = ?').get(k) as { v: string } | undefined
      return row ? (JSON.parse(row.v) as T) : null
    } catch {
      return null
    }
  }

  // Align language & knowledge first so life's in-memory sheet matches before storing verbatim profile/persona.
  if (lang) target.config.patch({ lang, langChosen: true })
  if (knowledge) target.life.setKnowledge?.(knowledge)

  setLifeKv('profile', restoredProfile)
  try {
    target.life.persona()
  } catch {}

  const existingSheet = getLifeKv<Record<string, unknown>>('sheet')
  if (existingSheet) {
    const isHakimi = HAKIMI_SPECIES_RE.test(restoredProfile.species) || restoredProfile.avatar.startsWith('/art/hakimi/')
    const isWhale = !isHakimi && (WHALE_SPECIES_RE.test(restoredProfile.species) || restoredProfile.avatar === '/art/avatar.webp' || restoredProfile.avatar.startsWith('/art/avatars/'))
    const presetKey = isHakimi ? 'hakimi' : isWhale ? 'dafeifish' : 'custom'
    const existingEmoji = typeof existingSheet.emoji === 'string' ? existingSheet.emoji.trim() : ''
    const emoji = isHakimi ? '🐱' : isWhale ? '🐳' : (existingEmoji && existingEmoji !== '🐳' && existingEmoji !== '🐱' ? existingEmoji : '✨')
    const sheetSpecies = isHakimi ? '哈基米' : isWhale ? '大肥鱼' : (restoredProfile.species || String(existingSheet.species ?? '')) // i18n-ok: stored preset species key
    const speciesCustom = presetKey === 'custom' ? restoredProfile.species : ''
    const nextSheet: Record<string, unknown> = {
      ...existingSheet,
      name: restoredProfile.name,
      species: sheetSpecies,
      presetKey,
      emoji,
      speciesCustom,
      userName: restoredProfile.userName,
      ...(knowledge ? { knowledge } : {}),
    }
    if (lang) {
      if (lang === 'zh-CN') delete nextSheet.lang
      else nextSheet.lang = lang
    }
    setLifeKv('sheet', nextSheet)
  }

  setLifeKv('profile', restoredProfile)
  setLifeKv('persona', persona)
  setLifeKv('personaEdited', true)
  setLifeKv('langChecked', true)

  // Clear stale wardrobe state so the imported character's outfits and avatar-follow sync cleanly.
  try {
    target.db.prepare("DELETE FROM wardrobe_kv WHERE k IN ('applied', 'avatarSet', 'choice', 'pin')").run()
  } catch {}

  target.config.patch({ onboarded: true, ...(lang ? { lang, langChosen: true } : {}) })

  // Restore memories (up to 500 items, skipping exact duplicates)
  const existingKeys = new Set<string>()
  for (const m of target.memory.list()) {
    if (!m.supersededBy) existingKeys.add(`${m.kind}\0${m.text.trim()}`)
  }
  let importedMemories = 0
  const rawMemories = Array.isArray(raw.memories) ? raw.memories.slice(0, MAX_MEMORIES) : []
  for (const item of rawMemories) {
    if (!isObj(item) || typeof item.text !== 'string') continue
    const text = item.text.trim()
    if (!text) continue
    const kind: MemoryKind = isKind(item.kind) ? item.kind : 'event'
    const key = `${kind}\0${text}`
    if (existingKeys.has(key)) continue
    existingKeys.add(key)
    const importance =
      typeof item.importance === 'number' && Number.isFinite(item.importance) ? Math.max(1, Math.min(10, Math.round(item.importance))) : 6
    const confidence =
      typeof item.confidence === 'number' && Number.isFinite(item.confidence) ? Math.max(0, Math.min(1, item.confidence)) : undefined
    const eventAt = typeof item.eventAt === 'number' && Number.isFinite(item.eventAt) ? Math.round(item.eventAt) : undefined
    const pinned = typeof item.pinned === 'boolean' ? item.pinned : false
    const slot = typeof item.slot === 'string' ? item.slot.trim().slice(0, 120) : ''
    try {
      const added = target.memory.add({
        kind,
        text,
        importance,
        ...(confidence !== undefined ? { confidence } : {}),
        ...(eventAt !== undefined ? { eventAt } : {}),
        pinned,
      })
      if (slot) {
        try {
          target.db.prepare('UPDATE mem_item SET slot = ? WHERE id = ?').run(slot, added.id)
        } catch {}
      }
      importedMemories++
    } catch (e) {
      target.log('backup', '恢复一条记忆失败，已跳过', e)
    }
  }

  // Restore chat bubbles (up to 500 most recent items, skipping exact ts + role + text duplicates)
  const rawMessages = Array.isArray(raw.messages) ? raw.messages.slice(-MAX_MESSAGES) : []
  let importedMessages = 0
  if (rawMessages.length) {
    const checkDup = target.db.prepare('SELECT 1 FROM bubbles WHERE ts = ? AND role = ? AND text = ? LIMIT 1')
    const insBubble = target.db.prepare(
      'INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id, proactive, client_id, consumed, thinking, activity_id, care, via) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    tx(target.db, () => {
      for (const item of rawMessages) {
        if (!isObj(item) || typeof item.text !== 'string') continue
        const text = item.text
        if (!text.trim()) continue
        if (item.role !== 'user' && item.role !== 'assistant' && item.role !== 'pet') continue
        const dbRole = item.role === 'user' ? 'user' : 'pet'
        const ts = typeof item.ts === 'number' && Number.isFinite(item.ts) && item.ts >= 0 ? Math.round(item.ts) : Date.now()
        if (checkDup.get(ts, dbRole, text)) continue
        const sticker = typeof item.sticker === 'string' && item.sticker.trim() ? item.sticker.trim().slice(0, 64) : null
        insBubble.run(randomUUID(), dbRole, text, '[]', sticker, ts, 'backup', 0, null, 1, null, null, null, null)
        importedMessages++
      }
    })
  }

  target.life.reloadSheet?.()
  ;(target.agent as CoreAgent | undefined)?.personaChanged?.()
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
  }
}
