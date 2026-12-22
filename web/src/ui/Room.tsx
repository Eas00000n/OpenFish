import { useEffect, useMemo, useRef, useState } from 'react'
import { mobileFetch, type ImageRef, type PetProfile, type PetStatus, type Room } from '../api.ts'
import {
  closeView, discardRoom, errText, listMatters, loadOlderRoom, openPet, patchRoom, profileOf, removeRoom, retryRoom, set, setLiveOpen, setRoom, stopRoom, toast, useStore,
  type RMsg,
} from '../store.ts'
import { Icon } from '../icons.tsx'
import { Avatar } from './Avatar.tsx'
import { Composer, type Member } from './Composer.tsx'
import { Viewer, Dialog } from './Viewer.tsx'
import { Divider, DIVIDER_GAP, GROUP_GAP, MsgBody, ReopenLive, SendState, Thought, TypingDots, useTimelineScroll } from './Chat.tsx'
import { RoomAvatar, roomName } from './Convos.tsx'
import { hm, isHakimi, isVideoFile, isWhale, petName } from '../util.ts'
import { scenePic, useLiveArt } from './room/art.ts'
import { coarsePointer } from '../util.ts'
import { statusLine } from './Live.tsx'
import { onBack } from '../back.ts'
import { t, tk } from '../i18n.ts'

/** A calm colour per member, the same in every group as long as it is free there. */
export function tones(room: Room | undefined): Record<string, number> {
  const out: Record<string, number> = {}, used = new Set<number>()
  for (const id of room?.members ?? []) {
    let h = 0
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
    let k = h % 6
    for (let n = 0; n < 6 && used.has(k); n++) k = (k + 1) % 6
    used.add(k); out[id] = k
  }
  return out
}

type Item =
  | { kind: 'divider'; key: string; ts: number }
  | { kind: 'system'; key: string; m: RMsg }
  | { kind: 'run'; key: string; from: string; msgs: RMsg[] }

function buildItems(messages: RMsg[]): Item[] {
  const items: Item[] = []
  let lastTs = 0
  for (const m of messages) {
    if (!lastTs || m.ts - lastTs > DIVIDER_GAP || new Date(m.ts).getDate() !== new Date(lastTs).getDate()) items.push({ kind: 'divider', key: 'd' + m.id, ts: m.ts })
    lastTs = m.ts
    if (m.from === 'system') { items.push({ kind: 'system', key: 's' + m.id, m }); continue }
    const last = items[items.length - 1]
    if (last.kind === 'run' && last.from === m.from && m.ts - last.msgs[last.msgs.length - 1].ts < GROUP_GAP && !m.replyTo) last.msgs.push(m)
    else items.push({ kind: 'run', key: 'r' + m.id, from: m.from, msgs: [m] })
  }
  return items
}

const preview = (m: RMsg) => m.text || (m.sticker ? t('[表情]') : m.images.length ? t('[图片]') : '')
const nameOf = (from: string) => from === 'user' ? t('你') : petName(profileOf(from))

