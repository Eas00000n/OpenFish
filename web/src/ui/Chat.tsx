import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { decide, discard, get, loadOlder, retry, set, useStore, type Msg } from '../store.ts'
import type { Approval, ImageRef, ToolRun } from '../api.ts'
import { Icon, type IconName } from '../icons.tsx'
import { dayLabel, hm, isWhale, petName, stickerName, STICKERS, stickerUrl } from '../util.ts'
import { RichText } from './RichText.tsx'
import { Composer } from './Composer.tsx'
import { Avatar } from './Avatar.tsx'
import { Viewer } from './Viewer.tsx'
import { ActivityBar, KIND } from './Activity.tsx'

type Item =
  | { kind: 'divider'; key: string; ts: number }
  | { kind: 'group'; key: string; role: 'user' | 'pet'; msgs: Msg[] }
  | { kind: 'tools'; key: string; runs: ToolRun[] }
  | { kind: 'approval'; key: string; a: Approval }

const GROUP_GAP = 3 * 60_000
const DIVIDER_GAP = 15 * 60_000
const seenAt = new Map<string, number>()

function buildItems(messages: Msg[], tools: ToolRun[], approvals: Approval[]): Item[] {
  for (const a of approvals) if (!seenAt.has(a.id)) seenAt.set(a.id, Date.now())
  const oldest = messages[0]?.ts ?? 0
  type Ev = { ts: number; m?: Msg; t?: ToolRun; a?: Approval }
  const evs: Ev[] = [
    ...messages.map(m => ({ ts: m.ts, m })),
    ...tools.filter(t => t.startedAt >= oldest).map(t => ({ ts: t.startedAt, t })),
    ...approvals.map(a => ({ ts: seenAt.get(a.id)!, a })),
  ].sort((x, y) => x.ts - y.ts)
  const items: Item[] = []
  let lastTs = 0
  for (const e of evs) {
    const prev = items[items.length - 1]
    if (e.m) {
      const m = e.m
      if (!lastTs || m.ts - lastTs > DIVIDER_GAP || new Date(m.ts).getDate() !== new Date(lastTs).getDate())
        items.push({ kind: 'divider', key: 'd' + m.id, ts: m.ts })
      const last = items[items.length - 1]
      if (last.kind === 'group' && last.role === m.role && m.ts - last.msgs[last.msgs.length - 1].ts < GROUP_GAP) last.msgs.push(m)
      else items.push({ kind: 'group', key: 'g' + m.id, role: m.role, msgs: [m] })
      lastTs = m.ts
    } else if (e.t) {
      if (prev?.kind === 'tools') prev.runs.push(e.t)
      else items.push({ kind: 'tools', key: 't' + e.t.id, runs: [e.t] })
    } else if (e.a) items.push({ kind: 'approval', key: 'a' + e.a.id, a: e.a })
  }
  return items
}

