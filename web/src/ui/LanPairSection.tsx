import { useCallback, useEffect, useState } from 'react'
import { errText, saveSettings as save, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { t } from '../i18n.ts'
import { Dialog } from './Viewer.tsx'

export interface PairUrlOption {
  ip: string
  name: string
  url: string
  svg: string
}

export interface PairInfo {
  url: string | null
  pin: string
  svg: string
  urls?: PairUrlOption[]
  port?: number
  expiresAt?: number
  note?: string
  message?: string
}

async function fetchPairInfo(refresh = false): Promise<PairInfo> {
  let res: Response
  try {
    res = await fetch('/api/pair' + (refresh ? '?refresh=1' : ''), { credentials: 'same-origin' })
  } catch {
    throw new Error(t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了'))
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(data?.error || t('出错了（{status}）', { status: res.status }))
  return data as PairInfo
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return ok
    } catch {
      return false
    }
  }
}

export function LanPairSection() {
  const [info, setInfo] = useState<PairInfo | null>(null)
  const [selectedIp, setSelectedIp] = useState('')
  const [err, setErr] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [lanAsk, setLanAsk] = useState(false)
  const config = useStore(s => s.config)
  const local = useStore(s => s.local)

  const load = useCallback(async (refresh = false, retries = 0) => {
    if (refresh) setRefreshing(true)
    try {
      const data = await fetchPairInfo(refresh)
      setInfo(data)
      setErr('')
      const list = data.urls?.length ? data.urls : data.url ? [{ ip: '', name: '', url: data.url, svg: data.svg }] : []
      setSelectedIp(prev => (prev && list.some(x => x.ip === prev) ? prev : (list[0]?.ip ?? '')))
      if (refresh) toast(t('已刷新配对码'))
    } catch (e) {
      if (retries > 0) {
        await new Promise(r => setTimeout(r, 300))
        return load(refresh, retries - 1)
      }
      setErr(errText(e))
    } finally {
      if (refresh) setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    if (local) void load(false, 2)
  }, [config?.server.lan, local, load])

  if (!local) {
    return (
      <section className="set-section" id="s-phone" aria-labelledby="s-phone-h">
        <h2 id="s-phone-h" tabIndex={-1}>{t('手机配对')}</h2>
        <p className="set-desc">{t('这台设备已经配好对了。要再连一部手机，请在电脑上打开这一页，那里会显示二维码和配对码。')}</p>
      </section>
    )
  }

  const options: PairUrlOption[] = info
    ? (info.urls?.length ? info.urls : info.url ? [{ ip: '', name: '', url: info.url, svg: info.svg }] : [])
    : []
  const active = options.find(x => x.ip === selectedIp) ?? options[0] ?? null
  const port = info?.port ?? config?.server.port ?? 5210

  const copy = async (text: string) => {
    if (await copyText(text)) toast(t('已复制'))
    else toast(t('复制失败，请手动选中复制'), 'error')
  }

  return (
    <section className="set-section" id="s-phone" aria-labelledby="s-phone-h">
      <h2 id="s-phone-h" tabIndex={-1}>{t('手机配对')}</h2>
      <p className="set-desc">{t('手机和这台电脑连同一个 Wi-Fi，用手机相机扫下面的码，再输入配对码。')}</p>

      {config && !config.server.lan && (
        <div className="state">
          <p>{t('现在只有这台电脑能打开。要在手机上用，得先允许同一个 Wi-Fi 里的设备连进来。')}</p>
          <button type="button" className="btn primary" onClick={() => setLanAsk(true)}>{t('允许手机连接')}</button>
        </div>
      )}

      {err && <p className="state error" role="alert">{err}</p>}

      {info && config?.server.lan !== false && (
        <>
          {options.length > 1 && (
            <div className="field" style={{ maxWidth: '24em', marginBottom: 14 }}>
              <label className="field-label" htmlFor="lan-ip-select">{t('选择局域网地址')}</label>
              <select id="lan-ip-select" value={active?.ip ?? ''} onChange={e => setSelectedIp(e.target.value)}>
                {options.map(u => (
                  <option key={u.ip} value={u.ip}>{u.name ? `${u.ip} (${u.name})` : u.ip}</option>
                ))}
              </select>
              <small className="hint">{t('如果第一个地址打不开，切换到你正在用的 Wi-Fi 或以太网网卡。')}</small>
            </div>
          )}

          {active ? (
            <div className="pair-box">
              <img className="qr" src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(active.svg)} alt={t('扫码打开 {url}', { url: active.url })} width={190} height={190} />
              <div>
                <p className="field-label">{t('或者在手机浏览器里输入')}</p>
                <p className="pair-url">{active.url}</p>
                <div className="row-actions" style={{ marginBottom: 12 }}>
                  <button type="button" className="btn small" onClick={() => void copy(active.url)}>
                    <Icon name="copy" size={14} />{t('复制链接')}
                  </button>
                </div>
                <p className="field-label">{t('配对码')}</p>
                <p className="pin" aria-label={t('配对码 {pin}', { pin: info.pin.split('').join(' ') })}>{info.pin}</p>
                <div className="row-actions" style={{ marginTop: 8 }}>
                  <button type="button" className="btn small" onClick={() => void copy(info.pin)}>
                    <Icon name="copy" size={14} />{t('复制配对码')}
                  </button>
                  <button type="button" className="btn small" disabled={refreshing} onClick={() => void load(true)}>
                    <Icon name="retry" size={14} />{refreshing ? t('刷新中…') : t('刷新配对码')}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="state" role="status">
              <p>{info.message || t('这台电脑好像没连上局域网')}</p>
              <button type="button" className="btn small" disabled={refreshing} onClick={() => void load(true)}>
                <Icon name="retry" size={14} />{refreshing ? t('刷新中…') : t('刷新配对码')}
              </button>
            </div>
          )}

          <p className="hint set-note" style={{ marginTop: 12, marginBottom: 0 }}>
            <Icon name="alert" size={16} />
            <span>{t('提示：局域网同步使用明文 HTTP，请仅在自己信任的家庭或个人 Wi-Fi 下开启，不要在公共网络使用。')}</span>
          </p>

          <details className="adv" style={{ marginTop: 14 }}>
            <summary>{t('手机打不开？排查步骤')}</summary>
            <p className="hint">{t('1. 确认手机和电脑连在同一个 Wi-Fi（路由器开启「AP 隔离 / 访客网络」时设备之间无法互通）。')}</p>
            <p className="hint">{t('2. 如果电脑装有虚拟机、Docker 或 VPN，请在上方切换其他局域网地址试试。')}</p>
            <p className="hint">{t('3. Windows 请检查「Windows Defender 防火墙」，允许 OpenFish 通过专用网络（端口 {port}）。', { port })}</p>
            <p className="hint">{t('4. 若开启了 Clash / Mihomo 等代理的 TUN（虚拟网卡）模式，请先关闭 TUN 模式或将局域网网段加入绕过列表。')}</p>
          </details>
        </>
      )}

      {lanAsk && (
        <Dialog title={t('允许手机连接？')} onClose={() => setLanAsk(false)} actions={<>
          <button type="button" className="btn primary" onClick={() => { setLanAsk(false); void save({ server: { lan: true } }) }}>{t('允许')}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setLanAsk(false)}>{t('先不了')}</button>
        </>}>
          <p>{t('同一个 Wi-Fi 里的设备都能看到这个页面，但没有配对码进不来。')}</p>
          <p className="hint">{t('提示：局域网同步使用明文 HTTP，请仅在自己信任的家庭或个人 Wi-Fi 下开启，不要在公共网络使用。')}</p>
        </Dialog>
      )}
    </section>
  )
}

export { LanPairSection as PhoneSection }
