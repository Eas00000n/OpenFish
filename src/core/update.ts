import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { UpdateInfo } from '../types.ts'
import { kvGet, kvSet } from './db.ts'
import type { CoreHub } from './hub.ts'

const RELEASES_API_URL = 'https://api.github.com/repos/Eas00000n/OpenFish/releases/latest'
const RELEASES_URL = 'https://github.com/Eas00000n/OpenFish/releases/latest'
const CACHE_TTL_MS = 6 * 60 * 60 * 1000 // 6 hours
const DEFAULT_TIMEOUT_MS = 4000
const MAX_RELEASE_NOTES_CHARS = 1200
const CACHE_KEY = 'update_cache_json'
const DISMISSED_KEY = 'update_dismissed'

const memCache = new WeakMap<DatabaseSync, UpdateInfo>()
let cachedAppVersion: string | null = null

function normalizeVersion(v: string): string {
  return String(v ?? '')
    .trim()
    .replace(/^v/i, '')
}

function parseSemver(v: string): [number, number, number] {
  const clean = normalizeVersion(v).split(/[-+]/)[0] ?? ''
  const parts = clean.split('.')
  const part = (i: number): number => {
    const raw = parts[i] ?? ''
    if (!/^\d+$/.test(raw)) return 0
    const n = Number.parseInt(raw, 10)
    return Number.isFinite(n) && n >= 0 ? n : 0
  }
  return [part(0), part(1), part(2)]
}

/** Compare normalized x.y.z semver strings (ignoring leading 'v' and pre-release/build suffixes). */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1
    if (pa[i] < pb[i]) return -1
  }
  return 0
}

/** Read root package.json version (cached, safe fallback '0.6.0'). */
export function readAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion
  try {
    const raw = readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
    const parsed = JSON.parse(raw) as { version?: unknown }
    if (typeof parsed?.version === 'string' && parsed.version.trim()) {
      cachedAppVersion = parsed.version.trim()
      return cachedAppVersion
    }
  } catch {}
  cachedAppVersion = '0.7.0'
  return cachedAppVersion
}

function safeKvGet(db: DatabaseSync, key: string): string | undefined {
  try {
    return kvGet(db, key)
  } catch {
    return undefined
  }
}

function safeKvSet(db: DatabaseSync, key: string, value: string): void {
  try {
    kvSet(db, key, value)
  } catch {}
}

function readDismissed(db: DatabaseSync): string {
  return normalizeVersion(safeKvGet(db, DISMISSED_KEY) ?? '')
}

function readCached(db: DatabaseSync): UpdateInfo | null {
  const fromMem = memCache.get(db)
  if (fromMem) return fromMem
  const raw = safeKvGet(db, CACHE_KEY)
  if (!raw) return null
  try {
    const p = JSON.parse(raw) as Partial<UpdateInfo>
    if (
      p &&
      typeof p === 'object' &&
      typeof p.latestVersion === 'string' &&
      p.latestVersion.length > 0 &&
      typeof p.releaseUrl === 'string' &&
      p.releaseUrl.length > 0 &&
      typeof p.checkedAt === 'number' &&
      Number.isFinite(p.checkedAt)
    ) {
      const info: UpdateInfo = {
        currentVersion: typeof p.currentVersion === 'string' ? p.currentVersion : readAppVersion(),
        latestVersion: normalizeVersion(p.latestVersion),
        hasUpdate: !!p.hasUpdate,
        dismissed: !!p.dismissed,
        status: p.status === 'update_available' || p.status === 'up_to_date' || p.status === 'offline' || p.status === 'error' ? p.status : 'up_to_date',
        releaseUrl: p.releaseUrl,
        ...(typeof p.releaseNotes === 'string' && p.releaseNotes ? { releaseNotes: p.releaseNotes.slice(0, MAX_RELEASE_NOTES_CHARS) } : {}),
        ...(typeof p.publishedAt === 'string' && p.publishedAt ? { publishedAt: p.publishedAt } : {}),
        checkedAt: p.checkedAt,
      }
      memCache.set(db, info)
      return info
    }
  } catch {}
  return null
}

