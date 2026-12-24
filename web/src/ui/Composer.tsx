import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, resolveAssetUrl, type PetProfile } from '../api.ts'
import { addCustomSticker, convKey, deleteCustomSticker, errText, profileOf, readVisible, renameCustomSticker, sendMessage, sendRoom, setPet, setRoom, stopPet, stopRoom, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { GoMenu } from './Activity.tsx'
import { Avatar } from './Avatar.tsx'
import { onBack } from '../back.ts'
import { coarsePointer, formatDuration, isVideoFile, petName, prepareImage, prepareVideo, STICKERS, stickerUrl } from '../util.ts'
import { t } from '../i18n.ts'
import { CareTray } from './room/CareTray.tsx'
import './r4.css'

interface Pending { id: number; blob: Blob; url: string; video?: { name: string; duration: number; frames: number; cols: number; rows: number } }
let pid = 0
function useNarrow() {
  const [n, setN] = useState(() => matchMedia('(max-width: 1180px)').matches)
  useEffect(() => {
    const mq = matchMedia('(max-width: 1180px)'), f = () => setN(mq.matches)
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [])
  return n
}
const MAX_IMAGES = 6
// What was typed survives a look at another tab or another conversation (the composer unmounts there).
const drafts = new Map<string, { text: string; pics: Pending[] }>()
export const hasDraft = (key: string) => !!drafts.get(key)?.text.trim() || !!drafts.get(key)?.pics.length
export const draftText = (key: string) => drafts.get(key)?.text.trim() ?? ''

export type Target = { kind: 'pet' | 'room'; id: string }
/** @name picker: the members of a group, without the user. */
export interface Member { id: string; name: string }

// "@abc" right before the caret (half or full width @, as Chinese keyboards type it)
const mentionAt = (text: string, caret: number) => {
  const m = text.slice(0, caret).match(/(^|[\s，。,.!?！？])[@＠]([^\s@＠]{0,24})$/)
  return m ? { start: caret - m[2].length - 1, q: m[2] } : null
}

export function Composer({ target, busy, dropped, onDroppedTaken, members, name }: {
  target: Target; busy: boolean; dropped: File[]; onDroppedTaken: () => void; members?: Member[]; name: string
}) {
  const key = convKey(target)
  const room = target.kind === 'room'
  const profile = useStore(s => room ? null : s.profile)
  const replyTo = useStore(s => room ? s.roomState[target.id]?.replyTo ?? '' : s.per[target.id]?.replyTo ?? '')
  const replyRoomMsg = useStore(s => room && replyTo ? s.roomState[target.id]?.messages.find(m => m.id === replyTo) : undefined)
  const replyPetMsg = useStore(s => !room && replyTo ? s.per[target.id]?.messages.find(m => m.id === replyTo) : undefined)
  const clearReply = () => room ? setRoom(target.id, { replyTo: '' }) : setPet(target.id, { replyTo: '' })
  const [text, setText] = useState(() => drafts.get(key)?.text ?? '')
  const [pics, setPics] = useState<Pending[]>(() => drafts.get(key)?.pics ?? [])
  const [preparing, setPreparing] = useState(0)
  const [stickers, setStickers] = useState(false)
  const [tray, setTray] = useState(false)
  const [go, setGo] = useState(false)
  const [feed, setFeed] = useState(false) // 喂她: the food and gift tray (one-to-one chats only)
  const [mention, setMention] = useState<{ start: number; q: string; i: number } | null>(null)
  const narrow = useNarrow()
  const hasStickers = true
  const ta = useRef<HTMLTextAreaElement>(null)
  const lastSize = useRef({ h: '', ov: '' })
  const fileIn = useRef<HTMLInputElement>(null)
  const camIn = useRef<HTMLInputElement>(null)
  const typingSent = useRef(0)
  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const sendTyping = (active: boolean) => (room ? api.roomTyping(target.id, active) : api.typing(active, target.id)).catch(() => {})
  const signalTyping = (active: boolean) => {
    clearTimeout(typingTimer.current)
    if (active) {
      if (Date.now() - typingSent.current > 3000) { typingSent.current = Date.now(); void sendTyping(true) }
      typingTimer.current = setTimeout(() => signalTyping(false), 4000)
    } else if (typingSent.current) {
      typingSent.current = 0
      void sendTyping(false)
    }
  }

  const addFiles = async (files: File[]) => {
    const media = files.filter(f => f.type.startsWith('image/') || isVideoFile(f))
    if (!media.length) return
    const space = Math.max(0, MAX_IMAGES - pics.length - preparing)
    if (media.length > space) toast(t('一次最多发 {n} 个图片或视频', { n: MAX_IMAGES }), 'error')
    setPreparing(n => n + Math.min(space, media.length))
    for (const f of media.slice(0, space)) {
      try {
        if (isVideoFile(f)) {
          const v = await prepareVideo(f, file => api.videoStoryboard(file))
          setPics(p => p.length >= MAX_IMAGES ? p : [...p, { id: ++pid, blob: v.blob, url: URL.createObjectURL(v.blob), video: { name: v.name, duration: v.duration, frames: v.frames, cols: v.cols, rows: v.rows } }])
        } else {
          const blob = await prepareImage(f)
          setPics(p => p.length >= MAX_IMAGES ? p : [...p, { id: ++pid, blob, url: URL.createObjectURL(blob) }])
        }
      } catch (e) { toast(errText(e), 'error') }
      setPreparing(n => n - 1)
    }
  }

  const closeAll = () => { setGo(false); setStickers(false); setTray(false); setFeed(false) }
  const panel = go || stickers || tray || feed
  useEffect(() => { if (panel) return onBack(closeAll) }, [panel])

  useEffect(() => { // Esc closes whichever panel is open
    if (!panel) return
    const f = (e: KeyboardEvent) => { if (e.key === 'Escape') closeAll() }
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [panel])

  useEffect(() => {
    if (dropped.length) { void addFiles(dropped); onDroppedTaken() }
  }, [dropped])

  useEffect(() => { drafts.set(key, { text, pics }) }, [text, pics, key])
  useEffect(() => () => signalTyping(false), [])
  // answering a message puts the cursor in the box
  useEffect(() => { if (replyTo && !coarsePointer()) ta.current?.focus() }, [replyTo])

  // grow with the text, up to a limit (useLayoutEffect avoids any 1-frame collapse flash before paint)
  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    if (!text) {
      if (lastSize.current.h !== '44px') {
        el.style.height = '44px'
        lastSize.current.h = '44px'
      }
      if (lastSize.current.ov !== 'hidden') {
        el.style.overflowY = 'hidden'
        lastSize.current.ov = 'hidden'
      }
      return
    }
    el.style.height = 'auto'
    // scrollHeight leaves out the border: without it the box is 2px short and shows a scrollbar for one line (Windows)
    const want = el.scrollHeight + el.offsetHeight - el.clientHeight
    const max = Math.round(window.innerHeight * 0.35)
    const nextH = Math.max(44, Math.min(want, max)) + 'px'
    const nextOv = want > max + 1 ? 'auto' : 'hidden'
    el.style.height = nextH
    lastSize.current.h = nextH
    if (lastSize.current.ov !== nextOv) {
      el.style.overflowY = nextOv
      lastSize.current.ov = nextOv
    }
  }, [text])

  const found = mention && members ? members.filter(m => m.name.toLowerCase().includes(mention.q.toLowerCase())).slice(0, 8) : []
  const showMention = !!mention && found.length > 0
  const pick = (m: Member) => {
    if (!mention) return
    const el = ta.current!
    const caret = el.selectionStart ?? text.length
    const next = text.slice(0, mention.start) + '@' + m.name + ' ' + text.slice(caret)
    const at = mention.start + m.name.length + 2
    setText(next); setMention(null)
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at, at) })
  }
  const lookForMention = (el: HTMLTextAreaElement) => {
    if (!members?.length) return
    const m = mentionAt(el.value, el.selectionStart ?? el.value.length)
    setMention(m ? { ...m, i: 0 } : null)
  }

  const canSend = (text.trim() || pics.length) && !preparing
  const send = () => {
    if (!canSend) return
    const videoNotes = pics
      .filter((p): p is Pending & { video: NonNullable<Pending['video']> } => !!p.video)
      .map(p => {
        const v = p.video
        const dur = v.duration > 0 ? `，时长 ${formatDuration(v.duration)}` : '' // i18n-ok: model note
        const grid = v.frames > 1
          ? `已按时间顺序从 8%～92% 抽取 ${v.frames} 帧拼成 ${v.cols}×${v.rows} 分镜图（左上角标有时间点，从左到右、从上到下推进）` // i18n-ok: model note
          : '已截取视频中段单帧画面' // i18n-ok: model note
        return `[本地视频：${v.name}${dur}，${grid}；只能看到画面，听不到声音]` // i18n-ok: model note
      })
    const body = [text.trim(), ...videoNotes].filter(Boolean).join('\n')
    if (room) sendRoom(target.id, body, pics.map(p => p.blob))
    else sendMessage(body, pics.map(p => p.blob))
    setText('')
    setPics([])
    setMention(null)
    signalTyping(false)
    if (!coarsePointer()) ta.current?.focus()
  }

  const sendSticker = (id: string, label: string) => {
    closeAll()
    // stickers travel as text the pets can read, with the picture id beside it (a fixed marker for the model) i18n-ok
    const text = `[表情：${label}]` // i18n-ok: the marker pets read, same in every language
    if (room) sendRoom(target.id, text, [], id)
    else sendMessage(text, [], id)
  }

  const hasReply = !!(replyRoomMsg || replyPetMsg)
  const replyName = replyRoomMsg
    ? (replyRoomMsg.from === 'user' ? t('你') : replyRoomMsg.from === 'system' ? '' : petName(profileOf(replyRoomMsg.from)))
    : replyPetMsg
      ? (replyPetMsg.role === 'user' ? t('你') : petName(profile))
      : ''
  const replyPreview = replyRoomMsg
    ? (replyRoomMsg.text || (replyRoomMsg.sticker ? t('[表情]') : t('[图片]')))
    : replyPetMsg
      ? (replyPetMsg.care
          ? (replyPetMsg.care.kind === 'gift' ? t('送她：{what}', { what: replyPetMsg.care.name }) : t('给她：{what}', { what: replyPetMsg.care.name }))
          : (replyPetMsg.text || (replyPetMsg.sticker ? t('[表情]') : t('[图片]'))))
      : ''
  const stop = () => void (room ? stopRoom(target.id) : stopPet())
  const toggleTray = () => {
    const next = !tray
    setStickers(false)
    setGo(false)
    setFeed(false)
    if (next && document.activeElement === ta.current) {
      ta.current?.blur()
      requestAnimationFrame(() => setTray(true))
    } else {
      setTray(next)
    }
  }

  return (
    <div className="composer-wrap" onMouseDown={readVisible}>
      {go && !room && <GoMenu onClose={() => setGo(false)} />}
      {feed && !room && (
        <div className="popover care-pop" role="dialog" aria-label={t('喂她')}>
          <CareTray petId={target.id} mode="chat" autoFocus onDone={() => { setFeed(false); if (!coarsePointer()) ta.current?.focus() }} />
        </div>
      )}
      {stickers && (
        <StickerPopover profile={profile} hasStickers={hasStickers} onSend={sendSticker} />
      )}
      {showMention && (
        <ul className="popover mention-list" role="listbox" id={'mention-' + key} aria-label={t('提到谁')}>
          {found.map((m, i) => (
            <li key={m.id} role="option" id={`mention-${key}-${i}`} aria-selected={i === mention!.i} className="mention-opt"
              onMouseDown={e => { e.preventDefault(); pick(m) }}>
              <Avatar profile={profileOf(m.id)} size={26} />
              <span>{m.name}</span>
            </li>
          ))}
        </ul>
      )}
      {hasReply && (
        <div className="reply-strip">
          <Icon name="reply" size={16} />
          <span className="reply-strip-text"><b>{t('回复 {name}', { name: replyName })}</b><span>{replyPreview}</span></span>
          <button type="button" className="icon-btn" aria-label={t('不回复这条了')} onClick={clearReply}><Icon name="close" size={16} /></button>
        </div>
      )}
      {(pics.length > 0 || preparing > 0) && (
        <ul className="attach-row" aria-label={t('要发的图片')}>
          {pics.map(p => (
            <li key={p.id} className="attach">
              <img src={p.url} alt="" />
              {p.video && <span className="attach-badge">▶ {p.video.duration > 0 ? formatDuration(p.video.duration) : `${p.video.frames}f`}</span>}
              <button type="button" className="attach-x" aria-label={p.video ? t('去掉这个视频') : t('去掉这张图片')}
                onClick={() => { URL.revokeObjectURL(p.url); setPics(ps => ps.filter(x => x.id !== p.id)) }}>
                <Icon name="close" size={16} />
              </button>
            </li>
          ))}
          {preparing > 0 && <li className="attach loading" role="status" aria-label={t('图片处理中')}><span className="spinner" /></li>}
        </ul>
      )}
      <form className="composer" onSubmit={e => { e.preventDefault(); send() }}>
        {narrow ? (
          <div className="composer-tools">
            <button type="button" className={'icon-btn plus' + (tray ? ' on' : '')} aria-label={room ? t('发图片或表情') : t('发图片、表情，或者让她去做点什么')} aria-expanded={tray}
              onMouseDown={e => e.preventDefault()}
              onClick={toggleTray}><Icon name="plus" size={22} /></button>
          </div>
        ) : (
          <div className="composer-tools">
            <button type="button" className="icon-btn" aria-label={t('发图片或视频')} title={t('发图片或视频')} onClick={() => fileIn.current?.click()}><Icon name="image" size={22} /></button>
            <button type="button" className={'icon-btn' + (stickers ? ' on' : '')} aria-label={t('发表情')} aria-expanded={stickers} title={t('发表情')} onClick={() => { setGo(false); setFeed(false); setStickers(!stickers) }}><Icon name="smile" size={22} /></button>
            {!room && <button type="button" className={'icon-btn feed-btn' + (feed ? ' on' : '')} aria-expanded={feed} title={t('给她吃的、喝的，或者送她礼物')} onClick={() => { setStickers(false); setGo(false); setFeed(!feed) }}><FeedIcon size={20} />{t('喂她')}</button>}
            {!room && <button type="button" className={'icon-btn go-btn' + (go ? ' on' : '')} aria-expanded={go} title={t('让她去刷抖音、逛 B 站…')} onClick={() => { setStickers(false); setFeed(false); setGo(!go) }}><Icon name="compass" size={20} />{t('让她去…')}</button>}
          </div>
        )}
        <label className="sr-only" htmlFor={'composer-' + key}>{room ? t('在「{name}」里说话', { name }) : t('给{name}发消息', { name })}</label>
        <textarea id={'composer-' + key} ref={ta} rows={1} value={text}
          placeholder={narrow ? t('说点什么…') : room ? t('在群里说点什么，@ 可以叫某一个…') : t('跟{name}说点什么…', { name })}
          enterKeyHint={coarsePointer() ? 'enter' : 'send'}
          role={members?.length ? 'combobox' : undefined} aria-expanded={members?.length ? showMention : undefined}
          aria-controls={showMention ? 'mention-' + key : undefined} aria-activedescendant={showMention ? `mention-${key}-${mention!.i}` : undefined}
          aria-autocomplete={members?.length ? 'list' : undefined}
          onChange={e => { setText(e.target.value); signalTyping(e.target.value.length > 0); lookForMention(e.target) }}
          onSelect={e => { if (mention) lookForMention(e.currentTarget) }}
          onBlur={() => { signalTyping(false); setMention(null) }}
          onFocus={() => { closeAll(); readVisible() }}
          onClick={readVisible}
          onPaste={e => {
            const files = [...e.clipboardData.files]
            if (files.some(f => f.type.startsWith('image/') || isVideoFile(f))) { e.preventDefault(); void addFiles(files) }
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return // the IME is still choosing characters
            if (showMention) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                const d = e.key === 'ArrowDown' ? 1 : -1
                setMention(m => m && { ...m, i: (m.i + d + found.length) % found.length })
                return
              }
              if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(found[mention!.i] ?? found[0]); return }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMention(null); return }
            }
            if (e.key === 'Escape' && replyTo) { clearReply(); return }
            if (e.key !== 'Enter' || e.shiftKey) return
            if (coarsePointer()) return // on phones Enter makes a new line; the button sends
            e.preventDefault(); send()
          }} />
        {busy && (
          <button type="button" className="stop-btn" onClick={stop} aria-label={room ? t('让他们停下') : t('让她停下')}>
            <Icon name="stop" size={18} /><span>{t('停下')}</span>
          </button>
        )}
        <button type="submit" className="send-btn" disabled={!canSend} aria-label={t('发送')}><Icon name="send" size={22} /></button>
        <input ref={fileIn} type="file" accept="image/*,video/*,.mkv,.mov,.mp4,.webm" multiple hidden onChange={e => { void addFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
        <input ref={camIn} type="file" accept="image/*" capture="environment" hidden onChange={e => { void addFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
      </form>
      {narrow && (
        <div className={'tray-drawer' + (tray ? ' open' : '')} aria-hidden={!tray}>
          <div className="tray-drawer-inner">
            <div className={'tray' + (room ? ' three' : ' five')}>
              <button type="button" className="tray-btn" tabIndex={tray ? 0 : -1} onClick={() => { setTray(false); fileIn.current?.click() }}><Icon name="image" size={24} />{t('相册')}</button>
              <button type="button" className="tray-btn" tabIndex={tray ? 0 : -1} onClick={() => { setTray(false); camIn.current?.click() }}><Icon name="camera" size={24} />{t('拍照')}</button>
              <button type="button" className={'tray-btn' + (stickers ? ' on' : '')} tabIndex={tray ? 0 : -1} aria-expanded={stickers} onClick={() => { setGo(false); setFeed(false); setStickers(!stickers) }}><Icon name="smile" size={24} />{t('表情')}</button>
              {!room && <button type="button" className={'tray-btn' + (feed ? ' on' : '')} tabIndex={tray ? 0 : -1} aria-expanded={feed} onClick={() => { setGo(false); setStickers(false); setFeed(!feed) }}><FeedIcon size={24} />{t('喂她')}</button>}
              {!room && <button type="button" className={'tray-btn' + (go ? ' on' : '')} tabIndex={tray ? 0 : -1} aria-expanded={go} onClick={() => { setStickers(false); setFeed(false); setGo(!go) }}><Icon name="compass" size={24} />{t('让她去…')}</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}


function cleanStickerLabel(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim()
  const clipped = [...base].slice(0, 20).join('').trim()
  return clipped || t('自定义表情')
}

function StickerPopover({ profile, hasStickers, onSend }: {
  profile: PetProfile | null; hasStickers: boolean; onSend: (id: string, label: string) => void
}) {
  const customStickers = useStore(s => s.customStickers)
  const [tab, setTab] = useState<'default' | 'custom'>('default')
  const [managing, setManaging] = useState(false)
  const [draft, setDraft] = useState<{ file: File; url: string; label: string } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null)
  const [busyId, setBusyId] = useState('')
  const stickerIn = useRef<HTMLInputElement>(null)
  const draftUrlRef = useRef('')
  const renameLock = useRef(false)

  useEffect(() => {
    draftUrlRef.current = draft?.url ?? ''
  }, [draft?.url])
  useEffect(() => () => {
    if (draftUrlRef.current) URL.revokeObjectURL(draftUrlRef.current)
  }, [])
  useEffect(() => {
    if (customStickers.length === 0 && managing) {
      setManaging(false)
      setEditing(null)
    }
  }, [customStickers.length, managing])

  const clearDraft = () => {
    setDraft(d => {
      if (d) URL.revokeObjectURL(d.url)
      return null
    })
  }

  const onPickFiles = async (picked: File[]) => {
    const imgs = picked.filter(f => f.type.startsWith('image/'))
    if (!imgs.length) return
    setTab('custom')
    setManaging(false)
    setEditing(null)
    if (imgs.length === 1) {
      clearDraft()
      const file = imgs[0]
      setDraft({ file, url: URL.createObjectURL(file), label: cleanStickerLabel(file.name) })
      return
    }
    clearDraft()
    const batch = imgs.slice(0, 20)
    setUploading(true)
    setProgress({ done: 0, total: batch.length })
    let added = 0
    for (let i = 0; i < batch.length; i++) {
      const f = batch[i]
      try {
        const blob = await prepareImage(f)
        const ref = await api.upload(blob)
        await addCustomSticker(ref.id, cleanStickerLabel(f.name))
        added++
      } catch (e) {
        toast(errText(e), 'error')
      }
      setProgress({ done: i + 1, total: batch.length })
    }
    setUploading(false)
    setProgress(null)
    if (added > 0) toast(t('已添加 {n} 个表情', { n: added }))
  }

  const saveDraft = async () => {
    if (!draft || uploading) return
    const label = [...draft.label.trim()].slice(0, 20).join('').trim() || t('自定义表情')
    setUploading(true)
    try {
      const blob = await prepareImage(draft.file)
      const ref = await api.upload(blob)
      await addCustomSticker(ref.id, label)
      clearDraft()
      setTab('custom')
      toast(t('表情包已添加'))
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setUploading(false)
    }
  }

  const saveRename = async () => {
    if (!editing || renameLock.current) return
    const { id, label: raw } = editing
    const label = [...raw.trim()].slice(0, 20).join('').trim()
    const cur = customStickers.find(x => x.id === id)
    setEditing(null)
    if (!label || !cur || label === cur.label) return
    renameLock.current = true
    setBusyId(id)
    try {
      await renameCustomSticker(id, label)
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setBusyId('')
      renameLock.current = false
    }
  }

  const removeSticker = async (id: string) => {
    if (busyId) return
    setBusyId(id)
    try {
      await deleteCustomSticker(id)
      if (editing?.id === id) setEditing(null)
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setBusyId('')
    }
  }

  return (
    <div className="popover sticker-pop" role="dialog" aria-label={t('选一个表情')}>
      <div className="sticker-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'default'}
          className={'sticker-tab' + (tab === 'default' ? ' on' : '')}
          onClick={() => { setTab('default'); setManaging(false); setEditing(null) }}>
          {t('默认表情')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'custom'}
          className={'sticker-tab' + (tab === 'custom' ? ' on' : '')}
          onClick={() => setTab('custom')}>
          <span>{t('自定义表情')}</span>
          {customStickers.length > 0 && <span className="sticker-count">{customStickers.length}</span>}
        </button>
        <div className="sticker-tab-actions">
          <button type="button" className="sticker-act" disabled={uploading}
            aria-label={t('添加表情')} title={t('添加表情')}
            onClick={() => stickerIn.current?.click()}>
            <Icon name="plus" size={14} /><span>{t('添加表情')}</span>
          </button>
          {tab === 'custom' && customStickers.length > 0 && (
            <button type="button" className={'sticker-act' + (managing ? ' on' : '')}
              onClick={() => { setManaging(m => !m); setEditing(null) }}>
              {managing ? t('完成') : t('管理')}
            </button>
          )}
        </div>
        <input ref={stickerIn} type="file" accept="image/*" multiple hidden
          onChange={e => { void onPickFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
      </div>

      {tab === 'default' ? (
        <div className={'sticker-grid' + (hasStickers ? '' : ' words')}>
          {STICKERS.map(([id, label]) => (
            <button type="button" key={id} className="sticker-btn" onClick={() => onSend(id, label)} aria-label={t(label)}>
              {hasStickers && <img src={stickerUrl(id, profile)} alt="" width={64} height={64} loading="lazy" />}
              <span>{t(label)}</span>
            </button>
          ))}
        </div>
      ) : (
        <>
          {progress && (
            <div className="sticker-progress" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>{t('上传中（{done}/{total}）…', progress)}</span>
            </div>
          )}
          {draft && (
            <form className="sticker-add-form" onSubmit={e => { e.preventDefault(); void saveDraft() }}>
              <img src={draft.url} alt="" />
              <input
                type="text"
                maxLength={20}
                value={draft.label}
                placeholder={t('给表情起个名字')}
                aria-label={t('给表情起个名字')}
                autoFocus
                disabled={uploading}
                onChange={e => setDraft(d => d ? { ...d, label: e.target.value } : null)}
                onKeyDown={e => {
                  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); clearDraft() }
                }}
              />
              <div className="sticker-add-actions">
                <button type="submit" className="btn small primary" disabled={uploading || !draft.label.trim()}>
                  {uploading ? t('上传中…') : t('保存')}
                </button>
                <button type="button" className="btn small" disabled={uploading} onClick={clearDraft}>
                  {t('取消')}
                </button>
              </div>
            </form>
          )}
          {customStickers.length === 0 && !draft && !uploading ? (
            <div className="sticker-empty">
              <p>{t('还没有自定义表情，点「添加表情」传图片就能用')}</p>
              <button type="button" className="btn small primary" onClick={() => stickerIn.current?.click()}>
                <Icon name="plus" size={16} />{t('添加表情')}
              </button>
            </div>
          ) : (
            <div className="sticker-grid">
              {customStickers.map(cs => managing ? (
                <div key={cs.id} className="sticker-tile managing">
                  <img src={resolveAssetUrl(cs.url)} alt={cs.label} width={64} height={64} loading="lazy" />
                  {editing?.id === cs.id ? (
                    <form className="sticker-rename" onSubmit={e => { e.preventDefault(); void saveRename() }}>
                      <input
                        type="text"
                        maxLength={20}
                        value={editing.label}
                        autoFocus
                        disabled={busyId === cs.id}
                        aria-label={t('给表情起个名字')}
                        onChange={e => setEditing({ id: cs.id, label: e.target.value })}
                        onKeyDown={e => {
                          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(null) }
                        }}
                        onBlur={() => void saveRename()}
                      />
                    </form>
                  ) : (
                    <span title={cs.label}>{cs.label}</span>
                  )}
                  <div className="sticker-tile-ops">
                    <button type="button" aria-label={t('重命名')} title={t('重命名')} disabled={busyId === cs.id}
                      onClick={() => setEditing({ id: cs.id, label: cs.label })}>
                      <Icon name="edit" size={12} />
                    </button>
                    <button type="button" className="del" aria-label={t('删除')} title={t('删除')} disabled={busyId === cs.id}
                      onClick={() => void removeSticker(cs.id)}>
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" key={cs.id} className="sticker-btn custom" onClick={() => onSend(cs.id, cs.label)} aria-label={cs.label} title={cs.label}>
                  <img src={resolveAssetUrl(cs.url)} alt={cs.label} width={64} height={64} loading="lazy" />
                  <span>{cs.label}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** A bowl with steam: 喂她 (food, drinks and gifts). Same stroke style as icons.tsx. */
function FeedIcon({ size }: { size: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 12h17a8.5 8.5 0 0 1-17 0Z" /><path d="M8.5 20.2h7" /><path d="M9 8.5c-.8-1 .8-2-0-3.2M12.5 8.5c-.8-1 .8-2 0-3.2M16 8.5c-.8-1 .8-2 0-3.2" />
    </svg>
  )
}