export function Chat({ showHeader, showActivity }: { showHeader: boolean; showActivity: boolean }) {
  const messages = useStore(s => s.messages)
  const tools = useStore(s => s.tools)
  const approvals = useStore(s => s.approvals)
  const typing = useStore(s => s.typing)
  const waiting = useStore(s => s.waiting)
  const hasMore = useStore(s => s.hasMore)
  const loadingOlder = useStore(s => s.loadingOlder)
  const newBelow = useStore(s => s.newBelow)
  const profile = useStore(s => s.profile)
  const conn = useStore(s => s.conn)
  const thinkingOn = useStore(s => s.config?.ui.showThinking !== false && s.config?.human.thinking !== 'off')
  const [viewer, setViewer] = useState<{ images: ImageRef[]; i: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dropped, setDropped] = useState<File[]>([])

  const items = useMemo(() => buildItems(messages, tools, approvals), [messages, tools, approvals])
  const scroller = useRef<HTMLDivElement>(null)
  const top = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const prevHeight = useRef(0)
  const firstId = useRef<string | undefined>(undefined)
  const lastId = useRef<string | undefined>(undefined)

  const toBottom = (smooth = false) => {
    const el = scroller.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    set({ newBelow: 0 })
  }

  // keep the view where it was when older messages are added above; follow new ones when at the bottom
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const first = messages[0]?.id, last = messages[messages.length - 1]
    if (firstId.current && first !== firstId.current && prevHeight.current) el.scrollTop += el.scrollHeight - prevHeight.current
    else if (!lastId.current) toBottom()
    else if (last && last.id !== lastId.current) {
      if (atBottom.current || last.role === 'user') toBottom(true)
      else if (last.role === 'pet') set(s => ({ newBelow: s.newBelow + 1 }))
    } else if (atBottom.current) toBottom()
    firstId.current = first
    lastId.current = last?.id
    prevHeight.current = el.scrollHeight
  }, [messages, tools, approvals, typing])

  useEffect(() => {
    const el = top.current
    if (!el || !scroller.current) return
    const io = new IntersectionObserver(es => { if (es[0].isIntersecting && lastId.current) void loadOlder() }, { root: scroller.current, rootMargin: '400px 0px 0px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  const onScroll = () => {
    const el = scroller.current!
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    prevHeight.current = el.scrollHeight
    if (atBottom.current && get().newBelow) set({ newBelow: 0 })
  }

  const running = tools.some(t => t.state === 'running')
  const busy = typing || running || (waiting > 0 && Date.now() - waiting < 120_000)

  return (
    <section className="chat" aria-label="聊天"
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false) }}
      onDrop={e => {
        e.preventDefault(); setDragging(false)
        const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/'))
        if (files.length) setDropped(files)
      }}>
      {showHeader && <ChatHeader />}
      {showActivity && <ActivityBar />}
      {conn === 'reconnecting' && <div className="conn-banner" role="status">连接断了，正在重新连上…</div>}
      <div className="scroller" ref={scroller} onScroll={onScroll}>
        <div ref={top} className="top-sentinel" />
        {loadingOlder && <div className="older-loading" role="status">在往前翻聊天记录…</div>}
        {!hasMore && messages.length > 0 && <div className="history-start">再往前就没有了，这是你们最早的聊天</div>}
        {messages.length === 0 && !typing && <EmptyChat />}
        <ol className="timeline">
          {items.map(it => <li key={it.key} className={'tl-' + it.kind}>{renderItem(it, setViewer, profile)}</li>)}
          {typing && (
            <li className="tl-group">
              <div className="group pet">
                <Avatar profile={profile} size={36} />
                <div className="bubbles">
                  {thinkingOn && <div className="thought live"><span className="thought-toggle"><Icon name="brain" size={14} /><span className="thinking-dots">她在想</span></span></div>}
                  <div className="bubble pet typing-bubble" role="status" aria-label={`${petName(profile)}正在输入`}>
                    <span className="dot" /><span className="dot" /><span className="dot" />
                  </div>
                </div>
              </div>
            </li>
          )}
        </ol>
      </div>
      {newBelow > 0 && (
        <button type="button" className="new-pill" onClick={() => toBottom(true)}>
          <Icon name="down" size={18} />{newBelow} 条新消息
        </button>
      )}
      <Composer busy={busy} dropped={dropped} onDroppedTaken={() => setDropped([])} />
      {dragging && <div className="drop-veil" aria-hidden="true"><div><Icon name="image" size={48} />松手，把图片放进输入框</div></div>}
      {viewer && <Viewer images={viewer.images} start={viewer.i} onClose={() => setViewer(null)} />}
    </section>
  )
}

function ChatHeader() {
  const profile = useStore(s => s.profile)
  const status = useStore(s => s.status)
  return (
    <header className="chat-head">
      <button type="button" className="avatar-btn" onClick={() => set({ avatarPicker: true })} aria-label="换头像" title="换头像">
        <Avatar profile={profile} size={36} />
      </button>
      <button type="button" className="chat-head-btn" onClick={() => set({ tab: 'live' })} aria-label="看看她在干嘛">
        <span className="chat-head-text">
          <span className="chat-head-name">{petName(profile)}</span>
          <span className="chat-head-status">{status?.asleep ? '睡着了' : status?.text || '在线'}</span>
        </span>
        <Icon name="chevron" size={18} />
      </button>
    </header>
  )
}