export function RoomChat({ id, showHeader }: { id: string; showHeader: boolean }) {
  const room = useStore(s => s.rooms.find(r => r.id === id))
  const messages = useStore(s => s.roomState[id]?.messages ?? EMPTY)
  const loaded = useStore(s => !!s.roomState[id]?.loaded)
  const hasMore = useStore(s => s.roomState[id]?.hasMore ?? true)
  const loadingOlder = useStore(s => !!s.roomState[id]?.loadingOlder)
  const newBelow = useStore(s => s.roomState[id]?.newBelow ?? 0)
  const typingKey = useStore(s => Object.keys(s.roomState[id]?.typing ?? {}).join(','))
  const conn = useStore(s => s.conn)
  const title = useStore(s => roomName(room, s))
  const [viewer, setViewer] = useState<{ images: ImageRef[]; i: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dropped, setDropped] = useState<File[]>([])
  const typing = typingKey ? typingKey.split(',') : []
  const tone = useMemo(() => tones(room), [room?.members.join()])
  const members: Member[] = useStore(s => (room?.members ?? []).map(m => petName(profileOf(m))).join('\n')).split('\n').filter(Boolean)
    .map((name, i) => ({ id: room!.members[i], name }))

  const items = useMemo(() => buildItems(messages), [messages])
  const last = messages[messages.length - 1]
  const { scroller, top, onScroll, toBottom } = useTimelineScroll('r:' + id, { first: messages[0]?.id, last: last && { id: last.id, mine: last.from === 'user' } },
    [typingKey], n => setRoom(id, r => ({ newBelow: typeof n === 'function' ? n(r.newBelow) : n })), () => void loadOlderRoom(id))

  const jump = (mid: string) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(mid)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash')
  }

  if (!room) return <section className="chat"><div className="state">{t('这个群已经不在了')}</div></section>

  return (
    <section className={'chat room-chat'} aria-label={t('群聊「{name}」', { name: title })}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false) }}
      onDrop={e => {
        e.preventDefault(); setDragging(false)
        const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/') || isVideoFile(f))
        if (files.length) setDropped(files)
      }}>
      {showHeader && <RoomHeader room={room} />}
      {conn === 'reconnecting' && <div className="conn-banner" role="status">{t('连接断了，正在重新连上…')}</div>}
      <div className="scroller" ref={scroller} onScroll={onScroll}>
        <div ref={top} className="top-sentinel" />
        {loadingOlder && <div className="older-loading" role="status">{t('在往前翻聊天记录…')}</div>}
        {!hasMore && messages.length > 0 && <div className="history-start">{t('这是这个群最早的消息')}</div>}
        {!loaded && <div className="state" role="status"><span className="spinner" /></div>}
        {loaded && messages.length === 0 && typing.length === 0 && (
          <div className="empty-chat">
            <RoomAvatar room={room} size={88} />
            <p>{t('群建好了。说第一句吧，想叫某一个就打 @ 加她的名字。')}</p>
          </div>
        )}
        <ol className="timeline">
          {items.map(it => (
            <li key={it.key} className={'tl-' + it.kind}>
              {it.kind === 'divider' ? <Divider ts={it.ts} />
                : it.kind === 'system' ? <p className="sys-line">{it.m.text}</p>
                  : <Run run={it} tone={tone[it.from]} roomId={id} all={messages} open={setViewer} jump={jump} />}
            </li>
          ))}
          {typing.length > 0 && (
            <li className="tl-run">
              <div className="group pet typing-many">
                <span className="faces">{typing.slice(0, 3).map(p => <span key={p} className={'face tone-' + (tone[p] ?? 0)}><Avatar profile={profileOf(p)} size={28} /></span>)}</span>
                <div className="bubbles">
                  <span className="run-name">{t('{names} 正在输入', { names: typing.map(nameOf).join(t('、')) })}</span>
                  <TypingDots label={t('{names} 正在输入', { names: typing.map(nameOf).join(t('、')) })} />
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
      <Composer key={'r' + id} target={{ kind: 'room', id }} name={title} members={members} busy={typing.length > 0}
        dropped={dropped} onDroppedTaken={() => setDropped([])} />
      {dragging && <div className="drop-veil" aria-hidden="true"><div><Icon name="image" size={48} />{t('松手，把图片或视频放进输入框')}</div></div>}
      {viewer && <Viewer images={viewer.images} start={viewer.i} onClose={() => setViewer(null)} />}
    </section>
  )
}
const EMPTY: RMsg[] = []

function Run({ run, tone, roomId, all, open, jump }: {
  run: { from: string; msgs: RMsg[] }; tone?: number; roomId: string; all: RMsg[]
  open: (v: { images: ImageRef[]; i: number }) => void; jump: (id: string) => void
}) {
  const mine = run.from === 'user'
  const profile = useStore(() => mine ? null : profileOf(run.from))
  const showThinking = useStore(s => s.config?.ui.showThinking !== false)
  const gone = useStore(s => !mine && !s.rooms.find(r => r.id === roomId)?.members.includes(run.from))
  const name = mine ? t('你') : petName(profile)
  const whale = mine || isWhale(profile) || isHakimi(profile)
  return (
    <div className={'group ' + (mine ? 'user' : 'pet') + ' tone-' + (tone ?? 0)}>
      {!mine && (
        <button type="button" className="avatar-btn" onClick={() => openPet(run.from)} title={t('和{name}单独聊', { name })} aria-label={t('和{name}单独聊', { name })}>
          <Avatar profile={profile} size={36} />
        </button>
      )}
      <div className="bubbles">
        {!mine && <span className="run-name">{name}{gone && <small>{t('（已经不在群里）')}</small>}</span>}
        {run.msgs.map(m => <RoomBubble key={m.clientId || m.id} m={m} mine={mine} whale={whale} profile={profile} showThinking={showThinking} all={all} open={open} jump={jump} />)}
        <div className="meta">{hm(run.msgs[run.msgs.length - 1].ts)}</div>
      </div>
    </div>
  )
}

