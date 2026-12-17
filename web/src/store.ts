import { useSyncExternalStore } from 'react'
import { api, ApiError } from './api.ts'
import type { Activity, AppEvent, Approval, Boot, ChatMessage, Config, ContextStats, DeepPartial, ImageRef, LifeEvent, PetProfile, PetStatus, ToolRun } from './api.ts'
import { adoptServerUi, setTabIcon } from './theme.ts'
import { onBack } from './back.ts'

// A message as the browser knows it: sending/failed ones exist only here until the server confirms them.
export interface Msg extends ChatMessage { local?: 'sending' | 'failed'; error?: string; files?: Blob[] }
export interface Toast { id: number; text: string; kind: 'info' | 'error' | 'pet'; onClick?: () => void }
export type Tab = 'chat' | 'live' | 'memory' | 'settings'

export interface State {
  phase: 'loading' | 'offline' | 'pair' | 'key' | 'onboard' | 'ready'
  local: boolean
  bootError: string
  config: Config | null
  profile: PetProfile | null
  status: PetStatus | null
  context: ContextStats | null
  messages: Msg[]
  hasMore: boolean
  loadingOlder: boolean
  tools: ToolRun[]
  approvals: Approval[]
  decided: Record<string, 'allow' | 'deny'>
  typing: boolean
  waiting: number // ts the last message was sent and no answer has come yet, 0 if none
  conn: 'ok' | 'reconnecting'
  compaction: 'idle' | 'start' | 'error'
  today: LifeEvent[]
  unread: number
  unseen: number // pet messages that arrived while the chat was not on screen
  newBelow: number
  tab: Tab
  toasts: Toast[]
  activity: Activity | null // the running one, if any
  activities: Record<string, Activity> // every activity seen, to label her remarks
  avatarPicker: boolean
  knowledge: string // 'kid' | 'normal' | 'ai', '' when the server does not say
  liveOpen: boolean // desktop: the side panel with her room
}

const liveOpenSaved = (() => { try { return localStorage.getItem('openfish:live') !== '0' } catch { return true } })()

let state: State = {
  phase: 'loading', local: true, bootError: '', config: null, profile: null, status: null, context: null,
  messages: [], hasMore: true, loadingOlder: false, tools: [], approvals: [], decided: {},
  typing: false, waiting: 0, conn: 'ok', compaction: 'idle', today: [], unread: 0, unseen: 0, newBelow: 0, tab: 'chat', toasts: [],
  activity: null, activities: {}, avatarPicker: false, knowledge: '', liveOpen: liveOpenSaved,
}
const subs = new Set<() => void>()
export const get = () => state
export function set(p: Partial<State> | ((s: State) => Partial<State>)) {
  const tab = state.tab
  state = { ...state, ...(typeof p === 'function' ? p(state) : p) }
  if (state.tab !== tab) followTab(tab, state.tab)
  for (const f of subs) f()
}
// back from memory / settings / her room returns to the chat
let tabBack: (() => void) | null = null
function followTab(from: Tab, to: Tab) {
  if (from === 'chat' && !tabBack) tabBack = onBack(() => { tabBack = null; set({ tab: 'chat', unseen: 0 }) })
  else if (to === 'chat' && tabBack) { const drop = tabBack; tabBack = null; drop() }
}
const subscribe = (f: () => void) => { subs.add(f); return () => subs.delete(f) }
export function useStore<T>(pick: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => pick(state))
}

let toastId = 0
export function toast(text: string, kind: Toast['kind'] = 'info', onClick?: () => void) {
  const t = { id: ++toastId, text, kind, onClick }
  set(s => ({ toasts: [...s.toasts.slice(-2), t] }))
  setTimeout(() => dismissToast(t.id), kind === 'error' ? 8000 : 6000)
}
export const dismissToast = (id: number) => set(s => ({ toasts: s.toasts.filter(t => t.id !== id) }))

// ---------- messages ----------
function mergeMessages(list: Msg[], incoming: Msg[]): Msg[] {
  const out = list.slice()
  for (const m of incoming) {
    const i = out.findIndex(x => x.id === m.id || (m.clientId && x.clientId === m.clientId))
    if (i >= 0) out[i] = { ...m }
    else out.push(m)
  }
  return out.sort((a, b) => a.ts - b.ts)
}

