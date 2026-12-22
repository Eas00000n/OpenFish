import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { closeView, decide, discard, get, listMatters, loadCareMenu, loadOlder, retry, set, setLiveOpen, setPet, useStore, type Msg } from '../store.ts'
import { resolveAssetUrl, type Approval, type CareEvent, type CareRef, type ImageRef, type PetProfile, type ToolRun } from '../api.ts'
import { Icon, type IconName } from '../icons.tsx'
import { ViaMark } from './Channels.tsx'
import { coarsePointer, dayLabel, hm, isHakimi, isVideoFile, isWhale, petName, stickerAlt, stickerName, STICKERS, stickerUrl } from '../util.ts'
import { t, tk } from '../i18n.ts'
import { RichText } from './RichText.tsx'
import { Composer } from './Composer.tsx'
import { Avatar } from './Avatar.tsx'
import { Viewer } from './Viewer.tsx'
import { ActivityBar, KIND } from './Activity.tsx'
import { CareIcon } from './room/CareTray.tsx'
import './r4.css'

type Item =
  | { kind: 'divider'; key: string; ts: number }
  | { kind: 'group'; key: string; role: 'user' | 'pet'; msgs: Msg[] }
  | { kind: 'tools'; key: string; runs: ToolRun[] }
  | { kind: 'approval'; key: string; a: Approval }

export const GROUP_GAP = 3 * 60_000
export const DIVIDER_GAP = 15 * 60_000
const seenAt = new Map<string, number>()
/** Where each conversation was scrolled to, so coming back lands at the same spot. null = at the bottom. */
export const scrollMemory = new Map<string, number | null>()

function buildItems(messages: Msg[], tools: ToolRun[], approvals: Approval[]): Item[] {
  for (const a of approvals) if (!seenAt.has(a.id)) seenAt.set(a.id, Date.now())
  const oldest = messages[0]?.ts ?? 0
  type Ev = { ts: number; m?: Msg; t?: ToolRun; a?: Approval }
  const evs: Ev[] = [
    ...messages.map(m => ({ ts: m.ts, m })),
    ...tools.filter(x => x.startedAt >= oldest).map(x => ({ ts: x.startedAt, t: x })),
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
      if (last.kind === 'group' && last.role === m.role && m.ts - last.msgs[last.msgs.length - 1].ts < GROUP_GAP && !m.replyTo) last.msgs.push(m)
      else items.push({ kind: 'group', key: 'g' + m.id, role: m.role, msgs: [m] })
      lastTs = m.ts
    } else if (e.t) {
      if (prev?.kind === 'tools') prev.runs.push(e.t)
      else items.push({ kind: 'tools', key: 't' + e.t.id, runs: [e.t] })
    } else if (e.a) items.push({ kind: 'approval', key: 'a' + e.a.id, a: e.a })
  }
  return items
}

/**
 * Keeps a timeline where the owner left it: follows new messages when at the bottom, stays put when older ones are
 * added above, and remembers the position per conversation. Returns what the scroller needs.
 */
