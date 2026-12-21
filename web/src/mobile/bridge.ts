// Dual-mode mobile bridge for OpenFish Android (Capacitor 7):
// - Mode 'standalone': 100% local on phone (localStorage + direct LLM calls via CapacitorHttp)
// - Mode 'lan': connects to PC OpenFish server over Wi-Fi using Bearer token & ?token= for SSE / files
import { useSyncExternalStore } from 'react'
import { t } from '../i18n.ts'
import {
  createStandaloneEventSource, findStandalonePetSlotForBackup, importStandaloneBackup, inspectStandaloneBackup,
  resolveStandaloneFileUrl, standaloneFetch,
} from './standalone.ts'

export { inspectStandaloneBackup }

export type MobileMode = 'unset' | 'standalone' | 'lan'

export interface LanConfig {
  serverUrl: string
  token: string
  pairedAt?: number
  serverVersion?: string
}

export interface PingResult {
  ok: boolean
  serverUrl: string
  extractedPin?: string
  version?: string
  lanEnabled?: boolean
  error?: string
  hint?: string
}

const MOBILE_MODE_KEY = 'openfish:mobile_mode'
const LAN_CONFIG_KEY = 'openfish:lan_config'
const MOBILE_FORCE_KEY = 'openfish:mobile_force'

// Capture browser/Capacitor native fetch and EventSource BEFORE installing our /api/* router
const rawFetch: typeof fetch = globalThis.fetch.bind(globalThis)
const RawEventSource: typeof EventSource | undefined = typeof globalThis.EventSource !== 'undefined' ? globalThis.EventSource : undefined

