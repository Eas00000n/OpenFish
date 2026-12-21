import { useEffect, useRef, useState } from 'react'
import { api } from '../api.ts'
import { errText, set, setLiveOpen, setProfile, toast, useStore, loadCareMenu, refreshToday, refreshWardrobe, refreshWeather } from '../store.ts'
import { ActivityCard } from './Activity.tsx'
import { Icon } from '../icons.tsx'
import { ago, hm, isHakimi, isWhale, petName } from '../util.ts'
import { Avatar } from './Avatar.tsx'
import { t } from '../i18n.ts'
import { band, BAND_LABEL, type BodyKind } from '../../../src/life/bands.ts'
import { Stage, statusLine, useClock, type StageHandle } from './room/Stage.tsx'
import { CareTray } from './room/CareTray.tsx'
import { Wardrobe } from './room/Wardrobe.tsx'

export { statusLine }

function Meter({ kind, value, tone }: { kind: BodyKind; value: number; tone: string }) {
  const v = Math.round(Math.max(0, Math.min(100, value)))
  const label = t(kind === 'energy' ? '精力' : kind === 'fullness' ? '饱食' : '亲近')
  const word = t(BAND_LABEL[kind][band(kind, v)])
  return (
    <div className="meter">
      <div className="meter-top"><span>{label}<span className="meter-word"> · {word}</span></span><span className="num">{v}</span></div>
      <div className="meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v} aria-valuetext={`${v}, ${word}`}>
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
  const petId = useStore(s => s.petId)
  const careMenu = useStore(s => s.careMenu)
  const status = useStore(s => s.status ?? s.pets.find(p => p.id === s.petId)?.status ?? null)
  const profile = useStore(s => s.profile)
  const today = useStore(s => s.today)
  const tools = useStore(s => s.tools)
  const activity = useStore(s => s.activity)
  const now = useClock(30_000)
  const name = petName(profile)
  const hasRoom = isWhale(profile) || isHakimi(profile)
  const stage = useRef<StageHandle>(null)
  const [closet, setCloset] = useState(false)
  const [enablingRoom, setEnablingRoom] = useState<null | 'whale' | 'hakimi'>(null)
  const enableRoom = async (character: 'whale' | 'hakimi') => {
    if (enablingRoom) return
    setEnablingRoom(character)
    try {
      const next = await api.setAvatar({
        id: 'classic',
        character,
        roomStyle: character === 'hakimi' ? 'hakimi' : 'dafeifish',
      }, petId)
      setProfile(next)
      void refreshWardrobe(petId)
      toast(t('房间已开启'))
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setEnablingRoom(null)
    }
  }
  useEffect(() => {
    setCloset(false)
    void loadCareMenu(petId)
    if (hasRoom) void refreshWardrobe(petId)
    void refreshToday(petId)
  }, [petId, hasRoom])
  useEffect(() => { void refreshWeather() }, [])
  const recent = tools.filter(x => x.state === 'running' || (x.endedAt && now - x.endedAt < 10 * 60_000)).slice(-4).reverse()

  return (
    <section className={'live' + (side ? ' side' : ' full')} aria-label={hasRoom ? t('{name}的房间', { name }) : name}>
      <div className="live-inner">
        <div className="live-head">
          {hasRoom && (
            <button type="button" className="avatar-btn" onClick={() => set({ avatarPicker: true })} title={t('换头像')} aria-label={t('给{name}换头像', { name })}>
              <Avatar profile={profile} size={28} className="avatar live-avatar" />
            </button>
          )}
          <h2>{hasRoom ? t('{name}的房间', { name }) : name}</h2>
          {side && <button type="button" className="icon-btn" onClick={() => setLiveOpen(false)} title={t('收起这一栏')} aria-label={hasRoom ? t('收起她的房间') : t('收起这一栏')}><Icon name="panel" size={20} /></button>}
        </div>
        {activity && <ActivityCard a={activity} />}
        {hasRoom ? (
          <Stage key={'stage-' + petId} ref={stage} petId={petId} onWardrobe={() => setCloset(true)} tall={!side} />
        ) : (
          <div className="companion-card">
            <button type="button" className="avatar-btn companion-avatar" onClick={() => set({ avatarPicker: true })} title={t('换头像')} aria-label={t('给{name}换头像', { name })}>
              <Avatar profile={profile} size={64} />
            </button>
            <div className="companion-info">
              <div className="companion-name-row">
                <strong className="companion-name">{name}</strong>
                {status && (status.moodEmoji || status.mood) && (
                  <span className="companion-mood">
                    {status.moodEmoji && <span aria-hidden="true">{status.moodEmoji}</span>}
                    {status.mood && <span>{status.mood.replace(/^心情/, '')}</span>}
                  </span>
                )}
              </div>
              {profile?.tagline && <p className="companion-tagline">{profile.tagline}</p>}
              <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <span className="muted" style={{ fontSize: '0.82rem' }}>{t('想给 TA 配一个房间？')}</span>
                <button type="button" className="btn small" disabled={!!enablingRoom} onClick={() => void enableRoom('whale')}>
                  {t('大肥鱼房间')}
                </button>
                <button type="button" className="btn small" disabled={!!enablingRoom} onClick={() => void enableRoom('hakimi')}>
                  {t('哈基米房间')}
                </button>
              </div>
            </div>
          </div>
        )}
        {status && careMenu?.length !== 0 && (
          <CareTray
            key={'care-' + petId}
            petId={petId}
            mode="room"
            onGive={hasRoom ? (item, btn, answer) => {
              if (!stage.current) return false
              stage.current.give(item, btn, answer)
              return true
            } : undefined}
          />
        )}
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
            <Meter kind="energy" value={status.energy} tone="kelp" />
            <Meter kind="fullness" value={status.fullness ?? 100 - status.hunger} tone="food" />
            <Meter kind="closeness" value={status.affection} tone="coral" />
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
      {closet && <Wardrobe petId={petId} onClose={() => setCloset(false)} />}
    </section>
  )
}
