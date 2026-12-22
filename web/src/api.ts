import type {
  Approval, ArchiveHit, ChatMessage, Config, ContextStats, CustomSticker, DeepPartial, ImageRef, LifeEvent, MemoryItem,
  OnboardingQuestion, PetProfile, PetStatus, ProviderPreset, ModelInfo, Activity, ThinkingLevel, Lang, PetProvider, PetSummary, Room, RoomMessage,
} from '../../src/types.ts'
import { t, uiLang } from './i18n.ts'
import {
  apiBase, createMobileEventSource, getLanConfig, getMobileMode, isMobileApp, mobileFetch,
  resolveAssetUrl, setLanConfig, setMobileMode, type LanConfig, type MobileMode,
} from './mobile/bridge.ts'

export {
  apiBase, createMobileEventSource, getLanConfig, getMobileMode, isMobileApp, mobileFetch,
  resolveAssetUrl, setLanConfig, setMobileMode, type LanConfig, type MobileMode,
}
export type * from '../../src/types.ts'
export type { CustomSticker } from '../../src/types.ts'

export interface Boot {
  onboarded: boolean; hasKey: boolean; profile: PetProfile | null; status: PetStatus | null
  config: Config; context: ContextStats | null; approvals: Approval[]
  local?: boolean // opened on the computer itself (not a paired phone)
  knowledge?: Knowledge
  pets?: PetSummary[]; rooms?: Room[]; language?: Lang | 'system' // round 3; an older server sends none of these
  customStickers?: CustomSticker[]
}

export interface KeyTest { providerId: string; baseUrl?: string; apiKey?: string; model: string; thinking?: ThinkingLevel }
export interface AvatarOption { id: string; url: string; name: string }
export type Knowledge = 'kid' | 'normal' | 'ai'
export interface ComputerStatus { browser: { ok: boolean; why?: string }; desktop: { ok: boolean; why?: string; unsupported?: boolean } }

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