// ---------- Platform & Mode State ----------
function safeGet(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
function safeSet(key: string, val: string | null): void {
  try {
    if (val === null) localStorage.removeItem(key)
    else localStorage.setItem(key, val)
  } catch { /* ignore private mode */ }
}

export function isNativeCapacitor(): boolean {
  if (typeof window === 'undefined') return false
  const cap = (window as any).Capacitor
  if (!cap) return false
  if (typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) return true
  const plat = typeof cap.getPlatform === 'function' ? cap.getPlatform() : cap.platform
  return plat === 'android' || plat === 'ios'
}

export function isMobileApp(): boolean {
  if (typeof window === 'undefined') return false
  if (isNativeCapacitor()) return true
  if (document.documentElement.dataset.shell === 'mobile') return true
  if (/[?&]mobile=1\b/.test(location.search)) return true
  return safeGet(MOBILE_FORCE_KEY) === '1'
}

const modeListeners = new Set<(mode: MobileMode) => void>()
let switcherOpen = false
const switcherListeners = new Set<() => void>()

export function getMobileMode(): MobileMode {
  const raw = safeGet(MOBILE_MODE_KEY)
  return raw === 'standalone' || raw === 'lan' ? raw : 'unset'
}

export function setMobileMode(mode: MobileMode): void {
  safeSet(MOBILE_MODE_KEY, mode === 'unset' ? null : mode)
  switcherOpen = false
  for (const fn of modeListeners) fn(mode)
  for (const fn of switcherListeners) fn()
}

export function onMobileModeChange(fn: (mode: MobileMode) => void): () => void {
  modeListeners.add(fn)
  return () => { modeListeners.delete(fn) }
}

const subscribeMode = (fn: () => void) => onMobileModeChange(() => fn())
export function useMobileMode(): MobileMode {
  return useSyncExternalStore(subscribeMode, getMobileMode)
}

export function openModeSwitcher(): void {
  switcherOpen = true
  for (const fn of switcherListeners) fn()
}
export function closeModeSwitcher(): void {
  if (!switcherOpen) return
  switcherOpen = false
  for (const fn of switcherListeners) fn()
}
export function isModeSwitcherOpen(): boolean { return switcherOpen }
const subscribeSwitcher = (fn: () => void) => { switcherListeners.add(fn); return () => { switcherListeners.delete(fn) } }
export function useModeSwitcherOpen(): boolean {
  return useSyncExternalStore(subscribeSwitcher, isModeSwitcherOpen)
}

export function getLanConfig(): LanConfig | null {
  try {
    const raw = safeGet(LAN_CONFIG_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.serverUrl === 'string' && parsed.serverUrl) {
      return {
        serverUrl: parsed.serverUrl.replace(/\/+$/, ''),
        token: typeof parsed.token === 'string' ? parsed.token : '',
        ...(typeof parsed.pairedAt === 'number' ? { pairedAt: parsed.pairedAt } : {}),
        ...(typeof parsed.serverVersion === 'string' ? { serverVersion: parsed.serverVersion } : {}),
      }
    }
  } catch { /* ignore */ }
  return null
}

export function setLanConfig(cfg: LanConfig | null): void {
  if (!cfg) {
    safeSet(LAN_CONFIG_KEY, null)
  } else {
    safeSet(LAN_CONFIG_KEY, JSON.stringify({ ...cfg, serverUrl: cfg.serverUrl.replace(/\/+$/, '') }))
  }
  for (const fn of modeListeners) fn(getMobileMode())
}

export function apiBase(): string {
  if (!isMobileApp() || getMobileMode() !== 'lan') return ''
  return getLanConfig()?.serverUrl ?? ''
}

// ---------- Native Android Local Notifications (@capacitor/local-notifications) ----------
const NOTIFY_CHANNEL_ID = 'openfish_messages'
let notifyChannelReady = false

function getLocalNotificationsPlugin(): any {
  if (typeof window === 'undefined') return null
  return (window as any).Capacitor?.Plugins?.LocalNotifications ?? null
}

export function isMobileNotifySupported(): boolean {
  return isMobileApp() && !!getLocalNotificationsPlugin()
}

async function ensureNotifyChannel(plugin: any): Promise<void> {
  if (notifyChannelReady) return
  try {
    if (typeof plugin?.createChannel === 'function') {
      await plugin.createChannel({
        id: NOTIFY_CHANNEL_ID,
        name: 'OpenFish Messages',
        importance: 4,
        vibration: true,
        sound: 'default',
      })
    }
    notifyChannelReady = true
  } catch {
    notifyChannelReady = true
  }
}

export async function initMobileNotifications(): Promise<void> {
  if (!isMobileNotifySupported()) return
  const plugin = getLocalNotificationsPlugin()
  if (!plugin) return
  await ensureNotifyChannel(plugin)
  try {
    await plugin.checkPermissions?.()
  } catch { /* ignore */ }
}

export async function requestMobileNotifyPermission(): Promise<boolean> {
  if (!isMobileNotifySupported()) return false
  const plugin = getLocalNotificationsPlugin()
  if (!plugin) return false
  try {
    const cur = await plugin.checkPermissions?.()
    if (cur?.display === 'granted') return true
    const req = await plugin.requestPermissions?.()
    return req?.display === 'granted'
  } catch {
    return false
  }
}

export async function sendMobileNotification(
  title: string,
  body: string,
  opts?: { id?: number; tag?: string },
): Promise<boolean> {
  if (!isMobileNotifySupported()) return false
  const plugin = getLocalNotificationsPlugin()
  if (!plugin?.schedule) return false
  try {
    await ensureNotifyChannel(plugin)
    const granted = await requestMobileNotifyPermission()
    if (!granted) return false
    const rawId = typeof opts?.id === 'number' && Number.isFinite(opts.id)
      ? Math.floor(opts.id)
      : Math.floor(Date.now() % 2000000000)
    const id = rawId > 0 ? rawId : 1
    await plugin.schedule({
      notifications: [{
        id,
        title: title || 'OpenFish',
        body: (body || '').slice(0, 220),
        channelId: NOTIFY_CHANNEL_ID,
        schedule: { at: new Date(Date.now() + 250) },
        smallIcon: 'ic_launcher',
        autoCancel: true,
        ...(opts?.tag ? { extra: { tag: opts.tag } } : {}),
      }],
    })
    return true
  } catch {
    return false
  }
}

// ---------- CORS-Free External HTTP Fetcher (CapacitorHttp + AbortController) ----------
export async function externalFetch(url: string, init?: RequestInit, timeoutMs = 45_000): Promise<Response> {
  const ctl = new AbortController()
  const extSig = init?.signal
  if (extSig?.aborted) throw new DOMException('Aborted', 'AbortError')
  const onExtAbort = () => ctl.abort()
  extSig?.addEventListener('abort', onExtAbort, { once: true })
  const timer = setTimeout(() => ctl.abort('timeout'), timeoutMs)

  try {
    try {
      return await rawFetch(url, { ...init, signal: ctl.signal })
    } catch (err) {
      if (ctl.signal.aborted) throw err
      // Fallback directly to CapacitorHttp.request if rawFetch hit WebView CORS
      const capHttp = (globalThis as any).Capacitor?.Plugins?.CapacitorHttp
      if (capHttp?.request && !(init?.body instanceof Blob)) {
        const headersObj: Record<string, string> = {}
        if (init?.headers) new Headers(init.headers).forEach((v, k) => { headersObj[k] = v })
        let data: unknown = undefined
        if (typeof init?.body === 'string' && init.body.length) {
          try { data = JSON.parse(init.body) } catch { data = init.body }
        }
        const r = await capHttp.request({
          url,
          method: (init?.method ?? 'GET').toUpperCase(),
          headers: headersObj,
          ...(data !== undefined ? { data } : {}),
          connectTimeout: Math.min(timeoutMs, 15_000),
          readTimeout: timeoutMs,
          responseType: 'text',
        })
        const bodyText = typeof r.data === 'string' ? r.data : JSON.stringify(r.data ?? null)
        return new Response(bodyText, {
          status: Number(r.status) || 200,
          headers: r.headers && typeof r.headers === 'object' ? r.headers : { 'content-type': 'application/json' },
        })
      }
      throw err
    }
  } finally {
    clearTimeout(timer)
    extSig?.removeEventListener('abort', onExtAbort)
  }
}

// ---------- LAN URL Normalization, Ping & Pairing ----------
export function parseServerInput(raw: string): { serverUrl: string; pin?: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { serverUrl: '' }

  let extractedPin: string | undefined
  const pinMatch = trimmed.match(/[#?&]pair=(\d{4,8})\b/i)
  if (pinMatch) extractedPin = pinMatch[1]

  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  try {
    const u = new URL(withProto)
    if (!u.hostname) return { serverUrl: '', pin: extractedPin }
    if (!u.port && u.protocol === 'http:' && (/^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname) || u.hostname === 'localhost' || u.hostname.endsWith('.local') || !u.hostname.includes('.'))) {
      u.port = '5210'
    }
    const serverUrl = `${u.protocol}//${u.host}`
    return { serverUrl, ...(extractedPin ? { pin: extractedPin } : {}) }
  } catch {
    return { serverUrl: '', ...(extractedPin ? { pin: extractedPin } : {}) }
  }
}

export async function pingLanServer(rawInput: string): Promise<PingResult> {
  const { serverUrl, pin: extractedPin } = parseServerInput(rawInput)
  if (!serverUrl) {
    return { ok: false, serverUrl: '', extractedPin, error: t('地址格式不对，比如 192.168.1.5:5210') }
  }
  try {
    const res = await externalFetch(`${serverUrl}/api/ping`, { method: 'GET', headers: { accept: 'application/json' } }, 5_000)
    const text = await res.text()
    let data: any = null
    try { data = text ? JSON.parse(text) : null } catch { /* ignore */ }

    if (res.ok && data?.ok) {
      if (data.lan === false) {
        return {
          ok: false,
          serverUrl,
          extractedPin,
          lanEnabled: false,
          version: typeof data.version === 'string' ? data.version : undefined,
          error: t('电脑上的 OpenFish 关着「允许手机连接」'),
          hint: t('在电脑上打开 OpenFish → 设置 → 手机配对 → 打开「允许手机连接」'),
        }
      }
      return {
        ok: true,
        serverUrl,
        extractedPin,
        lanEnabled: true,
        version: typeof data.version === 'string' ? data.version : undefined,
      }
    }

    // Older OpenFish server without /api/ping returns 401 { needPair: true } or 404 JSON — confirms HTTP server is reachable!
    if ((res.status === 401 || res.status === 404) && data && typeof data.error === 'string') {
      return { ok: true, serverUrl, extractedPin, lanEnabled: true }
    }
    if (res.status === 403) {
      return {
        ok: false,
        serverUrl,
        extractedPin,
        lanEnabled: false,
        error: data?.error || t('电脑上的 OpenFish 关着「允许手机连接」'),
        hint: t('在电脑上打开 OpenFish → 设置 → 手机配对 → 打开「允许手机连接」'),
      }
    }
    return {
      ok: false,
      serverUrl,
      extractedPin,
      error: data?.error || t('连不上这台电脑（{url}）', { url: serverUrl }),
    }
  } catch {
    return {
      ok: false,
      serverUrl,
      extractedPin,
      error: t('连不上这台电脑（{url}）', { url: serverUrl }),
      hint: t('请确认：① 手机和电脑连着同一个 Wi-Fi（关掉访客网络隔离） ② 电脑上的 OpenFish 正在运行且开了「允许手机连接」 ③ 防火墙或 VPN（TUN 模式）没有拦住 5210 端口'),
    }
  }
}

export async function pairLanServer(rawInput: string, pin: string): Promise<LanConfig> {
  const { serverUrl, pin: urlPin } = parseServerInput(rawInput)
  if (!serverUrl) throw new Error(t('地址格式不对，比如 192.168.1.5:5210'))
  const code = (pin || urlPin || '').trim()
  if (code.length < 4) throw new Error(t('请输入 6 位配对码'))

  const res = await externalFetch(
    `${serverUrl}/api/pair`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ pin: code }),
    },
    10_000,
  )
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { /* ignore */ }
  if (!res.ok) {
    throw new Error(data?.error || t('出错了（{status}）', { status: res.status }))
  }

  let token = typeof data?.token === 'string' ? data.token : ''
  if (!token) {
    const cookie = res.headers.get('set-cookie') || ''
    const m = cookie.match(/of_pair=([^;\s]+)/)
    if (m) token = decodeURIComponent(m[1])
  }

  const cfg: LanConfig = {
    serverUrl,
    token,
    pairedAt: Date.now(),
    ...(typeof data?.version === 'string' ? { serverVersion: data.version } : {}),
  }
  setLanConfig(cfg)
  setMobileMode('lan')
  return cfg
}

