import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Room } from '../api.ts'
import { convKey, newPet, openPet, openRoom, ordered, profileOf, reorder, set, setListOpen, useStore, type State, type View } from '../store.ts'
import { Icon } from '../icons.tsx'
import { Avatar } from './Avatar.tsx'
import { dayLabel, hm, petName } from '../util.ts'
import { t } from '../i18n.ts'
import { draftText } from './Composer.tsx'

const when = (ts: number) => {
  const d = new Date(ts), n = new Date()
  return d.toDateString() === n.toDateString() ? hm(ts) : dayLabel(ts)
}
export const roomName = (r: Room | undefined, s: State) =>
  r?.name || r?.members.map(m => petName(s.per[m]?.profile ?? s.pets.find(p => p.id === m)?.profile ?? null)).join(t('、')) || t('群聊')

/** A group's picture: up to four member faces in one circle. */
export function RoomAvatar({ room, size }: { room: Room; size: number }) {
  const faces = room.members.slice(0, 4)
  return (
    <span className={'room-avatar n' + Math.max(1, faces.length)} style={{ width: size, height: size }} aria-hidden="true">
      {faces.map(id => <Avatar key={id} profile={profileOf(id)} size={size / 2} />)}
      {faces.length === 0 && <Icon name="people" size={size * 0.5} />}
    </span>
  )
}

/** The conversation list: pets and groups in the owner's order. */
export function Convos({ rail = false, onExpand }: { rail?: boolean; onExpand?: () => void }) {
  const pets = useStore(s => s.pets)
  const rooms = useStore(s => s.rooms)
  const own = useStore(s => s.order)
  const items = useMemo(() => ordered({ pets, rooms, order: own } as State), [pets, rooms, own])
  const order = items.map(convKey)
  const view = useStore(s => s.view)
  const [arranging, setArranging] = useState(false)
  const [drag, setDrag] = useState<{ key: string; to: number; mids: number[]; from: number } | null>(null)
  const [said, setSaid] = useState('')
  const rows = useRef(new Map<string, HTMLLIElement>())

  // live order while dragging
  const shown = drag ? (() => { const a = order.filter(k => k !== drag.key); a.splice(drag.to, 0, drag.key); return a })() : order
  const byKey = new Map(items.map(v => [convKey(v), v]))

  const move = (key: string, d: number) => {
    const i = order.indexOf(key), j = i + d
    if (i < 0 || j < 0 || j >= order.length) return
    const next = order.slice(); next.splice(i, 1); next.splice(j, 0, key)
    reorder(next)
    setSaid(t('移到了第 {n} 个', { n: j + 1 }))
    requestAnimationFrame(() => rows.current.get(key)?.querySelector<HTMLElement>(arranging || document.activeElement?.classList.contains('grip') ? '.grip' : '.convo-main')?.focus())
  }

  const down = (e: PointerEvent, key: string) => {
    if (e.button !== 0) return
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const mids = order.map(k => { const r = rows.current.get(k)!.getBoundingClientRect(); return r.top + r.height / 2 })
    setDrag({ key, to: order.indexOf(key), mids, from: order.indexOf(key) })
  }
  const moveDrag = (e: PointerEvent) => {
    if (!drag) return
    const others = drag.mids.filter((_, i) => i !== drag.from)
    const to = others.filter(m => m < e.clientY).length
    if (to !== drag.to) setDrag({ ...drag, to })
  }
  const up = () => {
    if (!drag) return
    if (drag.to !== drag.from) { reorder(shown); setSaid(t('移到了第 {n} 个', { n: drag.to + 1 })) }
    setDrag(null)
  }

  if (rail) return (
    <nav className="convos rail" aria-label={t('聊天列表')}>
      <button type="button" className="icon-btn" data-act="expand" onClick={() => onExpand ? onExpand() : setListOpen(true)} aria-label={t('展开聊天列表')} title={t('展开聊天列表')}><Icon name="list2" size={20} /></button>
      <ul>
        {items.map(v => <RailItem key={convKey(v)} v={v} on={!!view && convKey(view) === convKey(v)} />)}
      </ul>
      <button type="button" className="icon-btn" data-act="new" onClick={() => set({ sheet: { kind: 'new' } })} aria-label={t('养一条新的，或者建个群')} title={t('新建')}><Icon name="plus" size={20} /></button>
    </nav>
  )

  return (
    <nav className={'convos' + (arranging ? ' arranging' : '')} aria-label={t('聊天列表')}>
      <header className="convos-head">
        <h2>{t('聊天')}</h2>
        <button type="button" className="icon-btn" data-act="new-pet" onClick={() => void newPet()} aria-label={t('再养一条')} title={t('再养一条')}><Icon name="egg" size={20} /></button>
        <button type="button" className="icon-btn" data-act="new-group" onClick={() => set({ sheet: { kind: 'newGroup' } })} aria-label={t('建一个群聊')} title={t('建一个群聊')}><Icon name="people" size={20} /></button>
        <button type="button" className={'icon-btn only-touch' + (arranging ? ' on' : '')} aria-pressed={arranging} onClick={() => setArranging(!arranging)} aria-label={t('调整顺序')} title={t('调整顺序')}><Icon name="grip" size={20} /></button>
        <button type="button" className="icon-btn only-wide" data-act="collapse" onClick={() => setListOpen(false)} aria-label={t('收起聊天列表')} title={t('收起聊天列表')}><Icon name="list2" size={20} /></button>
      </header>
      <ul className="convo-list" onPointerMove={moveDrag} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
        {shown.map((k, i) => {
          const v = byKey.get(k)!
          return (
            <li key={k} ref={el => { if (el) rows.current.set(k, el); else rows.current.delete(k) }} className={'convo' + (drag?.key === k ? ' dragging' : '') + (view && convKey(view) === k ? ' on' : '')}>
              <ConvoRow v={v} on={!!view && convKey(view) === k}
                onKey={e => { if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); move(k, e.key === 'ArrowUp' ? -1 : 1) } }} />
              <button type="button" className="grip" aria-label={t('调整顺序：现在是第 {n} 个，用上下方向键移动', { n: i + 1 })} title={t('拖动调整顺序')}
                onPointerDown={e => down(e, k)}
                onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); move(k, e.key === 'ArrowUp' ? -1 : 1) } }}>
                <Icon name="grip" size={18} />
              </button>
            </li>
          )
        })}
      </ul>
      <p className="sr-only" aria-live="polite">{said}</p>
    </nav>
  )
}

