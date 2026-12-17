import { useEffect, useRef, useState } from 'react'
import type { ThemeId } from '../api.ts'
import { saveSettings, useStore } from '../store.ts'
import { FS_MAX, FS_MIN, currentScale, onTheme, setScale, setTheme, themePref } from '../theme.ts'
import { Icon, type IconName } from '../icons.tsx'
import { Avatar } from './Avatar.tsx'
import { browserLang, LANG_NAMES, LANGS, langPref, setLangPref, t, useLang, type LangPref } from '../i18n.ts'

const THEMES = (): [ThemeId, string, IconName][] => [['system', t('跟随系统'), 'monitor'], ['light', t('浅色'), 'sun'], ['dark', t('深色'), 'moon'], ['navy', t('深海蓝'), 'wave']]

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
    <div className="themes" role="radiogroup" aria-label={t('界面颜色')}>
      {THEMES().map(([id, label, icon]) => (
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
        <span className="a-small" aria-hidden="true">{t('字')}</span>
        <input type="range" min={FS_MIN * 100} max={FS_MAX * 100} step={5} value={v} aria-label={t('字的大小')} aria-valuetext={`${v}%`}
          onChange={e => change(Number(e.target.value))} />
        <span className="a-big" aria-hidden="true">{t('字')}</span>
        <output aria-live="polite">{v}%</output>
        {v !== 100 && <button type="button" className="link-btn" onClick={() => change(100)}>{t('恢复默认')}</button>}
      </div>
      {preview && (
        <div className="size-preview" aria-hidden="true">
          <div className="group pet">
            <Avatar profile={profile} size={36} />
            <div className="bubbles"><div className="msg"><div className="bubble pet">{t('刚睡醒，你吃饭了没')}</div></div></div>
          </div>
          <div className="group user">
            <div className="bubbles"><div className="msg"><div className="bubble user">{t('吃了，你又睡到中午？')}</div></div></div>
          </div>
        </div>
      )}
    </div>
  )
}

/** 简体中文 / 繁體中文 / English, each in its own name, plus "follow the system". Shared by every device (config.ui.language). */
export function LangPicker({ id = 'lang' }: { id?: string }) {
  useLang()
  const cur = useStore(s => s.config?.ui.language) ?? langPref()
  const pick = (l: LangPref) => { setLangPref(l); void saveSettings({ ui: { language: l } }, true) }
  return (
    <div className="presets" role="radiogroup" aria-labelledby={id + '-h'}>
      {LANGS.map(l => (
        <button key={l} type="button" role="radio" lang={l} aria-checked={cur === l} className={'preset' + (cur === l ? ' on' : '')} onClick={() => pick(l)}>{LANG_NAMES[l]}</button>
      ))}
      <button type="button" role="radio" aria-checked={cur === 'system'} className={'preset' + (cur === 'system' ? ' on' : '')} onClick={() => pick('system')}>
        {t('跟随系统（{name}）', { name: LANG_NAMES[browserLang()] })}
      </button>
    </div>
  )
}

/** "语言 · Language": the word in the page language, plus the English (or Chinese) one for someone who can't read it. */
export function LangHeading({ id = 'lang', as: H = 'h3' }: { id?: string; as?: 'h2' | 'h3' | 'span' }) {
  const l = useLang()
  return <H id={id + '-h'} className={H === 'span' ? 'field-label' : undefined}>{t('语言')}<span lang={l === 'en' ? 'zh-CN' : 'en'} className="hint" style={{ fontWeight: 400 }}> · {l === 'en' ? '语言' : 'Language'}</span></H>  // i18n-ok: the other language on purpose
}
