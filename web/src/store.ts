import { useSyncExternalStore } from 'react'
import { api, ApiError, apiPet, createMobileEventSource, setApiPet, type PetPatch } from './api.ts'
import type {
  Activity, AppEvent, Approval, Boot, ChatMessage, Config, ContextStats, CustomSticker, DeepPartial, ImageRef, LifeEvent, PetProfile, PetStatus, PetSummary, SettingsPatch,
  Room, RoomMessage, ToolRun, WireEvent, CareEvent, CareItem, CareRequest, WardrobeState, WeatherInfo,
} from './api.ts'
import { r4 } from './api-r4.ts'
import { adoptServerUi, setScale, setTabIcon, setTheme } from './theme.ts'
import { onBack } from './back.ts'
import { onLangChange, setLangPref, t } from './i18n.ts'

// A message as the browser knows it: sending/failed ones exist only here until the server confirms them.
export interface Msg extends ChatMessage { local?: 'sending' | 'failed'; error?: string; files?: Blob[] }
export interface RMsg extends RoomMessage { local?: 'sending' | 'failed'; error?: string; files?: Blob[] }
export interface Toast { id: number; text: string; kind: 'info' | 'error' | 'pet'; onClick?: () => void }
export type Tab = 'chat' | 'live' | 'feed' | 'memory' | 'stats' | 'settings' | 'contact'
/** The open conversation. null only on a phone, where the list itself is the home screen. */
export type View = { kind: 'pet' | 'room'; id: string } | null
export type Sheet = { kind: 'pet' | 'room' | 'newGroup' | 'new' | 'members'; id?: string } | null

/** Everything the page knows about one pet. Switching pets only changes which one is mirrored to the top level. */
export interface PetState {
  config: Config | null
  profile: PetProfile | null
  status: PetStatus | null
  context: ContextStats | null
  knowledge: string // 'kid' | 'normal' | 'ai', '' when the server does not say
  messages: Msg[]
  hasMore: boolean
  loadingOlder: boolean
  tools: ToolRun[]
  approvals: Approval[]
  decided: Record<string, 'allow' | 'deny'>
  typing: boolean
  waiting: number // ts the last message was sent and no answer has come yet, 0 if none
  compaction: 'idle' | 'start' | 'error'
  today: LifeEvent[]
  activity: Activity | null // the running one, if any
  activities: Record<string, Activity> // every activity seen, to label her remarks
  newBelow: number
  loaded: boolean // messages fetched at least once
  replyTo: string // id of the message the user replies to, '' if none
  // round 4
  careMenu: CareItem[] | null // her feed/gift menu (null until the room or the composer asked)
  lastCare: CareEvent | null // the newest 'care' event: the room stage animates it
  wardrobe: WardrobeState | null
}
const PET_KEYS = ['config', 'profile', 'status', 'context', 'knowledge', 'messages', 'hasMore', 'loadingOlder', 'tools', 'approvals', 'decided',
  'typing', 'waiting', 'compaction', 'today', 'activity', 'activities', 'newBelow', 'loaded', 'replyTo', 'careMenu', 'lastCare', 'wardrobe'] as const
const emptyPet = (): PetState => ({
  config: null, profile: null, status: null, context: null, knowledge: '', messages: [], hasMore: true, loadingOlder: false, tools: [],
  approvals: [], decided: {}, typing: false, waiting: 0, compaction: 'idle', today: [], activity: null, activities: {}, newBelow: 0, loaded: false, replyTo: '',
  careMenu: null, lastCare: null, wardrobe: null,
})

export interface RoomState {
  messages: RMsg[]
  hasMore: boolean
  loadingOlder: boolean
  typing: Record<string, number> // petId -> since when
  newBelow: number
  loaded: boolean
  replyTo: string // id of the message the user answers, '' if none
}
const emptyRoom = (): RoomState => ({ messages: [], hasMore: true, loadingOlder: false, typing: {}, newBelow: 0, loaded: false, replyTo: '' })

export interface State extends PetState {
  phase: 'loading' | 'offline' | 'pair' | 'key' | 'onboard' | 'ready'
  local: boolean
  bootError: string
  conn: 'ok' | 'reconnecting'
  unread: number // pet messages that came while the page was hidden (title)
  unseen: number // kept for older callers; the nav badge counts the list's unread
  tab: Tab
  toasts: Toast[]
  avatarPicker: boolean
  liveOpen: boolean // desktop: the side panel with her room
  listOpen: boolean // desktop: the conversation column
  pets: PetSummary[]
  rooms: Room[]
  petId: string // the pet that chat, live, memory and settings are about
  view: View
  per: Record<string, PetState>
  roomState: Record<string, RoomState>
  order: string[] // own order of the list: 'p:<id>' / 'r:<id>'
  hatching: string // id of the egg being hatched, '' if none
  sheet: Sheet
  weather: WeatherInfo | null // round 4: shared by all pets
  customStickers: CustomSticker[]
}