async function req<T>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  let res: Response
  try {
    const raw = body instanceof Blob
    res = await mobileFetch(url, {
      method, credentials: 'same-origin',
      headers: body === undefined ? headers : raw ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了'))
  }
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { /* not json */ }
  // 502-504 without our own error body come from a proxy in front of a server that is not running
  if (!res.ok && !data?.error && res.status >= 502 && res.status <= 504) throw new ApiError(0, t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了'))
  if (!res.ok) throw new ApiError(res.status, data?.error || t('出错了（{status}）', { status: res.status }))
  return data as T
}

// Every pet endpoint takes ?pet=<id>; without it the server means the first pet ('main').
let curPet = 'main'
export const setApiPet = (id: string) => { curPet = id }
export const apiPet = () => curPet
const pq = (url: string, pet = curPet) => pet === 'main' ? url : url + (url.includes('?') ? '&' : '?') + 'pet=' + encodeURIComponent(pet)
const enc = encodeURIComponent

const q = (o: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') s.set(k, String(v))
  const t = s.toString()
  return t ? '?' + t : ''
}

// Endpoints shared by all pets (no ?pet=).
const SHARED = /^\/api\/(pets|rooms|events|pair|providers|models|avatars|skills|update|moments|stickers)(\/|\?|$)/
const r = <T>(method: string, url: string, body?: unknown, headers?: Record<string, string>, pet?: string) =>
  req<T>(method, SHARED.test(url) ? url : pq(url, pet), body, headers)

export const api = {
  boot: (pet?: string) => r<Boot>('GET', '/api/boot', undefined, undefined, pet),
  messages: (before?: number, limit = 50, pet?: string) => r<ChatMessage[]>('GET', '/api/messages' + q({ before, limit }), undefined, undefined, pet),
  send: (m: { text: string; images: string[]; clientId: string; sticker?: string; replyTo?: string }, pet?: string) => r<ChatMessage>('POST', '/api/messages', m, undefined, pet),
  upload: (blob: Blob) => r<ImageRef>('POST', '/api/uploads', blob, { 'content-type': blob.type || 'image/jpeg' }),
  videoStoryboard: async (file: File): Promise<{ blob: Blob; duration: number; frames: number; cols: number; rows: number }> => {
    const extMatch = /\.[a-z0-9]{1,8}$/i.exec(file.name)
    const ext = extMatch ? extMatch[0].toLowerCase() : '.mp4'
    let res: Response
    try {
      res = await mobileFetch('/api/uploads/video-storyboard', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-ext': ext },
        body: file,
      })
    } catch {
      throw new ApiError(0, t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了'))
    }
    if (!res.ok) {
      let msg = t('出错了（{status}）', { status: res.status })
      try {
        const data = await res.json()
        if (data?.error) msg = data.error
      } catch {}
      throw new ApiError(res.status, msg)
    }
    const blob = await res.blob()
    const duration = Number(res.headers.get('x-video-duration') || 0) || 0
    const frames = Number(res.headers.get('x-video-frames') || 0) || 1
    const [cols = 1, rows = 1] = (res.headers.get('x-video-grid') || '1x1').split('x').map((n) => Number(n) || 1)
    return { blob, duration, frames, cols, rows }
  },
  typing: (active: boolean, pet?: string) => r<unknown>('POST', '/api/typing', { active }, undefined, pet),
  stop: (pet?: string) => r<unknown>('POST', '/api/stop', {}, undefined, pet),
  settings: (pet?: string) => r<Config>('GET', '/api/settings', undefined, undefined, pet),
  patchSettings: (p: DeepPartial<Config>, pet?: string) => r<Config & { knowledge?: Knowledge }>('PATCH', '/api/settings', p, undefined, pet),
  testKey: (p: KeyTest) => r<{ ok: boolean; message: string }>('POST', '/api/settings/test-key', p),
  providers: () => r<ProviderPreset[]>('GET', '/api/providers'),
  models: (p: { providerId: string; baseUrl?: string; apiKey?: string }) => r<{ models: ModelInfo[]; source: 'live' | 'preset' }>('POST', '/api/models', p),
  avatars: (character?: 'whale' | 'hakimi') => r<AvatarOption[]>('GET', '/api/avatars' + q({ character })),
  setAvatar: (
    p:
      | { id: string; character?: 'whale' | 'hakimi'; roomStyle?: 'dafeifish' | 'hakimi' | 'none' }
      | { fileId: string; roomStyle?: 'dafeifish' | 'hakimi' | 'none' }
      | { emoji: string; roomStyle?: 'dafeifish' | 'hakimi' | 'none' }
      | { roomStyle: 'dafeifish' | 'hakimi' | 'none' },
    pet?: string,
  ) => r<PetProfile>('PUT', '/api/avatar', p, undefined, pet),
  setKnowledge: (level: Knowledge) => r<{ knowledge?: Knowledge; note?: string }>('PUT', '/api/knowledge', { level }),
  activity: (pet?: string) => r<{ current: Activity | null; recent?: Activity[] }>('GET', '/api/activity', undefined, undefined, pet),
  startActivity: (a: { kind: Activity['kind']; goal: string; url?: string }) => r<Activity>('POST', '/api/activity', a),
  stopActivity: (id: string) => r<{ current: Activity | null }>('POST', `/api/activity/${enc(id)}/stop`, {}),
  resumeActivity: (id: string) => r<{ current: Activity | null }>('POST', `/api/activity/${enc(id)}/resume`, {}),
  computer: () => r<ComputerStatus>('GET', '/api/computer'),
  questions: (pet?: string) => r<OnboardingQuestion[]>('GET', '/api/onboarding?lang=' + uiLang(), undefined, undefined, pet), // in the page's language right now
  hatch: (answers: Record<string, unknown>, pet?: string) => r<{ profile: PetProfile; intro: string }>('POST', '/api/onboarding', { answers }, undefined, pet),
  importOnboarding: (
    body: { persona: string; rawMemory?: string; name?: string; userName?: string; lang?: Lang; roomStyle?: 'auto' | 'dafeifish' | 'hakimi' | 'none' },
    pet?: string,
  ) =>
    r<{ profile: PetProfile; intro: string; importedMemories: number }>('POST', '/api/onboarding/import', body, undefined, pet),
  exportBackup: (pet?: string) => r<import('../../src/types.ts').OpenFishPetBackup>('GET', '/api/backup', undefined, undefined, pet),
  importBackup: (backup: unknown, opts: { createNew?: boolean } = {}, pet?: string) =>
    r<import('../../src/types.ts').BackupImportResult>('POST', '/api/backup/import', { backup, createNew: !!opts.createNew }, undefined, pet),
  persona: () => r<{ text: string }>('GET', '/api/persona'),
  savePersona: (text: string) => r<unknown>('PUT', '/api/persona', { text }),
  memories: (query?: string) => r<MemoryItem[]>('GET', '/api/memory' + q({ q: query })),
  addMemory: (m: Partial<MemoryItem>) => r<MemoryItem>('POST', '/api/memory', m),
  patchMemory: (id: string, p: Partial<MemoryItem>) => r<MemoryItem>('PATCH', '/api/memory/' + enc(id), p),
  deleteMemory: (id: string) => r<unknown>('DELETE', '/api/memory/' + enc(id)),
  restoreMemory: (id: string, pet?: string) => r<MemoryItem>('POST', '/api/memory/' + enc(id) + '/restore', {}, undefined, pet),
  archive: (query: string) => r<ArchiveHit[]>('GET', '/api/archive' + q({ q: query })),
  context: () => r<ContextStats>('GET', '/api/context'),
  compact: () => r<unknown>('POST', '/api/context/compact', {}),
  status: (pet?: string) => r<PetStatus>('GET', '/api/status', undefined, undefined, pet),
  today: (pet?: string) => r<LifeEvent[]>('GET', '/api/life/today', undefined, undefined, pet),
  decide: (id: string, decision: 'allow' | 'deny', pet?: string) => r<unknown>('POST', '/api/approvals/' + enc(id), { decision }, undefined, pet),
  pairInfo: () => r<{ url: string; pin: string; svg: string }>('GET', '/api/pair'),
  pair: (pin: string) => r<unknown>('POST', '/api/pair', { pin }),

  // ---------- round 3: several pets and group chats ----------
  pets: () => r<PetSummary[]>('GET', '/api/pets'),
  createPet: (p: { lang?: Lang } = {}) => r<PetSummary>('POST', '/api/pets', p),
  patchPet: (id: string, p: PetPatch) => r<PetSummary>('PATCH', '/api/pets/' + enc(id), p),
  deletePet: (id: string) => r<{ ok: boolean; pets?: PetSummary[] }>('DELETE', '/api/pets/' + enc(id)),
  readPet: (id: string) => r<unknown>('POST', `/api/pets/${enc(id)}/read`, {}),
  rooms: () => r<Room[]>('GET', '/api/rooms'),
  createRoom: (p: { name?: string; members: string[] }) => r<Room>('POST', '/api/rooms', p),
  patchRoom: (id: string, p: { name?: string; members?: string[]; muted?: boolean; chatter?: Room['chatter'] }) => r<Room>('PATCH', '/api/rooms/' + enc(id), p),
  deleteRoom: (id: string) => r<unknown>('DELETE', '/api/rooms/' + enc(id)),
  roomMessages: (id: string, before?: string, limit = 50) => r<RoomMessage[]>('GET', `/api/rooms/${enc(id)}/messages` + q({ before, limit })),
  sendRoom: (id: string, m: { text: string; images: string[]; clientId: string; replyTo?: string; sticker?: string }) => r<RoomMessage>('POST', `/api/rooms/${enc(id)}/messages`, m),
  roomStop: (id: string) => r<unknown>('POST', `/api/rooms/${enc(id)}/stop`, {}),
  roomTyping: (id: string, active: boolean) => r<unknown>('POST', `/api/rooms/${enc(id)}/typing`, { active }),
  roomRead: (id: string) => r<unknown>('POST', `/api/rooms/${enc(id)}/read`, {}),

  // ---------- v0.6.0: update check, moments & daily secret diary ----------
  checkUpdate: (force = false) => r<import('../../src/types.ts').UpdateInfo>('GET', '/api/update' + (force ? '?force=1' : '')),
  dismissUpdate: (version: string) => r<{ ok: boolean }>('POST', '/api/update/dismiss', { version }),
  moments: (limit = 30) => r<import('../../src/types.ts').MomentPost[]>('GET', '/api/moments' + q({ limit })),
  createMoment: (opts: { petId?: string; prompt?: string } = {}) => r<import('../../src/types.ts').MomentPost>('POST', '/api/moments', opts),
  likeMoment: (id: string) => r<import('../../src/types.ts').MomentPost>('POST', `/api/moments/${enc(id)}/like`, {}),
  commentMoment: (id: string, text: string, replyToId?: string) =>
    r<import('../../src/types.ts').MomentPost>('POST', `/api/moments/${enc(id)}/comment`, { text, ...(replyToId ? { replyToId } : {}) }),
  deleteMoment: (id: string) => r<{ ok: boolean }>('DELETE', `/api/moments/${enc(id)}`),
  diaryList: (pet?: string, limit = 30) => r<import('../../src/types.ts').DiaryEntry[]>('GET', '/api/diary' + q({ limit }), undefined, undefined, pet),
  generateDiary: (opts: { day?: string; force?: boolean } = {}, pet?: string) =>
    r<import('../../src/types.ts').DiaryEntry>('POST', '/api/diary/generate', opts, undefined, pet),
  deleteDiary: (day: string, pet?: string) => r<{ ok: boolean }>('DELETE', `/api/diary/${enc(day)}`, undefined, undefined, pet),

  // ---------- custom sticker pack ----------
  stickers: () => r<CustomSticker[]>('GET', '/api/stickers'),
  addSticker: (p: { fileId: string; label: string }) => r<CustomSticker>('POST', '/api/stickers', p),
  renameSticker: (id: string, label: string) => r<CustomSticker>('PATCH', '/api/stickers/' + enc(id), { label }),
  deleteSticker: (id: string) => r<{ ok: boolean }>('DELETE', '/api/stickers/' + enc(id)),
}
/** What may change about a pet from the list. name and lang are asked of the hub on top of the contract's muted/order. */
export interface PetPatch { muted?: boolean; order?: number; name?: string; lang?: Lang; provider?: PetProvider | null }