export function useTimelineScroll(key: string, deps: { first?: string; last?: { id: string; mine: boolean } }, extra: unknown[],
  onNewBelow: (n: number | ((x: number) => number)) => void, loadMore: () => void) {
  const scroller = useRef<HTMLDivElement>(null)
  const top = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const prevHeight = useRef(0)
  const firstId = useRef<string | undefined>(undefined)
  const lastId = useRef<string | undefined>(undefined)

  const toBottom = (smooth = false) => {
    const el = scroller.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    onNewBelow(0)
  }

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const { first, last } = deps
    if (firstId.current && first !== firstId.current && prevHeight.current) el.scrollTop += el.scrollHeight - prevHeight.current
    else if (!lastId.current && last) {
      const was = scrollMemory.get(key)
      if (typeof was === 'number') { el.scrollTop = was; atBottom.current = false } else toBottom()
    } else if (last && last.id !== lastId.current) {
      if (atBottom.current || last.mine) toBottom(true)
      else onNewBelow(n => (typeof n === 'number' ? n : 0) + 1)
    } else if (atBottom.current) toBottom()
    firstId.current = first
    lastId.current = last?.id
    prevHeight.current = el.scrollHeight
  }, [deps.first, deps.last?.id, ...extra])

  useEffect(() => {
    const el = top.current
    if (!el || !scroller.current) return
    const io = new IntersectionObserver(es => { if (es[0].isIntersecting && lastId.current) loadMore() }, { root: scroller.current, rootMargin: '400px 0px 0px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [key])

  const onScroll = () => {
    const el = scroller.current!
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    prevHeight.current = el.scrollHeight
    scrollMemory.set(key, atBottom.current ? null : el.scrollTop)
    if (atBottom.current) onNewBelow(0)
  }
  return { scroller, top, onScroll, toBottom }
}

export function Chat({ showHeader, showActivity }: { showHeader: boolean; showActivity: boolean }) {
  const petId = useStore(s => s.petId)
  const messages = useStore(s => s.messages)
  const tools = useStore(s => s.tools)
  const approvals = useStore(s => s.approvals)
  const typing = useStore(s => s.typing)
  const waiting = useStore(s => s.waiting)
  const hasMore = useStore(s => s.hasMore)
  const loaded = useStore(s => s.loaded)
  const loadingOlder = useStore(s => s.loadingOlder)
  const newBelow = useStore(s => s.newBelow)
  const profile = useStore(s => s.profile)
  const conn = useStore(s => s.conn)
  const thinkingOn = useStore(s => s.config?.ui.showThinking !== false && s.config?.human.thinking !== 'off')
  const [viewer, setViewer] = useState<{ images: ImageRef[]; i: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dropped, setDropped] = useState<File[]>([])
  const name = petName(profile)

  const items = useMemo(() => buildItems(messages, tools, approvals), [messages, tools, approvals])
  // refresh this pet's care menu whenever the active pet changes (used by care cards and the composer's feed tray)
  useEffect(() => { void loadCareMenu(petId) }, [petId])
  const last = messages[messages.length - 1]
  const { scroller, top, onScroll, toBottom } = useTimelineScroll('p:' + petId, { first: messages[0]?.id, last: last && { id: last.id, mine: last.role === 'user' } },
    [tools, approvals, typing], n => set(s => ({ newBelow: typeof n === 'function' ? n(s.newBelow) : n })), () => void loadOlder())
  const jump = (mid: string) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(mid)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash')
  }

  const running = tools.some(x => x.state === 'running')
  const busy = typing || running || (waiting > 0 && Date.now() - waiting < 120_000)

  return (
    <section className="chat" aria-label={t('和{name}聊天', { name })}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false) }}
      onDrop={e => {
        e.preventDefault(); setDragging(false)
        const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/') || isVideoFile(f))
        if (files.length) setDropped(files)
      }}>
      {showHeader && <ChatHeader />}
      {showActivity && <ActivityBar />}
      {conn === 'reconnecting' && <div className="conn-banner" role="status">{t('连接断了，正在重新连上…')}</div>}
      <div className="scroller" ref={scroller} onScroll={onScroll}>
        <div ref={top} className="top-sentinel" />
        {loadingOlder && <div className="older-loading" role="status">{t('在往前翻聊天记录…')}</div>}
        {!hasMore && messages.length > 0 && <div className="history-start">{t('再往前就没有了，这是你们最早的聊天')}</div>}
        {!loaded && messages.length === 0 && <div className="state" role="status"><span className="spinner" /></div>}
        {loaded && messages.length === 0 && !typing && <EmptyChat />}
        <ol className="timeline">
          {items.map(it => <li key={it.key} className={'tl-' + it.kind}>{renderItem(it, setViewer, profile, petId, messages, jump)}</li>)}
          {typing && (
            <li className="tl-group">
              <div className="group pet">
                <Avatar profile={profile} size={36} />
                <div className="bubbles">
                  {thinkingOn && <ThinkingLive />}
                  <TypingDots label={t('{name}正在输入', { name })} />
                </div>
              </div>
            </li>
          )}
        </ol>
      </div>
      {newBelow > 0 && (
        <button type="button" className="new-pill" onClick={() => toBottom(true)}>
          <Icon name="down" size={18} />{t('{n} 条新消息', { n: newBelow })}
        </button>
      )}
      <Composer key={petId} target={{ kind: 'pet', id: petId }} name={name} busy={busy} dropped={dropped} onDroppedTaken={() => setDropped([])} />
      {dragging && <div className="drop-veil" aria-hidden="true"><div><Icon name="image" size={48} />{t('松手，把图片或视频放进输入框')}</div></div>}
      {viewer && <Viewer images={viewer.images} start={viewer.i} onClose={() => setViewer(null)} />}
    </section>
  )
}