const saved = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const save = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } }
const savedOrder = (() => { try { const v = JSON.parse(saved('openfish:order') ?? '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [] } catch { return [] } })()

let state: State = {
  ...emptyPet(),
  phase: 'loading', local: true, bootError: '', conn: 'ok', unread: 0, unseen: 0, tab: 'chat', toasts: [],
  avatarPicker: false, liveOpen: saved('openfish:live') !== '0', listOpen: saved('openfish:list') !== '0',
  pets: [], rooms: [], petId: 'main', view: { kind: 'pet', id: 'main' }, per: { main: emptyPet() }, roomState: {}, order: savedOrder,
  hatching: '', sheet: null, weather: null, customStickers: [],
}
const subs = new Set<() => void>()
export const get = () => state

function mirror(s: State): State {
  const p = s.per[s.petId] ?? emptyPet()
  const out = { ...s } as Record<string, unknown>
  for (const k of PET_KEYS) out[k] = p[k]
  return out as unknown as State
}

/** Pet-level keys (messages, config, profile…) go to the current pet; the rest to the page. */
export function set(p: Partial<State> | ((s: State) => Partial<State>)) {
  const tab = state.tab
  const patch = typeof p === 'function' ? p(state) : p
  const petPart: Partial<PetState> = {}, rest: Partial<State> = {}
  for (const [k, v] of Object.entries(patch)) {
    if ((PET_KEYS as readonly string[]).includes(k)) (petPart as Record<string, unknown>)[k] = v
    else (rest as Record<string, unknown>)[k] = v
  }
  let next = { ...state, ...rest }
  if (Object.keys(petPart).length) next.per = { ...next.per, [next.petId]: { ...(next.per[next.petId] ?? emptyPet()), ...petPart } }
  state = mirror(next)
  if (state.tab !== tab) followTab(tab, state.tab)
  for (const f of subs) f()
  // Coming back to the chat tab shows the open conversation: read it even if no new message event arrives.
  if (state.tab === 'chat' && tab !== 'chat') readVisible()
}
/** Change one pet, whether or not it is on screen. */
export function setPet(id: string, f: Partial<PetState> | ((p: PetState) => Partial<PetState>)) {
  const cur = state.per[id] ?? emptyPet()
  const patch = typeof f === 'function' ? f(cur) : f
  state = mirror({ ...state, per: { ...state.per, [id]: { ...cur, ...patch } } })
  for (const fn of subs) fn()
}
export function setRoom(id: string, f: Partial<RoomState> | ((r: RoomState) => Partial<RoomState>)) {
  const cur = state.roomState[id] ?? emptyRoom()
  const patch = typeof f === 'function' ? f(cur) : f
  state = { ...state, roomState: { ...state.roomState, [id]: { ...cur, ...patch } } }
  for (const fn of subs) fn()
}
export const petState = (id: string) => state.per[id] ?? emptyPet()
export const roomState = (id: string) => state.roomState[id] ?? emptyRoom()

// back from memory / settings / her room returns to the chat
let tabBack: (() => void) | null = null
function followTab(from: Tab, to: Tab) {
  if (from === 'chat' && !tabBack) tabBack = onBack(() => { tabBack = null; set({ tab: 'chat' }) })
  else if (to === 'chat' && tabBack) { const drop = tabBack; tabBack = null; drop() }
}
const subscribe = (f: () => void) => { subs.add(f); return () => subs.delete(f) }
export function useStore<T>(pick: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => pick(state))
}

let toastId = 0
export function toast(text: string, kind: Toast['kind'] = 'info', onClick?: () => void) {
  const tt = { id: ++toastId, text, kind, onClick }
  set(s => ({ toasts: [...s.toasts.slice(-2), tt] }))
  setTimeout(() => dismissToast(tt.id), kind === 'error' ? 8000 : 6000)
}
export const dismissToast = (id: number) => set(s => ({ toasts: s.toasts.filter(x => x.id !== id) }))
export const errText = (e: unknown) => e instanceof Error ? e.message : String(e)
const newId = () => (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36))

// ---------- the list: pets and groups ----------
export const convKey = (v: NonNullable<View>) => (v.kind === 'pet' ? 'p:' : 'r:') + v.id
export const summaryOf = (id: string) => state.pets.find(p => p.id === id)
export const profileOf = (id: string) => state.per[id]?.profile ?? summaryOf(id)?.profile ?? null
/** More than one pet, or any group: then the list has a place on screen. */
export const listMatters = (s: State) => s.pets.length > 1 || s.rooms.length > 0

/** The list in the owner's order; new things go below, pets by their server order, groups by age. */
export function ordered(s: State): NonNullable<View>[] {
  const all: NonNullable<View>[] = [
    ...[...s.pets].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt).map(p => ({ kind: 'pet' as const, id: p.id })),
    ...[...s.rooms].sort((a, b) => a.createdAt - b.createdAt).map(r => ({ kind: 'room' as const, id: r.id })),
  ]
  const rank = new Map(s.order.map((k, i) => [k, i]))
  return all.map((v, i) => ({ v, i, r: rank.get(convKey(v)) ?? 1e6 + i })).sort((a, b) => a.r - b.r).map(x => x.v)
}
export function reorder(keys: string[]) {
  set({ order: keys })
  save('openfish:order', JSON.stringify(keys))
  // the pets' own order also goes to the server, so other devices see them in the same order
  const pets = keys.filter(k => k.startsWith('p:')).map(k => k.slice(2))
  const was = [...state.pets].sort((a, b) => a.order - b.order).map(p => p.id)
  set(s => ({ pets: s.pets.map(p => pets.includes(p.id) ? { ...p, order: pets.indexOf(p.id) } : p) }))
  if (pets.join() === was.join()) return
  // the server moves one pet to a position and renumbers the rest: going from the top down ends in this order
  void (async () => { for (const [i, id] of pets.entries()) if (was[i] !== id) { try { await api.patchPet(id, { order: i }) } catch { return } } })()
}

/** Is this conversation in front of the owner right now? */
export function onScreen(v: NonNullable<View>) {
  const s = state
  return !document.hidden && s.tab === 'chat' && !!s.view && s.view.kind === v.kind && s.view.id === v.id
}

const readTimers = new Map<string, ReturnType<typeof setTimeout>>()
function markRead(v: NonNullable<View>) {
  if (v.kind === 'pet') set(s => ({ pets: s.pets.map(p => p.id === v.id ? { ...p, unread: 0 } : p) }))
  else set(s => ({ rooms: s.rooms.map(r => r.id === v.id ? { ...r, unread: 0 } : r) }))
  const k = convKey(v)
  clearTimeout(readTimers.get(k))
  readTimers.set(k, setTimeout(() => { (v.kind === 'pet' ? api.readPet(v.id) : api.roomRead(v.id)).catch(() => {}) }, 400))
}

/** The owner can see this chat and it has unread messages: clear the badge and tell the server at once. */
export function readVisible() {
  const s = state
  if (document.hidden || s.tab !== 'chat' || !s.view) return
  const v = s.view
  const cur = v.kind === 'pet' ? summaryOf(v.id) : s.rooms.find(r => r.id === v.id)
  if (cur && cur.unread > 0) markRead(v)
}

let visibleHooked = false
function hookVisibleRead() {
  if (visibleHooked) return
  visibleHooked = true
  document.addEventListener('visibilitychange', () => { if (!document.hidden) readVisible() })
  if (typeof window !== 'undefined') window.addEventListener('focus', readVisible)
}

export function openPet(id: string) {
  setApiPet(id)
  set({ petId: id, view: { kind: 'pet', id }, tab: 'chat' })
  save('openfish:view', 'p:' + id)
  const sum = summaryOf(id)
  if (sum && !sum.onboarded) { set({ hatching: id }); return }
  markRead({ kind: 'pet', id })
  void loadPet(id)
  setTabIcon(state.profile?.avatar || '/art/avatar.webp')
}
export function openRoom(id: string) {
  set({ view: { kind: 'room', id }, tab: 'chat' })
  save('openfish:view', 'r:' + id)
  markRead({ kind: 'room', id })
  void loadRoom(id)
}
/** Phone: back to the list. */
export const closeView = () => set({ view: null })
/** Only switches which pet memory / settings / her room are about. */
export function focusPet(id: string) {
  setApiPet(id)
  set(s => ({ petId: id, view: s.view?.kind === 'pet' ? { kind: 'pet', id } : s.view }))
  void loadPet(id)
}

export function setListOpen(listOpen: boolean) { set({ listOpen }); save('openfish:list', listOpen ? '1' : '0') }

// ---------- one pet ----------
function mergeMessages<T extends { id: string; clientId?: string; ts: number }>(list: T[], incoming: T[]): T[] {
  const out = list.slice()
  for (const m of incoming) {
    const i = out.findIndex(x => x.id === m.id || (m.clientId && x.clientId === m.clientId))
    if (i >= 0) out[i] = { ...m }
    else out.push(m)
  }
  return out.sort((a, b) => a.ts - b.ts)
}

function fromBoot(id: string, b: Boot): Partial<PetState> {
  const p = state.per[id] ?? emptyPet()
  return { config: b.config, profile: b.profile, status: b.status, context: b.context, approvals: b.approvals ?? [], knowledge: b.knowledge ?? p.knowledge }
}

const loading = new Map<string, Promise<void>>()
/** Fetch a pet's chat once; later calls only refresh it. */
export function loadPet(id: string, force = false): Promise<void> {
  const p = state.per[id]
  if (p?.loaded && !force) return Promise.resolve()
  const running = loading.get(id)
  if (running) return running
  const job = (async () => {
    try {
      const [b, msgs] = await Promise.all([api.boot(id), api.messages(undefined, 50, id)])
      setPet(id, x => ({ ...fromBoot(id, b), messages: mergeMessages(x.messages, msgs), hasMore: x.loaded ? x.hasMore : msgs.length >= 50, loaded: true }))
      void refreshToday(id)
      void refreshActivity(id)
    } catch (e) {
      if (id === state.petId) toast(errText(e), 'error')
    } finally { loading.delete(id) }
  })()
  loading.set(id, job)
  return job
}

export async function loadOlder() {
  const id = state.petId, s = petState(id)
  if (s.loadingOlder || !s.hasMore) return
  setPet(id, { loadingOlder: true })
  try {
    const first = s.messages.find(m => !m.local)
    const older = await api.messages(first?.ts, 50, id)
    setPet(id, st => ({ messages: mergeMessages(st.messages, older), hasMore: older.length >= 50, loadingOlder: false }))
  } catch (e) {
    setPet(id, { loadingOlder: false })
    toast(errText(e), 'error')
  }
}

export function sendMessage(text: string, files: Blob[], sticker?: string) {
  const id = state.petId, clientId = newId(), replyTo = petState(id).replyTo || undefined
  const local: Msg = {
    id: 'local-' + clientId, clientId, role: 'user', text, sticker, replyTo, ts: Date.now(), turnId: '', local: 'sending', files,
    images: files.map(f => ({ id: '', url: URL.createObjectURL(f) })),
  }
  setPet(id, s => ({ messages: [...s.messages, local], replyTo: '' }))
  readVisible()
  void deliver(id, local)
}

export function retry(clientId: string) {
  const id = state.petId, m = petState(id).messages.find(x => x.clientId === clientId)
  if (!m) return
  setPet(id, s => ({ messages: s.messages.map(x => x.clientId === clientId ? { ...x, local: 'sending', error: undefined } : x) }))
  void deliver(id, m)
}

export function discard(clientId: string) {
  setPet(state.petId, s => ({ messages: s.messages.filter(x => x.clientId !== clientId) }))
}

async function upload(files: Blob[] | undefined) {
  const refs: ImageRef[] = []
  for (const f of files ?? []) refs.push(await api.upload(f))
  return refs
}

async function deliver(id: string, m: Msg) {
  try {
    const refs = await upload(m.files)
    const saved = await api.send({ text: m.text, images: refs.map(r => r.id), clientId: m.clientId!, replyTo: m.replyTo, sticker: m.sticker }, id)
    setPet(id, s => ({ messages: mergeMessages(s.messages, [saved]), waiting: Date.now() }))
    bumpLast({ kind: 'pet', id }, { text: m.text || (m.sticker ? t('[表情]') : t('[图片]')), ts: saved.ts, role: 'user' })
  } catch (e) {
    setPet(id, s => ({ messages: s.messages.map(x => x.clientId === m.clientId ? { ...x, local: 'failed', error: errText(e) } : x) }))
  }
}

export async function saveSettings(p: SettingsPatch, quiet = false) {
  const id = state.petId
  try {
    const config = await api.patchSettings(p, id)
    setPet(id, s => ({ config, knowledge: config.knowledge ?? s.knowledge }))
    // shared parts (look, provider…) are the same for every pet
    for (const other of Object.keys(state.per)) if (other !== id && state.per[other].config) setPet(other, s => ({ config: { ...s.config!, ui: config.ui, provider: config.provider, tools: config.tools, computer: config.computer, server: config.server } }))
    if (p.ui && 'language' in p.ui) setLangPref(config.ui.language)
    if (!quiet) toast(t('保存好了'))
    return true
  } catch (e) { toast(errText(e), 'error'); return false }
}

export async function stopPet() {
  const id = state.petId
  try { await api.stop(id) } catch (e) { toast(errText(e), 'error') }
  setPet(id, { waiting: 0, typing: false })
}

export async function decide(a: Approval, d: 'allow' | 'deny') {
  const id = state.petId
  setPet(id, s => ({ decided: { ...s.decided, [a.id]: d } }))
  try { await api.decide(a.id, d, id) } catch (e) {
    setPet(id, s => { const decided = { ...s.decided }; delete decided[a.id]; return { decided } })
    toast(errText(e), 'error')
  }
}

// ---------- pets: create, change, remove ----------
/** A new egg; the hatching screen asks the questions for it. */
export async function newPet() {
  try {
    const lang = state.config?.ui.language
    const p = await api.createPet(lang && lang !== 'system' ? { lang } : {})
    set(s => ({ pets: [...s.pets.filter(x => x.id !== p.id), p], per: { ...s.per, [p.id]: s.per[p.id] ?? { ...emptyPet(), config: s.config } } }))
    setApiPet(p.id)
    set({ petId: p.id, view: { kind: 'pet', id: p.id }, tab: 'chat', hatching: p.id, sheet: null })
  } catch (e) { toast(errText(e), 'error') }
}
/** After the egg hatched: the new pet is a full member of the list. */
export async function hatched(id: string) {
  set({ hatching: '' })
  try { set({ pets: await api.pets() }) } catch { /* the next pets event brings it */ }
  openPet(id)
  void loadPet(id, true)
}
export function cancelHatch() {
  const id = state.hatching
  set({ hatching: '' })
  const other = state.pets.find(p => p.onboarded && p.id !== id)
  if (other) openPet(other.id)
}

export async function patchPet(id: string, p: PetPatch) {
  try {
    const sum = await api.patchPet(id, p)
    set(s => ({ pets: s.pets.map(x => x.id === id ? { ...x, ...sum } : x) }))
    if (sum.profile) setPet(id, { profile: sum.profile })
    return true
  } catch (e) { toast(errText(e), 'error'); return false }
}

export async function removePet(id: string) {
  try {
    const r = await api.deletePet(id)
    const left = r.pets ?? state.pets.filter(p => p.id !== id)
    set(s => {
      const per = { ...s.per }; delete per[id]
      return { pets: left, per, sheet: null, rooms: s.rooms.map(r => ({ ...r, members: r.members.filter(m => m !== id) })) }
    })
    if (state.petId === id || state.view?.id === id) {
      const next = left.find(p => p.onboarded) ?? left[0]
      if (next) openPet(next.id)
    }
    return true
  } catch (e) { toast(errText(e), 'error'); return false }
}

export function setProfile(profile: PetProfile, id = state.petId) {
  setPet(id, { profile })
  set(s => ({ pets: s.pets.map(p => p.id === id ? { ...p, profile } : p) }))
  if (id === state.petId) setTabIcon(profile.avatar || '/art/avatar.webp')
}

// ---------- groups ----------
export async function newRoom(name: string, members: string[]) {
  try {
    const r = await api.createRoom({ name: name.trim() || undefined, members })
    set(s => ({ rooms: [...s.rooms.filter(x => x.id !== r.id), r], sheet: null }))
    openRoom(r.id)
    return true
  } catch (e) { toast(errText(e), 'error'); return false }
}
export async function patchRoom(id: string, p: { name?: string; members?: string[]; muted?: boolean; chatter?: Room['chatter'] }) {
  try {
    const r = await api.patchRoom(id, p)
    set(s => ({ rooms: s.rooms.map(x => x.id === id ? r : x) }))
    return true
  } catch (e) { toast(errText(e), 'error'); return false }
}
export async function removeRoom(id: string) {
  try {
    await api.deleteRoom(id)
    set(s => { const roomState = { ...s.roomState }; delete roomState[id]; return { rooms: s.rooms.filter(r => r.id !== id), roomState, sheet: null } })
    if (state.view?.kind === 'room' && state.view.id === id) {
      if (matchMedia('(min-width: 900px)').matches) openPet(state.petId)
      else closeView()
    }
    return true
  } catch (e) { toast(errText(e), 'error'); return false }
}

const roomLoading = new Map<string, Promise<void>>()
export function loadRoom(id: string, force = false): Promise<void> {
  const r = state.roomState[id]
  if (r?.loaded && !force) return Promise.resolve()
  const running = roomLoading.get(id)
  if (running) return running
  const job = (async () => {
    try {
      const msgs = await api.roomMessages(id, undefined, 50)
      setRoom(id, x => ({ messages: mergeMessages(x.messages, msgs), hasMore: x.loaded ? x.hasMore : msgs.length >= 50, loaded: true }))
      // the members' rooms show in the group's live view
      for (const m of state.rooms.find(x => x.id === id)?.members ?? []) if (!state.per[m]?.status) void refreshStatus(m)
    } catch (e) { toast(errText(e), 'error') } finally { roomLoading.delete(id) }
  })()
  roomLoading.set(id, job)
  return job
}
export async function loadOlderRoom(id: string) {
  const s = roomState(id)
  if (s.loadingOlder || !s.hasMore) return
  setRoom(id, { loadingOlder: true })
  try {
    const first = s.messages.find(m => !m.local)
    const older = await api.roomMessages(id, first?.id, 50)
    setRoom(id, st => ({ messages: mergeMessages(st.messages, older), hasMore: older.length >= 50, loadingOlder: false }))
  } catch (e) { setRoom(id, { loadingOlder: false }); toast(errText(e), 'error') }
}
export function sendRoom(id: string, text: string, files: Blob[], sticker?: string) {
  const clientId = newId(), replyTo = roomState(id).replyTo || undefined
  const local: RMsg = {
    id: 'local-' + clientId, clientId, roomId: id, from: 'user', text, sticker, replyTo, ts: Date.now(), local: 'sending', files,
    images: files.map(f => ({ id: '', url: URL.createObjectURL(f) })),
  }
  setRoom(id, s => ({ messages: [...s.messages, local], replyTo: '' }))
  readVisible()
  void deliverRoom(local)
}
export function retryRoom(id: string, clientId: string) {
  const m = roomState(id).messages.find(x => x.clientId === clientId)
  if (!m) return
  setRoom(id, s => ({ messages: s.messages.map(x => x.clientId === clientId ? { ...x, local: 'sending', error: undefined } : x) }))
  void deliverRoom(m)
}
export const discardRoom = (id: string, clientId: string) => setRoom(id, s => ({ messages: s.messages.filter(x => x.clientId !== clientId) }))
async function deliverRoom(m: RMsg) {
  try {
    const refs = await upload(m.files)
    const saved = await api.sendRoom(m.roomId, { text: m.text, images: refs.map(r => r.id), clientId: m.clientId!, replyTo: m.replyTo, sticker: m.sticker })
    setRoom(m.roomId, s => ({ messages: mergeMessages(s.messages, [saved]) }))
    bumpLast({ kind: 'room', id: m.roomId }, { text: m.text || (m.sticker ? t('[表情]') : t('[图片]')), ts: saved.ts, from: 'user' })
  } catch (e) {
    setRoom(m.roomId, s => ({ messages: s.messages.map(x => x.clientId === m.clientId ? { ...x, local: 'failed', error: errText(e) } : x) }))
  }
}
export async function stopRoom(id: string) {
  try { await api.roomStop(id) } catch (e) { toast(errText(e), 'error') }
  setRoom(id, { typing: {} })
}

function bumpLast(v: NonNullable<View>, last: { text: string; ts: number; role?: 'user' | 'pet'; from?: string }) {
  if (v.kind === 'pet') set(s => ({ pets: s.pets.map(p => p.id === v.id && (!p.lastMessage || p.lastMessage.ts <= last.ts) ? { ...p, lastMessage: { text: last.text, ts: last.ts, role: last.role ?? 'pet' } } : p) }))
  else set(s => ({ rooms: s.rooms.map(r => r.id === v.id && (!r.lastMessage || r.lastMessage.ts <= last.ts) ? { ...r, lastMessage: { text: last.text, ts: last.ts, from: last.from ?? 'user' } } : r) }))
}

// ---------- boot ----------
const syntheticPets = (b: Boot): PetSummary[] => [{
  id: 'main', profile: b.profile, status: b.status, onboarded: b.onboarded, createdAt: b.profile?.bornAt ?? 0, order: 0, muted: false, unread: 0,
}]

export async function boot() {
  try {
    const b: Boot = await api.boot('main')
    const pets = b.pets?.length ? b.pets : syntheticPets(b)
    set({ pets, rooms: b.rooms ?? [], ...(b.customStickers ? { customStickers: b.customStickers } : {}) })
    setPet('main', fromBoot('main', b))
    // open what was open last time, if it still exists
    const last = saved('openfish:view') ?? ''
    const lastPet = last.startsWith('p:') && pets.some(p => p.id === last.slice(2) && p.onboarded) ? last.slice(2) : ''
    const lastRoom = last.startsWith('r:') && (b.rooms ?? []).some(r => r.id === last.slice(2)) ? last.slice(2) : ''
    const first = pets.find(p => p.id === 'main' && p.onboarded) ?? pets.find(p => p.onboarded) ?? pets[0]
    const petId = lastPet || first?.id || 'main'
    setApiPet(petId)
    set({ petId, view: lastRoom ? { kind: 'room', id: lastRoom } : { kind: 'pet', id: petId } })
    if (petId !== 'main') setPet(petId, { config: b.config })
    applyBoot(petId === 'main' ? b : { ...b, onboarded: pets.some(p => p.onboarded) })
    if (b.hasKey && (b.onboarded || pets.some(p => p.onboarded))) {
      await loadPet(petId, true)
      if (lastRoom) void loadRoom(lastRoom)
      // a phone with several conversations opens at the list: nothing is read yet
      if (matchMedia('(min-width: 900px)').matches || !listMatters(state)) markRead(lastRoom ? { kind: 'room', id: lastRoom } : { kind: 'pet', id: petId })
      connect()
    }
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) set({ phase: 'pair', bootError: e.message })
    else set({ phase: 'offline', bootError: errText(e) })
  }
}

