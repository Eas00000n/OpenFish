import { useEffect, useRef, useState } from 'react'
import { boot, closeView, dismissToast, get, listMatters, onIncoming, openPet, openRoom, profileOf, set, setListOpen, setLiveOpen, toast, useStore, type Tab } from './store.ts'
import { Icon, type IconName } from './icons.tsx'
import { avatarUrl, isHakimi, isWhale, petName } from './util.ts'
import { t, tk } from './i18n.ts'
import { onBack } from './back.ts'
import { Avatar } from './ui/Avatar.tsx'
import { Chat } from './ui/Chat.tsx'
import { Live } from './ui/Live.tsx'
import { Memory } from './ui/Memory.tsx'
import { Settings } from './ui/Settings.tsx'
import { Setup, KeyStep } from './ui/Onboarding.tsx'
import { AvatarDialog } from './ui/AvatarPicker.tsx'
import { Offline, Pair } from './ui/Pair.tsx'
import { Convos, roomName, totalUnread } from './ui/Convos.tsx'
import { RoomChat, RoomSheet, RoomSide } from './ui/Room.tsx'
import { PetStrip, Sheets } from './ui/Manage.tsx'
import { Hatch } from './ui/Hatch.tsx'
import { Stats } from './ui/Stats.tsx'
import { Contact, ContactEntry } from './ui/Contact.tsx'
import { Feed } from './ui/Feed.tsx'
import { Tutorial, TutorialTrigger } from './ui/Tutorial.tsx'
import { UpdateBanner } from './ui/UpdateBanner.tsx'
import { ConnectScreen, MobileConnectGate } from './mobile/ConnectScreen.tsx'
import { initMobileNotifications, isMobileApp, isMobileNotifySupported, sendMobileNotification, useMobileMode } from './mobile/bridge.ts'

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
  const baseRef = useRef({ h: 0, w: 0 })

  useEffect(() => {
    const vv = window.visualViewport
    const cap = (window as unknown as {
      Capacitor?: {
        isNativePlatform?: () => boolean
        Plugins?: {
          Keyboard?: {
            addListener?: (event: string, cb: () => void) => Promise<{ remove: () => Promise<void> }> | { remove: () => void }
          }
        }
      }
    }).Capacitor
    const isNative = !!cap?.isNativePlatform?.()
    const kbPlugin = isNative ? cap?.Plugins?.Keyboard : undefined
    const hasNativeKb = typeof kbPlugin?.addListener === 'function'

    const handles: Array<Promise<{ remove: () => Promise<void> }> | { remove: () => void }> = []
    if (hasNativeKb && kbPlugin?.addListener) {
      try {
        handles.push(kbPlugin.addListener('keyboardWillShow', () => setKb(true)))
        handles.push(kbPlugin.addListener('keyboardDidShow', () => setKb(true)))
        handles.push(kbPlugin.addListener('keyboardWillHide', () => setKb(false)))
        handles.push(kbPlugin.addListener('keyboardDidHide', () => setKb(false)))
      } catch { /* fall back to visualViewport */ }
    }

    if (!vv) {
      return () => {
        for (const h of handles) void Promise.resolve(h).then(x => x?.remove?.()).catch(() => {})
      }
    }

    let raf = 0
    let lastH = -1
    let lastTop = -1
    let usingNativeResize = false

    const apply = () => {
      raf = 0
      const w = vv.width || window.innerWidth
      const h = vv.height
      const top = vv.offsetTop
      const base = baseRef.current
      if (!base.h || Math.abs(w - base.w) > 40) {
        base.w = w
        base.h = Math.max(h, window.innerHeight)
      } else if (h > base.h) {
        base.h = h
      }

      const root = document.documentElement.style
      // On Android adjustResize, vv.height tracks window.innerHeight natively with offsetTop === 0;
      // avoid fighting native resize with JS inline CSS variables.
      if (isNative && Math.abs(h - window.innerHeight) < 2 && Math.abs(top) < 1) {
        if (!usingNativeResize) {
          root.removeProperty('--app-h')
          root.removeProperty('--app-top')
          lastH = -1
          lastTop = -1
          usingNativeResize = true
        }
      } else {
        usingNativeResize = false
        if (Math.abs(h - lastH) >= 1) {
          lastH = h
          root.setProperty('--app-h', Math.round(h) + 'px')
        }
        if (Math.abs(top - lastTop) >= 1) {
          lastTop = top
          root.setProperty('--app-top', Math.round(top) + 'px')
        }
      }

      if (!hasNativeKb) {
        setKb(h < base.h * 0.84)
      }
    }

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(apply)
    }

    const onOrient = () => {
      baseRef.current = { h: 0, w: 0 }
      schedule()
    }

    apply()
    vv.addEventListener('resize', schedule)
    vv.addEventListener('scroll', schedule)
    window.addEventListener('orientationchange', onOrient)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      vv.removeEventListener('resize', schedule)
      vv.removeEventListener('scroll', schedule)
      window.removeEventListener('orientationchange', onOrient)
      for (const h of handles) void Promise.resolve(h).then(x => x?.remove?.()).catch(() => {})
    }
  }, [])
  return kb
}

