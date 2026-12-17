import { useEffect, useState } from 'react'
import type { PetStatus } from '../api.ts'
import { set, setLiveOpen, useStore } from '../store.ts'
import { ActivityCard } from './Activity.tsx'
import { Icon } from '../icons.tsx'
import { ago, hm, isWhale, petName, sceneFor } from '../util.ts'
import { Avatar } from './Avatar.tsx'
import { t } from '../i18n.ts'

function phaseOf(d = new Date()) {
  const h = d.getHours() + d.getMinutes() / 60
  return h >= 20 || h < 5.5 ? 'night' : h >= 17.5 ? 'dusk' : h < 7.5 ? 'dawn' : 'day'
}

function useClock(ms = 60_000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t) }, [ms])
  return now
}

/** 「大肥鱼现在在吃饭」, for screen readers and the group's windows. */
export function statusLine(name: string, status: PetStatus | null) {
  if (status?.asleep) return t('{name}现在在睡觉', { name })
  if (status?.text) return t('{name}现在：{what}', { name, what: status.text })
  return t('{name}现在在屋里', { name })
}

// Two stacked layers: the new scene fades in over the old one once it has loaded.
function Stage() {
  const status = useStore(s => s.status)
  const profile = useStore(s => s.profile)
  const now = useClock()
  const whale = isWhale(profile)
  const src = sceneFor(status, new Date(now), whale)
  const [layers, setLayers] = useState<{ a: string; b: string; top: 'a' | 'b' }>({ a: src, b: '', top: 'a' })
  useEffect(() => {
    const cur = layers.top === 'a' ? layers.a : layers.b
    if (src === cur) return
    const img = new Image()
    img.onload = () => setLayers(l => l.top === 'a' ? { ...l, b: src, top: 'b' } : { ...l, a: src, top: 'a' })
    img.src = src
  }, [src])
  const phase = status?.asleep ? 'night' : phaseOf(new Date(now))
  const label = statusLine(petName(profile), status)
  return (
    <figure className={'stage ' + phase + (status?.asleep ? ' asleep' : '')} aria-label={label}>
      {(['a', 'b'] as const).map(k => layers[k] && (
        <img key={k} className={'scene' + (layers.top === k ? ' on' : '')} src={layers[k]} alt="" draggable={false} />
      ))}
      {!whale && <div className="guest"><Avatar profile={profile} size={120} className="guest-avatar" /></div>}
      <div className="tint" />
      <div className="lamp" />
      <div className="bubbles-fx" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <i key={i} />)}</div>
      {status?.asleep && <div className="zzz" aria-hidden="true"><span>z</span><span>z</span><span>Z</span></div>}
    </figure>
  )
}

function Meter({ label, value, tone }: { label: string; value: number; tone: string }) {
  const v = Math.round(Math.max(0, Math.min(100, value)))
  return (
    <div className="meter">
      <div className="meter-top"><span>{label}</span><span className="num">{v}</span></div>
      <div className="meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v}>
        <div className={'meter-fill ' + tone} style={{ width: v + '%' }} />
      </div>
    </div>
  )
}

export const SwimFish = () => (
  <div className="swimmers" aria-hidden="true">
    {[[14, 38, 64, ''], [58, 29, 40, 'l'], [82, 45, 50, '']].map(([top, dur, w, dir], i) => (
      <div key={i} className={'swim ' + dir} style={{ top: top + '%', animationDuration: dur + 's', animationDelay: -i * 7 + 's' }}>
        <svg viewBox="0 0 64 36" width={w as number} height={(w as number) * 0.56}>
          <path fill="currentColor" d="M3 18C13 5 35 2 47 12l13-9c-3 9-3 21 0 30l-13-9C35 34 13 31 3 18z" />
          <circle cx="15" cy="15" r="2.2" fill="var(--bg)" />
        </svg>
      </div>
    ))}
  </div>
)

export function Live({ side }: { side: boolean }) {
  const status = useStore(s => s.status)
  const profile = useStore(s => s.profile)
  const today = useStore(s => s.today)
  const tools = useStore(s => s.tools)
  const activity = useStore(s => s.activity)
  const now = useClock(30_000)
  const name = petName(profile)
  const recent = tools.filter(x => x.state === 'running' || (x.endedAt && now - x.endedAt < 10 * 60_000)).slice(-4).reverse()

  return (
    <section className={'live' + (side ? ' side' : ' full')} aria-label={t('{name}的房间', { name })}>
      <div className="live-inner">
        <div className="live-head">
          <button type="button" className="avatar-btn" onClick={() => set({ avatarPicker: true })} title={t('换头像')} aria-label={t('给{name}换头像', { name })}>
            <Avatar profile={profile} size={28} className="avatar live-avatar" />
          </button>
          <h2>{t('{name}的房间', { name })}</h2>
          {side && <button type="button" className="icon-btn" onClick={() => setLiveOpen(false)} title={t('收起这一栏')} aria-label={t('收起她的房间')}><Icon name="panel" size={20} /></button>}
        </div>
        {activity && <ActivityCard a={activity} />}
        <Stage />
        <div className="now" aria-live="polite">
          {status ? (
            <>
              <p className="now-text">{status.asleep ? t('{name}睡着了', { name }) : status.text || t('{name}在屋里待着', { name })}</p>
              <p className="now-sub">
                {status.asleep && status.until ? t('大概 {time} 醒', { time: hm(status.until) }) : t('从 {time} 开始', { time: hm(status.since) })}
                {status.mood ? t('，心情{mood}', { mood: status.mood.replace(/^心情/, '') }) : ''}
              </p>
            </>
          ) : <p className="now-sub">{t('还不知道她在干嘛，等一下就好')}</p>}
        </div>
        {status && (
          <div className="meters">
            <Meter label={t('精力')} value={status.energy} tone="kelp" />
            <Meter label={t('饿了')} value={status.hunger} tone="food" />
            <Meter label={t('亲近')} value={status.affection} tone="coral" />
          </div>
        )}
        {recent.length > 0 && (
          <div className="live-block">
            <h3>{t('她手上在忙')}</h3>
            <ul className="work">
              {recent.map(r => (
                <li key={r.id} className={r.state}>
                  {r.state === 'running' ? <span className="spinner" aria-hidden="true" /> : <Icon name={r.state === 'denied' || r.state === 'error' ? 'alert' : 'check'} size={16} />}
                  <span>{r.label}</span>
                  <span className="when">{r.state === 'running' ? t('进行中') : ago(r.endedAt!, now)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="live-block">
          <h3>{t('今天')}</h3>
          {today.length === 0 ? <p className="muted">{t('今天还没发生什么事。')}</p> : (
            <ol className="day">
              {[...today].reverse().slice(0, side ? 8 : 40).map((e, i) => (
                <li key={e.ts + '-' + i} className={i === 0 ? 'latest' : ''}>
                  <time>{hm(e.ts)}</time><span>{e.text}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </section>
  )
}