function RoomBubble({ m, mine, whale, profile, showThinking, all, open, jump }: {
  m: RMsg; mine: boolean; whale: boolean; profile: PetProfile | null; showThinking: boolean; all: RMsg[]; open: (v: { images: ImageRef[]; i: number }) => void; jump: (id: string) => void
}) {
  const [picked, setPicked] = useState(false)
  const target = m.replyTo ? all.find(x => x.id === m.replyTo) : undefined
  const reply = () => { setRoom(m.roomId, { replyTo: m.id }); setPicked(false) }
  const quote = m.replyTo && (
    <button type="button" className="quote" onClick={e => { e.stopPropagation(); if (target) jump(target.id) }} disabled={!target}>
      <b>{target ? nameOf(target.from) : ''}</b><span>{target ? preview(target) : t('（这条消息找不到了）')}</span>
    </button>
  )
  return (
    <div className={'msg ' + (mine ? 'user' : 'pet') + (m.local ? ' ' + m.local : '') + (picked ? ' picked' : '')} data-mid={m.id}
      onClick={e => { if (coarsePointer() && !m.local && !(e.target as HTMLElement).closest('button, a')) setPicked(!picked) }}>
      {!mine && m.thinking?.trim() && showThinking && <Thought text={m.thinking} />}
      <div className="msg-row">
        <div className="msg-col">
          <MsgBody text={m.text} images={m.images} sticker={m.sticker} mine={mine} whale={whale} profile={profile} open={open}>{quote}</MsgBody>
        </div>
        {!m.local && (
          <button type="button" className="reply-btn" onClick={reply} aria-label={t('回复这条')} title={t('回复')}><Icon name="reply" size={16} /></button>
        )}
      </div>
      <SendState m={m} onRetry={() => retryRoom(m.roomId, m.clientId!)} onDiscard={() => discardRoom(m.roomId, m.clientId!)} />
    </div>
  )
}

function RoomHeader({ room }: { room: Room }) {
  const many = useStore(listMatters)
  const wide = matchMedia('(min-width: 900px)').matches
  const title = useStore(s => roomName(room, s))
  const typingKey = useStore(s => Object.keys(s.roomState[room.id]?.typing ?? {}).join(','))
  const hasMsgs = useStore(s => s.roomState[room.id]?.messages.some(m => m.from !== 'system') ?? false)
  const names = useStore(() => room.members.map(m => petName(profileOf(m))).join(t('、')))
  const sub = typingKey ? t('{names} 正在输入…', { names: typingKey.split(',').map(nameOf).join(t('、')) }) : t('{names} 和你', { names })
  const [sparking, setSparking] = useState(false)
  const [topicOpen, setTopicOpen] = useState(false)
  const [topic, setTopic] = useState('')

  const doSpark = async (rawTopic?: string) => {
    if (sparking) return
    setSparking(true)
    try {
      const trimmed = rawTopic?.trim()
      const res = await mobileFetch(`/api/rooms/${encodeURIComponent(room.id)}/spark`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(trimmed ? { topic: trimmed } : {}),
      })
      if (!res.ok) {
        let msg = t('出错了（{status}）', { status: res.status })
        try {
          const data = await res.json()
          if (data?.error) msg = data.error
        } catch {}
        throw new Error(msg)
      }
      setTopic('')
      setTopicOpen(false)
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setSparking(false)
    }
  }

  return (
    <>
      <header className="chat-head">
        {many && !wide && <button type="button" className="icon-btn back-btn" onClick={closeView} aria-label={t('回到聊天列表')}><Icon name="back" size={22} /></button>}
        <RoomAvatar room={room} size={36} />
        <button type="button" className="chat-head-btn" onClick={() => wide ? setLiveOpen(true) : set({ sheet: { kind: 'members', id: room.id } })} aria-label={t('群成员和设置')}>
          <span className="chat-head-text">
            <span className="chat-head-name">{title}{room.muted && <Icon name="muted" size={14} label={t('免打扰')} />}</span>
            <span className="chat-head-status">{sub}</span>
          </span>
          <Icon name="chevron" size={18} />
        </button>
        {room.members.length > 0 && (typingKey ? (
          <button type="button" className="btn small" onClick={() => void stopRoom(room.id)} title={t('暂停互聊')} aria-label={t('暂停互聊')}>
            <Icon name="stop" size={16} /><span>{t('暂停')}</span>
          </button>
        ) : (
          <>
            <button type="button" className="btn small primary" disabled={sparking} onClick={() => void doSpark()} title={t('让她们自己聊起来，你在旁边围观')}>
              <Icon name="spark" size={16} /><span>{hasMsgs ? t('继续围观') : t('让她们开聊')}</span>
            </button>
            <button type="button" className={'icon-btn' + (topicOpen ? ' on' : '')} onClick={() => setTopicOpen(v => !v)} title={t('给她们出个话题')} aria-label={t('给她们出个话题')} aria-expanded={topicOpen}>
              <Icon name="edit" size={18} />
            </button>
          </>
        ))}
        <ReopenLive room />
      </header>
      {topicOpen && !typingKey && (
        <form className="inline-input" style={{ padding: '6px 14px', borderBottom: '1px solid var(--line)', background: 'var(--surface)' }}
          onSubmit={e => { e.preventDefault(); void doSpark(topic) }}>
          <input value={topic} maxLength={200} autoFocus placeholder={t('给她们出个话题，比如：今晚吃火锅还是烧烤…')} aria-label={t('围观话题')}
            onChange={e => setTopic(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setTopicOpen(false) } }} />
          <button type="submit" className="btn small primary" disabled={sparking}>{t('开聊')}</button>
          <button type="button" className="icon-btn" aria-label={t('关闭')} onClick={() => setTopicOpen(false)}><Icon name="close" size={16} /></button>
        </form>
      )}
    </>
  )
}

