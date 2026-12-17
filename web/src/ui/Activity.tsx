import { useEffect, useState } from 'react'
import { api, type Activity } from '../api.ts'
import { resumeActivity, set, startActivity, stopActivity, useStore } from '../store.ts'
import { Icon, type IconName } from '../icons.tsx'
import { petName, revealInPane } from '../util.ts'
import { shell } from '../shell.ts'

export const KIND: Record<Activity['kind'], [string, string]> = { douyin: ['刷抖音', '看抖音时说的'], browse: ['逛网页', '逛网页时说的'], desktop: ['用电脑', '用电脑时说的'] }

export function elapsed(a: Activity, now: number) {
  const s = Math.max(0, Math.round(((a.endedAt ?? now) - a.startedAt) / 1000))
  return s < 60 ? `${s} 秒` : s < 3600 ? `${Math.floor(s / 60)} 分钟` : `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`
}

function useTick(on: boolean) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { if (!on) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [on])
  return now
}

const STATE: Record<Activity['state'], string> = {
  starting: '正在打开', running: '进行中', waiting_user: '等你一下', paused: '暂停了', done: '结束了', stopped: '停下了', error: '出了点问题',
}

/** The big card in her room panel: latest frame, what she is doing, how long, and the stop button. */
export function ActivityCard({ a }: { a: Activity }) {
  const now = useTick(true)
  const name = useStore(s => petName(s.profile))
  const waiting = a.state === 'waiting_user'
  const canShow = !!shell()?.showHerBrowser && a.kind !== 'desktop'
  return (
    <section className={'act-card' + (waiting ? ' waiting' : '')} aria-label={`${name}正在${KIND[a.kind][0]}`}>
      <div className="act-frame">
        {a.frame ? <img src={a.frame} alt={`${name}现在看到的画面`} /> : <span>{a.state === 'starting' ? '正在打开窗口…' : '还没有画面'}</span>}
        <span className="act-live"><i className="rec" aria-hidden="true" />{STATE[a.state]}</span>
      </div>
      <div className="act-body">
        <div className="act-top"><b>{a.title || KIND[a.kind][0]}</b><span className="num"><Icon name="clock" size={14} /></span><span className="num">{elapsed(a, now)}</span></div>
        {waiting ? <p className="act-wait" role="alert">{a.note || `${name}在等你操作一下`}</p> : a.note && <p className="act-note">{a.note}</p>}
        <div className="act-actions">
          {waiting && canShow && <button type="button" className="btn small" onClick={() => void shell()!.showHerBrowser!()}><Icon name="external" size={16} />显示她的窗口</button>}
          {waiting && <button type="button" className="btn small primary" onClick={() => void resumeActivity(a.id)}>我弄好了，继续</button>}
          <button type="button" className="btn small danger" onClick={() => void stopActivity(a.id)}><Icon name="stop" size={14} />停下</button>
        </div>
      </div>
    </section>
  )
}

/** A slim line above the chat when the room panel is not on screen. */
export function ActivityBar() {
  const a = useStore(s => s.activity)
  const now = useTick(!!a)
  if (!a) return null
  const waiting = a.state === 'waiting_user'
  return (
    <div className={'act-bar' + (waiting ? ' waiting' : '')} role="status">
      <button type="button" className="act-bar-main" onClick={() => set({ tab: 'live' })} aria-label="看她在看什么">
        {a.frame ? <img className="act-thumb" src={a.frame} alt="" /> : <i className="rec" aria-hidden="true" />}
        <span className="act-bar-text">
          <b>{waiting ? '等你一下：' + (a.note || '她需要你操作') : `正在${KIND[a.kind][0]}，${elapsed(a, now)}`}</b>
          {!waiting && a.note && <span>{a.note}</span>}
        </span>
      </button>
      {waiting && <button type="button" className="btn small primary" onClick={() => void resumeActivity(a.id)}>继续</button>}
      <button type="button" className="btn small danger" onClick={() => void stopActivity(a.id)}>停下</button>
    </div>
  )
}

const GO: [string, IconName, string, string, { kind: Activity['kind']; goal: string; url?: string }][] = [
  ['douyin', 'play', '刷抖音', '边看边跟你说感受', { kind: 'douyin', goal: '刷一会儿抖音，看到什么有意思的就跟我说说你的感受' }],
  ['bili', 'tv', '逛 B 站', '看看首页推荐', { kind: 'browse', goal: '逛逛 B 站，看到好玩的跟我说说', url: 'https://www.bilibili.com' }],
  ['tieba', 'list', '看贴吧', '看看大家在聊什么', { kind: 'browse', goal: '看看贴吧里大家在聊什么，跟我说说', url: 'https://tieba.baidu.com' }],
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
    api.computer().then(c => { if (!c.browser.ok && !c.desktop.ok) setWhy(c.browser.why || c.desktop.why || '现在用不了') }, () => {})
  }, [enabled, current])
  const go = (a: { kind: Activity['kind']; goal: string; url?: string }) => { onClose(); void startActivity(a) }
  const openUrl = () => {
    let u = url.trim()
    if (!u) return
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u
    go({ kind: 'browse', goal: '看看这个网页，跟我说说', url: u })
  }
  return (
    <div className="popover go-menu" role="dialog" aria-label={`让${name}去做点什么`}>
      <h3>让{name}去…</h3>
      {!enabled ? (
        <>
          <p className="go-note">得先在设置里打开「电脑操作」，她才有自己的浏览器窗口。</p>
          <button type="button" className="btn small" style={{ margin: '0 8px 8px' }} onClick={() => {
            onClose(); set({ tab: 'settings' }); setTimeout(() => revealInPane(document.getElementById('s-computer')), 120)
          }}>去打开</button>
        </>
      ) : current ? (
        <>
          <p className="go-note">她正在{KIND[current.kind][0]}。要换别的，先让她停下。</p>
          <button type="button" className="btn small danger" style={{ margin: '0 8px 8px' }} onClick={() => { onClose(); void stopActivity(current.id) }}>停下</button>
        </>
      ) : why ? (
        <p className="go-note">{why.replace(/[。.]$/, '')}。</p>
      ) : (
        <>
          {GO.map(([id, icon, label, desc, a]) => (
            <button key={id} type="button" className="go-item" onClick={() => go(a)}>
              <span className="go-ic"><Icon name={icon} size={20} /></span>
              <span><b>{label}</b><small>{desc}</small></span>
            </button>
          ))}
          <form className="go-url" onSubmit={e => { e.preventDefault(); openUrl() }}>
            <input value={url} onChange={e => setUrl(e.target.value)} placeholder="打开网址，比如 zhihu.com" aria-label="网址" inputMode="url" />
            <button type="submit" className="btn small" disabled={!url.trim()}>去看</button>
          </form>
        </>
      )}
    </div>
  )
}