// ---------- Asset & Relative URL Resolution ----------
function withTokenQuery(url: string, token: string): string {
  if (!token || /[?&]token=/.test(url)) return url
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
}

export function resolveAssetUrl(url: string | undefined | null): string {
  if (!url) return ''
  if (/^(data:|blob:|https?:\/\/)/i.test(url)) return url
  // Keep bundled /art/... assets fast from local APK WebViewAssetLoader
  if (url.startsWith('/art/')) return url
  if (!isMobileApp()) return url

  const mode = getMobileMode()
  if (mode === 'standalone') {
    return resolveStandaloneFileUrl(url)
  }
  if (mode === 'lan') {
    const lan = getLanConfig()
    if (!lan?.serverUrl) return url
    if (url.startsWith('/files/') || url.startsWith('/api/activity/frame')) {
      return withTokenQuery(`${lan.serverUrl}${url}`, lan.token)
    }
    if (url.startsWith('/')) return `${lan.serverUrl}${url}`
  }
  return url
}

function rewriteLanJsonAssets(value: unknown, lan: LanConfig): unknown {
  if (typeof value === 'string') {
    if (value.startsWith('/files/') || value.startsWith('/api/activity/frame')) {
      return withTokenQuery(`${lan.serverUrl}${value}`, lan.token)
    }
    return value
  }
  if (Array.isArray(value)) return value.map(item => rewriteLanJsonAssets(item, lan))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = rewriteLanJsonAssets(v, lan)
    return out
  }
  return value
}