// ---------- the group's side: everyone's room, members, settings ----------
function useClock(ms = 60_000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const x = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(x) }, [ms])
  return now
}
const dayPhase = (d: Date) => { const h = d.getHours() + d.getMinutes() / 60; return h >= 20 || h < 5.5 ? 'night' : h >= 17.5 ? 'dusk' : h < 7.5 ? 'dawn' : 'day' }

/** One lit window per member: her room right now, her name, what she does, dots while she types. */
function Windows({ room }: { room: Room }) {
  const now = useClock()
  const typingKey = useStore(s => Object.keys(s.roomState[room.id]?.typing ?? {}).join(','))
  const tone = tones(room)
  return (
    <ul className="windows" aria-label={t('大家现在在干嘛')}>
      {room.members.map(id => <Window key={id} id={id} now={now} typing={typingKey.split(',').includes(id)} tone={tone[id]} />)}
    </ul>
  )
}
/** What she is doing, as one short line: the same under her window and in the member list. */
const doing = (status: PetStatus | null | undefined) => status?.asleep ? t('睡着了') : status?.text || t('在屋里')
function Window({ id, now, typing, tone }: { id: string; now: number; typing: boolean; tone: number }) {
  const profile = useStore(() => profileOf(id))
  const status: PetStatus | null = useStore(s => s.per[id]?.status ?? s.pets.find(p => p.id === id)?.status ?? null)
  const name = petName(profile)
  const char = isHakimi(profile) ? 'hakimi' : isWhale(profile) ? 'whale' : 'other'
  const pic = scenePic(useLiveArt(char === 'hakimi' ? 'hakimi' : 'whale'), status, char !== 'other', new Date(now))
  const hasRoomArt = !!pic
  return (
    <li className={'window tone-' + tone + (status?.asleep ? ' asleep' : '') + (typing ? ' typing' : '')}>
      <button type="button" className="window-btn" onClick={() => openPet(id)} aria-label={t('{line}。点一下和她单独聊', { line: statusLine(name, status) })}>
        <span className={'window-pane ' + (status?.asleep ? 'night' : dayPhase(new Date(now)))}>
          <img src={pic?.bg ?? '/art/scenes/room.webp'} alt="" loading="lazy" draggable={false} />
          {pic?.me && <img src={pic.me} alt="" loading="lazy" draggable={false} />}
          {!hasRoomArt && <span className="window-guest"><Avatar profile={profile} size={40} /></span>}
          <i className="window-tint" />
          {typing && <span className="window-dots" aria-hidden="true"><i /><i /><i /></span>}
          {status?.asleep && <span className="window-z" aria-hidden="true">z</span>}
        </span>
        <span className="window-cap">
          <b>{name}</b>
          <span>{doing(status)}</span>
        </span>
      </button>
    </li>
  )
}

