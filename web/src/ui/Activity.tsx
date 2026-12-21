import { useEffect, useState } from 'react'
import { api, apiPet, mobileFetch, type Activity } from '../api.ts'
import { errText, resumeActivity, set, startActivity, stopActivity, toast, useStore } from '../store.ts'
import { Icon, type IconName } from '../icons.tsx'
import { petName, revealInPane } from '../util.ts'
import { shell } from '../shell.ts'
import { t, tk } from '../i18n.ts'

export const KIND: Record<Activity['kind'], [string, string]> = { douyin: [tk('刷抖音'), tk('看抖音时说的')], browse: [tk('逛网页'), tk('逛网页时说的')], desktop: [tk('用电脑'), tk('用电脑时说的')] }

export function elapsed(a: Activity, now: number) {
  const s = Math.max(0, Math.round(((a.endedAt ?? now) - a.startedAt) / 1000))
  return s < 60 ? t('{n} 秒', { n: s }) : s < 3600 ? t('{n} 分钟', { n: Math.floor(s / 60) }) : t('{h} 小时 {m} 分', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) })
}

function useTick(on: boolean) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { if (!on) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [on])
  return now
}

const STATE: Record<Activity['state'], string> = {
  starting: tk('正在打开'), running: tk('进行中'), waiting_user: tk('等你一下'), paused: tk('暂停了'), done: tk('结束了'), stopped: tk('停下了'), error: tk('出了点问题'),
}

const trustedIds = new Set<string>()
const trustSubs = new Set<() => void>()
function useTrusted(id?: string) {
  const [, bump] = useState(0)
  useEffect(() => {
    const fn = () => bump(n => n + 1)
    trustSubs.add(fn)
    return () => { trustSubs.delete(fn) }
  }, [])
  return !!id && trustedIds.has(id)
}
async function trustActivitySession(id: string) {
  const pet = apiPet()
  const url = `/api/activity/${encodeURIComponent(id)}/trust` + (pet === 'main' ? '' : '?pet=' + encodeURIComponent(pet))
  try {
    const res = await mobileFetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' })
    if (!res.ok) throw new Error(t('出错了（{status}）', { status: res.status }))
    trustedIds.add(id)
    for (const fn of trustSubs) fn()
    toast(t('这次看的过程中不再反复询问（付款和密码仍会拦住）'))
  } catch (e) {
    toast(errText(e), 'error')
  }
}

/** The big card in her room panel: latest frame, what she is doing, how long, and the stop button. */
export function ActivityCard({ a }: { a: Activity }) {
  const now = useTick(true)
  const name = useStore(s => petName(s.profile))
  const allowAll = useStore(s => !!s.config?.computer?.allowAll)
  const browserHidden = useStore(s => !!s.config?.computer?.browserHidden)
  const trusted = useTrusted(a.id)
  const waiting = a.state === 'waiting_user'
  const canShow = !!shell()?.showHerBrowser && a.kind !== 'desktop'
  return (
    <section className={'act-card' + (waiting ? ' waiting' : '')} aria-label={t('{name}正在{what}', { name, what: t(KIND[a.kind][0]) })}>
      <div className="act-frame">
        {a.frame ? <img src={a.frame} alt={t('{name}现在看到的画面', { name })} /> : <span>{a.state === 'starting' ? t('正在打开窗口…') : t('还没有画面')}</span>}
        <span className="act-live"><i className="rec" aria-hidden="true" />{t(STATE[a.state])}</span>
      </div>
      <div className="act-body">
        <div className="act-top"><b>{a.title || t(KIND[a.kind][0])}</b><span className="num"><Icon name="clock" size={14} /></span><span className="num">{elapsed(a, now)}</span></div>
        {waiting ? <p className="act-wait" role="alert">{a.note || t('{name}在等你操作一下', { name })}</p> : a.note && <p className="act-note">{a.note}</p>}
        <div className="act-actions">
          {canShow && (waiting || browserHidden) && <button type="button" className="btn small" onClick={() => void shell()!.showHerBrowser!()}><Icon name="external" size={16} />{t('显示她的窗口')}</button>}
          {waiting && <button type="button" className="btn small primary" onClick={() => void resumeActivity(a.id)}>{t('我弄好了，继续')}</button>}
          {!allowAll && (
            <button type="button" className="btn small" disabled={trusted} onClick={() => void trustActivitySession(a.id)} title={t('本次观看不再弹窗询问普通操作（付款和密码仍会拦住）')}>
              {trusted ? t('本次已放行') : t('本次不再问')}
            </button>
          )}
          <button type="button" className="btn small danger" onClick={() => void stopActivity(a.id)}><Icon name="stop" size={14} />{t('停下')}</button>
        </div>
      </div>
    </section>
  )
}

