import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api.ts'
import type { ArchiveHit, MemoryItem, MemoryKind } from '../api.ts'
import { errText, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { dayLabel, hm, petName } from '../util.ts'
import { Dialog } from './Viewer.tsx'
import { t, uiLang } from '../i18n.ts'

const KINDS = (): [MemoryKind, string][] => [
  ['profile', t('关于你')], ['preference', t('你的喜好')], ['relationship', t('你们之间')], ['promise', t('说好的事')],
  ['event', t('发生过的事')], ['self', t('她自己')], ['skill', t('她学会的')],
]
// 'Noted yesterday', not 'Noted Yesterday'
const inSentence = (d: string) => uiLang() === 'en' && /^(Today|Yesterday)$/.test(d) ? d.toLowerCase() : d
const kindName = (k: MemoryKind) => KINDS().find(x => x[0] === k)?.[1] ?? k

function useDebounced<T>(v: T, ms: number) {
  const [d, setD] = useState(v)
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t) }, [v, ms])
  return d
}

export function Memory() {
  const [tab, setTab] = useState<'mem' | 'archive'>('mem')
  const profile = useStore(s => s.profile)
  const petId = useStore(s => s.petId)
  return (
    <section className="page" aria-labelledby="mem-title">
      <header className="page-head">
        <h1 id="mem-title">{t('{name}的记忆', { name: petName(profile) })}</h1>
        <div className="seg" role="tablist" aria-label={t('看什么')}>
          <button type="button" role="tab" aria-selected={tab === 'mem'} onClick={() => setTab('mem')}>{t('她记得的事')}</button>
          <button type="button" role="tab" aria-selected={tab === 'archive'} onClick={() => setTab('archive')}>{t('翻聊天记录')}</button>
        </div>
      </header>
      {/* another pet picked in the strip above: her list, her chat log; the tab stays */}
      {tab === 'mem' ? <MemoryList key={petId} /> : <Archive key={petId} />}
    </section>
  )
}