// a string, so the store hook sees an unchanged value as unchanged
const useTyping = (v: NonNullable<View>) =>
  useStore(s => v.kind === 'pet' ? (s.per[v.id]?.typing ? v.id : '') : Object.keys(s.roomState[v.id]?.typing ?? {}).join(','))

function ConvoRow({ v, on, onKey }: { v: NonNullable<View>; on: boolean; onKey: (e: KeyboardEvent) => void }) {
  const pet = useStore(s => v.kind === 'pet' ? s.pets.find(p => p.id === v.id) : undefined)
  const room = useStore(s => v.kind === 'room' ? s.rooms.find(r => r.id === v.id) : undefined)
  const name = useStore(s => v.kind === 'pet' ? (pet?.onboarded ? petName(s.per[v.id]?.profile ?? pet?.profile ?? null) : t('还在蛋里的新朋友')) : roomName(room, s))
  const typers = useTyping(v).split(',').filter(Boolean).map(id => petName(profileOf(id)))
  const fromName = useStore(s => room?.lastMessage && room.lastMessage.from !== 'user' && room.lastMessage.from !== 'system' ? petName(profileOf(room.lastMessage.from)) : '')
  const draft = draftText(convKey(v))
  if (!pet && !room) return null
  const unread = (pet ?? room)!.unread
  const muted = (pet ?? room)!.muted
  const last = pet ? pet.lastMessage : room!.lastMessage
  const status = pet?.status
  const open = () => v.kind === 'pet' ? openPet(v.id) : openRoom(v.id)

  let line: { text: string; cls?: string }
  if (pet?.broken) line = { text: pet.broken, cls: 'bad' }
  else if (pet && !pet.onboarded) line = { text: t('点一下，回答几个问题让她孵出来'), cls: 'quiet' }
  else if (typers.length) line = { text: v.kind === 'pet' ? t('正在输入…') : t('{names} 正在输入…', { names: typers.join(t('、')) }), cls: 'live' }
  else if (draft && !on) line = { text: t('草稿：{text}', { text: draft }), cls: 'draft' }
  else if (!last) line = { text: v.kind === 'pet' ? t('还没聊过') : t('还没人说话'), cls: 'quiet' }
  else {
    const who = pet ? (pet.lastMessage!.role === 'user' ? t('你：') : '') : room!.lastMessage!.from === 'user' ? t('你：') : fromName ? t('{name}：', { name: fromName }) : ''
    line = { text: who + last.text.replace(/\s+/g, ' ') }
  }
  const label = [name, muted ? t('免打扰') : '', unread ? t('{n} 条没看', { n: unread }) : '', line.text, pet?.status?.text ?? ''].filter(Boolean).join(t('，'))

  return (
    <button type="button" className="convo-main" onClick={open} onKeyDown={onKey} aria-current={on ? 'true' : undefined} aria-label={label}
      onContextMenu={e => { e.preventDefault(); set({ sheet: { kind: v.kind === 'room' ? 'members' : 'pet', id: v.id } }) }}>
      <span className={'convo-av' + (status?.asleep ? ' asleep' : '')}>
        {room ? <RoomAvatar room={room} size={44} />
          : pet?.onboarded ? <Avatar profile={profileOf(v.id)} size={44} />
            : <span className="egg-av"><Icon name="egg" size={24} /></span>}
        {pet?.onboarded && <i className={'lamp-dot' + (status?.asleep ? ' off' : '')} aria-hidden="true" />}
      </span>
      <span className="convo-text" aria-hidden="true">
        <span className="convo-top">
          <b className="convo-name">{name}</b>
          {muted && <Icon name="muted" size={14} />}
          {last && <time className="convo-time num">{when(last.ts)}</time>}
        </span>
        <span className="convo-bottom">
          <span className={'convo-line ' + (line.cls ?? '')}>{line.text}</span>
          {unread > 0 && <span className={'unread num' + (muted ? ' muted' : '')}>{unread > 99 ? '99+' : unread}</span>}
        </span>
        {pet?.onboarded && status && !pet.broken && <span className="convo-status">{status.asleep ? t('睡着了') : status.text}</span>}
      </span>
    </button>
  )
}