export const ThinkingLive = () => (
  <div className="thought live"><span className="thought-toggle"><Icon name="brain" size={14} /><span className="thinking-dots">{t('她在想')}</span></span></div>
)
export const TypingDots = ({ label }: { label: string }) => (
  <div className="bubble pet typing-bubble" role="status" aria-label={label}>
    <span className="dot" /><span className="dot" /><span className="dot" />
  </div>
)

const wide = () => matchMedia('(min-width: 900px)').matches

/** Desktop with the side column closed: the way back to it, inside the header (so it never covers anything). */
export function ReopenLive({ room }: { room?: boolean }) {
  const liveOpen = useStore(s => s.liveOpen)
  const hasRoom = useStore(s => isWhale(s.profile) || isHakimi(s.profile))
  if (!wide() || liveOpen) return null
  return (
    <button type="button" className="btn small live-reopen" onClick={() => setLiveOpen(true)}>
      <Icon name="panel" size={16} /><span>{room ? t('大家的房间') : hasRoom ? t('她的房间') : t('状态')}</span>
    </button>
  )
}

/** Phone (and desktop with several pets or the side column closed): who this is, what she is doing; back to the list, manage her. */
export function ChatHeader() {
  const profile = useStore(s => s.profile)
  const status = useStore(s => s.status)
  const petId = useStore(s => s.petId)
  const many = useStore(listMatters)
  const muted = useStore(s => s.pets.find(p => p.id === s.petId)?.muted)
  const unreadElsewhere = useStore(s => s.pets.reduce((n, p) => n + (p.id === s.petId || p.muted ? 0 : p.unread), 0) + s.rooms.reduce((n, r) => n + (r.muted ? 0 : r.unread), 0))
  const name = petName(profile)
  const isWide = wide()
  return (
    <header className="chat-head">
      {many && !isWide && (
        <button type="button" className="icon-btn back-btn" onClick={closeView} aria-label={unreadElsewhere ? t('回到聊天列表，别处有 {n} 条没看', { n: unreadElsewhere }) : t('回到聊天列表')}>
          <Icon name="back" size={22} />{unreadElsewhere > 0 && <span className="back-count num">{unreadElsewhere > 99 ? '99+' : unreadElsewhere}</span>}
        </button>
      )}
      <button type="button" className="avatar-btn" onClick={() => set({ avatarPicker: true })} aria-label={t('给{name}换头像', { name })} title={t('换头像')}>
        <Avatar profile={profile} size={36} />
      </button>
      <button type="button" className="chat-head-btn" onClick={() => isWide ? setLiveOpen(true) : set({ tab: 'live' })} aria-label={t('看看{name}在干嘛', { name })}>
        <span className="chat-head-text">
          <span className="chat-head-name">{name}{muted && <Icon name="muted" size={14} label={t('免打扰')} />}</span>
          <span className="chat-head-status">{status?.asleep ? t('睡着了') : status?.text || t('在线')}</span>
        </span>
        <Icon name="chevron" size={18} />
      </button>
      {!isWide && (
        <button type="button" className="icon-btn" data-act="new" onClick={() => set({ sheet: { kind: 'new' } })} aria-label={t('再养一条，或者建个群')} title={t('再养一条，或者建个群')}>
          <Icon name="plus" size={20} />
        </button>
      )}
      <button type="button" className="icon-btn" data-act="manage" onClick={() => set({ sheet: { kind: 'pet', id: petId } })} aria-label={t('管理{name}', { name })} title={t('管理{name}', { name })}>
        <Icon name="more" size={22} />
      </button>
      <ReopenLive />
    </header>
  )
}

function EmptyChat() {
  const profile = useStore(s => s.profile)
  return (
    <div className="empty-chat">
      {(isWhale(profile) || isHakimi(profile)) ? <img src={stickerUrl('hi', profile)} alt="" width={128} height={128} /> : <Avatar profile={profile} size={96} />}
      <p>{t('这里还空空的。跟{name}打个招呼吧，她在等你说第一句话。', { name: petName(profile) })}</p>
    </div>
  )
}