function MemoryList() {
  const profile = useStore(s => s.profile)
  const [q, setQ] = useState('')
  const dq = useDebounced(q, 250)
  const [items, setItems] = useState<MemoryItem[] | null>(null)
  const [err, setErr] = useState('')
  const [adding, setAdding] = useState(false)
  const [forget, setForget] = useState<MemoryItem | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)
  const seq = useRef(0)

  const load = async () => {
    const n = ++seq.current
    try {
      const list = await api.memories(dq.trim() || undefined)
      if (n === seq.current) { setItems(list); setErr('') }
    } catch (e) { if (n === seq.current) setErr(errText(e)) }
  }
  useEffect(() => { void load() }, [dq])
  useEffect(() => {
    const f = () => void load()
    window.addEventListener('openfish:memory', f)
    return () => window.removeEventListener('openfish:memory', f)
  }, [dq])

  // older versions of a fact (supersededBy set) are shown as its history, and also in a dedicated superseded section
  const { current, history, superseded, byId } = useMemo(() => {
    const all = items ?? []
    const byId = new Map<string, MemoryItem>()
    const byNext = new Map<string, MemoryItem[]>()
    for (const m of all) {
      byId.set(m.id, m)
      if (m.supersededBy) byNext.set(m.supersededBy, [...(byNext.get(m.supersededBy) ?? []), m])
    }
    const history = (id: string, seen = new Set<string>()): MemoryItem[] => {
      if (seen.has(id)) return []
      seen.add(id)
      return (byNext.get(id) ?? []).flatMap(m => [m, ...history(m.id, seen)]).sort((a, b) => b.updatedAt - a.updatedAt)
    }
    // Standalone history matches stay visible even when the current text did not match.
    const standalone = (m: MemoryItem) => m.supersededBy && m.chunk && !byId.has(m.supersededBy)
    const superseded = all.filter(m => m.supersededBy && !standalone(m)).sort((a, b) => b.updatedAt - a.updatedAt)
    return { current: all.filter(m => !m.supersededBy || standalone(m)), history, superseded, byId }
  }, [items])

  const groups = useMemo(() => {
    if (!items) return []
    const items_ = current
    if (items_.some(m => m.chunk)) return [{ title: t('匹配的记忆'), list: items_ }]
    const pinned = items_.filter(m => m.pinned)
    const out: { title: string; list: MemoryItem[] }[] = pinned.length ? [{ title: t('钉住的'), list: pinned }] : []
    for (const [k, name] of KINDS()) {
      const list = items_.filter(m => !m.pinned && m.kind === k).sort((a, b) => b.importance - a.importance || b.updatedAt - a.updatedAt)
      if (list.length) out.push({ title: name, list })
    }
    return out
  }, [items, current])

  const patch = async (m: MemoryItem, p: Partial<MemoryItem>) => {
    try {
      const saved = await api.patchMemory(m.id, p)
      setItems(list => list?.map(x => x.id === m.id ? saved : x) ?? null)
      return true
    } catch (e) { toast(errText(e), 'error'); return false }
  }

  const doForget = async (m: MemoryItem) => {
    setForget(null)
    try {
      await api.deleteMemory(m.id)
      setItems(list => list?.filter(x => x.id !== m.id) ?? null)
      toast(t('她已经忘掉这件事了'))
    } catch (e) { toast(errText(e), 'error') }
  }

  const doRestore = async (id: string) => {
    if (restoring) return
    setRestoring(id)
    try {
      const restored = await api.restoreMemory(id)
      setItems(list => list?.map(x => x.id === id ? restored : x) ?? null)
      toast(t('已恢复这条记忆'))
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setRestoring(null)
    }
  }

  return (
    <div className="mem">
      <div className="toolbar">
        <label className="search">
          <Icon name="search" size={24} />
          <span className="sr-only">{t('在记忆里找')}</span>
          <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={t('在记忆里找，比如：生日')} />
        </label>
        <button type="button" className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={22} />{t('告诉她一件事')}</button>
      </div>
      {adding && <AddMemory onDone={m => { setAdding(false); if (m) setItems(list => [m, ...(list ?? [])]) }} />}
      {err && <div className="state error" role="alert"><p>{err}</p><button type="button" className="btn" onClick={() => void load()}>{t('再试一次')}</button></div>}
      {!err && items === null && <div className="state" role="status"><span className="spinner" />{t('正在翻她的小本子…')}</div>}
      {!err && items && current.length === 0 && superseded.length === 0 && (
        <div className="state empty">
          <img src="/art/stickers/huh.webp" alt="" width={140} height={140} />
          <p>{dq ? t('没找到和「{q}」有关的记忆。', { q: dq }) : t('{name}还没记住什么。多聊聊天，她会自己记下重要的事。', { name: petName(profile) })}</p>
        </div>
      )}
      {groups.map(g => (
        <section key={g.title} className="mem-group">
          <h2>{g.title}<span className="count">{g.list.length}</span></h2>
          <ul>{g.list.map(m => <MemoryRow key={m.id} m={m} older={history(m.id)} restoring={restoring} onPatch={p => patch(m, p)} onForget={() => setForget(m)} onRestore={id => void doRestore(id)} />)}</ul>
        </section>
      ))}
      {!err && superseded.length > 0 && (
        <details className="mem-superseded-box">
          <summary>
            <span>{t('已被替代的记忆')}</span>
            <span className="count">{superseded.length}</span>
          </summary>
          <ul className="mem-superseded-list">
            {superseded.map(m => {
              const next = m.supersededBy ? byId.get(m.supersededBy) : undefined
              return (
                <li key={m.id} className="mem-item mem-superseded-row">
                  <p className="mem-text">{m.text}</p>
                  <p className="mem-superseded-replaced">
                    {next ? t('被替代为：{text}', { text: next.text }) : t('原替代记忆已删除')}
                  </p>
                  <div className="mem-meta">
                    <span>{kindName(m.kind)}</span>
                    <span>{t('{day}记下', { day: inSentence(dayLabel(m.createdAt)) })}</span>
                    <span className="grow" />
                    <button type="button" className="mini mem-restore-btn" disabled={restoring === m.id} onClick={() => void doRestore(m.id)}>
                      <Icon name="retry" size={18} />{t('恢复为有效记忆')}
                    </button>
                    <button type="button" className="mini danger" onClick={() => setForget(m)}>
                      <Icon name="trash" size={18} />{t('忘掉')}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </details>
      )}
      {forget && (
        <Dialog title={t('让她忘掉这件事？')} onClose={() => setForget(null)} actions={<>
          <button type="button" className="btn danger" onClick={() => void doForget(forget)}><Icon name="trash" size={22} />{t('忘掉')}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setForget(null)}>{t('算了')}</button>
        </>}>
          <blockquote>{forget.text}</blockquote>
          <p>{t('忘掉以后她就再也想不起来了，没法撤回。聊天记录里的原话还会留着。')}</p>
        </Dialog>
      )}
    </div>
  )
}

function MemoryRow({ m, older, restoring, onPatch, onForget, onRestore }: { m: MemoryItem; older: MemoryItem[]; restoring: string | null; onPatch: (p: Partial<MemoryItem>) => Promise<boolean>; onForget: () => void; onRestore: (id: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(m.text)
  const [kind, setKind] = useState(m.kind)
  const [saving, setSaving] = useState(false)
  const save = async () => {
    if (!text.trim()) return
    setSaving(true)
    if (await onPatch({ text: text.trim(), kind })) setEditing(false)
    setSaving(false)
  }
  if (editing) return (
    <li className="mem-item editing">
      <label className="sr-only" htmlFor={'mt-' + m.id}>{t('记忆内容')}</label>
      <textarea id={'mt-' + m.id} value={text} onChange={e => setText(e.target.value)} rows={3} autoFocus />
      <div className="mem-edit-row">
        <label>{t('类别')} <select value={kind} onChange={e => setKind(e.target.value as MemoryKind)}>{KINDS().map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        <span className="grow" />
        <button type="button" className="btn primary" disabled={saving || !text.trim()} onClick={() => void save()}>{saving ? t('保存中…') : t('保存')}</button>
        <button type="button" className="btn" onClick={() => { setEditing(false); setText(m.text); setKind(m.kind) }}>{t('取消')}</button>
      </div>
    </li>
  )
  return (
    <li className={'mem-item' + (m.pinned ? ' pinned' : '')}>
      <p className="mem-text">{m.supersededBy
        ? t('（以前的说法，已经过时）{text}（{day}）', { text: m.chunk?.text ?? m.text, day: dayLabel(m.updatedAt) })
        : m.chunk?.text ?? m.text}</p>
      {m.chunk && m.chunk.text !== m.text && (
        <details className="mem-history">
          <summary>{t('查看完整记忆')}</summary>
          <p className="mem-text">{m.text}</p>
        </details>
      )}
      <div className="mem-meta">
        {m.chunk && <code>{m.chunk.memoryId}#{m.chunk.index}</code>}
        <span>{kindName(m.kind)}</span>
        <span>{t('{day}记下', { day: inSentence(dayLabel(m.eventAt ?? m.updatedAt)) })}</span>
        <span className="imp" aria-label={t('重要程度 {n} 分（满分 10）', { n: m.importance })}>
          {Array.from({ length: 5 }, (_, i) => <i key={i} className={i < Math.round(m.importance / 2) ? 'on' : ''} />)}
        </span>
        <span className="grow" />
        {!m.supersededBy && <>
          <button type="button" className={'mini' + (m.pinned ? ' on' : '')} aria-pressed={m.pinned} onClick={() => void onPatch({ pinned: !m.pinned })}>
            <Icon name="pin" size={20} />{m.pinned ? t('已钉住') : t('钉住')}
          </button>
          <button type="button" className="mini" onClick={() => setEditing(true)}><Icon name="edit" size={20} />{t('改')}</button>
          <button type="button" className="mini danger" onClick={onForget}><Icon name="trash" size={20} />{t('忘掉')}</button>
        </>}
      </div>
      {older.length > 0 && (
        <details className="mem-history">
          <summary>{t('以前记的（{n} 条）', { n: older.length })}</summary>
          <ol>
            {older.map(o => (
              <li key={o.id} className="mem-history-item">
                <span className="mem-history-text"><span className="when">{dayLabel(o.updatedAt)}</span>{o.text}</span>
                <button type="button" className="mini mem-restore-btn" disabled={restoring === o.id} onClick={() => onRestore(o.id)}>
                  <Icon name="retry" size={16} />{t('恢复')}
                </button>
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  )
}

function AddMemory({ onDone }: { onDone: (m: MemoryItem | null) => void }) {
  const [text, setText] = useState('')
  const [kind, setKind] = useState<MemoryKind>('profile')
  const [saving, setSaving] = useState(false)
  const save = async () => {
    setSaving(true)
    try { onDone(await api.addMemory({ text: text.trim(), kind, importance: 6, pinned: false })) } catch (e) { toast(errText(e), 'error'); setSaving(false) }
  }
  return (
    <form className="mem-item editing add" onSubmit={e => { e.preventDefault(); if (text.trim()) void save() }}>
      <label htmlFor="add-mem" className="field-label">{t('想让她记住什么？')}</label>
      <textarea id="add-mem" value={text} onChange={e => setText(e.target.value)} rows={2} autoFocus placeholder={t('比如：我对芒果过敏')} />
      <div className="mem-edit-row">
        <label>{t('类别')} <select value={kind} onChange={e => setKind(e.target.value as MemoryKind)}>{KINDS().map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        <span className="grow" />
        <button type="submit" className="btn primary" disabled={saving || !text.trim()}>{saving ? t('记下中…') : t('让她记住')}</button>
        <button type="button" className="btn" onClick={() => onDone(null)}>{t('取消')}</button>
      </div>
    </form>
  )
}

// her raw replies separate chat bubbles with //
const bubbles = (t: string) => t.replace(/\s*\/\/\s*/g, '\n')

function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>
  const parts = text.split(new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'))
  return <>{parts.map((p, i) => i % 2 ? <mark key={i}>{p}</mark> : p)}</>
}

function Archive() {
  const profile = useStore(s => s.profile)
  const [q, setQ] = useState('')
  const dq = useDebounced(q.trim(), 300)
  const [hits, setHits] = useState<ArchiveHit[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => {
    if (!dq) { setHits(null); setLoading(false); setErr(''); return } // a search still on its way when the box was cleared must not leave the spinner
    let alive = true
    setLoading(true)
    api.archive(dq).then(h => { if (alive) { setHits(h); setErr('') } }).catch(e => alive && setErr(errText(e))).finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [dq])
  return (
    <div className="mem">
      <div className="toolbar">
        <label className="search wide">
          <Icon name="search" size={24} />
          <span className="sr-only">{t('在所有聊天记录里找')}</span>
          <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={t('在你们说过的所有话里找')} autoFocus />
        </label>
      </div>
      {loading && <div className="state" role="status"><span className="spinner" />{t('在找…')}</div>}
      {err && <div className="state error" role="alert"><p>{err}</p></div>}
      {!dq && <div className="state empty"><p>{t('输入几个字，比如一部番的名字，就能找到你们以前聊过它的地方。删掉的记忆在这里也找得到原话。')}</p></div>}
      {hits && !loading && hits.length === 0 && <div className="state empty"><p>{t('你们没聊过「{q}」。', { q: dq })}</p></div>}
      {hits && hits.length > 0 && (
        <ul className="hits">
          {hits.map(h => (
            <li key={h.seq}>
              <div className="hit-meta"><span className={'who ' + (h.role === 'user' ? 'user' : 'pet')}>{h.role === 'user' ? t('你') : petName(profile)}</span><span>{dayLabel(h.ts)} {hm(h.ts)}</span></div>
              <p className="hit-text"><Highlight text={bubbles(h.text)} q={dq} /></p>
              {h.context && h.context !== h.text && <p className="hit-ctx">{bubbles(h.context)}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
