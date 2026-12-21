import { useEffect, useRef, useState } from 'react'
import { api, type AvatarOption } from '../api.ts'
import { errText, set, setProfile, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { isHakimi, isUrl } from '../util.ts'
import { Dialog } from './Viewer.tsx'
import { t } from '../i18n.ts'

export type AvatarChoice = { id: string; url: string; character?: 'whale' | 'hakimi' } | { fileId: string; url: string } | { emoji: string; url: string }
const EMOJI = ['🐱', '🐶', '🐰', '🦊', '🐼', '🐧', '🐻', '🐹', '🦖', '🐸', '🐙', '🦄', '🐳', '🍄', '🐤', '🦦']

/** Ready-made pictures, an own photo (cropped round), or an emoji for other creatures. */
export function AvatarChooser({ value, onPick, emoji, character = 'whale' }: { value: string; onPick: (c: AvatarChoice) => void; emoji?: boolean; character?: 'whale' | 'hakimi' }) {
  const [list, setList] = useState<AvatarOption[] | null>(null)
  const [err, setErr] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [own, setOwn] = useState('')
  const fileIn = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let stale = false
    setList(null)
    setErr('')
    api.avatars(character).then(d => { if (!stale) setList(d) }).catch(e => { if (!stale) { setErr(errText(e)); setList([]) } })
    return () => { stale = true }
  }, [character])

  if (file) return <Cropper file={file} onCancel={() => setFile(null)} onDone={c => { setFile(null); onPick(c) }} />
  const pics = list ?? []
  const same = (p: AvatarOption) => p.url === value || (p.id === 'classic' && (value === '/art/avatar.webp' || value === '/art/hakimi/avatar.webp'))
  const current = isUrl(value) && list && !pics.some(same) ? value : ''
  return (
    <div>
      <div className="dlg-section">
        <h3>{t('选一个')}</h3>
        {!list && <div className="state" role="status"><span className="spinner" />{t('正在拿头像…')}</div>}
        {err && <p className="hint">{err}</p>}
        <div className="av-grid" role="radiogroup" aria-label={t('头像')}>
          {current && <AvOpt url={current} name={t('现在用的')} on onClick={() => {}} />}
          {pics.map(p => <AvOpt key={p.id} url={p.url} name={p.name} on={same(p)} onClick={() => onPick({ id: p.id, url: p.url, character })} />)}
          <button type="button" className="av-upload" onClick={() => fileIn.current?.click()}>
            <span style={{ display: 'grid', justifyItems: 'center', gap: 2 }}><Icon name="upload" size={22} />{t('自己的图')}</span>
          </button>
        </div>
        <input ref={fileIn} type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; if (f) setFile(f); e.target.value = '' }} />
      </div>
      {emoji && (
        <div className="dlg-section">
          <h3>{t('或者用一个 emoji')}</h3>
          <div className="emoji-row">
            {EMOJI.map(e => (
              <button key={e} type="button" className={'emoji-btn' + (value === e ? ' on' : '')} aria-pressed={value === e} onClick={() => onPick({ emoji: e, url: '' })}>{e}</button>
            ))}
            <input className="emoji-btn" style={{ width: 96, fontSize: '1rem' }} value={own} maxLength={4} placeholder={t('别的')} aria-label={t('自己输入一个 emoji')}
              onChange={e => setOwn(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && own.trim()) onPick({ emoji: own.trim(), url: '' }) }} />
          </div>
        </div>
      )}
    </div>
  )
}

const AvOpt = ({ url, name, on, onClick }: { url: string; name: string; on: boolean; onClick: () => void }) => (
  <button type="button" role="radio" aria-checked={on} className={'av-opt' + (on ? ' on' : '')} onClick={onClick} title={name} aria-label={name}>
    <img src={url} alt="" loading="lazy" width={76} height={76} />
    {on && <span className="av-check"><Icon name="check" size={14} /></span>}
  </button>
)

const BOX = 260, OUT = 512

