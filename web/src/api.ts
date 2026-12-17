import type {
  Approval, ArchiveHit, ChatMessage, Config, ContextStats, DeepPartial, ImageRef, LifeEvent, MemoryItem,
  OnboardingQuestion, PetProfile, PetStatus, ProviderPreset, ModelInfo, Activity, ThinkingLevel,
} from '../../src/types.ts'

export type * from '../../src/types.ts'

export interface Boot {
  onboarded: boolean; hasKey: boolean; profile: PetProfile | null; status: PetStatus | null
  config: Config; context: ContextStats | null; approvals: Approval[]
  local?: boolean // opened on the computer itself (not a paired phone)
  knowledge?: Knowledge
}

export interface KeyTest { providerId: string; baseUrl?: string; apiKey?: string; model: string; thinking?: ThinkingLevel }
export interface AvatarOption { id: string; url: string; name: string }
export type Knowledge = 'kid' | 'normal' | 'ai'
export interface ComputerStatus { browser: { ok: boolean; why?: string }; desktop: { ok: boolean; why?: string } }

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

async function req<T>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  let res: Response
  try {
    const raw = body instanceof Blob
    res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: body === undefined ? headers : raw ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, '连不上 OpenFish，可能是电脑上的程序关了，或者网络断了')
  }
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { /* not json */ }
  // 502-504 without our own error body come from a proxy in front of a server that is not running
  if (!res.ok && !data?.error && res.status >= 502 && res.status <= 504) throw new ApiError(0, '连不上 OpenFish，可能是电脑上的程序关了，或者网络断了')
  if (!res.ok) throw new ApiError(res.status, data?.error || `出错了（${res.status}）`)
  return data as T
}

const q = (o: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') s.set(k, String(v))
  const t = s.toString()
  return t ? '?' + t : ''
}

export const api = {
  boot: () => req<Boot>('GET', '/api/boot'),
  messages: (before?: number, limit = 50) => req<ChatMessage[]>('GET', '/api/messages' + q({ before, limit })),
  send: (m: { text: string; images: string[]; clientId: string; sticker?: string }) => req<ChatMessage>('POST', '/api/messages', m),
  upload: (blob: Blob) => req<ImageRef>('POST', '/api/uploads', blob, { 'content-type': blob.type || 'image/jpeg' }),
  typing: (active: boolean) => req<unknown>('POST', '/api/typing', { active }),
  stop: () => req<unknown>('POST', '/api/stop', {}),
  settings: () => req<Config>('GET', '/api/settings'),
  patchSettings: (p: DeepPartial<Config>) => req<Config & { knowledge?: Knowledge }>('PATCH', '/api/settings', p),
  testKey: (p: KeyTest) => req<{ ok: boolean; message: string }>('POST', '/api/settings/test-key', p),
  providers: () => req<ProviderPreset[]>('GET', '/api/providers'),
  models: (p: { providerId: string; baseUrl?: string; apiKey?: string }) => req<{ models: ModelInfo[]; source: 'live' | 'preset' }>('POST', '/api/models', p),
  avatars: () => req<AvatarOption[]>('GET', '/api/avatars'),
  setAvatar: (p: { id: string } | { fileId: string } | { emoji: string }) => req<PetProfile>('PUT', '/api/avatar', p),
  setKnowledge: (level: Knowledge) => req<{ knowledge?: Knowledge; note?: string }>('PUT', '/api/knowledge', { level }),
  activity: () => req<{ current: Activity | null; recent?: Activity[] }>('GET', '/api/activity'),
  startActivity: (a: { kind: Activity['kind']; goal: string; url?: string }) => req<Activity>('POST', '/api/activity', a),
  stopActivity: (id: string) => req<{ current: Activity | null }>('POST', `/api/activity/${encodeURIComponent(id)}/stop`, {}),
  resumeActivity: (id: string) => req<{ current: Activity | null }>('POST', `/api/activity/${encodeURIComponent(id)}/resume`, {}),
  computer: () => req<ComputerStatus>('GET', '/api/computer'),
  questions: () => req<OnboardingQuestion[]>('GET', '/api/onboarding'),
  hatch: (answers: Record<string, unknown>) => req<{ profile: PetProfile; intro: string }>('POST', '/api/onboarding', { answers }),
  persona: () => req<{ text: string }>('GET', '/api/persona'),
  savePersona: (text: string) => req<unknown>('PUT', '/api/persona', { text }),
  memories: (query?: string) => req<MemoryItem[]>('GET', '/api/memory' + q({ q: query })),
  addMemory: (m: Partial<MemoryItem>) => req<MemoryItem>('POST', '/api/memory', m),
  patchMemory: (id: string, p: Partial<MemoryItem>) => req<MemoryItem>('PATCH', '/api/memory/' + encodeURIComponent(id), p),
  deleteMemory: (id: string) => req<unknown>('DELETE', '/api/memory/' + encodeURIComponent(id)),
  archive: (query: string) => req<ArchiveHit[]>('GET', '/api/archive' + q({ q: query })),
  context: () => req<ContextStats>('GET', '/api/context'),
  compact: () => req<unknown>('POST', '/api/context/compact', {}),
  status: () => req<PetStatus>('GET', '/api/status'),
  today: () => req<LifeEvent[]>('GET', '/api/life/today'),
  decide: (id: string, decision: 'allow' | 'deny') => req<unknown>('POST', '/api/approvals/' + encodeURIComponent(id), { decision }),
  pairInfo: () => req<{ url: string; pin: string; svg: string }>('GET', '/api/pair'),
  pair: (pin: string) => req<unknown>('POST', '/api/pair', { pin }),
}