// ---------- Dual-Mode Fetch & EventSource ----------
function extractPath(input: RequestInfo | URL): string | null {
  const str = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (str.startsWith('/')) return str
  if (typeof location !== 'undefined' && str.startsWith(location.origin + '/')) {
    return str.slice(location.origin.length)
  }
  return null
}

export async function mobileFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!isMobileApp()) return rawFetch(input, init)

  const relPath = extractPath(input)
  if (!relPath || relPath.startsWith('/art/')) {
    return rawFetch(input, init)
  }
  if (!relPath.startsWith('/api/') && !relPath.startsWith('/files/')) {
    return rawFetch(input, init)
  }

  const reqInit: RequestInit | undefined = input instanceof Request
    ? {
        method: init?.method ?? input.method,
        headers: init?.headers ?? input.headers,
        body: init?.body ?? (input.method !== 'GET' && input.method !== 'HEAD' ? await input.clone().blob() : undefined),
        signal: init?.signal ?? input.signal,
      }
    : init

  const mode = getMobileMode()
  if (mode === 'standalone') {
    return standaloneFetch(relPath, reqInit)
  }

  if (mode === 'lan') {
    const lan = getLanConfig()
    if (!lan?.serverUrl) {
      return new Response(
        JSON.stringify({ error: t('还没有连接电脑上的 OpenFish，请先配对或切换到手机独立模式'), needPair: true }),
        { status: 401, headers: { 'content-type': 'application/json; charset=utf-8' } },
      )
    }
    const headers = new Headers(reqInit?.headers)
    if (lan.token && !headers.has('authorization')) {
      headers.set('Authorization', `Bearer ${lan.token}`)
    }
    const targetUrl = relPath.startsWith('/files/')
      ? withTokenQuery(`${lan.serverUrl}${relPath}`, lan.token)
      : `${lan.serverUrl}${relPath}`

    const res = await externalFetch(targetUrl, { ...reqInit, credentials: 'omit', headers })
    const ct = res.headers.get('content-type') || ''
    if (res.ok && ct.includes('application/json') && relPath.startsWith('/api/')) {
      const txt = await res.text()
      try {
        const parsed = JSON.parse(txt)
        const rewritten = rewriteLanJsonAssets(parsed, lan)
        return new Response(JSON.stringify(rewritten), { status: res.status, headers: res.headers })
      } catch {
        return new Response(txt, { status: res.status, headers: res.headers })
      }
    }
    return res
  }

  // Mode 'unset': App.tsx shows ConnectScreen before booting; return calm 401 if boot() fires early
  return new Response(
    JSON.stringify({ error: t('选一种方式开始，以后随时可以在「设置」里切换'), needMode: true }),
    { status: 401, headers: { 'content-type': 'application/json; charset=utf-8' } },
  )
}