function RailItem({ v, on }: { v: NonNullable<View>; on: boolean }) {
  const pet = useStore(s => v.kind === 'pet' ? s.pets.find(p => p.id === v.id) : undefined)
  const room = useStore(s => v.kind === 'room' ? s.rooms.find(r => r.id === v.id) : undefined)
  const name = useStore(s => v.kind === 'pet' ? petName(profileOf(v.id)) : roomName(room, s))
  if (!pet && !room) return null
  const unread = (pet ?? room)!.unread, muted = (pet ?? room)!.muted
  return (
    <li>
      <button type="button" className={'rail-item' + (on ? ' on' : '')} title={name} aria-current={on ? 'true' : undefined}
        aria-label={unread ? t('{name}，{n} 条没看', { name, n: unread }) : name}
        onClick={() => v.kind === 'pet' ? openPet(v.id) : openRoom(v.id)}>
        {room ? <RoomAvatar room={room} size={40} /> : pet?.onboarded ? <Avatar profile={profileOf(v.id)} size={40} /> : <span className="egg-av"><Icon name="egg" size={22} /></span>}
        {unread > 0 && <span className={'unread num' + (muted ? ' muted' : '')}>{unread > 99 ? '99+' : unread}</span>}
      </button>
    </li>
  )
}

/** Nav badge: unread over everything that isn't muted. */
export const totalUnread = (s: State) => s.pets.reduce((n, p) => n + (p.muted ? 0 : p.unread), 0) + s.rooms.reduce((n, r) => n + (r.muted ? 0 : r.unread), 0)
