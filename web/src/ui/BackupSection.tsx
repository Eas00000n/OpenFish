import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { addArea, type AreaDict } from '../../../src/i18n/index.ts'
import { api } from '../api.ts'
import { boot, errText, openPet, toast, useStore } from '../store.ts'
import { isMobileApp, pullLanBackupToStandalone, setMobileMode, useMobileMode } from '../mobile/bridge.ts'
import { coarsePointer, petName } from '../util.ts'
import { Icon } from '../icons.tsx'
import { t } from '../i18n.ts'

const BACKUP_EXPORT_I18N: AreaDict = {
  en: {
    '存档已保存到 {location}（{m} 条记忆、{c} 条聊天记录）': 'Save exported to {location} ({m} memories, {c} messages)',
    '导出存档失败：{msg}': 'Failed to export save: {msg}',
    '分享存档失败：{msg}': 'Failed to share save: {msg}',
    '复制存档内容': 'Copy save JSON',
    '存档内容已复制到剪贴板': 'Save JSON copied to clipboard',
    '复制失败，请检查剪贴板权限': 'Copy failed — check clipboard permissions',
  },
  'zh-TW': {
    '存档已保存到 {location}（{m} 条记忆、{c} 条聊天记录）': '存檔已儲存到 {location}（{m} 條記憶、{c} 條聊天記錄）',
    '导出存档失败：{msg}': '匯出存檔失敗：{msg}',
    '分享存档失败：{msg}': '分享存檔失敗：{msg}',
    '复制存档内容': '複製存檔內容',
    '存档内容已复制到剪贴板': '存檔內容已複製到剪貼簿',
    '复制失败，请检查剪贴板权限': '複製失敗，請檢查剪貼簿權限',
  },
  ja: {
    '存档已保存到 {location}（{m} 条记忆、{c} 条聊天记录）': '{location} にセーブを保存しました（記憶 {m} 件・メッセージ {c} 件）',
    '导出存档失败：{msg}': 'セーブの書き出しに失敗しました：{msg}',
    '分享存档失败：{msg}': 'セーブの共有に失敗しました：{msg}',
    '复制存档内容': 'セーブ内容をコピー',
    '存档内容已复制到剪贴板': 'セーブ内容をクリップボードにコピーしました',
    '复制失败，请检查剪贴板权限': 'コピーに失敗しました。クリップボード権限を確認してください',
  },
}
addArea('backup-export', BACKUP_EXPORT_I18N)

interface DesktopShellBridge {
  saveFile?: (filename: string, content: string) => Promise<{ saved: boolean; canceled?: boolean; path?: string; error?: string }>
}

interface AndroidNativeBridge {
  exportJsonFile?: (filename: string, json: string) => string
  shareJsonFile?: (filename: string, json: string) => string
}

function getDesktopShell(): DesktopShellBridge | undefined {
  return (window as unknown as { openfishShell?: DesktopShellBridge }).openfishShell
}

function getAndroidNative(): AndroidNativeBridge | undefined {
  return (window as unknown as { OpenFishNative?: AndroidNativeBridge }).OpenFishNative
}