function Cropper({ file, onCancel, onDone }: { file: File; onCancel: () => void; onDone: (c: AvatarChoice) => void }) {
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  const [zoom, setZoom] = useState(1)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [busy, setBusy] = useState(false)
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  const url = useRef('')
  useEffect(() => {
    url.current = URL.createObjectURL(file)
    const i = new Image()
    i.onload = () => {
      setImg(i)
      const s = BOX / Math.min(i.width, i.height)
      setPos({ x: (BOX - i.width * s) / 2, y: (BOX - i.height * s) / 2 })
    }
    i.onerror = () => { toast(t('这张图片打不开，换一张试试'), 'error'); onCancel() }
    i.src = url.current
    return () => URL.revokeObjectURL(url.current)
  }, [file])
  if (!img) return <div className="state" role="status"><span className="spinner" />{t('正在打开图片…')}</div>
  const base = BOX / Math.min(img.width, img.height)
  const scale = base * zoom
  const clampWith = (x: number, y: number, s: number) => ({ x: Math.min(0, Math.max(BOX - img.width * s, x)), y: Math.min(0, Math.max(BOX - img.height * s, y)) })
  const clamp = (x: number, y: number) => clampWith(x, y, scale)
  const setZ = (z: number) => {
    const c = BOX / 2, k = z / zoom // zoom around the centre
    setZoom(z); setPos(p => clampWith(c - (c - p.x) * k, c - (c - p.y) * k, base * z))
  }
  const save = async () => {
    setBusy(true)
    try {
      const c = document.createElement('canvas')
      c.width = c.height = OUT
      const g = c.getContext('2d')!
      const k = OUT / BOX
      g.drawImage(img, pos.x * k, pos.y * k, img.width * scale * k, img.height * scale * k)
      const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/webp', 0.9)) ?? await new Promise<Blob | null>(r => c.toBlob(r, 'image/png'))
      if (!blob) throw new Error(t('图片处理失败'))
      const ref = await api.upload(blob)
      onDone({ fileId: ref.id, url: ref.url })
    } catch (e) { toast(errText(e), 'error') }
    setBusy(false)
  }
  return (
    <div className="crop">
      <div className="crop-box" aria-label={t('拖动图片，让脸在圆圈里')}
        onPointerDown={e => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y } }}
        onPointerMove={e => { const d = drag.current; if (d) setPos(clamp(d.px + e.clientX - d.x, d.py + e.clientY - d.y)) }}
        onPointerUp={() => { drag.current = null }}
        onWheel={e => setZ(Math.min(4, Math.max(1, zoom * (e.deltaY < 0 ? 1.08 : 0.93))))}>
        <img src={url.current} alt="" style={{ width: img.width * scale, height: img.height * scale, transform: `translate(${pos.x}px, ${pos.y}px)` }} />
      </div>
      <div className="slider-row">
        <span>{t('小')}</span>
        <input type="range" min={1} max={4} step={0.01} value={zoom} aria-label={t('放大')} onChange={e => setZ(Number(e.target.value))} />
        <span>{t('大')}</span>
      </div>
      <p className="hint" style={{ margin: 0 }}>{t('拖动图片，让她的脸在圆圈里')}</p>
      <div className="row-actions">
        <button type="button" className="btn" onClick={onCancel}>{t('换一张')}</button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? t('上传中…') : t('用这张')}</button>
      </div>
    </div>
  )
}

export async function applyAvatar(c: AvatarChoice, pet?: string) {
  const body = 'id' in c ? { id: c.id, ...(c.character ? { character: c.character } : {}) } : 'fileId' in c ? { fileId: c.fileId } : { emoji: c.emoji }
  setProfile(await api.setAvatar(body, pet))
}

export function AvatarDialog() {
  const open = useStore(s => s.avatarPicker)
  const profile = useStore(s => s.profile)
  if (!open || !profile) return null
  const close = () => set({ avatarPicker: false })
  const character = isHakimi(profile) ? 'hakimi' : 'whale'
  const value = profile.avatar || (character === 'hakimi' ? '/art/hakimi/avatar.webp' : '/art/avatar.webp')
  return (
    <Dialog title={t('给{name}换个头像', { name: profile.name })} onClose={close} wide actions={<button type="button" className="btn" onClick={close}>{t('关掉')}</button>}>
      <AvatarChooser value={value} character={character} emoji={!isUrl(value)} onPick={async c => {
        try { await applyAvatar(c); toast(t('头像换好了')); close() } catch (e) { toast(errText(e), 'error') }
      }} />
    </Dialog>
  )
}
