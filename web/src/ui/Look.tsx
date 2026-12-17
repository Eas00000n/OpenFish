import { useEffect, useRef, useState } from 'react'
import type { ThemeId } from '../api.ts'
import { saveSettings, useStore } from '../store.ts'
import { FS_MAX, FS_MIN, currentScale, onTheme, setScale, setTheme, themePref } from '../theme.ts'
import { Icon, type IconName } from '../icons.tsx'
import { Avatar } from './Avatar.tsx'

const THEMES: [ThemeId, string, IconName][] = [['system', '跟随系统', 'monitor'], ['light', '浅色', 'sun'], ['dark', '深色', 'moon'], ['navy', '深海蓝', 'wave']]

// Each card is drawn in its own theme (the tokens are scoped by data-theme), so it shows the real colours.
const Mini = ({ theme }: { theme: 'light' | 'dark' | 'navy' }) => (
  <span className="theme-prev" data-theme={theme} aria-hidden="true"><i className="a" /><i className="b" /><i className="c" /><i className="d" /></span>
)

export function usePref() {
  const [p, setP] = useState(themePref())
  useEffect(() => onTheme(() => setP(themePref())), [])
  return p
}

export function ThemePicker() {
  const pref = usePref()
  const pick = (t: ThemeId) => { setTheme(t); void saveSettings({ ui: { theme: t } }, true) }
  return (
    <div className="themes" role="radiogroup" aria-label="界面颜色">
      {THEMES.map(([id, label, icon]) => (
        <button key={id} type="button" role="radio" aria-checked={pref === id} className={'theme-card' + (pref === id ? ' on' : '')} onClick={() => pick(id)}>
          {id === 'system' ? <span className="split"><Mini theme="light" /><Mini theme="dark" /></span> : <Mini theme={id} />}
          <span className="theme-name"><Icon name={icon} size={18} />{label}</span>
        </button>
      ))}
    </div>
  )
}

export function SizePicker({ preview = true }: { preview?: boolean }) {
  const profile = useStore(s => s.profile)
  const [v, setV] = useState(() => Math.round(currentScale() * 100))
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const change = (n: number) => {
    setV(n)
    setScale(n / 100) // this device, at once
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void saveSettings({ ui: { fontScale: n / 100 } }, true), 600) // default for devices that never chose
  }
  return (
    <div>
      <div className="size-row">
        <span className="a-small" aria-hidden="true">字</span>
        <input type="range" min={FS_MIN * 100} max={FS_MAX * 100} step={5} value={v} aria-label="字的大小" aria-valuetext={`${v}%`}
          onChange={e => change(Number(e.target.value))} />
        <span className="a-big" aria-hidden="true">字</span>
        <output aria-live="polite">{v}%</output>
        {v !== 100 && <button type="button" className="link-btn" onClick={() => change(100)}>恢复默认</button>}
      </div>
      {preview && (
        <div className="size-preview" aria-hidden="true">
          <div className="group pet">
            <Avatar profile={profile} size={36} />
            <div className="bubbles"><div className="msg"><div className="bubble pet">刚睡醒，你吃饭了没</div></div></div>
          </div>
          <div className="group user">
            <div className="bubbles"><div className="msg"><div className="bubble user">吃了，你又睡到中午？</div></div></div>
          </div>
        </div>
      )}
    </div>
  )
}