function renderItem(it: Item, open: (v: { images: ImageRef[]; i: number }) => void, profile: ReturnType<typeof get>['profile'], petId: string, all: Msg[], jump: (id: string) => void): ReactNode {
  if (it.kind === 'divider') return <Divider ts={it.ts} />
  if (it.kind === 'tools') return <ToolLines runs={it.runs} />
  if (it.kind === 'approval') return <ApprovalCard a={it.a} />
  const pet = it.role === 'pet'
  return (
    <div className={'group ' + it.role}>
      {pet && (
        <button type="button" className="avatar-btn" onClick={() => set({ avatarPicker: true })} title={t('换头像')} aria-label={t('{name}的头像，点一下可以换', { name: petName(profile) })}>
          <Avatar profile={profile} size={36} />
        </button>
      )}
      <div className="bubbles">
        {it.msgs.map((m, i) => <Bubble key={m.clientId || m.id} m={m} petId={petId} all={all} jump={jump} open={open} firstOfActivity={!!m.activityId && it.msgs[i - 1]?.activityId !== m.activityId} />)}
        <div className="meta">{hm(it.msgs[it.msgs.length - 1].ts)}</div>
      </div>
    </div>
  )
}

export const Divider = ({ ts }: { ts: number }) => <div className="divider"><span>{dayLabel(ts)} {hm(ts)}</span></div>

// stickers the user sends travel as text like [表情：抱抱]; show the picture again
export const stickerFromText = (s: string) => {
  const m = s.trim().match(/^\[表情[:：]([^\]]+)\]$/)
  return m ? STICKERS.find(x => x[1] === m[1])?.[0] : undefined
}

export function Thought({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="thought">
      <button type="button" className="thought-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" size={14} />{t('她在想什么')}
      </button>
      {open && <div className="thought-body" tabIndex={0} aria-label={t('她的思考过程')}>{text.trim()}</div>}
    </div>
  )
}

const VALID_STICKER_IDS = new Set(STICKERS.map(s => s[0]))
const STICKER_MARKER_RE = /^\[表情[:：][^\]]+\]$/

function StickerImg({ id, profile }: { id: string; profile?: PetProfile | null }) {
  const customStickers = useStore(s => s.customStickers)
  const [failed, setFailed] = useState(false)
  const isCustom = id.startsWith('cs_')
  const cs = isCustom ? customStickers.find(x => x.id === id) : undefined
  const url = isCustom ? (cs ? resolveAssetUrl(cs.url) : '') : stickerUrl(id, profile)
  useEffect(() => { setFailed(false) }, [url])
  if (isCustom) {
    if (!cs || !url || failed) {
      return <span className="sticker-text">{t('（{name}）', { name: cs?.label ?? t('自定义表情') })}</span>
    }
    return <img className="sticker custom" src={url} alt={t('表情：{name}', { name: cs.label })} width={128} height={128} loading="lazy" onError={() => setFailed(true)} />
  }
  if (failed || !VALID_STICKER_IDS.has(id)) {
    return <span className="sticker-text">{t('（{name}）', { name: stickerName(id) })}</span>
  }
  return <img className="sticker" src={url} alt={stickerAlt(id)} width={128} height={128} loading="lazy" onError={() => setFailed(true)} />
}

/** Picture, sticker and the send state of one message; shared by the pet chat and the groups. */
export function MsgBody({ text, images, sticker, mine, whale: _whale, profile, open, children }: {
  text: string; images: ImageRef[]; sticker?: string; mine: boolean; whale?: boolean; profile?: PetProfile | null; open: (v: { images: ImageRef[]; i: number }) => void; children?: ReactNode
}) {
  const st = sticker || (mine ? stickerFromText(text) : undefined)
  const showText = text && !(st && (stickerFromText(text) || STICKER_MARKER_RE.test(text.trim())))
  return (
    <>
      {showText && <div className={'bubble ' + (mine ? 'user' : 'pet')}>{children}<RichText text={text} /></div>}
      {!showText && children}
      {images.length > 0 && (
        <div className={'pics n' + Math.min(images.length, 3)}>
          {images.map((im, i) => <Pic key={im.url + i} im={im} onOpen={() => open({ images, i })} />)}
        </div>
      )}
      {st && <StickerImg id={st} profile={profile} />}
    </>
  )
}