function EmptyChat() {
  const profile = useStore(s => s.profile)
  return (
    <div className="empty-chat">
      <img src={stickerUrl('hi')} alt="" width={128} height={128} />
      <p>这里还空空的。跟{petName(profile)}打个招呼吧，她在等你说第一句话。</p>
    </div>
  )
}

function renderItem(it: Item, open: (v: { images: ImageRef[]; i: number }) => void, profile: ReturnType<typeof get>['profile']): ReactNode {
  if (it.kind === 'divider') return <div className="divider"><span>{dayLabel(it.ts)} {hm(it.ts)}</span></div>
  if (it.kind === 'tools') return <ToolLines runs={it.runs} />
  if (it.kind === 'approval') return <ApprovalCard a={it.a} />
  const pet = it.role === 'pet'
  return (
    <div className={'group ' + it.role}>
      {pet && (
        <button type="button" className="avatar-btn" onClick={() => set({ avatarPicker: true })} title="换头像" aria-label={`${petName(profile)}的头像，点一下可以换`}>
          <Avatar profile={profile} size={36} />
        </button>
      )}
      <div className="bubbles">
        {it.msgs.map((m, i) => <Bubble key={m.clientId || m.id} m={m} open={open} firstOfActivity={!!m.activityId && it.msgs[i - 1]?.activityId !== m.activityId} />)}
        <div className="meta">{hm(it.msgs[it.msgs.length - 1].ts)}</div>
      </div>
    </div>
  )
}

// stickers the user sends travel as text like [表情：抱抱]; show the picture again
const stickerFromText = (t: string) => {
  const m = t.trim().match(/^\[表情[:：]([^\]]+)\]$/)
  return m ? STICKERS.find(s => s[1] === m[1])?.[0] : undefined
}

function Thought({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="thought">
      <button type="button" className="thought-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" size={14} />她在想什么
      </button>
      {open && <div className="thought-body" tabIndex={0} aria-label="她的思考过程">{text.trim()}</div>}
    </div>
  )
}

function Bubble({ m, open, firstOfActivity }: { m: Msg; open: (v: { images: ImageRef[]; i: number }) => void; firstOfActivity?: boolean }) {
  const whale = useStore(s => isWhale(s.profile)) // the sticker pictures are of the whale girl
  const showThinking = useStore(s => s.config?.ui.showThinking !== false)
  const act = useStore(s => m.activityId ? s.activities[m.activityId] : undefined)
  const sticker = m.sticker || (m.role === 'user' ? stickerFromText(m.text) : undefined)
  const showText = m.text && !(sticker && stickerFromText(m.text))
  return (
    <div className={'msg ' + m.role + (m.local ? ' ' + m.local : '') + (m.activityId ? ' remark' : '')}>
      {m.role === 'pet' && m.thinking?.trim() && showThinking && <Thought text={m.thinking} />}
      {firstOfActivity && <span className="remark-mark"><Icon name="eye" size={14} />{act ? KIND[act.kind][1] : '边看边说的'}</span>}
      {showText && <div className={'bubble ' + m.role}><RichText text={m.text} /></div>}
      {m.images.length > 0 && (
        <div className={'pics n' + Math.min(m.images.length, 3)}>
          {m.images.map((im, i) => <Pic key={im.url + i} im={im} onOpen={() => open({ images: m.images, i })} />)}
        </div>
      )}
      {sticker && (whale
        ? <img className="sticker" src={stickerUrl(sticker)} alt={`表情：${stickerName(sticker)}`} width={128} height={128} loading="lazy" />
        : <span className="sticker-text">（{stickerName(sticker)}）</span>)}
      {m.local === 'sending' && <div className="msg-state">发送中…</div>}
      {m.local === 'failed' && (
        <div className="msg-state failed" role="alert">
          <span>没发出去：{m.error}</span>
          <button type="button" className="chip" onClick={() => retry(m.clientId!)}><Icon name="retry" size={16} />重新发送</button>
          <button type="button" className="chip ghost" onClick={() => discard(m.clientId!)}>不发了</button>
        </div>
      )}
    </div>
  )
}