/** A boot answer for the current pet (also used by the first-run screens). */
export function applyBoot(b: Boot) {
  const id = state.petId
  setPet(id, fromBoot(id, b))
  if (b.pets?.length) set({ pets: b.pets })
  if (b.rooms) set({ rooms: b.rooms })
  if (b.customStickers) set({ customStickers: b.customStickers })
  set({ local: b.local !== false, phase: !b.onboarded ? 'onboard' : !b.hasKey ? 'key' : 'ready' })
  adoptServerUi(b.config?.ui)
  if (b.config?.ui) setLangPref(b.language ?? b.config.ui.language)
  setTabIcon(state.profile?.avatar || '/art/avatar.webp')
}

export function setLiveOpen(liveOpen: boolean) {
  set({ liveOpen })
  save('openfish:live', liveOpen ? '1' : '0')
}

// ---------- activity (she uses the computer, e.g. scrolls Douyin) ----------
export const activityLive = (a: Activity | null) => !!a && ['starting', 'running', 'waiting_user', 'paused'].includes(a.state)
function gotActivity(id: string, a: Activity) {
  setPet(id, s => ({ activity: activityLive(a) ? a : s.activity?.id === a.id ? null : s.activity, activities: { ...s.activities, [a.id]: a } }))
}
export async function refreshActivity(id = state.petId) {
  try {
    const r = await api.activity(id)
    const seen: Record<string, Activity> = {}
    for (const a of r?.recent ?? []) seen[a.id] = a
    if (r?.current) seen[r.current.id] = r.current
    setPet(id, s => ({ activities: { ...seen, ...s.activities }, activity: r?.current && activityLive(r.current) ? r.current : null }))
  } catch { /* older server without activities */ }
}
export async function startActivity(a: { kind: Activity['kind']; goal: string; url?: string }) {
  const id = state.petId
  try { gotActivity(id, await api.startActivity(a)) } catch (e) { toast(errText(e), 'error') }
}
export async function stopActivity(aid: string) {
  const id = state.petId
  try { const r = await api.stopActivity(aid); if (!r?.current) setPet(id, { activity: null }); else gotActivity(id, r.current) } catch (e) { toast(errText(e), 'error') }
}
export async function resumeActivity(aid: string) {
  const id = state.petId
  try { const r = await api.resumeActivity(aid); if (r?.current) gotActivity(id, r.current) } catch (e) { toast(errText(e), 'error') }
}