export function SendState({ m, onRetry, onDiscard }: { m: { local?: 'sending' | 'failed'; error?: string }; onRetry: () => void; onDiscard: () => void }) {
  if (m.local === 'sending') return <div className="msg-state">{t('发送中…')}</div>
  if (m.local !== 'failed') return null
  return (
    <div className="msg-state failed" role="alert">
      <span>{t('没发出去：{why}', { why: m.error ?? '' })}</span>
      <button type="button" className="chip" onClick={onRetry}><Icon name="retry" size={16} />{t('重新发送')}</button>
      <button type="button" className="chip ghost" onClick={onDiscard}>{t('不发了')}</button>
    </div>
  )
}

const msgPreview = (m: Msg) => m.care
  ? (m.care.kind === 'gift' ? t('送她：{what}', { what: m.care.name }) : t('给她：{what}', { what: m.care.name }))
  : (m.text || (m.sticker ? t('[表情]') : m.images.length ? t('[图片]') : ''))

function Bubble({ m, petId, all, jump, open, firstOfActivity }: {
  m: Msg; petId: string; all: Msg[]; jump: (id: string) => void; open: (v: { images: ImageRef[]; i: number }) => void; firstOfActivity?: boolean
}) {
  const profile = useStore(s => s.profile)
  const showThinking = useStore(s => s.config?.ui.showThinking !== false)
  const act = useStore(s => m.activityId ? s.activities[m.activityId] : undefined)
  const [picked, setPicked] = useState(false)
  const target = m.replyTo ? all.find(x => x.id === m.replyTo) : undefined
  const reply = () => { setPet(petId, { replyTo: m.id }); setPicked(false) }
  const quote = m.replyTo && (
    <button type="button" className="quote" onClick={e => { e.stopPropagation(); if (target) jump(target.id) }} disabled={!target}>
      <b>{target ? (target.role === 'user' ? t('你') : petName(profile)) : ''}</b><span>{target ? msgPreview(target) : t('（这条消息找不到了）')}</span>
    </button>
  )
  return (
    <div className={'msg ' + m.role + (m.local ? ' ' + m.local : '') + (m.activityId ? ' remark' : '') + (picked ? ' picked' : '')} data-mid={m.id}
      onClick={e => { if (coarsePointer() && !m.local && !(e.target as HTMLElement).closest('button, a')) setPicked(!picked) }}>
      {m.role === 'pet' && m.thinking?.trim() && showThinking && <Thought text={m.thinking} />}
      {firstOfActivity && <span className="remark-mark"><Icon name="eye" size={14} />{act ? t(KIND[act.kind][1]) : t('边看边说的')}</span>}
      <div className="msg-row">
        <div className="msg-col">
          {m.care ? <>{quote}<CareCard m={m} care={m.care} /></> : <MsgBody text={m.text} images={m.images} sticker={m.sticker} mine={m.role === 'user'} profile={profile} open={open}>{quote}</MsgBody>}
        </div>
        {!m.local && (
          <button type="button" className="reply-btn" onClick={reply} aria-label={t('回复这条')} title={t('回复')}><Icon name="reply" size={16} /></button>
        )}
      </div>
      {m.via && <ViaMark via={m.via} />}
      <SendState m={m} onRetry={() => retry(m.clientId!)} onDiscard={() => discard(m.clientId!)} />
    </div>
  )
}

const OUTCOME: Record<CareEvent['outcome'], string> = {
  ate: tk('吃了'), drank: tk('喝了'), kept: tk('收下了'), full: tk('吃不下了'), dislike: tk('她不吃这个'), asleep: tk('她睡着了'), declined: tk('她没要'),
}
/** What handing it over did: 「吃了 · 饱食 +25 · 亲近 +1」 (from the event, or stored with the bubble). */
export function careResult(ev: Pick<CareEvent, 'outcome' | 'delta'>): string {
  const sign = (n: number) => (n > 0 ? '+' : '−') + Math.abs(n)
  const d = ev.delta, parts = [t(OUTCOME[ev.outcome])]
  if (d.fullness) parts.push(t('饱食 {n}', { n: sign(d.fullness) }))
  if (d.energy) parts.push(t('精力 {n}', { n: sign(d.energy) }))
  if (d.closeness) parts.push(t('亲近 {n}', { n: sign(d.closeness) }))
  return parts.join(' · ')
}