// a picture that no longer loads (file gone, or broken from the start) says so instead of showing a torn icon
function Pic({ im, onOpen }: { im: ImageRef; onOpen: () => void }) {
  const [bad, setBad] = useState(false)
  if (bad) return (
    <span className="pic broken" role="img" aria-label="图片打不开" style={{ display: 'grid', placeItems: 'center', minHeight: 96, color: 'var(--text-2)', fontSize: '.8125rem' }}>
      <span style={{ display: 'grid', justifyItems: 'center', gap: 4 }}><Icon name="image" size={22} />图片打不开</span>
    </span>
  )
  return (
    <button type="button" className="pic" onClick={onOpen} aria-label="看大图">
      <img src={im.url} alt="" loading="lazy" width={im.width} height={im.height} onError={() => setBad(true)} />
    </button>
  )
}

const TOOL_ICON: Record<string, IconName> = { web: 'globe', search: 'search', file: 'file', read: 'file', write: 'file', shell: 'terminal', command: 'terminal', memory: 'shell' }
const toolIcon = (name: string): IconName => TOOL_ICON[Object.keys(TOOL_ICON).find(k => name.toLowerCase().includes(k)) ?? ''] ?? 'spark'
const STATE_TEXT: Record<ToolRun['state'], string> = { running: '进行中', ok: '好了', error: '没成功', denied: '你没让做' }

function ToolLines({ runs }: { runs: ToolRun[] }) {
  return (
    <ul className="tools" aria-label="她用了的工具">
      {runs.map(r => <ToolLine key={r.id} r={r} />)}
    </ul>
  )
}

function ToolLine({ r }: { r: ToolRun }) {
  const [open, setOpen] = useState(false)
  const secs = r.endedAt ? Math.max(1, Math.round((r.endedAt - r.startedAt) / 1000)) : 0
  return (
    <li className={'tool ' + r.state}>
      <button type="button" className="tool-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="tool-ic">{r.state === 'running' ? <span className="spinner" aria-hidden="true" /> : <Icon name={toolIcon(r.name)} size={18} />}</span>
        <span className="tool-label">{r.label}</span>
        <span className="tool-state">{STATE_TEXT[r.state]}{secs ? ` · ${secs} 秒` : ''}</span>
        <Icon name="chevron" size={16} />
      </button>
      {open && (
        <div className="tool-detail">
          {r.summary && <p>{r.summary}</p>}
          <div className="detail-label">具体参数</div>
          <pre>{JSON.stringify(r.args, null, 2)}</pre>
        </div>
      )}
    </li>
  )
}

const RISK: Record<Approval['risk'], string> = {
  write: '会改动或新建你电脑上的文件',
  command: '会在你的电脑上运行一条命令',
  outside: '会碰到工作文件夹外面的东西',
  public: '会把内容发到网上，别人能看到',
}

function ApprovalCard({ a }: { a: Approval }) {
  const decided = useStore(s => s.decided[a.id])
  const profile = useStore(s => s.profile)
  return (
    <div className={'approval ' + a.risk + (decided ? ' decided' : '')} role="group" aria-label={`${petName(profile)}想做一件事，需要你同意`}>
      <div className="approval-head"><Icon name="alert" size={22} /><span>{petName(profile)}{a.title.startsWith("想") ? "" : "想"}{a.title}</span></div>
      <p className="approval-risk">这件事{RISK[a.risk] ?? '需要你点头'}。</p>
      {a.detail && <pre className="approval-detail">{a.detail}</pre>}
      {decided ? (
        <p className="approval-done">{decided === 'allow' ? '你允许了' : '你没允许，她不会做'}</p>
      ) : (
        <div className="approval-actions">
          <button type="button" className="btn primary" onClick={() => void decide(a, 'allow')}><Icon name="check" size={18} />允许</button>
          <button type="button" className="btn" onClick={() => void decide(a, 'deny')}>不允许</button>
        </div>
      )}
    </div>
  )
}