export async function loadOlder() {
  const s = get()
  if (s.loadingOlder || !s.hasMore) return
  set({ loadingOlder: true })
  try {
    const first = s.messages.find(m => !m.local)
    const older = await api.messages(first?.ts, 50)
    set(st => ({ messages: mergeMessages(st.messages, older), hasMore: older.length >= 50, loadingOlder: false }))
  } catch (e) {
    set({ loadingOlder: false })
    toast(errText(e), 'error')
  }
}

export const errText = (e: unknown) => e instanceof Error ? e.message : String(e)
const newId = () => (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36))

export function sendMessage(text: string, files: Blob[], sticker?: string) {
  const clientId = newId()
  const local: Msg = {
    id: 'local-' + clientId, clientId, role: 'user', text, sticker, ts: Date.now(), turnId: '', local: 'sending', files,
    images: files.map(f => ({ id: '', url: URL.createObjectURL(f) })),
  }
  set(s => ({ messages: [...s.messages, local] }))
  void deliver(local)
}

export function retry(clientId: string) {
  const m = get().messages.find(x => x.clientId === clientId)
  if (!m) return
  set(s => ({ messages: s.messages.map(x => x.clientId === clientId ? { ...x, local: 'sending', error: undefined } : x) }))
  void deliver(m)
}

export function discard(clientId: string) {
  set(s => ({ messages: s.messages.filter(x => x.clientId !== clientId) }))
}

async function deliver(m: Msg) {
  try {
    const refs: ImageRef[] = []
    for (const f of m.files ?? []) refs.push(await api.upload(f))
    const saved = await api.send({ text: m.text, images: refs.map(r => r.id), clientId: m.clientId!, sticker: m.sticker })
    set(s => ({ messages: mergeMessages(s.messages, [saved]), waiting: Date.now() }))
  } catch (e) {
    set(s => ({ messages: s.messages.map(x => x.clientId === m.clientId ? { ...x, local: 'failed', error: errText(e) } : x) }))
  }
}

export async function saveSettings(p: DeepPartial<Config>, quiet = false) {
  try {
    const config = await api.patchSettings(p)
    set(s => ({ config, knowledge: config.knowledge ?? s.knowledge }))
    if (!quiet) toast('保存好了')
    return true
  } catch (e) { toast(errText(e), 'error'); return false }
}

export async function stopPet() {
  try { await api.stop() } catch (e) { toast(errText(e), 'error') }
  set({ waiting: 0, typing: false })
}

export async function decide(a: Approval, d: 'allow' | 'deny') {
  set(s => ({ decided: { ...s.decided, [a.id]: d } }))
  try { await api.decide(a.id, d) } catch (e) {
    set(s => { const decided = { ...s.decided }; delete decided[a.id]; return { decided } })
    toast(errText(e), 'error')
  }
}

// ---------- boot ----------
export async function boot() {
  try {
    const b: Boot = await api.boot()
    applyBoot(b)
    if (b.hasKey && b.onboarded) {
      const msgs = await api.messages(undefined, 50)
      set({ messages: msgs, hasMore: msgs.length >= 50 })
      void refreshToday()
      void refreshActivity()
      connect()
    }
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) set({ phase: 'pair', bootError: e.message })
    else set({ phase: 'offline', bootError: errText(e) })
  }
}

export function applyBoot(b: Boot) {
  set({
    config: b.config, profile: b.profile, status: b.status, context: b.context, approvals: b.approvals ?? [], local: b.local !== false,
    knowledge: b.knowledge ?? get().knowledge,
    phase: !b.onboarded ? 'onboard' : !b.hasKey ? 'key' : 'ready',
  })
  adoptServerUi(b.config?.ui)
  setTabIcon(b.profile?.avatar || '/art/avatar.webp')
}

export function setProfile(profile: PetProfile) {
  set({ profile })
  setTabIcon(profile.avatar || '/art/avatar.webp')
}

export function setLiveOpen(liveOpen: boolean) {
  set({ liveOpen })
  try { localStorage.setItem('openfish:live', liveOpen ? '1' : '0') } catch { /* private mode */ }
}