function writeCached(db: DatabaseSync, info: UpdateInfo): void {
  memCache.set(db, info)
  safeKvSet(db, CACHE_KEY, JSON.stringify(info))
}

function decorate(info: UpdateInfo, currentVersion: string, dismissedVer: string, offlineFallback = false): UpdateInfo {
  const latestVersion = info.latestVersion ? normalizeVersion(info.latestVersion) : null
  const hasUpdate = !!latestVersion && compareSemver(latestVersion, currentVersion) > 0
  const dismissed = !!latestVersion && dismissedVer === latestVersion
  return {
    ...info,
    currentVersion,
    latestVersion,
    hasUpdate,
    dismissed,
    status: hasUpdate ? 'update_available' : offlineFallback ? 'offline' : 'up_to_date',
  }
}

export function dismissUpdate(hub: Pick<CoreHub, 'db'>, version: string): void {
  safeKvSet(hub.db, DISMISSED_KEY, normalizeVersion(version))
}

export async function checkForUpdate(
  hub: Pick<CoreHub, 'db'>,
  opts?: { force?: boolean; currentVersion?: string; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<UpdateInfo> {
  const currentVersion = normalizeVersion(opts?.currentVersion ?? readAppVersion()) || '0.6.0'
  const now = Date.now()
  const dismissedVer = readDismissed(hub.db)
  const cached = readCached(hub.db)

  if (cached && !opts?.force && now - cached.checkedAt < CACHE_TTL_MS) {
    return decorate(cached, currentVersion, dismissedVer, false)
  }

  const fallback = (): UpdateInfo => {
    if (cached) return decorate(cached, currentVersion, dismissedVer, true)
    return {
      currentVersion,
      latestVersion: null,
      hasUpdate: false,
      dismissed: false,
      status: 'offline',
      releaseUrl: RELEASES_URL,
      checkedAt: now,
    }
  }

  const fetchFn = opts?.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') return fallback()

  const timeoutMs = Math.max(100, opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  let signal: AbortSignal
  let timer: ReturnType<typeof setTimeout> | undefined
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    signal = AbortSignal.timeout(timeoutMs)
  } else {
    const ac = new AbortController()
    signal = ac.signal
    timer = setTimeout(() => ac.abort(new Error('timeout')), timeoutMs)
    timer.unref?.()
  }

  try {
    const res = await fetchFn(RELEASES_API_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'OpenFish',
      },
      signal,
    })
    if (!res || !res.ok) return fallback()

    const data = (await res.json()) as {
      tag_name?: unknown
      html_url?: unknown
      body?: unknown
      published_at?: unknown
    }
    if (!data || typeof data !== 'object' || typeof data.tag_name !== 'string') return fallback()

    const latestVersion = normalizeVersion(data.tag_name)
    if (!latestVersion || !/^\d+(?:\.\d+){0,2}/.test(latestVersion)) return fallback()

    const releaseUrl = typeof data.html_url === 'string' && /^https?:\/\//i.test(data.html_url) ? data.html_url : RELEASES_URL
    const rawNotes = typeof data.body === 'string' ? data.body.trim() : ''
    const releaseNotes = rawNotes ? rawNotes.slice(0, MAX_RELEASE_NOTES_CHARS) : undefined
    const publishedAt = typeof data.published_at === 'string' && data.published_at.trim() ? data.published_at.trim() : undefined

    const hasUpdate = compareSemver(latestVersion, currentVersion) > 0
    const dismissed = dismissedVer === latestVersion
    const info: UpdateInfo = {
      currentVersion,
      latestVersion,
      hasUpdate,
      dismissed,
      status: hasUpdate ? 'update_available' : 'up_to_date',
      releaseUrl,
      ...(releaseNotes ? { releaseNotes } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      checkedAt: Date.now(),
    }
    writeCached(hub.db, info)
    return info
  } catch {
    return fallback()
  } finally {
    if (timer) clearTimeout(timer)
  }
}
