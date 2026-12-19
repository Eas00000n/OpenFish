// The feed / gift tray (SPEC4 §2, §7): two tabs of stickers to hand her. Under the room picture (mode 'room': the stage
// flies the sticker to her and plays what she did) and in the chat composer's 「喂她」 popover (mode 'chat': it becomes a
// card bubble and she answers in the chat). Both panels share one grid cell, so switching tabs never changes the height.
import { useEffect, useRef, useState } from 'react'
import type { CareEvent, CareItem } from '../../api.ts'
import { errText, giveCare, loadCareMenu, toast, useStore } from '../../store.ts'
import { band, BAND_LABEL } from '../../../../src/life/bands.ts'
import { t, tk } from '../../i18n.ts'
import './room.css'

export interface CareTrayProps {
  petId: string
  mode: 'room' | 'chat'
  /** room: called at once with the sticker's button and the server's pending answer; return false if no stage handled it. */
  onGive?: (item: CareItem, button: HTMLElement, answer: Promise<CareEvent>) => boolean | void
  /** chat: after the server answered (close the popover, scroll the chat). A failure is shown as a toast and onDone is not called. */
  onDone?: (ev: CareEvent) => void
  /** Moves focus to the selected tab when it opens (the chat popover). */
  autoFocus?: boolean
}

const TAB_KEY = 'openfish:careTab'
const savedTab = (): 'food' | 'gift' => { try { return localStorage.getItem(TAB_KEY) === 'gift' ? 'gift' : 'food' } catch { return 'food' } }
const newId = () => (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36))

/** 6 grains of rice: how full she is. */
export function Belly({ fullness }: { fullness: number }) {
  const n = Math.max(0, Math.min(6, Math.round(fullness / 100 * 6)))
  const [pop, setPop] = useState(-1)
  const was = useRef(n)
  useEffect(() => { if (n > was.current) setPop(n - 1); was.current = n; const tm = setTimeout(() => setPop(-1), 450); return () => clearTimeout(tm) }, [n])
  const word = t(BAND_LABEL.fullness[band('fullness', fullness)])
  return (
    <span className="belly" role="img" aria-label={t('饱食 {n}（{word}）', { n: Math.round(fullness), word })} title={t('饱食 {n}（{word}）', { n: Math.round(fullness), word })}>
      <em aria-hidden="true">{t('肚子')}</em>
      {Array.from({ length: 6 }, (_, i) => <i key={i} className={(i < n ? 'on' : '') + (i === pop ? ' pop' : '')} aria-hidden="true" />)}
    </span>
  )
}

export function CareIcon({ item }: { item: Pick<CareItem, 'icon' | 'emoji' | 'name'> }) {
  return item.icon
    ? <img className="care-ico" src={item.icon} alt="" draggable={false} />
    : <span className="care-ico emoji" aria-hidden="true">{item.emoji}</span>
}

const OUTCOME: Record<CareEvent['outcome'], string> = {
  ate: tk('吃了'), drank: tk('喝了'), kept: tk('收下了'), full: tk('吃不下了'), dislike: tk('她不吃这个'), asleep: tk('她睡着了'), declined: tk('她没要'),
}
function formatOutcome(ev: CareEvent): string {
  const sign = (n: number) => (n > 0 ? '+' : '−') + Math.abs(n)
  const d = ev.delta, parts = [t(OUTCOME[ev.outcome])]
  if (d.fullness) parts.push(t('饱食 {n}', { n: sign(d.fullness) }))
  if (d.energy) parts.push(t('精力 {n}', { n: sign(d.energy) }))
  if (d.closeness) parts.push(t('亲近 {n}', { n: sign(d.closeness) }))
  return parts.join(' · ')
}