// ---------- activity (she uses the computer, e.g. scrolls Douyin) ----------
export const activityLive = (a: Activity | null) => !!a && ['starting', 'running', 'waiting_user', 'paused'].includes(a.state)
function gotActivity(a: Activity) {
  set(s => ({ activity: activityLive(a) ? a : s.activity?.id === a.id ? null : s.activity, activities: { ...s.activities, [a.id]: a } }))
}
export async function refreshActivity() {
  try {
    const r = await api.activity()
    const seen: Record<string, Activity> = {}
    for (const a of r?.recent ?? []) seen[a.id] = a
    if (r?.current) seen[r.current.id] = r.current
    set(s => ({ activities: { ...seen, ...s.activities }, activity: r?.current && activityLive(r.current) ? r.current : null }))
  } catch { /* older server without activities */ }
}
export async function startActivity(a: { kind: Activity['kind']; goal: string; url?: string }) {
  try { gotActivity(await api.startActivity(a)) } catch (e) { toast(errText(e), 'error') }
}
export async function stopActivity(id: string) {
  try { const r = await api.stopActivity(id); if (!r?.current) set({ activity: null }); else gotActivity(r.current) } catch (e) { toast(errText(e), 'error') }
}
export async function resumeActivity(id: string) {
  try { const r = await api.resumeActivity(id); if (r?.current) gotActivity(r.current) } catch (e) { toast(errText(e), 'error') }
}

export async function refreshToday() {
  try { set({ today: await api.today() }) } catch { /* the live panel shows its own empty state */ }
}

// ---------- live events ----------
let es: EventSource | null = null
let retryMs = 1000
let everConnected = false

export function connect() {
  es?.close()
  es = new EventSource('/api/events', { withCredentials: true })
  es.onopen = () => {
    const wasDown = get().conn === 'reconnecting'
    retryMs = 1000
    set({ conn: 'ok' })
    if (wasDown || everConnected) void catchUp()
    everConnected = true
  }
  es.onmessage = ev => {
    try { onEvent(JSON.parse(ev.data)) } catch { /* ignore malformed */ }
  }
  es.onerror = () => {
    es?.close(); es = null
    set({ conn: 'reconnecting' })
    setTimeout(connect, retryMs)
    retryMs = Math.min(retryMs * 2, 15000)
  }
}

async function catchUp() {
  try {
    const [b, msgs] = await Promise.all([api.boot(), api.messages(undefined, 50)])
    set(s => ({
      messages: mergeMessages(s.messages, msgs), status: b.status, context: b.context, approvals: b.approvals ?? [],
      profile: b.profile, config: b.config, knowledge: b.knowledge ?? s.knowledge,
    }))
    setTabIcon(b.profile?.avatar || '/art/avatar.webp')
    void refreshToday()
    void refreshActivity()
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) set({ phase: 'pair' })
  }
}

type Listener = (m: ChatMessage) => void
const petListeners = new Set<Listener>()
export const onPetMessage = (f: Listener) => { petListeners.add(f); return () => { petListeners.delete(f) } }

function onEvent(e: AppEvent) {
  switch (e.type) {
    case 'message': {
      const m = e.message
      const known = get().messages.some(x => x.id === m.id)
      set(s => ({ messages: mergeMessages(s.messages, [m]), waiting: m.role === 'pet' ? 0 : s.waiting }))
      if (m.role === 'pet' && !known) for (const f of petListeners) f(m)
      break
    }
    case 'typing': set({ typing: e.active }); break
    case 'tool': set(s => {
      const i = s.tools.findIndex(t => t.id === e.run.id)
      const tools = i >= 0 ? s.tools.map(t => t.id === e.run.id ? e.run : t) : [...s.tools, e.run]
      return { tools: tools.slice(-200) }
    }); break
    case 'approval': set(s => ({ approvals: [...s.approvals.filter(a => a.id !== e.approval.id), e.approval] })); break
    case 'approval_done': set(s => ({ decided: { ...s.decided, [e.id]: e.decision } })); break
    case 'status': {
      const prev = get().status
      set({ status: e.status })
      if (prev?.activity !== e.status.activity || prev?.text !== e.status.text) void refreshToday()
      break
    }
    case 'context': set({ context: e.context }); break
    case 'activity': gotActivity(e.activity); break
    case 'compaction':
      set({ compaction: e.phase === 'start' ? 'start' : e.phase === 'error' ? 'error' : 'idle' })
      if (e.phase === 'done') toast('整理好了：旧的聊天已经压缩成记忆', 'info')
      if (e.phase === 'error') toast(e.detail || '压缩没成功，稍后会再试', 'error')
      break
    case 'memory': window.dispatchEvent(new CustomEvent('openfish:memory', { detail: e })); break
    case 'error': toast(e.message, 'error'); set({ waiting: 0 }); break
  }
}