export async function refreshToday(id = state.petId) {
  try { const today = await api.today(id); setPet(id, { today }) } catch { /* the live panel shows its own empty state */ }
}
async function refreshStatus(id: string) {
  try { const status = await api.status(id); setPet(id, { status }) } catch { /* shown as unknown */ }
}

// ---------- live events ----------
let es: EventSource | null = null
let retryMs = 1000
let everConnected = false

export function connect() {
  hookVisibleRead()
  es?.close()
  es = createMobileEventSource('/api/events')
  es.onopen = () => {
    const wasDown = state.conn === 'reconnecting'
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

/** After a lost connection: the list, then every pet and group already on the page. */
async function catchUp() {
  try {
    const b = await api.boot('main')
    if (b.pets) set({ pets: b.pets })
    if (b.rooms) set({ rooms: b.rooms })
    if (b.customStickers) set({ customStickers: b.customStickers })
    setPet('main', fromBoot('main', b))
    adoptServerUi(b.config?.ui)
    const pets = Object.keys(state.per).filter(id => state.per[id].loaded && (id === 'main' || state.pets.some(p => p.id === id)))
    await Promise.all([
      ...pets.map(id => loadPet(id, true)),
      ...Object.keys(state.roomState).filter(id => state.rooms.some(r => r.id === id)).map(id => loadRoom(id, true)),
    ])
    setTabIcon(state.profile?.avatar || '/art/avatar.webp')
    if (state.view && onScreen(state.view)) markRead(state.view)
    // round 4 things the room shows, if it was open
    if (state.weather) void refreshWeather()
    for (const id of Object.keys(state.per)) if (state.per[id].wardrobe) void refreshWardrobe(id)
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) set({ phase: 'pair' })
  }
}

/** Something new from a pet or a group; App decides about sound, toast and notification. */
export interface Incoming { view: NonNullable<View>; from: string; text: string; images: number; sticker?: string; muted: boolean; visible: boolean }
type Listener = (m: Incoming) => void
const listeners = new Set<Listener>()
export const onIncoming = (f: Listener) => { listeners.add(f); return () => { listeners.delete(f) } }
/** Kept for older callers: only her own chat messages. */
export const onPetMessage = (f: (m: ChatMessage) => void) => onIncoming(x => { if (x.view.kind === 'pet') f({ id: '', role: 'pet', text: x.text, images: [], sticker: x.sticker, ts: Date.now(), turnId: '' }) })

function incoming(v: NonNullable<View>, from: string, m: { text: string; images: ImageRef[]; sticker?: string; ts: number }) {
  const visible = onScreen(v)
  const muted = v.kind === 'pet' ? !!summaryOf(v.id)?.muted : !!state.rooms.find(r => r.id === v.id)?.muted
  if (visible) markRead(v)
  else if (v.kind === 'pet') set(s => ({ pets: s.pets.map(p => p.id === v.id ? { ...p, unread: p.unread + 1 } : p) }))
  else set(s => ({ rooms: s.rooms.map(r => r.id === v.id ? { ...r, unread: r.unread + 1 } : r) }))
  for (const f of listeners) f({ view: v, from, text: m.text, images: m.images.length, sticker: m.sticker, muted, visible })
}

const preview = (m: { text: string; images: ImageRef[]; sticker?: string }) => m.text || (m.sticker ? t('[表情]') : m.images.length ? t('[图片]') : '')

function onEvent(e: WireEvent | AppEvent) {
  switch (e.type) {
    case 'pets': {
      // the server's unread wins, except for the conversation on screen (and make sure the server learns it was read)
      const v = state.view
      const active = v?.kind === 'pet' && onScreen(v) ? v : null
      const activeUnread = active ? e.pets.find(p => p.id === active.id)?.unread ?? 0 : 0
      set({ pets: e.pets.map(p => active && active.id === p.id ? { ...p, unread: 0 } : p) })
      if (active && activeUnread > 0) markRead(active)
      for (const p of e.pets) if (p.status && state.per[p.id]) setPet(p.id, x => x.status === p.status ? {} : { status: p.status })
      // her avatar may follow her clothes (round 4): the list carries the new one
      for (const p of e.pets) { const pr = state.per[p.id]?.profile; if (pr && p.profile && pr.avatar !== p.profile.avatar) setProfile({ ...pr, avatar: p.profile.avatar }, p.id) }
      return
    }
    case 'rooms': {
      const v = state.view
      const active = v?.kind === 'room' && onScreen(v) ? v : null
      const activeUnread = active ? e.rooms.find(r => r.id === active.id)?.unread ?? 0 : 0
      set({ rooms: e.rooms.map(r => active && active.id === r.id ? { ...r, unread: 0 } : r) })
      if (active && activeUnread > 0) markRead(active)
      return
    }
    case 'room_message': {
      const m = e.message
      const known = roomState(m.roomId).messages.some(x => x.id === m.id || (m.clientId && x.clientId === m.clientId))
      if (state.roomState[m.roomId]?.loaded) setRoom(m.roomId, s => {
        const typing = { ...s.typing }; delete typing[m.from]
        return { messages: mergeMessages(s.messages, [m]), typing }
      })
      if (!known && m.from !== 'user' && m.from !== 'system') {
        const before = state.rooms.find(r => r.id === m.roomId)?.lastMessage
        if (!before || before.ts < m.ts) bumpLast({ kind: 'room', id: m.roomId }, { text: preview(m), ts: m.ts, from: m.from })
        incoming({ kind: 'room', id: m.roomId }, m.from, m)
      } else if (known && m.from !== 'user' && m.from !== 'system' && onScreen({ kind: 'room', id: m.roomId })) markRead({ kind: 'room', id: m.roomId })
      return
    }
    case 'weather': set({ weather: e.weather }); return
    case 'stickers': set({ customStickers: e.stickers }); return
    case 'room_typing':
      setRoom(e.roomId, s => {
        const typing = { ...s.typing }
        if (e.active) typing[e.petId] = Date.now(); else delete typing[e.petId]
        return { typing }
      })
      return
  }
  petEvent('petId' in e && e.petId ? e.petId : 'main', e)
}

function petEvent(id: string, e: AppEvent) {
  const loaded = !!state.per[id]?.loaded
  switch (e.type) {
    case 'message': {
      const m = e.message
      const known = petState(id).messages.some(x => x.id === m.id)
      if (loaded) setPet(id, s => ({ messages: mergeMessages(s.messages, [m]), waiting: m.role === 'pet' ? 0 : s.waiting }))
      if (!known) bumpLast({ kind: 'pet', id }, { text: preview(m), ts: m.ts, role: m.role })
      if (m.role === 'pet' && !known && (m.text || m.sticker || m.images.length)) incoming({ kind: 'pet', id }, id, m)
      else if (m.role === 'pet' && known && onScreen({ kind: 'pet', id })) markRead({ kind: 'pet', id })
      break
    }
    case 'typing': setPet(id, { typing: e.active }); break
    case 'tool': setPet(id, s => {
      const i = s.tools.findIndex(x => x.id === e.run.id)
      const tools = i >= 0 ? s.tools.map(x => x.id === e.run.id ? e.run : x) : [...s.tools, e.run]
      return { tools: tools.slice(-200) }
    }); break
    case 'approval':
      setPet(id, s => ({ approvals: [...s.approvals.filter(a => a.id !== e.approval.id), e.approval] }))
      if (!onScreen({ kind: 'pet', id })) {
        const name = profileOf(id)?.name || t('大肥鱼')
        toast(t('{name}想做一件事，需要你同意', { name }), 'pet', () => openPet(id))
      }
      break
    case 'approval_done': setPet(id, s => ({ decided: { ...s.decided, [e.id]: e.decision } })); break
    case 'status': {
      const prev = petState(id).status
      setPet(id, { status: e.status })
      set(s => ({ pets: s.pets.map(p => p.id === id ? { ...p, status: e.status } : p) }))
      if (loaded && (prev?.activity !== e.status.activity || prev?.text !== e.status.text)) void refreshToday(id)
      break
    }
    case 'context': setPet(id, { context: e.context }); break
    case 'activity': gotActivity(id, e.activity); break
    case 'compaction':
      setPet(id, { compaction: e.phase === 'start' ? 'start' : e.phase === 'error' ? 'error' : 'idle' })
      if (id === state.petId && e.phase === 'done') toast(t('整理好了：旧的聊天已经压缩成记忆'), 'info')
      if (id === state.petId && e.phase === 'error') toast(e.detail || t('压缩没成功，稍后会再试'), 'error')
      break
    case 'memory': if (id === state.petId) window.dispatchEvent(new CustomEvent('openfish:memory', { detail: e })); break
    case 'settings': applySettingsPatch(id, e.patch); break
    case 'care': gotCare(id, e.care); break
    case 'wardrobe': setPet(id, { wardrobe: e.wardrobe }); break
    case 'channel': window.dispatchEvent(new CustomEvent('openfish:channel', { detail: { petId: id, channel: e.channel } })); break // chat apps: the settings section listens
    case 'error':
      setPet(id, { waiting: 0 })
      toast(id === state.petId || state.pets.length < 2 ? e.message : t('{name}：{why}', { name: profileOf(id)?.name ?? '', why: e.message }), 'error')
      break
  }
}

// ---------- round 4: feeding and gifts, her clothes, the weather ----------
function gotCare(id: string, c: CareEvent) {
  setPet(id, s => ({
    lastCare: c,
    // a gift she keeps (or that waits by her pillow) counts one more on its sticker
    careMenu: s.careMenu && c.kind === 'gift' && (c.outcome === 'kept' || c.outcome === 'asleep')
      ? s.careMenu.map(x => x.id === c.item && x.kind === 'gift' ? { ...x, count: (x.count ?? 0) + 1 } : x) : s.careMenu,
    status: s.status ? { ...s.status, energy: c.body.energy, fullness: c.body.fullness, hunger: 100 - c.body.fullness, affection: c.body.closeness } : s.status,
  }))
}
export async function loadCareMenu(id = state.petId) {
  try { const careMenu = await r4.careMenu(id); setPet(id, { careMenu }) } catch { if (!petState(id).careMenu) setPet(id, { careMenu: [] }) } // an older server: nothing to hand her
}
/** Hands her something from the room tray or the composer; the server's answer says what she did. Throws ApiError. */
export const giveCare = (r: CareRequest, id = state.petId) => r4.care(r, id)
export async function refreshWardrobe(id = state.petId) {
  try { const wardrobe = await r4.wardrobe(id); setPet(id, { wardrobe }) } catch { /* an older server: no wardrobe */ }
}
export async function setWardrobe(p: { pin?: string | null; wear?: string; avatarFollows?: boolean }, id = state.petId) {
  try { const wardrobe = await r4.setWardrobe(p, id); setPet(id, { wardrobe }); return wardrobe } catch (e) { toast(errText(e), 'error'); return null }
}
export async function refreshWeather() {
  try { set({ weather: await r4.weather() }) } catch { /* an older server: no weather */ }
}

// ---------- custom sticker pack ----------
export async function addCustomSticker(fileId: string, label: string): Promise<CustomSticker> {
  const s = await api.addSticker({ fileId, label })
  set(st => ({
    customStickers: st.customStickers.some(x => x.id === s.id)
      ? st.customStickers.map(x => x.id === s.id ? s : x)
      : [...st.customStickers, s],
  }))
  return s
}
export async function renameCustomSticker(id: string, label: string): Promise<CustomSticker> {
  const s = await api.renameSticker(id, label)
  set(st => ({ customStickers: st.customStickers.map(x => x.id === s.id ? s : x) }))
  return s
}
export async function deleteCustomSticker(id: string): Promise<void> {
  await api.deleteSticker(id)
  set(st => ({ customStickers: st.customStickers.filter(x => x.id !== id) }))
}
// The page language changed: menu and wardrobe names come from the server in the page's language, so ask again.
onLangChange(() => {
  for (const id of Object.keys(state.per)) {
    if (state.per[id].careMenu?.length) void loadCareMenu(id)
    if (state.per[id].wardrobe) void refreshWardrobe(id)
  }
})

const SHARED_PARTS = ['ui', 'provider', 'tools', 'computer', 'server'] as const
function deepMerge<T>(a: T, b: unknown): T {
  if (!b || typeof b !== 'object' || Array.isArray(b) || !a || typeof a !== 'object') return (b === undefined ? a : b) as T
  const out: Record<string, unknown> = { ...(a as Record<string, unknown>) }
  for (const [k, v] of Object.entries(b)) out[k] = deepMerge(out[k], v)
  return out as T
}
/** She changed a setting after the owner clicked 允许: take it over, and look/size/language on this device at once. */
function applySettingsPatch(id: string, patch: DeepPartial<Config>) {
  for (const pid of Object.keys(state.per)) {
    const c = state.per[pid].config
    if (!c) continue
    if (pid === id) setPet(pid, { config: deepMerge(c, patch) })
    else {
      const shared: Record<string, unknown> = {}
      for (const k of SHARED_PARTS) if (patch[k]) shared[k] = patch[k]
      if (Object.keys(shared).length) setPet(pid, { config: deepMerge(c, shared) })
    }
  }
  if (patch.lang) set(s => ({ pets: s.pets.map(p => p.id === id ? { ...p, lang: patch.lang } : p) }))
  if (patch.ui?.theme) setTheme(patch.ui.theme)
  if (patch.ui?.fontScale) setScale(patch.ui.fontScale)
  if (patch.ui && 'language' in patch.ui) setLangPref(patch.ui.language)
}

// a pet that stopped typing without telling us (lost event) stops showing the dots after a minute
const typingTimer = setInterval(() => {
  const now = Date.now()
  for (const [id, r] of Object.entries(state.roomState)) {
    if (Object.values(r.typing).some(ts => now - ts > 60_000))
      setRoom(id, s => ({ typing: Object.fromEntries(Object.entries(s.typing).filter(([, ts]) => now - ts <= 60_000)) }))
  }
}, 10_000)
;(typingTimer as { unref?: () => void }).unref?.()

export { apiPet }
