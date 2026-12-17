import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ImageRef } from '../api.ts'
import { Icon } from '../icons.tsx'
import { onBack } from '../back.ts'
import { t } from '../i18n.ts'

function useModal(onClose: () => void) {
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => onBack(() => close.current()), [])
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.querySelector<HTMLElement>('[data-autofocus], button')?.focus({ preventScroll: true })
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
      if (e.key === 'Tab' && box.current) { // keep focus inside
        const f = [...box.current.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href]')].filter(x => !x.hasAttribute('disabled'))
        if (!f.length) return
        const first = f[0], last = f[f.length - 1]
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('keydown', key, true); before?.focus?.({ preventScroll: true }) }
  }, [])
  return box
}

export function Viewer({ images, start, onClose }: { images: ImageRef[]; start: number; onClose: () => void }) {
  const [i, setI] = useState(start)
  const [bad, setBad] = useState<Record<number, true>>({})
  const box = useModal(onClose)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') setI(x => Math.max(0, x - 1))
      if (e.key === 'ArrowRight') setI(x => Math.min(images.length - 1, x + 1))
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [images.length])
  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={t('看图片')} ref={box} onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      {bad[i] ? <p>{t('这张图片打不开了')}</p> : <img src={images[i].url} alt="" onClick={onClose} onError={() => setBad(b => ({ ...b, [i]: true }))} />}
      <button type="button" className="viewer-close" onClick={onClose} aria-label={t('关掉')}><Icon name="close" size={30} /></button>
      {images.length > 1 && (
        <div className="viewer-nav">
          <button type="button" className="btn" disabled={i === 0} onClick={() => setI(i - 1)}>{t('上一张')}</button>
          <span>{i + 1} / {images.length}</span>
          <button type="button" className="btn" disabled={i === images.length - 1} onClick={() => setI(i + 1)}>{t('下一张')}</button>
        </div>
      )}
    </div>
  )
}

export function Dialog({ title, children, onClose, actions, wide }: { title: string; children?: ReactNode; onClose: () => void; actions: ReactNode; wide?: boolean }) {
  const box = useModal(onClose)
  return (
    <div className="dialog-veil" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className={'dialog' + (wide ? ' wide' : '')} role={wide ? 'dialog' : 'alertdialog'} aria-modal="true" aria-labelledby="dlg-title" ref={box}>
        <h2 id="dlg-title">{title}</h2>
        {children}
        <div className="dialog-actions">{actions}</div>
      </div>
    </div>
  )
}