/** Food, a drink or a gift handed to her from the chat box (or a gift from her room): a card instead of the words the model reads. */
function CareCard({ m, care }: { m: Msg; care: CareRef }) {
  const name = useStore(s => s.careMenu?.find(x => x.id === care.item && x.kind === care.kind)?.name) ?? care.name
  const live = useStore(s => s.lastCare?.messageId === m.id ? s.lastCare : null)
  const ev = live ?? (care.outcome ? { outcome: care.outcome, delta: care.delta ?? {} } : null) // kept with the bubble: older cards keep their line after a reload
  return (
    <div className="care-card" data-care={care.item}>
      <span className="care-pic"><CareIcon item={{ icon: care.icon, emoji: care.emoji, name }} /></span>
      <span className="care-text">
        <span className="care-what">{care.kind === 'gift' ? t('送她：{what}', { what: name }) : t('给她：{what}', { what: name })}</span>
        {ev && <span className="care-res">{careResult(ev)}</span>}
      </span>
    </div>
  )
}

// a picture that no longer loads (file gone, or broken from the start) says so instead of showing a torn icon
function Pic({ im, onOpen }: { im: ImageRef; onOpen: () => void }) {
  const [bad, setBad] = useState(false)
  if (bad) return (
    <span className="pic broken" role="img" aria-label={t('图片打不开')}>
      <span><Icon name="image" size={22} />{t('图片打不开')}</span>
    </span>
  )
  return (
    <button type="button" className="pic" onClick={onOpen} aria-label={t('看大图')}>
      <img src={im.url} alt="" loading="lazy" width={im.width} height={im.height} onError={() => setBad(true)} />
    </button>
  )
}

const TOOL_ICON: Record<string, IconName> = { web: 'globe', search: 'search', file: 'file', read: 'file', write: 'file', shell: 'terminal', command: 'terminal', memory: 'shell', setting: 'gear', skill: 'spark' }
const toolIcon = (n: string): IconName => TOOL_ICON[Object.keys(TOOL_ICON).find(k => n.toLowerCase().includes(k)) ?? ''] ?? 'spark'
const STATE_TEXT: Record<ToolRun['state'], string> = { running: tk('进行中'), ok: tk('好了'), error: tk('没成功'), denied: tk('你没让做') }

function ToolLines({ runs }: { runs: ToolRun[] }) {
  return (
    <ul className="tools" aria-label={t('她用了的工具')}>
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
        <span className="tool-state">{t(STATE_TEXT[r.state])}{secs ? t(' · {n} 秒', { n: secs }) : ''}</span>
        <Icon name="chevron" size={16} />
      </button>
      {open && (
        <div className="tool-detail">
          {r.summary && <p>{r.summary}</p>}
          <div className="detail-label">{t('具体参数')}</div>
          <pre>{JSON.stringify(r.args, null, 2)}</pre>
        </div>
      )}
    </li>
  )
}

const RISK: Record<Approval['risk'], string> = {
  write: tk('会改动或新建你电脑上的文件'),
  command: tk('会在你的电脑上运行一条命令'),
  outside: tk('会碰到工作文件夹外面的东西'),
  public: tk('会把内容发到网上，别人能看到'),
  settings: tk('会改她自己的设置'),
}

function ApprovalCard({ a }: { a: Approval }) {
  const decided = useStore(s => s.decided[a.id])
  const profile = useStore(s => s.profile)
  const name = petName(profile)
  // the title comes from the server already in the pet's language; in Chinese it may or may not start with 想
  const title = /^想/.test(a.title) || !/^[\u4e00-\u9fff]/.test(a.title) ? a.title : t('想{what}', { what: a.title })
  return (
    <div className={'approval ' + a.risk + (decided ? ' decided' : '')} role="group" aria-label={t('{name}想做一件事，需要你同意', { name })}>
      <div className="approval-head"><Icon name={a.risk === 'settings' ? 'gear' : 'alert'} size={22} /><span>{t('{name}{what}', { name, what: title })}</span></div>
      <p className="approval-risk">{t('这件事{risk}。', { risk: RISK[a.risk] ? t(RISK[a.risk]) : t('需要你点头') })}</p>
      {a.detail && <pre className="approval-detail">{a.detail}</pre>}
      {decided ? (
        <p className="approval-done">{decided === 'allow' ? t('你允许了') : t('你没允许，她不会做')}</p>
      ) : (
        <div className="approval-actions">
          <button type="button" className="btn primary" onClick={() => void decide(a, 'allow')}><Icon name="check" size={18} />{t('允许')}</button>
          <button type="button" className="btn" onClick={() => void decide(a, 'deny')}>{t('不允许')}</button>
        </div>
      )}
    </div>
  )
}
