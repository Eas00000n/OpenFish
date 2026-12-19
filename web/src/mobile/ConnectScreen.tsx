import { useEffect, useRef, useState } from 'react'
import { onBack } from '../back.ts'
import { LANG_NAMES, LANGS, setLangPref, t, uiLang, useLang, type Lang } from '../i18n.ts'
import { Icon } from '../icons.tsx'
import { boot } from '../store.ts'
import { Tutorial, TutorialTrigger } from '../ui/Tutorial.tsx'
import {
  closeModeSwitcher, getLanConfig, isMobileApp, pairLanServer, parseServerInput, pingLanServer,
  setMobileMode, useMobileMode, useModeSwitcherOpen, openModeSwitcher, type MobileMode, type PingResult,
} from './bridge.ts'
import './mobile.css'

export interface ConnectScreenProps {
  /** Called after the user chooses standalone mode or finishes LAN pairing. Defaults to re-running boot(). */
  onConnected?: (mode: Exclude<MobileMode, 'unset'>) => void
  /** Optional cancel callback when opened from Settings while a mode is already active. */
  onCancel?: () => void
}

export function ConnectScreen({ onConnected, onCancel }: ConnectScreenProps) {
  useLang()
  const curLang = uiLang()
  const curMode = useMobileMode()
  const switcherOpen = useModeSwitcherOpen()
  const savedLan = getLanConfig()

  const canCancel = curMode !== 'unset' && (switcherOpen || Boolean(onCancel))

  const [addr, setAddr] = useState(() => savedLan?.serverUrl.replace(/^http:\/\//, '') ?? '')
  const [pin, setPin] = useState('')
  const [pinging, setPinging] = useState(false)
  const [ping, setPing] = useState<PingResult | null>(null)
  const [pairing, setPairing] = useState(false)
  const [pairErr, setPairErr] = useState('')
  const [autoPinNotice, setAutoPinNotice] = useState('')
  const pingSeq = useRef(0)

  const finish = (nextMode: Exclude<MobileMode, 'unset'>) => {
    closeModeSwitcher()
    if (onConnected) onConnected(nextMode)
    else void boot()
  }

  const handleCancel = () => {
    closeModeSwitcher()
    onCancel?.()
  }

  useEffect(() => {
    if (!canCancel) return
    return onBack(handleCancel)
  }, [canCancel])

  const runPing = async (rawAddr: string) => {
    const trimmed = rawAddr.trim()
    if (!trimmed) {
      setPing(null)
      setPinging(false)
      return
    }
    const seq = ++pingSeq.current
    setPinging(true)
    const res = await pingLanServer(trimmed)
    if (seq !== pingSeq.current) return
    setPing(res)
    setPinging(false)
  }

  const onAddrChange = (val: string) => {
    setPairErr('')
    // Smart QR URL extraction: e.g. http://192.168.1.5:5210/#pair=123456
    if (/[#?&]pair=\d{4,8}\b/i.test(val)) {
      const parsed = parseServerInput(val)
      if (parsed.serverUrl) setAddr(parsed.serverUrl)
      else setAddr(val)
      if (parsed.pin) {
        setPin(parsed.pin)
        setAutoPinNotice(parsed.pin)
      }
      void runPing(parsed.serverUrl || val)
      return
    }
    setAddr(val)
  }

  // Real-time debounced /api/ping check while typing server IP:Port
  useEffect(() => {
    const trimmed = addr.trim()
    if (!trimmed || trimmed.length < 4) {
      setPing(null)
      return
    }
    const tm = setTimeout(() => { void runPing(trimmed) }, 550)
    return () => clearTimeout(tm)
  }, [addr])

  const startStandalone = () => {
    setMobileMode('standalone')
    finish('standalone')
  }

  const resumeSavedLan = () => {
    if (!savedLan?.serverUrl) return
    setMobileMode('lan')
    finish('lan')
  }

  const submitLanPair = async (e: React.FormEvent) => {
    e.preventDefault()
    if (pairing || !addr.trim() || pin.trim().length < 4) return
    setPairing(true)
    setPairErr('')
    try {
      await pairLanServer(addr, pin)
      finish('lan')
    } catch (err) {
      setPairErr(err instanceof Error ? err.message : String(err))
    } finally {
      setPairing(false)
    }
  }

  return (
    <div className="mc-veil" role="dialog" aria-modal="true" aria-labelledby="mc-title">
      <div className="mc-wrap">
        <header className="mc-topbar">
          <div className="mc-topbar-row">
            {canCancel ? (
              <button type="button" className="mc-back-btn" onClick={handleCancel}>
                <Icon name="back" size={18} />
                <span>{t('返回')}</span>
              </button>
            ) : <span />}
            <TutorialTrigger variant="button" />
          </div>

          <div className="mc-langs" role="radiogroup" aria-label="Language">
            {LANGS.map((l: Lang) => (
              <button
                key={l}
                type="button"
                role="radio"
                lang={l}
                aria-checked={curLang === l}
                className={'mc-lang-pill' + (curLang === l ? ' on' : '')}
                onClick={() => setLangPref(l)}
              >
                {LANG_NAMES[l]}
              </button>
            ))}
          </div>
        </header>

        <section className="mc-hero">
          <div className="mc-logo-wrap" aria-hidden="true">
            <img src="/art/icons/icon-192.png" alt="" width={68} height={68} />
          </div>
          <h1 id="mc-title" className="mc-brand">OpenFish</h1>
          <p className="mc-tagline">{t('在手机上养一条有自己小日子的鱼')}</p>
          <p className="mc-sub">{t('选一种方式开始，以后随时可以在「设置」里切换')}</p>
        </section>

        <div className="mc-cards">
          {/* Card 1: Standalone Phone Mode */}
          <article className={'mc-card featured' + (curMode === 'standalone' ? ' active' : '')}>
            <div className="mc-card-head">
              <span className="mc-card-ic" aria-hidden="true"><Icon name="phone" size={23} /></span>
              <div className="mc-card-title-wrap">
                <div className="mc-card-title-row">
                  <h2>{t('手机直接养鱼')}</h2>
                  <span className="mc-badge">{t('推荐 · 无需电脑')}</span>
                </div>
                <p className="mc-card-desc">
                  {t('100% 在手机本地运行，填上 DeepSeek、阶跃星辰、Claude、OpenAI 等 API Key 就能孵鱼、聊天、喂零食、看天气换穿搭。')}
                </p>
              </div>
            </div>

            <div className="mc-chips" aria-hidden="true">
              <span className="mc-chip"><Icon name="spark" size={14} />{t('无需电脑')}</span>
              <span className="mc-chip"><Icon name="shell" size={14} />{t('本地记忆')}</span>
              <span className="mc-chip"><Icon name="people" size={14} />{t('房间互动 & 群聊')}</span>
            </div>

            <button type="button" className="btn primary mc-cta" onClick={startStandalone}>
              <span>{curMode === 'standalone' ? t('继续手机独立养鱼') : t('直接开始养鱼')}</span>
              <Icon name="chevron" size={18} />
            </button>
          </article>

          {/* Card 2: Connect to PC over LAN */}
          <article className={'mc-card' + (curMode === 'lan' ? ' active' : '')}>
            <div className="mc-card-head">
              <span className="mc-card-ic" aria-hidden="true"><Icon name="monitor" size={23} /></span>
              <div className="mc-card-title-wrap">
                <div className="mc-card-title-row">
                  <h2>{t('连接电脑版（局域网）')}</h2>
                  <span className="mc-badge soft">{t('Wi-Fi 同步')}</span>
                </div>
                <p className="mc-card-desc">
                  {t('连上同一个 Wi-Fi 下电脑正在运行的 OpenFish，和电脑、微信 / QQ / Telegram 共享同一条鱼和全部记忆。')}
                </p>
              </div>
            </div>

            {savedLan?.serverUrl && savedLan.token && (
              <button type="button" className="btn mc-resume-btn" onClick={resumeSavedLan}>
                <span>{t('恢复上次的电脑连接（{url}）', { url: savedLan.serverUrl.replace(/^https?:\/\//, '') })}</span>
                <Icon name="chevron" size={17} />
              </button>
            )}

            <form className="mc-lan-form" onSubmit={e => void submitLanPair(e)}>
              <div className="mc-field">
                <label className="mc-field-label" htmlFor="mc-lan-addr">
                  {t('电脑地址（或直接粘贴扫码链接）')}
                </label>
                <div className="mc-addr-row">
                  <input
                    id="mc-lan-addr"
                    type="url"
                    inputMode="url"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={addr}
                    onChange={e => onAddrChange(e.target.value)}
                    placeholder={t('比如 192.168.1.5:5210 或粘贴 #pair= 链接')}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={pinging || !addr.trim()}
                    onClick={() => void runPing(addr)}
                  >
                    {pinging ? <><span className="spinner" />{t('检测中…')}</> : t('测试连接')}
                  </button>
                </div>
              </div>

              {ping && (
                <div className={'mc-ping-box ' + (ping.ok ? 'ok' : 'bad')} role="status" aria-live="polite">
                  <Icon name={ping.ok ? 'check' : 'alert'} size={18} />
                  <div className="mc-ping-text">
                    <b>
                      {ping.ok
                        ? `${t('已连上电脑 OpenFish')}${ping.version ? ` (v${ping.version})` : ''}`
                        : ping.error}
                    </b>
                    {!ping.ok && ping.hint && <small>{ping.hint}</small>}
                    {ping.ok && autoPinNotice && (
                      <small>{t('已识别配对码 {pin}，点下面按钮即可配对', { pin: autoPinNotice })}</small>
                    )}
                  </div>
                </div>
              )}

              <div className="mc-field">
                <label className="mc-field-label" htmlFor="mc-lan-pin">
                  {t('6 位配对码')}
                </label>
                <input
                  id="mc-lan-pin"
                  className="mc-pin-input"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={8}
                  value={pin}
                  onChange={e => {
                    setPairErr('')
                    setAutoPinNotice('')
                    setPin(e.target.value.replace(/\D/g, ''))
                  }}
                  placeholder={t('在电脑 OpenFish 打开「设置 → 手机配对」查看')}
                />
              </div>

              {pairErr && (
                <div className="mc-ping-box bad" role="alert">
                  <Icon name="alert" size={18} />
                  <div className="mc-ping-text"><b>{pairErr}</b></div>
                </div>
              )}

              <button
                type="submit"
                className="btn primary mc-cta"
                disabled={pairing || !addr.trim() || pin.trim().length < 4}
              >
                {pairing ? <><span className="spinner" />{t('正在配对…')}</> : (
                  <>
                    <Icon name="link" size={18} />
                    <span>{t('配对并连接电脑')}</span>
                  </>
                )}
              </button>
            </form>
          </article>
        </div>
      </div>

      <Tutorial autoShow={false} />
    </div>
  )
}

/** Convenience overlay gate for App.tsx: shows ConnectScreen automatically when mobile mode is 'unset' or when user tapped "切换连接模式". */
export function MobileConnectGate({ onConnected }: { onConnected?: (mode: Exclude<MobileMode, 'unset'>) => void }) {
  const mode = useMobileMode()
  const switcherOpen = useModeSwitcherOpen()
  if (!isMobileApp()) return null
  if (mode !== 'unset' && !switcherOpen) return null
  return <ConnectScreen onConnected={onConnected} />
}

/** Ready-made Settings card for Android/mobile: displays current connection mode and opens ConnectScreen on tap. */
export function MobileConnectionSection() {
  useLang()
  const mode = useMobileMode()
  if (!isMobileApp()) return null
  const lan = getLanConfig()
  const isLan = mode === 'lan'
  return (
    <div className="mc-settings-card" role="region" aria-label={t('连接模式')}>
      <div className="mc-settings-info">
        <span className="mc-card-ic" aria-hidden="true">
          <Icon name={isLan ? 'monitor' : 'phone'} size={20} />
        </span>
        <div className="mc-settings-text">
          <strong>{t('连接模式')}</strong>
          <span>
            {isLan
              ? t('当前：已连接电脑版（{url}）', { url: lan?.serverUrl.replace(/^https?:\/\//, '') || 'LAN' })
              : t('当前：手机独立养鱼（数据保存在本机）')}
          </span>
        </div>
      </div>
      <button type="button" className="btn" onClick={openModeSwitcher}>
        <Icon name="link" size={16} />
        <span>{t('切换连接模式')}</span>
      </button>
    </div>
  )
}