/** Is there room for the list column beside the chat and her room? Text size counts: big text needs a wider chat. */
function useListFits(liveOpen: boolean) {
  const calc = () => {
    const fs = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fs')) || 1
    const w = innerWidth, live = liveOpen ? Math.min(420, Math.max(292, w * 0.26)) : 0
    return 72 + Math.min(300, Math.max(232, w * 0.21)) * Math.max(1, fs * 0.85) + live + 420 * fs <= w
  }
  const [fits, setFits] = useState(calc)
  useEffect(() => {
    const f = () => setFits(calc())
    f()
    addEventListener('resize', f)
    const mo = new MutationObserver(f) // the text size lives in a style on <html>
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    return () => { removeEventListener('resize', f); mo.disconnect() }
  }, [liveOpen])
  return fits
}

let audio: AudioContext | null = null
function bloop() {
  try {
    audio ??= new AudioContext()
    const o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime
    o.type = 'sine'
    o.frequency.setValueAtTime(520, at); o.frequency.exponentialRampToValueAtTime(880, at + 0.12)
    g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.12, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.3)
    o.connect(g).connect(audio.destination); o.start(at); o.stop(at + 0.32)
  } catch { /* no audio */ }
}

function useAlerts() {
  useEffect(() => {
    const title = () => {
      const s = get(), name = petName(s.profile)
      document.title = s.unread ? t('({n}) 有新消息', { n: s.unread }) : t('{name} · OpenFish', { name })
    }
    title()
    const off = onIncoming(x => {
      const s = get()
      const who = petName(profileOf(x.from))
      const where = x.view.kind === 'room' ? roomName(s.rooms.find(r => r.id === x.view.id), s) : ''
      const preview = x.text ? x.text.slice(0, 60) : x.sticker ? t('[表情]') : x.images ? t('[图片]') : ''
      const head = where ? t('{name}（{group}）', { name: who, group: where }) : who
      const open = () => { x.view.kind === 'pet' ? openPet(x.view.id) : openRoom(x.view.id) }
      if (x.muted) return
      if (s.config?.ui.sound && !x.visible) bloop()
      const hidden = document.hidden || document.visibilityState !== 'visible'
      const unfocused = hidden || !document.hasFocus()
      if (hidden) {
        set(st => ({ unread: st.unread + 1 })); title()
      }
      if (s.config?.ui.notifications) {
        if (isMobileNotifySupported()) {
          if (unfocused || !x.visible) {
            void sendMobileNotification(head, preview, { tag: 'openfish-' + x.view.id })
          }
        } else if (hidden && 'Notification' in window && Notification.permission === 'granted') {
          try {
            const n = new Notification(head, { body: preview, icon: avatarUrl(profileOf(x.from)) || '/art/icons/icon-192.png', tag: 'openfish-' + x.view.id })
            n.onclick = () => { window.focus(); open(); n.close() }
          } catch { /* some browsers only allow notifications from a service worker */ }
        }
      }
      if (!hidden && !x.visible) toast(t('{who}：{text}', { who: head, text: preview }), 'pet', open)
    })
    const vis = () => { if (!document.hidden) { set({ unread: 0 }); title() } }
    document.addEventListener('visibilitychange', vis)
    const offTitle = setInterval(title, 5000) // the pet's name can change
    return () => { off(); document.removeEventListener('visibilitychange', vis); clearInterval(offTitle) }
  }, [])
}

