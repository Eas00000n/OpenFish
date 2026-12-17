import { useEffect, useRef, useState } from 'react'
import { api } from '../api.ts'
import { sendMessage, stopPet, toast, errText, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { GoMenu } from './Activity.tsx'
import { onBack } from '../back.ts'
import { coarsePointer, isWhale, petName, prepareImage, STICKERS, stickerUrl } from '../util.ts'

interface Pending { id: number; blob: Blob; url: string }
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
// What was typed survives a look at another tab (the composer unmounts there).
const draft: { text: string; pics: Pending[] } = { text: '', pics: [] }

export function Composer({ busy, dropped, onDroppedTaken }: { busy: boolean; dropped: File[]; onDroppedTaken: () => void }) {
  const profile = useStore(s => s.profile)
  const [text, setText] = useState(draft.text)
  const [pics, setPics] = useState<Pending[]>(draft.pics)
  const [preparing, setPreparing] = useState(0)
  const [stickers, setStickers] = useState(false)
  const [tray, setTray] = useState(false)
  const [go, setGo] = useState(false)
  const narrow = useNarrow()
  const whale = isWhale(profile)
  const ta = useRef<HTMLTextAreaElement>(null)
  const fileIn = useRef<HTMLInputElement>(null)
  const camIn = useRef<HTMLInputElement>(null)
  const typingSent = useRef(0)
  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const signalTyping = (active: boolean) => {
    clearTimeout(typingTimer.current)
    if (active) {
      if (Date.now() - typingSent.current > 3000) { typingSent.current = Date.now(); api.typing(true).catch(() => {}) }
      typingTimer.current = setTimeout(() => signalTyping(false), 4000)
    } else if (typingSent.current) {
      typingSent.current = 0
      api.typing(false).catch(() => {})
    }
  }

  const addFiles = async (files: File[]) => {
    const imgs = files.filter(f => f.type.startsWith('image/'))
    if (!imgs.length) return
    const room = Math.max(0, MAX_IMAGES - pics.length - preparing)
    if (imgs.length > room) toast(`一次最多发 ${MAX_IMAGES} 张图片`, 'error')
    setPreparing(n => n + Math.min(room, imgs.length))
    for (const f of imgs.slice(0, room)) {
      try {
        const blob = await prepareImage(f)
        setPics(p => p.length >= MAX_IMAGES ? p : [...p, { id: ++pid, blob, url: URL.createObjectURL(blob) }])
      } catch (e) { toast(errText(e), 'error') }
      setPreparing(n => n - 1)
    }
  }

  const panel = go || stickers || tray
  useEffect(() => { if (panel) return onBack(() => { setGo(false); setStickers(false); setTray(false) }) }, [panel])

  useEffect(() => { // Esc closes whichever panel is open
    if (!go && !stickers && !tray) return
    const f = (e: KeyboardEvent) => { if (e.key === 'Escape') { setGo(false); setStickers(false); setTray(false) } }
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [go, stickers, tray])

  useEffect(() => {
    if (dropped.length) { void addFiles(dropped); onDroppedTaken() }
  }, [dropped])

  useEffect(() => { draft.text = text; draft.pics = pics }, [text, pics])

  // grow with the text, up to a limit
  useEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.35) + 'px'
  }, [text])

  const canSend = (text.trim() || pics.length) && !preparing
  const send = () => {
    if (!canSend) return
    sendMessage(text.trim(), pics.map(p => p.blob))
    setText('')
    setPics([])
    signalTyping(false)
    if (!coarsePointer()) ta.current?.focus()
  }

  const sendSticker = (id: string, name: string) => {
    setStickers(false)
    setGo(false)
    setTray(false)
    sendMessage(`[表情：${name}]`, [], id)
  }

  return (
    <div className="composer-wrap">
      {go && <GoMenu onClose={() => setGo(false)} />}
      {stickers && (
        <div className="popover" role="dialog" aria-label="选一个表情">
          <div className={'sticker-grid' + (whale ? '' : ' words')}>
            {STICKERS.map(([id, name]) => (
              <button type="button" key={id} className="sticker-btn" onClick={() => sendSticker(id, name)} aria-label={name}>
                {whale && <img src={stickerUrl(id)} alt="" width={64} height={64} loading="lazy" />}
                <span>{name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {(pics.length > 0 || preparing > 0) && (
        <ul className="attach-row" aria-label="要发的图片">
          {pics.map(p => (
            <li key={p.id} className="attach">
              <img src={p.url} alt="" />
              <button type="button" className="attach-x" aria-label="去掉这张图片"
                onClick={() => { URL.revokeObjectURL(p.url); setPics(ps => ps.filter(x => x.id !== p.id)) }}>
                <Icon name="close" size={16} />
              </button>
            </li>
          ))}
          {preparing > 0 && <li className="attach loading" role="status" aria-label="图片处理中"><span className="spinner" /></li>}
        </ul>
      )}
      {narrow && tray && (
        <div className="tray">
          <button type="button" className="tray-btn" onClick={() => { setTray(false); fileIn.current?.click() }}><Icon name="image" size={24} />相册</button>
          <button type="button" className="tray-btn" onClick={() => { setTray(false); camIn.current?.click() }}><Icon name="camera" size={24} />拍照</button>
          <button type="button" className={'tray-btn' + (stickers ? ' on' : '')} aria-expanded={stickers} onClick={() => { setGo(false); setStickers(!stickers) }}><Icon name="smile" size={24} />表情</button>
          <button type="button" className={'tray-btn' + (go ? ' on' : '')} aria-expanded={go} onClick={() => { setStickers(false); setGo(!go) }}><Icon name="compass" size={24} />让她去…</button>
        </div>
      )}
      <form className="composer" onSubmit={e => { e.preventDefault(); send() }}>
        {narrow ? (
          <div className="composer-tools">
            <button type="button" className={'icon-btn plus' + (tray ? ' on' : '')} aria-label="发图片、表情，或者让她去做点什么" aria-expanded={tray}
              onClick={() => { setTray(!tray); setStickers(false); setGo(false) }}><Icon name={tray ? 'close' : 'plus'} size={22} /></button>
          </div>
        ) : (
          <div className="composer-tools">
            <button type="button" className="icon-btn" aria-label="发图片" title="发图片" onClick={() => fileIn.current?.click()}><Icon name="image" size={22} /></button>
            <button type="button" className={'icon-btn' + (stickers ? ' on' : '')} aria-label="发表情" aria-expanded={stickers} title="发表情" onClick={() => { setGo(false); setStickers(!stickers) }}><Icon name="smile" size={22} /></button>
            <button type="button" className={'icon-btn go-btn' + (go ? ' on' : '')} aria-expanded={go} title="让她去刷抖音、逛 B 站…" onClick={() => { setStickers(false); setGo(!go) }}><Icon name="compass" size={20} />让她去…</button>
          </div>
        )}
        <label className="sr-only" htmlFor="composer-input">给{petName(profile)}发消息</label>
        <textarea id="composer-input" ref={ta} rows={1} value={text} placeholder={narrow ? '说点什么…' : `跟${petName(profile)}说点什么…`}
          enterKeyHint={coarsePointer() ? 'enter' : 'send'}
          onChange={e => { setText(e.target.value); signalTyping(e.target.value.length > 0) }}
          onBlur={() => signalTyping(false)}
          onFocus={() => { setStickers(false); setTray(false); setGo(false) }}
          onPaste={e => {
            const files = [...e.clipboardData.files]
            if (files.some(f => f.type.startsWith('image/'))) { e.preventDefault(); void addFiles(files) }
          }}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
            if (coarsePointer()) return // on phones Enter makes a new line; the button sends
            e.preventDefault(); send()
          }} />
        {busy && (
          <button type="button" className="stop-btn" onClick={() => void stopPet()} aria-label="让她停下">
            <Icon name="stop" size={18} /><span>停下</span>
          </button>
        )}
        <button type="submit" className="send-btn" disabled={!canSend} aria-label="发送"><Icon name="send" size={22} /></button>
        <input ref={fileIn} type="file" accept="image/*" multiple hidden onChange={e => { void addFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
        <input ref={camIn} type="file" accept="image/*" capture="environment" hidden onChange={e => { void addFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
      </form>
    </div>
  )
}
