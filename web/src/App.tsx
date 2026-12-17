import { useEffect, useState } from 'react'
import { boot, dismissToast, get, onPetMessage, set, setLiveOpen, toast, useStore, type Tab } from './store.ts'
import { Icon, type IconName } from './icons.tsx'
import { avatarUrl, petName } from './util.ts'
import { Avatar } from './ui/Avatar.tsx'
import { Chat } from './ui/Chat.tsx'
import { Live } from './ui/Live.tsx'
import { Memory } from './ui/Memory.tsx'
import { Settings } from './ui/Settings.tsx'
import { Setup, KeyStep } from './ui/Onboarding.tsx'
import { AvatarDialog } from './ui/AvatarPicker.tsx'
import { Offline, Pair } from './ui/Pair.tsx'

function useMedia(q: string) {
  const [m, setM] = useState(() => matchMedia(q).matches)
  useEffect(() => {
    const mq = matchMedia(q)
    const f = () => setM(mq.matches)
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [q])
  return m
}

// The phone keyboard shrinks the visual viewport; size the app to it so the composer stays above the keyboard.
function useViewport() {
  const [kb, setKb] = useState(false)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const f = () => {
      document.documentElement.style.setProperty('--app-h', vv.height + 'px')
      document.documentElement.style.setProperty('--app-top', vv.offsetTop + 'px')
      setKb(vv.height < window.innerHeight * 0.78)
    }
    f()
    vv.addEventListener('resize', f)
    vv.addEventListener('scroll', f)
    return () => { vv.removeEventListener('resize', f); vv.removeEventListener('scroll', f) }
  }, [])
  return kb
}

let audio: AudioContext | null = null
function bloop() {
  try {
    audio ??= new AudioContext()
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime
    o.type = 'sine'
    o.frequency.setValueAtTime(520, t); o.frequency.exponentialRampToValueAtTime(880, t + 0.12)
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3)
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.32)
  } catch { /* no audio */ }
}

function useAlerts(desktop: boolean) {
  useEffect(() => {
    const baseTitle = 'OpenFish'
    const title = () => {
      const s = get(), name = petName(s.profile)
      document.title = s.unread ? `(${s.unread}) ${name}找你了` : `${name} · ${baseTitle}`
    }
    title()
    const off = onPetMessage(m => {
      const s = get()
      const name = petName(s.profile)
      const preview = m.text ? m.text.slice(0, 60) : m.sticker ? '[表情]' : m.images.length ? '[图片]' : ''
      const chatVisible = !document.hidden && (s.tab === 'chat' || (desktop && s.tab === 'live'))
      if (s.config?.ui.sound && (document.hidden || !chatVisible)) bloop()
      if (document.hidden) {
        set(st => ({ unread: st.unread + 1 })); title()
        if (s.config?.ui.notifications && 'Notification' in window && Notification.permission === 'granted') {
          try {
            const n = new Notification(name, { body: preview, icon: avatarUrl(s.profile) || '/art/icons/icon-192.png', tag: 'openfish' })
            n.onclick = () => { window.focus(); set({ tab: 'chat' }); n.close() }
          } catch { /* some browsers only allow notifications from a service worker */ }
        }
      }
      if (!chatVisible) set(st => ({ unseen: st.unseen + 1 }))
      if (!document.hidden && !chatVisible) {
        toast(`${name}：${preview}`, 'pet', () => set({ tab: 'chat', unseen: 0 }))
      }
    })
    const vis = () => { if (!document.hidden) { set({ unread: 0 }); title() } }
    document.addEventListener('visibilitychange', vis)
    return () => { off(); document.removeEventListener('visibilitychange', vis) }
  }, [desktop])
}

const TABS: [Tab, string, IconName][] = [['chat', '聊天', 'chat'], ['live', '直播', 'whale'], ['memory', '记忆', 'shell'], ['settings', '设置', 'gear']]

function Toasts() {
  const toasts = useStore(s => s.toasts)
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className={'toast ' + t.kind}>
          {t.onClick ? <button type="button" className="toast-main" onClick={() => { t.onClick!(); dismissToast(t.id) }}>{t.text}</button> : <span className="toast-main">{t.text}</span>}
          <button type="button" className="toast-x" aria-label="关掉提示" onClick={() => dismissToast(t.id)}><Icon name="close" size={16} /></button>
        </div>
      ))}
    </div>
  )
}

function Shell() {
  const desktop = useMedia('(min-width: 900px)')
  const kb = useViewport()
  const tab = useStore(s => s.tab)
  const profile = useStore(s => s.profile)
  const unseen = useStore(s => s.unseen)
  const approvals = useStore(s => s.approvals)
  const liveOpen = useStore(s => s.liveOpen)
  const decided = useStore(s => s.decided)
  const asking = approvals.some(a => !decided[a.id])
  useAlerts(desktop)
  const shown: Tab = desktop && tab === 'live' ? 'chat' : tab
  const tabs = desktop ? TABS.filter(t => t[0] !== 'live') : TABS

  return (
    <div className={'app ' + (desktop ? 'desktop' : 'phone') + (kb ? ' kb' : '')}>
      <div className="shell-drag app-drag" aria-hidden="true" />
      <nav className="nav" aria-label="页面">
        {desktop && (
          <button type="button" className="nav-avatar-btn" onClick={() => set({ avatarPicker: true })} title="换头像" aria-label={`${profile?.name ?? '她'}的头像，点一下可以换`}>
            <Avatar profile={profile} size={44} className="nav-avatar" />
          </button>
        )}
        {tabs.map(([id, label, icon]) => (
          <button key={id} type="button" className={'nav-btn' + (shown === id ? ' on' : '')} aria-current={shown === id ? 'page' : undefined}
            onClick={() => set(id === "chat" ? { tab: id, unseen: 0 } : { tab: id })}>
            <span className="nav-ic"><Icon name={icon} size={22} />{id === 'chat' && shown !== 'chat' && (unseen > 0 || asking) && <i className="badge" aria-label="有新消息" />}</span>
            <span>{desktop && id === 'chat' ? '聊天' : label}</span>
          </button>
        ))}
      </nav>
      <main className={'main tab-' + shown + (desktop && !liveOpen ? ' live-closed' : '')}>
        {shown === 'chat' && <Chat showHeader={!desktop} showActivity={!desktop || !liveOpen} />}
        {shown === 'chat' && desktop && liveOpen && <Live side />}
        {shown === 'chat' && desktop && !liveOpen && (
          <button type="button" className="btn small live-reopen" onClick={() => setLiveOpen(true)}><Icon name="panel" size={16} />她的房间</button>
        )}
        {shown === 'live' && <Live side={false} />}
        {shown === 'memory' && <Memory />}
        {shown === 'settings' && <Settings />}
      </main>
      <AvatarDialog />
      <Toasts />
    </div>
  )
}

export function App() {
  const phase = useStore(s => s.phase)
  useEffect(() => { void boot() }, [])
  if (phase === 'loading') return <div className="splash" role="status"><img src="/art/avatar.webp" alt="" width={96} height={96} /><span>正在叫醒她…</span></div>
  if (phase === 'offline') return <Offline />
  if (phase === 'pair') return <Pair />
  if (phase === 'key') return <><KeyStep /><Toasts /></>
  if (phase === 'onboard') return <><Setup /><Toasts /></>
  return <Shell />
}