function formatDateStamp(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}${m}${day}`
}

function safeFileName(name: string, fallback: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return cleaned || fallback
}

function canWebShareFile(file: File): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false
  if (typeof navigator.canShare !== 'function') return false
  try {
    return navigator.canShare({ files: [file] })
  } catch {
    return false
  }
}

export function BackupSection() {
  const petId = useStore(s => s.petId)
  const profile = useStore(s => s.profile)
  const onboarded = useStore(s => s.pets.find(p => p.id === s.petId)?.onboarded ?? !!s.profile)
  const name = petName(profile)
  const mobileApp = isMobileApp()
  const mobileMode = useMobileMode()

  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [pulling, setPulling] = useState(false)
  const [createNew, setCreateNew] = useState(onboarded)
  const [copiedToStandalone, setCopiedToStandalone] = useState(false)
  const [shareable, setShareable] = useState<{ filename: string; json: string } | null>(null)
  const [copyable, setCopyable] = useState<{ filename: string; json: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setCreateNew(onboarded)
    setCopiedToStandalone(false)
    setShareable(null)
    setCopyable(null)
  }, [petId, onboarded])

  const onExport = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const backup = await api.exportBackup(petId)
      const json = JSON.stringify(backup, null, 2)
      const filename = `openfish-save-${safeFileName(backup.pet?.profile?.name || name, petId)}-${formatDateStamp()}.json`
      const m = backup.memories?.length ?? 0
      const c = backup.messages?.length ?? 0

      // 1. Desktop Electron shell native save dialog
      const desktopShell = getDesktopShell()
      if (typeof desktopShell?.saveFile === 'function') {
        const res = await desktopShell.saveFile(filename, json)
        if (res?.canceled) return
        if (!res?.saved) {
          toast(t('导出存档失败：{msg}', { msg: res?.error || 'canceled' }), 'error')
          return
        }
        toast(t('存档已导出（{m} 条记忆、{c} 条聊天记录）', { m, c }))
        return
      }

      // 2. Android Capacitor native bridge (MediaStore Downloads + FileProvider share)
      const androidNative = getAndroidNative()
      if (typeof androidNative?.exportJsonFile === 'function') {
        const raw = androidNative.exportJsonFile(filename, json)
        const res = JSON.parse(raw) as { ok?: boolean; location?: string; error?: string }
        if (!res?.ok) {
          toast(t('导出存档失败：{msg}', { msg: res?.error || 'unknown' }), 'error')
          return
        }
        setShareable({ filename, json })
        setCopyable(null)
        toast(res.location
          ? t('存档已保存到 {location}（{m} 条记忆、{c} 条聊天记录）', { location: res.location, m, c })
          : t('存档已导出（{m} 条记忆、{c} 条聊天记录）', { m, c }))
        return
      }

      // 3. Standard web browser download (+ Web Share / clipboard fallback on mobile web)
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 1000)

      const file = new File([blob], filename, { type: 'application/json' })
      const canShare = canWebShareFile(file)
      setShareable(canShare ? { filename, json } : null)
      setCopyable((mobileApp || coarsePointer()) && !canShare ? { filename, json } : null)

      toast(t('存档已导出（{m} 条记忆、{c} 条聊天记录）', { m, c }))
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setExporting(false)
    }
  }

  const onShareExport = async () => {
    if (!shareable) return
    try {
      const androidNative = getAndroidNative()
      if (typeof androidNative?.shareJsonFile === 'function') {
        const raw = androidNative.shareJsonFile(shareable.filename, shareable.json)
        const res = JSON.parse(raw) as { ok?: boolean; error?: string }
        if (!res?.ok) {
          toast(t('分享存档失败：{msg}', { msg: res?.error || 'unknown' }), 'error')
        }
        return
      }
      const file = new File([shareable.json], shareable.filename, { type: 'application/json' })
      await navigator.share({ files: [file], title: shareable.filename })
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return
      toast(errText(e), 'error')
    }
  }

  const onCopyExport = async () => {
    if (!copyable) return
    try {
      await navigator.clipboard.writeText(copyable.json)
      toast(t('存档内容已复制到剪贴板'))
    } catch {
      toast(t('复制失败，请检查剪贴板权限'), 'error')
    }
  }

  const onFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || importing) return

    setImporting(true)
    try {
      const raw = await file.text()
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        toast(t('这不是有效的 OpenFish 存档文件'), 'error')
        return
      }
      if (!parsed || typeof parsed !== 'object' || (parsed as { format?: unknown }).format !== 'openfish-save-v1') {
        toast(t('这不是有效的 OpenFish 存档文件'), 'error')
        return
      }

      const res = await api.importBackup(parsed, { createNew }, petId)
      await boot()
      if (res?.petId) openPet(res.petId)
      const importedName = res?.profile?.name || (parsed as { pet?: { profile?: { name?: string } } }).pet?.profile?.name || name
      toast(t('已导入「{name}」的存档（{m} 条记忆、{c} 条聊天记录）', {
        name: importedName,
        m: res?.importedMemories ?? 0,
        c: res?.importedMessages ?? 0,
      }))
    } catch (err) {
      toast(errText(err), 'error')
    } finally {
      setImporting(false)
    }
  }

  const onPullToStandalone = async () => {
    if (pulling) return
    setPulling(true)
    try {
      const res = await pullLanBackupToStandalone(petId)
      setCopiedToStandalone(true)
      toast(t('已复制到手机单机模式（{m} 条记忆、{c} 条聊天记录）', {
        m: res?.importedMemories ?? 0,
        c: res?.importedMessages ?? 0,
      }))
    } catch (err) {
      toast(errText(err), 'error')
    } finally {
      setPulling(false)
    }
  }

  const onSwitchStandalone = () => {
    setMobileMode('standalone')
    void boot()
  }

  return (
    <section className="set-section" id="s-backup" aria-labelledby="s-backup-h">
      <h2 id="s-backup-h" tabIndex={-1}>{t('存档导出与导入')}</h2>
      <p className="set-desc">{t('把当前角色的人设、记忆和聊天记录打包成文件，方便在电脑和手机之间转移存档，也可以随时备份。存档不含 API Key。')}</p>

      <div className="row-actions" style={{ flexWrap: 'wrap', gap: 10 }}>
        <button type="button" className="btn" disabled={exporting || !onboarded} onClick={() => void onExport()}>
          <Icon name="down" size={16} />
          <span>{exporting ? t('导出中…') : t('导出「{name}」的存档', { name })}</span>
        </button>

        <button type="button" className="btn" disabled={importing} onClick={() => fileRef.current?.click()}>
          <Icon name="upload" size={16} />
          <span>{importing ? t('导入中…') : t('导入存档文件')}</span>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={e => void onFileChange(e)}
        />

        {shareable && (
          <button type="button" className="btn small" onClick={() => void onShareExport()}>
            <Icon name="external" size={15} />
            <span>{t('分享刚导出的存档')}</span>
          </button>
        )}

        {copyable && (
          <button type="button" className="btn small" onClick={() => void onCopyExport()}>
            <Icon name="copy" size={15} />
            <span>{t('复制存档内容')}</span>
          </button>
        )}
      </div>

      <label
        className="field"
        style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, cursor: 'pointer' }}
      >
        <input
          type="checkbox"
          checked={createNew}
          disabled={importing}
          onChange={e => setCreateNew(e.target.checked)}
          style={{ width: 16, height: 16, margin: 0, flex: 'none' }}
        />
        <span style={{ fontSize: '.9rem' }}>{t('作为新角色导入（保留当前角色不被覆盖）')}</span>
      </label>

      {mobileApp && mobileMode === 'lan' && (
        <div
          style={{
            marginTop: 16,
            padding: '14px 16px',
            borderRadius: 12,
            border: '1px solid color-mix(in srgb, var(--accent) 28%, var(--line))',
            background: 'var(--accent-soft)',
          }}
        >
          <p className="hint" style={{ margin: '0 0 10px', color: 'var(--text)' }}>
            {t('把电脑上「{name}」的人设、记忆和记录直接复制到手机本地，电脑关机后也能在手机单机继续聊。', { name })}
          </p>
          <div className="row-actions" style={{ flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              className="btn primary"
              disabled={pulling || !onboarded}
              onClick={() => void onPullToStandalone()}
            >
              <Icon name="phone" size={16} />
              <span>{pulling ? t('正在复制存档…') : t('一键保存到手机单机模式')}</span>
            </button>
            {copiedToStandalone && (
              <button type="button" className="btn" onClick={onSwitchStandalone}>
                <span>{t('立即切到手机单机')}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
