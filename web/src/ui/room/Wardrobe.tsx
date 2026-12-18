// Her wardrobe (SPEC4 §5, §7): what she wears today and why, every outfit she can wear, 「跟着天气穿」 and (whale)
// 「头像跟着衣服换」. Picking an outfit means she wears it every day until 「跟着天气穿」 is turned on again.
import { useEffect, useState } from 'react'
import type { WeatherInfo, WeatherNow } from '../../api.ts'
import { refreshWardrobe, refreshWeather, set, setWardrobe, useStore } from '../../store.ts'
import { petName, revealInPane } from '../../util.ts'
import { t, tk } from '../../i18n.ts'
import { Dialog } from '../Viewer.tsx'
import { COND_EMOJI } from './Stage.tsx'

const COND: Record<WeatherNow['cond'], string> = { clear: tk('晴'), cloudy: tk('多云'), fog: tk('有雾'), drizzle: tk('毛毛雨'), rain: tk('下雨'), snow: tk('下雪'), storm: tk('雷雨') }
/** 「上海：下雨 8°C（体感 5°C），今天 4~10°C」, or why there is none. */
export function weatherLine(w: WeatherInfo | null): string {
  if (!w?.place) return ''
  const n = w.now
  if (!n) return t('{place}：还没拿到天气', { place: w.place.name })
  return t('{place}：{cond} {temp}°C（体感 {feels}°C），今天 {min}~{max}°C', {
    place: w.place.name, cond: t(COND[n.cond]), temp: Math.round(n.tempC), feels: Math.round(n.feelsC), min: Math.round(n.todayMinC), max: Math.round(n.todayMaxC),
  })
}
const BY: Record<string, string> = { weather: tk('看天气挑的'), season: tk('按季节挑的'), pinned: tk('你让她一直穿这件'), chat: tk('聊天时你让她换的'), user: tk('你今天给她挑的') }

export function Wardrobe({ petId, onClose }: { petId: string; onClose: () => void }) {
  const wr = useStore(s => s.per[petId]?.wardrobe ?? null)
  const profile = useStore(s => s.per[petId]?.profile ?? null)
  const outfit = useStore(s => s.per[petId]?.status?.outfit)
  const weather = useStore(s => s.weather)
  const [busy, setBusy] = useState('')
  const name = petName(profile)
  useEffect(() => { void refreshWardrobe(petId); void refreshWeather() }, [petId])

  const put = async (p: { pin?: string | null; avatarFollows?: boolean }, what: string) => {
    setBusy(what)
    await setWardrobe(p, petId)
    setBusy('')
  }
  const toSettings = () => { onClose(); set({ tab: 'settings' }); setTimeout(() => revealInPane(document.getElementById('s-weather')), 120) }
  const cur = wr?.current ?? outfit
  const curName = (cur && wr?.choices.find(c => c.id === cur.id)?.name) ?? cur?.name ?? ''
  const line = weatherLine(weather)
  const follow = wr?.mode !== 'pinned'

  return (
    <Dialog wide title={t('{name}的衣柜', { name })} onClose={onClose}
      actions={<button type="button" className="btn primary" onClick={onClose}>{t('好了')}</button>}>
      <div className="wardrobe">
        {cur && (
          <p className="wr-now">
            <span className="wr-now-emoji" aria-hidden="true">{cur.emoji}</span>
            <span>{t('今天穿：{name}', { name: curName })}<small>{t(BY[cur.by] ?? BY.weather)}</small></span>
          </p>
        )}
        {line ? <p className="wr-weather">{weather?.now && <span aria-hidden="true">{COND_EMOJI[weather.now.cond]} </span>}{line}{weather?.stale && <small> {t('（天气有一阵没更新了）')}</small>}</p> : (
          <p className="wr-weather muted">
            {t('还没告诉她你在哪，现在按季节穿。')}{' '}
            <button type="button" className="link-btn" onClick={toSettings}>{t('去设置里选城市')}</button>
          </p>
        )}
        {!wr ? <p className="muted">{t('正在打开衣柜…')}</p> : (
          <>
            <label className="toggle-row">
              <span className="toggle-text"><span>{t('跟着天气穿')}</span><small>{t('每天早上看当天的天气挑一件。选了下面某一件，她就一直穿那件。')}</small></span>
              <input type="checkbox" role="switch" checked={follow} disabled={!!busy} onChange={e => void put({ pin: e.target.checked ? null : cur?.id ?? null }, 'follow')} />
              <span className="switch" aria-hidden="true" />
            </label>
            <div className="wr-grid" role="radiogroup" aria-label={t('她的衣服')}>
              {wr.choices.map(c => {
                const on = cur?.id === c.id
                const pinned = wr.mode === 'pinned' && wr.pinned === c.id
                return (
                  <button key={c.id} type="button" role="radio" aria-checked={pinned || (follow && on)} className={'wr-item' + (on ? ' on' : '') + (busy === c.id ? ' busy' : '')}
                    disabled={!!busy} onClick={() => { if (!pinned) void put({ pin: c.id }, c.id) }}>
                    {c.avatar ? <img src={c.avatar} alt="" draggable={false} /> : <span className="wr-emoji" aria-hidden="true">{c.emoji}</span>}
                    <span className="wr-name">{c.avatar && <span aria-hidden="true">{c.emoji} </span>}{c.name}</span>
                    {c.band && <small className="wr-band">{c.band}</small>}
                    {on && <span className="wr-tag">{t('今天')}</span>}
                  </button>
                )
              })}
            </div>
            {wr.choices.some(c => c.avatar) && (
              <label className="toggle-row">
                <span className="toggle-text"><span>{t('头像跟着衣服换')}</span><small>{t('换了衣服，她的头像也换成穿这件的。你自己选了头像，就不再跟着换。')}</small></span>
                <input type="checkbox" role="switch" checked={wr.avatarFollows} disabled={!!busy} onChange={e => void put({ avatarFollows: e.target.checked }, 'avatar')} />
                <span className="switch" aria-hidden="true" />
              </label>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
