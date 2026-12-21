import { useEffect, useState, useSyncExternalStore } from 'react'
import { api, type UpdateInfo } from '../api.ts'
import { Icon } from '../icons.tsx'
import { t } from '../i18n.ts'
import { openExternal } from '../shell.ts'
import { toast } from '../store.ts'
import { Dialog } from './Viewer.tsx'
import { version as webVersion } from '../../package.json'

interface UpdateState {
  info: UpdateInfo | null
  checking: boolean
}

let state: UpdateState = { info: null, checking: false }
let inflight: Promise<UpdateInfo | null> | null = null
let autoChecked = false
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

function setState(next: UpdateState) {
  state = next
  emit()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function getSnapshot() {
  return state
}

function useUpdateState() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Check for updates via /api/update. Offline-safe: never throws or shows error banners. */
export async function checkUpdateNow(force = false): Promise<UpdateInfo | null> {
  if (!force && inflight) return inflight
  setState({ ...state, checking: true })
  const task = (async () => {
    try {
      const info = await api.checkUpdate(force)
      setState({ info, checking: false })
      return info
    } catch {
      setState({ ...state, checking: false })
      return state.info
    }
  })()
  inflight = task
  void task.finally(() => {
    if (inflight === task) inflight = null
  })
  return task
}

async function dismissVersion(version: string) {
  if (state.info) {
    setState({ ...state, info: { ...state.info, dismissed: true } })
  }
  try {
    await api.dismissUpdate(version)
  } catch {
    /* ignore offline/network errors */
  }
}

export function UpdateBanner() {
  const { info } = useUpdateState()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (autoChecked || state.info) return
    const timer = window.setTimeout(() => {
      autoChecked = true
      void checkUpdateNow(false)
    }, 1500)
    return () => window.clearTimeout(timer)
  }, [])

  const latest = info?.latestVersion
  const showBanner = !!(info?.hasUpdate && !info.dismissed && latest)

  if (!showBanner && !open) return null

  const notes = info?.releaseNotes?.trim() || ''

  return (
    <>
      {showBanner && latest && (
        <div className="update-bar" role="region" aria-label={t('软件更新')}>
          <span className="update-bar-ic" aria-hidden="true">
            <Icon name="download" size={16} />
          </span>
          <span className="update-bar-text">
            {t('发现新版本 v{ver}', { ver: latest })}
          </span>
          <button
            type="button"
            className="update-bar-btn"
            onClick={() => setOpen(true)}
          >
            {t('查看更新')}
          </button>
          <button
            type="button"
            className="update-bar-x"
            aria-label={t('忽略这个版本')}
            title={t('忽略这个版本')}
            onClick={() => void dismissVersion(latest)}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      {open && info && latest && (
        <Dialog
          title={t('发现新版本 v{ver}', { ver: latest })}
          onClose={() => setOpen(false)}
          actions={(
            <>
              <button
                type="button"
                className="btn primary"
                onClick={() => openExternal(info.releaseUrl)}
              >
                <Icon name="external" size={16} />
                <span>{t('前往下载新版本')}</span>
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setOpen(false)
                  void dismissVersion(latest)
                }}
              >
                {t('忽略这个版本')}
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={() => setOpen(false)}
              >
                {t('稍后再说')}
              </button>
            </>
          )}
        >
          <div className="update-ver-row">
            <span className="tag num">v{info.currentVersion}</span>
            <span className="muted" aria-hidden="true">→</span>
            <span className="tag accent num">v{latest}</span>
          </div>
          {notes && <div className="update-notes">{notes}</div>}
        </Dialog>
      )}
    </>
  )
}

export function UpdateSettingsCard() {
  const { info, checking } = useUpdateState()
  const currentVersion = info?.currentVersion || webVersion || '0.7.0'
  const latest = info?.latestVersion
  const notes = info?.releaseNotes?.trim() || ''

  const onCheck = async () => {
    const res = await checkUpdateNow(true)
    if (res?.hasUpdate && res.latestVersion) {
      toast(t('发现新版本 v{ver}', { ver: res.latestVersion }), 'pet')
    } else if (res?.status === 'up_to_date') {
      toast(t('当前已经是最新版本'))
    } else {
      toast(t('当前无法连接更新服务器（无网或弱网不影响正常使用）'))
    }
  }

  return (
    <section className="set-section" id="s-update" aria-labelledby="s-update-h">
      <h2 id="s-update-h" tabIndex={-1}>{t('软件更新')}</h2>
      <div className="update-card-row">
        <span className="update-card-ver num">OpenFish v{currentVersion}</span>
        {info?.hasUpdate && latest && (
          <span className="tag accent num">{t('有新版本 v{ver} 可下载', { ver: latest })}</span>
        )}
      </div>

      {info?.status === 'up_to_date' && !info.hasUpdate && (
        <p className="set-desc">{t('当前已经是最新版本')}</p>
      )}
      {(info?.status === 'offline' || info?.status === 'error') && !info.hasUpdate && (
        <p className="set-desc">{t('当前无法连接更新服务器（无网或弱网不影响正常使用）')}</p>
      )}
      {info?.hasUpdate && notes && (
        <div className="update-notes compact">{notes}</div>
      )}

      <div className="update-card-actions">
        <button
          type="button"
          className="btn small"
          disabled={checking}
          onClick={() => void onCheck()}
        >
          {checking && <span className="spinner" aria-hidden="true" />}
          <span>{t('检查更新')}</span>
        </button>
        {info?.hasUpdate && info.releaseUrl && (
          <button
            type="button"
            className="btn primary small"
            onClick={() => openExternal(info.releaseUrl)}
          >
            <Icon name="external" size={15} />
            <span>{t('前往下载新版本')}</span>
          </button>
        )}
      </div>
    </section>
  )
}
