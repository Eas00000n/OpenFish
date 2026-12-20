import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import { boot, errText, useStore } from '../store.ts'
import { t } from '../i18n.ts'
import { isMobileApp, openModeSwitcher, setMobileMode } from '../mobile/bridge.ts'

export const PAIR_TOKEN_KEY = 'openfish:pairToken'

export function Pair() {
  const [pin, setPin] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (code = pin) => {
    const clean = code.trim()
    if (clean.length < 4) return
    setBusy(true); setErr('')
    try {
      const res = (await api.pair(clean)) as { ok?: boolean; token?: string } | null
      if (res?.token) {
        try { localStorage.setItem(PAIR_TOKEN_KEY, res.token) } catch { /* private mode */ }
      }
      await boot()
    } catch (e) { setErr(errText(e)); setPin('') }
    setBusy(false)
  }
  // the QR code carries the PIN as #pair=123456, so scanning it pairs straight away
  useEffect(() => {
    const fromHash = () => {
      const m = location.hash.match(/pair=(\d{4,8})/)
      if (!m) return
      history.replaceState(null, '', location.pathname + location.search)
      setPin(m[1])
      void submit(m[1])
    }
    fromHash()
    window.addEventListener('hashchange', fromHash)
    return () => window.removeEventListener('hashchange', fromHash)
  }, [])
  return (
    <main className="onb center">
      <form className="onb-card narrow" onSubmit={e => { e.preventDefault(); if (pin.trim().length >= 4) void submit() }}>
        <img className="pair-avatar" src="/art/stickers/peek.webp" alt="" width={150} height={150} />
        <h1>{t('先配个对')}</h1>
        <p className="onb-lead">{t('在电脑上打开 OpenFish，进「设置」里的「手机配对」，那里有一串配对码。把它输到下面。')}</p>
        <label className="sr-only" htmlFor="pin">{t('配对码')}</label>
        <input id="pin" className="pin-input" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={pin}
          onChange={e => setPin(e.target.value.replace(/\D/g, ''))} autoFocus placeholder={t('配对码')} />
        {err && <p className="state error" role="alert">{err}</p>}
        <button type="submit" className="btn primary big" disabled={busy || pin.trim().length < 4}>{busy ? t('配对中…') : t('配对')}</button>
      </form>
    </main>
  )
}

export function Offline() {
  const err = useStore(s => s.bootError)
  const [busy, setBusy] = useState(false)
  const mobile = isMobileApp()
  return (
    <main className="onb center">
      <div className="onb-card narrow">
        <img className="pair-avatar" src="/art/stickers/sleepy.webp" alt="" width={150} height={150} />
        <h1>{t('找不到她了')}</h1>
        <p className="onb-lead">{err || t('连不上 OpenFish。')}</p>
        <p>{t('看看电脑上的 OpenFish 是不是还开着。如果是用手机打开的，确认手机和电脑连的是同一个 Wi-Fi。')}</p>
        {mobile ? (
          <>
            <button
              type="button"
              className="btn primary big"
              disabled={busy}
              onClick={() => { setMobileMode('standalone'); void boot() }}
            >
              {t('切回手机单机模式')}
            </button>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={async () => { setBusy(true); await boot(); setBusy(false) }}
              >
                {busy ? t('正在连…') : t('再试一次')}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => openModeSwitcher()}
              >
                {t('切换连接设置')}
              </button>
            </div>
          </>
        ) : (
          <button type="button" className="btn primary big" disabled={busy} onClick={async () => { setBusy(true); await boot(); setBusy(false) }}>
            {busy ? t('正在连…') : t('再连一次')}
          </button>
        )}
      </div>
    </main>
  )
}