export async function pullLanBackupToStandalone(
  petId?: string,
  opts?: { mode?: 'auto' | 'new' | 'overwrite'; targetPetId?: string },
): Promise<{
  petId: string
  name: string
  importedMemories: number
  importedMessages: number
  createdNew: boolean
  matchedBy: 'syncId' | 'empty' | 'none'
}> {
  const lan = getLanConfig()
  if (getMobileMode() !== 'lan' || !lan?.serverUrl) {
    throw new Error(t('还没有连接电脑上的 OpenFish，请先配对或切换到手机独立模式'))
  }
  const path = petId && petId !== 'main' ? `/api/backup?pet=${encodeURIComponent(petId)}` : '/api/backup'
  const res = await mobileFetch(path, { method: 'GET', headers: { accept: 'application/json' } })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch { /* invalid JSON */ }
  if (!res.ok) {
    if (res.status === 404) {
      throw new Error(t('电脑版 OpenFish 版本过旧，请升级后再同步存档'))
    }
    throw new Error(data?.error || t('出错了（{status}）', { status: res.status }))
  }
  if (
    !data
    || typeof data !== 'object'
    || data.format !== 'openfish-save-v1'
    || typeof data.pet?.profile?.name !== 'string'
    || !data.pet.profile.name.trim()
    || typeof data.pet?.persona !== 'string'
  ) {
    throw new Error(t('电脑端返回的存档格式不对，请先升级电脑版 OpenFish'))
  }
  const autoSlot = findStandalonePetSlotForBackup(data)
  const slot = opts?.mode === 'new'
    ? { createNew: true, matchedBy: 'none' as const }
    : opts?.mode === 'overwrite'
      ? { createNew: false, petId: opts.targetPetId ?? autoSlot.petId, matchedBy: autoSlot.matchedBy }
      : autoSlot
  const imported = await importStandaloneBackup(data, slot)
  return {
    petId: imported.petId,
    name: imported.profile.name,
    importedMemories: imported.importedMemories,
    importedMessages: imported.importedMessages,
    createdNew: slot.createNew,
    matchedBy: slot.matchedBy,
  }
}