const CHATTER: [Room['chatter'], string, string][] = [
  ['off', tk('不聊'), tk('只在你说话以后回')],
  ['low', tk('偶尔'), tk('你不说话时，她们偶尔自己聊两句')],
  ['normal', tk('常常'), tk('她们会自己聊起来')],
  ['lively', tk('围观互聊'), tk('她们会自己热闹地聊起来、互相拌嘴拆台，你只管围观，想插话随时说')],
]

function MemberBars({ status }: { status: PetStatus }) {
  const fullness = Math.round(Math.max(0, Math.min(100, status.fullness ?? 100 - status.hunger)))
  const energy = Math.round(Math.max(0, Math.min(100, status.energy)))
  const closeness = Math.round(Math.max(0, Math.min(100, status.affection)))
  const bars: [string, number, string][] = [
    [t('饱食'), fullness, 'food'],
    [t('精力'), energy, 'kelp'],
    [t('亲近'), closeness, 'coral'],
  ]
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', flexBasis: '100%', padding: '2px 0 6px' }}>
      {bars.map(([label, val, tone]) => (
        <div key={tone} style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.75rem', color: 'var(--text-2)' }}>
            <span>{label}</span><span className="num">{val}</span>
          </div>
          <div className="meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={val}>
            <div className={'meter-fill ' + tone} style={{ width: val + '%' }} />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Desktop: the right column of a group. Phone: a full screen opened from the group's header. */
export function RoomSide({ id, side, onClose }: { id: string; side: boolean; onClose?: () => void }) {
  const room = useStore(s => s.rooms.find(r => r.id === id))
  const title = useStore(s => roomName(room, s))
  const pets = useStore(s => s.pets)
  const per = useStore(s => s.per)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState<{ kind: 'kick'; pet: string } | { kind: 'delete' } | null>(null)
  if (!room) return null
  const outside = pets.filter(p => p.onboarded && !room.members.includes(p.id))
  const saveName = async () => {
    if (renaming === null) return
    if (renaming.trim() !== room.name && await patchRoom(id, { name: renaming.trim() })) setRenaming(null)
    else setRenaming(null)
  }
  return (
    <section className={'live room-side' + (side ? ' side' : ' full')} aria-label={t('「{name}」的成员和设置', { name: title })}>
      <div className="live-inner">
        <div className="live-head">
          {!side && <button type="button" className="icon-btn" onClick={onClose} aria-label={t('回到群聊')}><Icon name="back" size={22} /></button>}
          <h2>{title}</h2>
          {side && <button type="button" className="icon-btn" onClick={() => setLiveOpen(false)} title={t('收起这一栏')} aria-label={t('收起这一栏')}><Icon name="panel" size={20} /></button>}
        </div>
        <Windows room={room} />

        <div className="live-block">
          <h3>{t('成员（{n}）', { n: room.members.length })}</h3>
          <ul className="members">
            {room.members.map(m => {
              const p = pets.find(x => x.id === m)
              const st = per[m]?.status ?? p?.status ?? null
              const name = petName(profileOf(m))
              const mood = st?.mood ? st.mood.replace(/^心情/, '') : ''
              return (
                <li key={m} className={'member tone-' + tones(room)[m]}>
                  <Avatar profile={profileOf(m)} size={32} />
                  <span className="member-name">
                    <b>{name}{st?.moodEmoji ? ` ${st.moodEmoji}` : ''}</b>
                    <small>{doing(st)}{mood ? ` · ${mood}` : ''}</small>
                  </span>
                  <button type="button" className="mini" onClick={() => { openPet(m); setLiveOpen(true); onClose?.() }}>{t('去房间 / 喂食')}</button>
                  <button type="button" className="mini danger" onClick={() => setConfirm({ kind: 'kick', pet: m })} aria-label={t('让{name}退出这个群', { name })}>{t('移出')}</button>
                  {st && <MemberBars status={st} />}
                </li>
              )
            })}
          </ul>
          {adding ? (
            <div className="add-members">
              {outside.length === 0 ? <p className="muted">{t('所有的鱼都已经在群里了。')}</p> : outside.map(p => (
                <button key={p.id} type="button" className="member-add" onClick={async () => { if (await patchRoom(id, { members: [...room.members, p.id] })) setAdding(false) }}>
                  <Avatar profile={p.profile} size={28} /><span>{petName(p.profile)}</span><Icon name="plus" size={16} />
                </button>
              ))}
              <button type="button" className="btn small ghost" onClick={() => setAdding(false)}>{t('收起')}</button>
            </div>
          ) : <button type="button" className="btn small" onClick={() => setAdding(true)}><Icon name="plus" size={16} />{t('拉谁进来')}</button>}
        </div>

        <div className="live-block">
          <h3>{t('群名')}</h3>
          {renaming === null ? (
            <div className="row-actions"><span className="grow room-name-now">{room.name || t('（没起名，用成员的名字）')}</span><button type="button" className="btn small" onClick={() => setRenaming(room.name)}><Icon name="edit" size={14} />{t('改名')}</button></div>
          ) : (
            <form className="inline-input" onSubmit={e => { e.preventDefault(); void saveName() }}>
              <input value={renaming} maxLength={40} autoFocus aria-label={t('群名')} placeholder={t('不填就用成员的名字')} onChange={e => setRenaming(e.target.value)}
                onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setRenaming(null) } }} />
              <button type="submit" className="btn small primary">{t('保存')}</button>
            </form>
          )}
        </div>

        <div className="live-block">
          <h3>{t('她们自己聊天')}</h3>
          <div className="seg chatter" role="radiogroup" aria-label={t('她们自己聊天')}>
            {CHATTER.map(([v, label]) => (
              <button key={v} type="button" role="radio" aria-checked={room.chatter === v} aria-selected={room.chatter === v} onClick={() => void patchRoom(id, { chatter: v })}>{t(label)}</button>
            ))}
          </div>
          <p className="hint">{t(CHATTER.find(c => c[0] === room.chatter)?.[2] ?? '')}</p>
        </div>

        <div className="live-block">
          <label className="toggle-row">
            <span className="toggle-text">{t('免打扰')}<small>{t('有新消息不响、不弹提示，只记个数')}</small></span>
            <input type="checkbox" checked={room.muted} onChange={e => void patchRoom(id, { muted: e.target.checked })} />
            <span className="switch" aria-hidden="true" />
          </label>
        </div>

        <div className="live-block">
          <button type="button" className="btn danger" onClick={() => setConfirm({ kind: 'delete' })}><Icon name="trash" size={16} />{t('解散这个群')}</button>
        </div>
      </div>
      {confirm?.kind === 'kick' && (() => {
        const name = petName(profileOf(confirm.pet))
        return (
          <Dialog title={t('让{name}退出「{group}」？', { name, group: title })} onClose={() => setConfirm(null)} actions={<>
            <button type="button" className="btn danger" onClick={async () => { if (await patchRoom(id, { members: room.members.filter(m => m !== confirm.pet) })) setConfirm(null) }}>{t('移出')}</button>
            <button type="button" className="btn" onClick={() => setConfirm(null)}>{t('算了')}</button>
          </>}>
            <p>{t('她不会再看到这个群里的新消息。她记得的事不会丢，你们单独的聊天也还在。以后可以再拉她进来。')}</p>
          </Dialog>
        )
      })()}
      {confirm?.kind === 'delete' && (
        <Dialog title={t('解散「{group}」？', { group: title })} onClose={() => setConfirm(null)} actions={<>
          <button type="button" className="btn danger" onClick={async () => { if (await removeRoom(id)) setConfirm(null) }}>{t('解散')}</button>
          <button type="button" className="btn" onClick={() => setConfirm(null)}>{t('算了')}</button>
        </>}>
          <p>{t('群里的聊天记录会删掉，找不回来。每条鱼自己记住的事还在，你们单独的聊天也不受影响。')}</p>
        </Dialog>
      )}
    </section>
  )
}

/** Phone: the group's members and settings over the chat; the back button closes it. */
export function RoomSheet() {
  const sheet = useStore(s => s.sheet)
  const open = sheet?.kind === 'members' && sheet.id
  const drop = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!open) return
    drop.current = onBack(() => { drop.current = null; set({ sheet: null }) })
    // Escape closes it too, unless a dialog or field inside handles Escape itself
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.dialog-veil')) set({ sheet: null }) }
    addEventListener('keydown', key)
    return () => { removeEventListener('keydown', key); const d = drop.current; drop.current = null; d?.() } // closed some other way: give the history entry back
  }, [open])
  if (!open) return null
  return <div className="room-sheet"><RoomSide id={sheet.id!} side={false} onClose={() => set({ sheet: null })} /></div>
}