const DESKTOP_TABS: [Tab, string, IconName][] = [
  ['chat', tk('聊天'), 'chat'],
  ['feed', tk('动态'), 'heart'],
  ['memory', tk('记忆'), 'shell'],
  ['stats', tk('统计'), 'chart'],
  ['settings', tk('设置'), 'gear'],
]
const PHONE_TABS: [Tab, string, IconName][] = [
  ['chat', tk('聊天'), 'chat'],
  ['live', tk('房间'), 'whale'],
  ['feed', tk('动态'), 'heart'],
  ['memory', tk('记忆'), 'shell'],
  ['settings', tk('设置'), 'gear'],
]

function Toasts() {
  const toasts = useStore(s => s.toasts)
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map(x => (
        <div key={x.id} className={'toast ' + x.kind}>
          {x.onClick ? <button type="button" className="toast-main" onClick={() => { x.onClick!(); dismissToast(x.id) }}>{x.text}</button> : <span className="toast-main">{x.text}</span>}
          <button type="button" className="toast-x" aria-label={t('关掉提示')} onClick={() => dismissToast(x.id)}><Icon name="close" size={16} /></button>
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
  const view = useStore(s => s.view)
  const many = useStore(listMatters)
  const unread = useStore(totalUnread)
  const asking = useStore(s => Object.values(s.per).some(p => p.approvals.some(a => !p.decided[a.id])))
  const liveOpen = useStore(s => s.liveOpen)
  const listWanted = useStore(s => s.listOpen)
  const fits = useListFits(liveOpen && tab === 'chat')
  const listOpen = listWanted && fits
  const hatching = useStore(s => s.hatching)
  const petId = useStore(s => s.petId)
  useAlerts()

  // a phone with several conversations starts at the list; a desktop always has one open
  const started = useRef(false)
  useEffect(() => {
    if (!started.current && many && !desktop) closeView()
    started.current = true
  }, [])
  useEffect(() => { if (desktop && !view) openPet(petId) }, [desktop, view])
  // phone: the back button leaves a conversation for the list (not while an egg hatches on top: back cancels that first)
  useEffect(() => {
    if (desktop || !many || !view || hatching) return
    return onBack(closeView)
  }, [desktop, many, view?.kind, view?.id, hatching])

  const shown: Tab = desktop && tab === 'live' ? 'chat' : tab
  const tabs = desktop ? DESKTOP_TABS : PHONE_TABS
  const hasRoom = isWhale(profile) || isHakimi(profile)
  const phoneList = !desktop && many && shown === 'chat' && !view
  const inChat = !desktop && many && shown === 'chat' && !!view
  const room = view?.kind === 'room' ? view.id : ''

  return (
    <div className={'app ' + (desktop ? 'desktop' : 'phone') + (kb ? ' kb' : '') + (inChat ? ' in-chat' : '') + (desktop && many ? (listOpen ? ' with-list' : ' with-rail') : '')}>
      <nav className="nav" aria-label={t('页面')}>
        {desktop && (
          <button type="button" className="nav-avatar-btn" onClick={() => set({ avatarPicker: true })} title={t('换头像')} aria-label={t('{name}的头像，点一下可以换', { name: petName(profile) })}>
            <Avatar profile={profile} size={44} className="nav-avatar" />
          </button>
        )}
        {tabs.map(([id, label, icon]) => (
          <button key={id} type="button" className={'nav-btn' + (shown === id || (!desktop && id === 'settings' && (shown === 'contact' || shown === 'stats')) ? ' on' : '')} aria-current={shown === id ? 'page' : undefined}
            onClick={() => { if (id === 'chat' && shown === 'chat' && !desktop && many && view) closeView(); else set({ tab: id }) }}>
            <span className="nav-ic"><Icon name={icon} size={22} />{id === 'chat' && shown !== 'chat' && (unread > 0 || asking) && <i className="badge" aria-label={t('有新消息')} />}</span>
            <span>{id === 'live' && !hasRoom ? t('状态') : t(label)}</span>
          </button>
        ))}
        {desktop && !many && (
          <button type="button" className="nav-btn nav-new" onClick={() => set({ sheet: { kind: 'new' } })} title={t('再养一条，或者建个群')}>
            <span className="nav-ic"><Icon name="plus" size={22} /></span><span>{t('新建')}</span>
          </button>
        )}
        {desktop && (
          <TutorialTrigger variant="nav" />
        )}
        {desktop && (
          <button type="button" className={'nav-btn nav-contact' + (shown === 'contact' ? ' on' : '')} aria-current={shown === 'contact' ? 'page' : undefined}
            onClick={() => set({ tab: 'contact' })} title={t('问题反馈、作者的 X 和 GitHub')}>
            <span className="nav-ic"><Icon name="mail" size={22} /></span><span>{t('联系作者')}</span>
          </button>
        )}
      </nav>
      {desktop && many && <Convos rail={!listOpen} onExpand={() => { setListOpen(true); if (!fits) setLiveOpen(false) }} />}
      <main className={'main tab-' + shown + (desktop && !liveOpen ? ' live-closed' : '') + (phoneList ? ' list-home' : '')}>
        {phoneList && <Convos />}
        {shown === 'chat' && !phoneList && (room
          ? <RoomChat key={'r' + room} id={room} showHeader />
          : <Chat key={'p' + petId} showHeader={!desktop || many || !liveOpen} showActivity={!desktop || !liveOpen} />)}
        {shown === 'chat' && !phoneList && desktop && liveOpen && (room ? <RoomSide key={'rs-' + room} id={room} side /> : <Live key={'live-' + petId} side />)}
        {shown === 'live' && <><PetStrip what="live" /><Live key={'live-full-' + petId} side={false} /></>}
        {shown === 'feed' && <Feed />}
        {shown === 'memory' && <><PetStrip what="memory" /><Memory /></>}
        {shown === 'settings' && <><PetStrip what="settings" /><Settings />{!desktop && <ContactEntry />}</>}
        {shown === 'stats' && <Stats />}
        {shown === 'contact' && <Contact phone={!desktop} />}
      </main>
      {hatching && <Hatch key={hatching} id={hatching} />}
      <RoomSheet />
      <Sheets />
      <AvatarDialog />
      <Tutorial />
      <MobileConnectGate onConnected={() => void boot()} />
      <UpdateBanner />
      <Toasts />
    </div>
  )
}

export function App() {
  const phase = useStore(s => s.phase)
  const mobileMode = useMobileMode()
  const needConnect = isMobileApp() && mobileMode === 'unset'
  useEffect(() => { void initMobileNotifications() }, [])
  useEffect(() => { if (!needConnect) void boot() }, [needConnect])
  let content
  if (needConnect) content = <><ConnectScreen onConnected={() => void boot()} /><Toasts /></>
  else if (phase === 'loading') content = <div className="splash" role="status"><img src="/art/avatar.webp" alt="" width={96} height={96} /><span>{t('正在叫醒她…')}</span></div>
  else if (phase === 'offline') content = <><Offline /><MobileConnectGate onConnected={() => void boot()} /><Toasts /></>
  else if (phase === 'pair') content = <><Pair /><MobileConnectGate onConnected={() => void boot()} /><Toasts /></>
  else if (phase === 'key') content = <><KeyStep /><Tutorial autoShow={false} /><MobileConnectGate onConnected={() => void boot()} /><Toasts /></>
  else if (phase === 'onboard') content = <><Setup /><Tutorial autoShow={false} /><MobileConnectGate onConnected={() => void boot()} /><Toasts /></>
  else content = <Shell />
  return (
    <>
      <div className="shell-drag app-drag" aria-hidden="true" />
      {content}
    </>
  )
}