/** A slim line above the chat when the room panel is not on screen. */
export function ActivityBar() {
  const a = useStore(s => s.activity)
  const allowAll = useStore(s => !!s.config?.computer?.allowAll)
  const browserHidden = useStore(s => !!s.config?.computer?.browserHidden)
  const trusted = useTrusted(a?.id)
  const now = useTick(!!a)
  if (!a) return null
  const waiting = a.state === 'waiting_user'
  return (
    <div className={'act-bar' + (waiting ? ' waiting' : '')} role="status">
      <button type="button" className="act-bar-main" onClick={() => set({ tab: 'live' })} aria-label={t('看她在看什么')}>
        {a.frame ? <img className="act-thumb" src={a.frame} alt="" /> : <i className="rec" aria-hidden="true" />}
        <span className="act-bar-text">
          <b>{waiting ? t('等你一下：{what}', { what: a.note || t('她需要你操作') }) : t('正在{what}，{time}', { what: t(KIND[a.kind][0]), time: elapsed(a, now) })}</b>
          {!waiting && a.note && <span>{a.note}</span>}
        </span>
      </button>
      {waiting && <button type="button" className="btn small primary" onClick={() => void resumeActivity(a.id)}>{t('继续')}</button>}
      {!allowAll && !trusted && (
        <button type="button" className="btn small" onClick={() => void trustActivitySession(a.id)} title={t('本次观看不再弹窗询问普通操作（付款和密码仍会拦住）')}>
          {t('本次不再问')}
        </button>
      )}
      {!waiting && browserHidden && !!shell()?.showHerBrowser && a.kind !== 'desktop' && (
        <button type="button" className="btn small" onClick={() => void shell()!.showHerBrowser!()}>{t('显示她的窗口')}</button>
      )}
      <button type="button" className="btn small danger" onClick={() => void stopActivity(a.id)}>{t('停下')}</button>
    </div>
  )
}

const GO: [string, IconName, string, string, { kind: Activity['kind']; goal: string; url?: string }][] = [
  ['douyin', 'play', tk('刷抖音'), tk('边看边跟你说感受'), { kind: 'douyin', goal: tk('刷一会儿抖音，看到什么有意思的就跟我说说你的感受') }],
  ['bili', 'tv', tk('逛 B 站'), tk('看看首页推荐'), { kind: 'browse', goal: tk('逛逛 B 站，看到好玩的跟我说说'), url: 'https://www.bilibili.com' }],
  ['tieba', 'list', tk('看贴吧'), tk('看看大家在聊什么'), { kind: 'browse', goal: tk('看看贴吧里大家在聊什么，跟我说说'), url: 'https://tieba.baidu.com' }],
  ['youtube', 'play', tk('看 YouTube'), tk('看看推荐视频和 Shorts'), { kind: 'browse', goal: tk('看看 YouTube 首页推荐和 Shorts，看到有意思的跟我说说'), url: 'https://www.youtube.com' }],
  ['x', 'x', tk('刷 X'), tk('看看时间线和热议'), { kind: 'browse', goal: tk('刷刷 X 时间线，看看大家在聊什么有意思的，跟我说说'), url: 'https://x.com' }],
  ['instagram', 'camera', tk('刷 Instagram'), tk('看看动态和 Reels'), { kind: 'browse', goal: tk('刷刷 Instagram 动态和 Reels，看到好看的或有意思的跟我说说'), url: 'https://www.instagram.com' }],
]

/** 「让她去…」: send her off to scroll or read something; she tells you about it in the chat. */
export function GoMenu({ onClose }: { onClose: () => void }) {
  const config = useStore(s => s.config)
  const current = useStore(s => s.activity)
  const name = useStore(s => petName(s.profile))
  const [url, setUrl] = useState('')
  const enabled = config?.computer?.enabled !== false
  // Ask once whether she has a window to use here (e.g. none in a plain browser tab, only in the desktop app).
  const [why, setWhy] = useState('')
  useEffect(() => {
    if (!enabled || current) return
    api.computer().then(c => { if (!c.browser.ok && !c.desktop.ok) setWhy(c.browser.why || c.desktop.why || t('现在用不了')) }, () => {})
  }, [enabled, current])
  const go = (a: { kind: Activity['kind']; goal: string; url?: string }) => { onClose(); void startActivity({ ...a, goal: t(a.goal) }) }
  const openUrl = () => {
    let u = url.trim()
    if (!u) return
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u
    go({ kind: 'browse', goal: tk('看看这个网页，跟我说说'), url: u })
  }
  return (
    <div className="popover go-menu" role="dialog" aria-label={t('让{name}去做点什么', { name })}>
      <h3>{t('让{name}去…', { name })}</h3>
      {!enabled ? (
        <>
          <p className="go-note">{t('得先在设置里打开「电脑操作」，她才有自己的浏览器窗口。')}</p>
          <button type="button" className="btn small" style={{ margin: '0 8px 8px' }} onClick={() => {
            onClose(); set({ tab: 'settings' }); setTimeout(() => revealInPane(document.getElementById('s-computer')), 120)
          }}>{t('去打开')}</button>
        </>
      ) : current ? (
        <>
          <p className="go-note">{t('她正在{what}。要换别的，先让她停下。', { what: t(KIND[current.kind][0]) })}</p>
          <button type="button" className="btn small danger" style={{ margin: '0 8px 8px' }} onClick={() => { onClose(); void stopActivity(current.id) }}>{t('停下')}</button>
        </>
      ) : why ? (
        <p className="go-note">{why}</p>
      ) : (
        <>
          {GO.map(([id, icon, label, desc, a]) => (
            <button key={id} type="button" className="go-item" onClick={() => go(a)}>
              <span className="go-ic"><Icon name={icon} size={20} /></span>
              <span><b>{t(label)}</b><small>{t(desc)}</small></span>
            </button>
          ))}
          <form className="go-url" onSubmit={e => { e.preventDefault(); openUrl() }}>
            <input value={url} onChange={e => setUrl(e.target.value)} placeholder={t('打开网址，比如 zhihu.com')} aria-label={t('网址')} inputMode="url" />
            <button type="submit" className="btn small" disabled={!url.trim()}>{t('去看')}</button>
          </form>
        </>
      )}
    </div>
  )
}
