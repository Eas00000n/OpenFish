// Round 4 settings (package E): her sleep times (per pet) and the weather place (shared by all pets).
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Config, Place, SleepPatch, SleepSettings, WeatherCond, WeatherInfo } from '../api.ts'
import { r4 } from '../api-r4.ts'
import { errText, refreshWardrobe, set, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { ago, t, tk, uiLang } from '../i18n.ts'
import './r4.css'

function Section({ id, title, desc, children }: { id: string; title: string; desc?: string; children: ReactNode }) {
  return (
    <section className="set-section" id={id} aria-labelledby={id + '-h'}>
      <h2 id={id + '-h'} tabIndex={-1}>{title}</h2>
      {desc && <p className="set-desc">{desc}</p>}
      {children}
    </section>
  )
}

// ---------- sleep ----------

const toMin = (s: string) => { const m = /^(\d{1,2}):(\d{2})$/.exec(s ?? ''); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN }
/** '01:00' -> '1:00', the way people say it. */
export const clock = (s: string) => { const m = toMin(s); return Number.isNaN(m) ? s : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` }
/** Minutes asleep from bed to wake, across midnight. */
export const nightMin = (bed: string, wake: string) => { const b = toMin(bed), w = toMin(wake); return Number.isNaN(b) || Number.isNaN(w) ? NaN : ((w - b) % 1440 + 1440) % 1440 }
/** 8 个小时 / 8 个半小时 / 8 小时 15 分钟. */
export function nightLen(min: number): string {
  const h = Math.floor(min / 60), m = min % 60
  if (!m) return t('{n} 个小时', { n: h })
  if (m === 30) return t('{n} 个半小时', { n: h })
  if (!h) return t('{m} 分钟', { m })
  return t('{h} 小时 {m} 分钟', { h, m })
}
export const MIN_NIGHT = 3 * 60, MAX_NIGHT = 16 * 60
/** 「每天 1:00 睡，9:30 起，睡 8 个半小时」, or why the times can't be. */
export function nightSentence(bed: string, wake: string): { ok: boolean; text: string } {
  const n = nightMin(bed, wake)
  if (Number.isNaN(n)) return { ok: false, text: t('睡觉和起床的时间都要填上') }
  if (n < MIN_NIGHT || n > MAX_NIGHT) return { ok: false, text: t('一晚要睡 3 到 16 个小时，现在是 {len}', { len: n ? nightLen(n) : t('0 分钟') }) }
  return { ok: true, text: t('每天 {bed} 睡，{wake} 起，睡 {len}', { bed: clock(bed), wake: clock(wake), len: nightLen(n) }) }
}

export function SleepSection({ name, config }: { name: string; config: Config }) {
  const petId = useStore(s => s.petId)
  // she can change them herself in the chat (set_bedtime): read again when that finishes
  const bedtimeRuns = useStore(s => s.tools.filter(r => r.name === 'set_bedtime' && r.state !== 'running').length)
  // ...and the server sends a 'status' after it (no sleep event of its own): read again on each new status too
  const status = useStore(s => s.status)
  const [cur, setCur] = useState<SleepSettings | null>(null)
  const [bed, setBed] = useState('')
  const [wake, setWake] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const edited = useRef(false)
  const apply = (s: SleepSettings) => { setCur(s); if (!edited.current) { setBed(s.bed); setWake(s.wake) } }
  const load = () => { r4.sleep(petId).then(s => { setErr(''); apply(s) }).catch(e => setErr(errText(e))) }
  useEffect(load, [petId, bedtimeRuns, status])
  useEffect(() => { const f = () => { if (!document.hidden) load() }; document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f) }, [petId])

  const put = async (p: SleepPatch, done?: string) => {
    setBusy(true)
    try {
      const s = await r4.setSleep(p, petId)
      edited.current = false
      setCur(s); setBed(s.bed); setWake(s.wake)
      if (done) toast(done)
    } catch (e) { toast(errText(e), 'error') }
    setBusy(false)
  }
  const night = nightSentence(bed, wake)
  const changed = !!cur && (bed !== cur.bed || wake !== cur.wake)
  const tn = cur?.tonight
  return (
    <Section id="s-sleep" title={t('作息')} desc={t('{name}几点睡、几点起。随便定到哪一分钟，白天睡也行，只要一晚睡 3 到 16 个小时。', { name })}>
      {err && <p className="state error" role="alert">{err}</p>}
      {!cur && !err && <div className="state" role="status"><span className="spinner" />{t('读取中…')}</div>}
      {cur && (
        <>
          <div className="sleep-times">
            <label className="field">
              <span className="field-label">{t('睡觉')}</span>
              <input type="time" step={60} value={bed} required onChange={e => { edited.current = true; setBed(e.target.value) }} />
            </label>
            <label className="field">
              <span className="field-label">{t('起床')}</span>
              <input type="time" step={60} value={wake} required onChange={e => { edited.current = true; setWake(e.target.value) }} />
            </label>
          </div>
          <p className={'sleep-night' + (night.ok ? '' : ' bad')} role={night.ok ? undefined : 'alert'} aria-live="polite">
            <Icon name={night.ok ? 'moon' : 'alert'} size={18} /><span>{night.text}</span>
          </p>
          {changed && (
            <div className="row-actions">
              <button type="button" className="btn primary" disabled={!night.ok || busy}
                onClick={() => void put({ bed, wake, scope: 'always', by: 'user' }, t('好了，{name}以后按新的时间睡', { name }))}>{busy ? t('保存中…') : t('保存')}</button>
              <button type="button" className="btn" disabled={busy} onClick={() => { edited.current = false; setBed(cur.bed); setWake(cur.wake) }}>{t('撤销修改')}</button>
            </div>
          )}
          {!changed && (
            <p className="sleep-src">{cur.source === 'chat' ? t('这是你在聊天里让她改的。') : cur.exact ? t('按这个时间睡，不差一分钟，周末也一样。') : t('这是孵化时定的，每天会早晚几分钟，周末会多睡一会儿。')}</p>
          )}
          {tn && (tn.bed || tn.wake) && (
            <div className="sleep-tonight" role="status">
              <span>{tn.bed && tn.wake ? t('只是今晚：{bed} 睡，明早 {wake} 起', { bed: clock(tn.bed), wake: clock(tn.wake) })
                : tn.bed ? t('只是今晚：{bed} 睡', { bed: clock(tn.bed) }) : t('只是明早：{wake} 起', { wake: clock(tn.wake!) })}
                {tn.by === 'chat' ? t('（在聊天里跟她说好的）') : ''}</span>
              <button type="button" className="btn small" disabled={busy} onClick={() => void put({ clearTonight: true }, t('今晚照平常的时间睡'))}>{t('取消')}</button>
            </div>
          )}
          <label className="toggle-row">
            <span className="toggle-text"><span>{t('午睡')}</span><small>{t('白天吃完午饭睡一小会儿')}</small></span>
            <input type="checkbox" role="switch" checked={cur.nap} disabled={busy} onChange={e => void put({ nap: e.target.checked })} />
            <span className="switch" aria-hidden="true" />
          </label>
          {!config.human.respectSleep && (
            <p className="hint set-note"><Icon name="alert" size={16} />{t('上面「到点就睡觉」关着，她现在不睡觉。要她按这个时间睡，把它打开。')}</p>
          )}
          {cur.source !== 'hatch' && (
            <div className="row-actions" style={{ marginTop: 8 }}>
              <button type="button" className="link-btn" disabled={busy} onClick={() => void put({ reset: true }, t('好了，恢复成孵化时的作息'))}>{t('恢复成孵化时的作息')}</button>
            </div>
          )}
          <small className="hint">{t('也可以直接在聊天里跟她说，比如「今晚 11 点就睡吧」「以后每天 12 点睡」。')}</small>
        </>
      )}
    </Section>
  )
}

// ---------- weather ----------

const COND_EMOJI: Record<WeatherCond, string> = { clear: '☀️', cloudy: '☁️', fog: '🌫️', drizzle: '🌦️', rain: '🌧️', snow: '❄️', storm: '⛈️' }
const COND: Record<WeatherCond, string> = { clear: tk('晴'), cloudy: tk('多云'), fog: tk('有雾'), drizzle: tk('毛毛雨'), rain: tk('下雨'), snow: tk('下雪'), storm: tk('雷雨') }
const condName = (c: WeatherCond) => t(COND[c] ?? c)
const deg = (n: number) => Math.round(n)
/** 上海 · 中国; the admin area only when it says something more. */
export const placeName = (p: Place) => [p.name, p.admin && p.admin !== p.name ? p.admin : '', p.country].filter(Boolean).join(' · ')
const BY: Record<string, string> = { weather: tk('（看天气挑的）'), season: tk('（没有天气，按季节挑的）'), pinned: tk('（你让她一直穿这件）'), chat: tk('（今天在聊天里换的）'), user: tk('（今天你给她换的）') }

export function WeatherSection({ name }: { name: string }) {
  const petId = useStore(s => s.petId)
  const info = useStore(s => s.weather)
  const wr = useStore(s => s.wardrobe)
  const setInfo = (weather: WeatherInfo) => set({ weather })
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [results, setResults] = useState<Place[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [locating, setLocating] = useState(false)
  const [locErr, setLocErr] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { r4.weather().then(i => { setInfo(i); setErr('') }).catch(e => setErr(errText(e))) }, [])
  useEffect(() => { void refreshWardrobe(petId) }, [petId, info?.place?.lat, info?.place?.lon, info?.now?.at])

  const search = async () => {
    const s = q.trim()
    if (!s || searching) return
    setSearching(true); setResults(null)
    try { setResults(await r4.searchPlace(s, uiLang())) } catch (e) { toast(errText(e), 'error') }
    setSearching(false)
  }
  const pick = async (p: Place | null) => {
    setBusy(true)
    try {
      setInfo(await r4.setPlace(p))
      setResults(null); setQ(''); setLocErr('')
      toast(p ? t('好了，{name}会看{place}的天气穿衣服', { name, place: p.name }) : t('好了，不用天气了，她按季节穿衣服'))
    } catch (e) { toast(errText(e), 'error') }
    setBusy(false)
  }
  const locate = async () => {
    setLocating(true); setLocErr('')
    try { const i = await r4.locate(); setInfo(i); setResults(null); if (i.place) toast(t('定位到了：{place}', { place: placeName(i.place) })) }
    catch (e) { setLocErr(errText(e)) }
    setLocating(false)
  }
  const refresh = async () => {
    if (!info?.place || refreshing || busy) return
    setRefreshing(true)
    try {
      const next = await r4.refreshWeather()
      setInfo(next)
      if (next.error) toast(next.error, 'error')
      else toast(t('天气已更新'))
    } catch (e) { toast(errText(e), 'error') }
    setRefreshing(false)
  }

  const now = info?.now
  const cur = wr?.current
  const wearName = cur ? (wr?.choices.find(c => c.id === cur.id)?.name ?? cur.name) : ''
  return (
    <Section id="s-weather" title={t('天气')} desc={t('告诉鱼们你在哪，她们会看当地的天气穿衣服，聊天时也知道冷不冷、下没下雨。')}>
      {err && <p className="state error" role="alert">{err}</p>}
      {info && (
        <div className="wx-now" role="status">
          <span className="wx-emoji" aria-hidden="true">{now ? (now.cond === 'clear' && !now.isDay ? '🌙' : COND_EMOJI[now.cond]) : info.place ? '📡' : '📍'}</span>
          <div className="wx-body">
            <div className="wx-head">
              <span className="wx-place">{info.place ? placeName(info.place) : t('还没设地方')}</span>
              {info.place && (
                <button type="button" className="btn small wx-refresh" disabled={refreshing || busy || locating} onClick={() => void refresh()} aria-label={t('刷新天气')}>
                  {refreshing ? <span className="spinner" /> : <Icon name="retry" size={14} />}
                  <span>{refreshing ? t('刷新中…') : t('刷新天气')}</span>
                </button>
              )}
            </div>
            {now && <span className="wx-line">{t('现在{cond}，{temp}°C（体感 {feels}°C）', { cond: condName(now.cond), temp: deg(now.tempC), feels: deg(now.feelsC) })}</span>}
            {now && <span className="wx-line">{t('今天 {min}~{max}°C，{cond}', { min: deg(now.todayMinC), max: deg(now.todayMaxC), cond: condName(now.todayCond) })}</span>}
            {now && info.stale && <span className="wx-line bad">{t('这是{when}的天气，现在连不上天气服务，有网了会自己再查', { when: ago(now.at) })}</span>}
            {!now && info.place && <span className="wx-line bad">{t('连不上天气服务，先按季节穿衣服。有网了会自己再查。')}</span>}
            {info.error && <span className="wx-line bad">{info.error}</span>}
            {!info.place && <span className="wx-line">{t('不知道你在哪，她们先按季节穿衣服。')}</span>}
            {cur && (
              <span className="wx-wear">
                {cur.avatar && <img src={cur.avatar} alt="" width={28} height={28} />}
                {!cur.avatar && <span aria-hidden="true">{cur.emoji}</span>}
                <span>{t('{name}今天穿：{outfit}', { name, outfit: wearName })}{BY[cur.by] ? t(BY[cur.by]) : ''}</span>
              </span>
            )}
          </div>
        </div>
      )}
      <form className="field" role="search" onSubmit={e => { e.preventDefault(); void search() }}>
        <label className="field-label" htmlFor="wx-q">{info?.place ? t('换一个地方') : t('你在哪个城市')}</label>
        <div className="wx-search">
          <input id="wx-q" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={t('输入城市，比如：杭州')} maxLength={60} autoComplete="off" />
          <button type="submit" className="btn" disabled={!q.trim() || searching}>{searching ? <span className="spinner" /> : <Icon name="search" size={18} />}{t('搜索')}</button>
        </div>
        {results && results.length > 0 && (
          <ul className="wx-results" aria-label={t('搜到的地方')}>
            {results.map((p, i) => (
              <li key={`${p.lat},${p.lon},${i}`}>
                <button type="button" disabled={busy} onClick={() => void pick(p)}>
                  <span aria-hidden="true">📍</span>
                  <span className="grow"><b>{p.name}</b><span>{[p.admin, p.country].filter(Boolean).join(' · ')}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {results && results.length === 0 && <p className="wx-none" role="status">{t('没搜到这个地方。换个写法试试，或者检查一下网络。')}</p>}
      </form>
      <div className="wx-locate">
        <p>{t('会把这台电脑的网络地址（IP）发给 ipwho.is 估计城市，只在你点的时候发一次')}</p>
        <div className="row-actions">
          <button type="button" className="btn" disabled={locating || busy} onClick={() => void locate()}>
            {locating ? <span className="spinner" /> : <Icon name="globe" size={18} />}{locating ? t('正在定位…') : t('定位我')}
          </button>
          {info?.place && <button type="button" className="link-btn" disabled={busy} onClick={() => void pick(null)}>{t('不用天气了')}</button>}
        </div>
        {locErr && <p className="test-result bad" role="alert"><Icon name="alert" size={18} /><span>{locErr}</span></p>}
      </div>
    </Section>
  )
}