export function createMobileEventSource(path = '/api/events'): EventSource {
  if (!isMobileApp()) {
    if (!RawEventSource) throw new Error('EventSource unavailable')
    return new RawEventSource(path, { withCredentials: true })
  }

  const mode = getMobileMode()
  if (mode === 'standalone') {
    return createStandaloneEventSource()
  }

  if (mode === 'lan') {
    const lan = getLanConfig()
    if (!lan?.serverUrl || !RawEventSource) return createStandaloneEventSource()
    const url = withTokenQuery(`${lan.serverUrl}${path}`, lan.token)
    const es = new RawEventSource(url)
    // Wrap onmessage so /files/... image & frame URLs in live SSE events resolve against the LAN server
    let userOnMessage: ((this: EventSource, ev: MessageEvent) => any) | null = null
    es.addEventListener('message', (ev: MessageEvent) => {
      if (!userOnMessage) return
      let payloadData = ev.data
      if (typeof payloadData === 'string' && (payloadData.includes('"/files/') || payloadData.includes('"/api/activity/frame'))) {
        try {
          payloadData = JSON.stringify(rewriteLanJsonAssets(JSON.parse(payloadData), lan))
        } catch { /* keep raw */ }
      }
      userOnMessage.call(es, new MessageEvent('message', { data: payloadData }))
    })
    Object.defineProperty(es, 'onmessage', {
      configurable: true,
      get: () => userOnMessage,
      set: (fn) => { userOnMessage = typeof fn === 'function' ? fn : null },
    })
    return es
  }

  return createStandaloneEventSource()
}

// ---------- Global Bridge Installer (covers api-r4.ts, api-channels.ts, Settings.tsx, Stats.tsx, store.ts) ----------
let installed = false

export function installMobileBridge(): void {
  if (installed || typeof window === 'undefined') return
  installed = true

  if (isMobileApp()) {
    document.documentElement.dataset.shell = 'mobile'
  }

  // Intercept relative /api/* and /files/* calls made directly via window.fetch in modules outside api.ts
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!isMobileApp()) return rawFetch(input, init)
    const rel = extractPath(input)
    if (rel && (rel.startsWith('/api/') || rel.startsWith('/files/'))) {
      return mobileFetch(input, init)
    }
    return rawFetch(input, init)
  }) as typeof fetch

  // Intercept new EventSource('/api/events') so store.ts works out-of-the-box even before explicit wiring
  if (RawEventSource) {
    const MobileEventSourceProxy = function (this: unknown, url: string | URL, eventSourceInitDict?: EventSourceInit): EventSource {
      const str = String(url)
      if (isMobileApp() && (str.startsWith('/api/events') || (typeof location !== 'undefined' && str.startsWith(location.origin + '/api/events')))) {
        const rel = str.startsWith('/') ? str : str.slice(location.origin.length)
        return createMobileEventSource(rel)
      }
      return new RawEventSource(url, eventSourceInitDict)
    } as unknown as typeof EventSource
    Object.assign(MobileEventSourceProxy, { CONNECTING: 0, OPEN: 1, CLOSED: 2 })
    globalThis.EventSource = MobileEventSourceProxy
  }

  // Native Android polish: hardware back gesture & theme-aware status bar
  if (isNativeCapacitor()) {
    const plugins = (window as any).Capacitor?.Plugins
    plugins?.App?.addListener?.('backButton', ({ canGoBack }: { canGoBack?: boolean }) => {
      if (switcherOpen) {
        closeModeSwitcher()
        return
      }
      const dialog = document.querySelector('.tut-veil, .dialog-veil, .viewer, .hatch-layer, .room-sheet')
      if (dialog) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        return
      }
      if (canGoBack || window.history.length > 1) {
        window.history.back()
      } else {
        plugins?.App?.minimizeApp?.()
      }
    })

    const syncStatusBar = () => {
      const theme = document.documentElement.getAttribute('data-theme') || 'light'
      const bg = theme === 'navy' ? '#071330' : theme === 'dark' ? '#171717' : '#ffffff'
      const style = theme === 'light' ? 'LIGHT' : 'DARK' // Capacitor StatusBar Style.Light = dark icons on light bg
      plugins?.StatusBar?.setBackgroundColor?.({ color: bg }).catch?.(() => {})
      plugins?.StatusBar?.setStyle?.({ style }).catch?.(() => {})
    }
    syncStatusBar()
    new MutationObserver(syncStatusBar).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })

    void initMobileNotifications()
  }
}

installMobileBridge()