export function CareTray({ petId, mode, onGive, onDone, autoFocus }: CareTrayProps) {
  const menu = useStore(s => s.per[petId]?.careMenu ?? null)
  const fullness = useStore(s => { const st = s.per[petId]?.status; return st ? st.fullness ?? 100 - st.hunger : null })
  const [tab, setTab] = useState<'food' | 'gift'>(savedTab)
  const [pending, setPending] = useState('')
  const [react, setReact] = useState('')
  const busy = useRef(0)
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({})
  useEffect(() => { setReact(''); void loadCareMenu(petId) }, [petId])
  useEffect(() => { if (autoFocus) tabs.current[tab]?.focus() }, [autoFocus])
  useEffect(() => {
    if (!react) return
    const tm = setTimeout(() => setReact(''), 3500)
    return () => clearTimeout(tm)
  }, [react])

  const pick = (k: 'food' | 'gift', focus = false) => {
    setTab(k)
    try { localStorage.setItem(TAB_KEY, k) } catch { /* private mode */ }
    if (focus) tabs.current[k]?.focus()
  }
  const give = (item: CareItem, el: HTMLElement) => {
    const now = Date.now()
    if (now < busy.current) return
    busy.current = now + (mode === 'room' ? 1500 : 800)
    const answer = giveCare({ kind: item.kind, item: item.id, from: mode, ...(mode === 'chat' ? { clientId: newId() } : {}) }, petId)
    if (mode === 'room' && onGive && onGive(item, el, answer) !== false) return
    setPending(item.id)
    answer.then(ev => {
      onDone?.(ev)
      if (mode === 'room') {
        const msg = `${item.emoji ? item.emoji + ' ' : ''}${item.name} · ${formatOutcome(ev)}`
        setReact(msg)
        toast(msg, 'pet')
      }
    }, e => toast(errText(e), 'error')).finally(() => setPending(''))
  }

  const foods = menu?.filter(x => x.kind !== 'gift') ?? []
  const gifts = menu?.filter(x => x.kind === 'gift') ?? []
  const panel = (k: 'food' | 'gift', list: CareItem[]) => (
    <div className="care-grid" role="tabpanel" id={`care-${mode}-${k}`} aria-labelledby={`care-${mode}-tab-${k}`} hidden={tab !== k} data-p={k}>
      {list.map(it => (
        <button key={it.id} type="button" className={'care-item' + (pending === it.id ? ' pending' : '')} data-care={it.id} data-kind={it.kind}
          onClick={e => give(it, e.currentTarget)} disabled={!!pending}
          aria-label={it.kind === 'gift' && it.count ? t('{name}（已经送过 {n} 个）', { name: it.name, n: it.count }) : it.name}>
          <span className="care-tile"><CareIcon item={it} /></span>
          <span className="care-name">{it.name}</span>
          {it.kind === 'gift' && <i className="cnt" aria-hidden="true">{it.count ? '×' + Math.min(999, it.count) : ''}</i>}
        </button>
      ))}
    </div>
  )
  return (
    <div className={'care-tray ' + mode} data-tab={tab}>
      <div className="care-head">
        <div className="care-tabs" role="tablist" aria-label={t('给她东西')}>
          {(['food', 'gift'] as const).map(k => (
            <button key={k} ref={el => { tabs.current[k] = el }} type="button" role="tab" id={`care-${mode}-tab-${k}`} aria-controls={`care-${mode}-${k}`}
              aria-selected={tab === k} tabIndex={tab === k ? 0 : -1} onClick={() => pick(k)}
              onKeyDown={e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); pick(k === 'food' ? 'gift' : 'food', true) } }}>
              {k === 'food' ? t('喂她点什么') : t('送她点什么')}
            </button>
          ))}
        </div>
        {fullness !== null && <Belly fullness={fullness} />}
      </div>
      {menu === null ? <p className="care-empty muted">{t('正在拿东西…')}</p> : menu.length === 0 ? <p className="care-empty muted">{t('现在没有可以给她的东西')}</p> : (
        <div className="care-panels">{panel('food', foods)}{panel('gift', gifts)}</div>
      )}
      {react && <p className="care-react" role="status" aria-live="polite">{react}</p>}
    </div>
  )
}
