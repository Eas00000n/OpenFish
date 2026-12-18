// 联系作者 (round 4, package L): the author's X and GitHub pages, 问题反馈 (the repository's issues) and the version
// to paste into an issue. Only the three fixed addresses below are ever opened; nothing about the user's pets,
// chats, keys or settings goes into a link or onto the clipboard.
import { useEffect, useState } from 'react'
import { set, toast } from '../store.ts'
import { Icon, type IconName } from '../icons.tsx'
import { LANG_NAMES, t, tk, uiLang } from '../i18n.ts'
import { onBack } from '../back.ts'
import { shell } from '../shell.ts'
import { version as webVersion } from '../../package.json'
import './contact.css'

export const CONTACT = {
  x: 'https://x.com/Remake___',
  github: 'https://github.com/Eas00000n',
  issues: 'https://github.com/Eas00000n/OpenFish/issues',
} as const

const LINKS: { id: keyof typeof CONTACT; icon: IconName; title: string; desc: string }[] = [
  { id: 'x', icon: 'x', title: tk('X 主页'), desc: tk('看看作者最近在做什么') },
  { id: 'github', icon: 'github', title: tk('GitHub 主页'), desc: tk('作者做的其他东西') },
  { id: 'issues', icon: 'bug', title: tk('问题反馈'), desc: tk('遇到问题、想要新功能，在这里留一条（要有 GitHub 账号）') },
]

/** The address as people read it: no https://, no trailing slash; on a narrow screen it breaks after a slash. */
const shown = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '').split('/').flatMap((p, i) => i ? [<wbr key={i} />, '/' + p] : [p])

const OS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
function osOfBrowser(): string {
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iOS'
  if (/Android/.test(ua)) return 'Android'
  if (/Windows/.test(ua)) return 'Windows'
  if (/Macintosh|Mac OS X/.test(ua)) return 'macOS'
  if (/Linux|X11/.test(ua)) return 'Linux'
  return ''
}

/** Version, where it runs and the interface language: the only things 「复制版本信息」 copies. */
export function versionInfo() {
  const s = shell() as ({ version?: string; platform?: string } | undefined)
  const desktop = !!s?.platform
  const version = (desktop && s?.version) || webVersion
  const os = desktop ? (OS[s!.platform!] ?? s!.platform!) : osOfBrowser()
  const where = desktop ? t('桌面应用（{os}）', { os }) : os ? t('浏览器（{os}）', { os }) : t('浏览器')
  const lang = LANG_NAMES[uiLang()]
  const text = [`OpenFish ${version}`, t('运行在：{where}', { where }), t('界面语言：{lang}', { lang })].join('\n')
  return { version, where, lang, text }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true }
  } catch { /* fall through: a phone on http:// has no clipboard API */ }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch { ok = false }
  ta.remove()
  return ok
}

export function Contact({ phone }: { phone: boolean }) {
  const info = versionInfo()
  const [copied, setCopied] = useState(false)
  // phone: the page is opened from 设置, so back goes there
  useEffect(() => { if (phone) return onBack(() => set({ tab: 'settings' })) }, [phone])
  useEffect(() => { if (!copied) return; const id = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(id) }, [copied])

  const copy = async () => {
    if (await copyText(info.text)) setCopied(true)
    else toast(t('没能复制，请手动选中上面的版本信息'), 'error')
  }

  return (
    <section className="page contact" aria-labelledby="ct-title">
      <header className="page-head">
        <div className="ct-head">
          {phone && <button type="button" className="icon-btn" onClick={() => set({ tab: 'settings' })} aria-label={t('回到设置')}><Icon name="back" size={22} /></button>}
          <h1 id="ct-title">{t('联系作者')}</h1>
        </div>
      </header>

      <div className="ct-hello">
        <img src="/art/icons/icon-192.png" alt="" width={56} height={56} />
        <p>{t('想对做 OpenFish 的人说点什么？遇到问题、想要新功能，或者只是想聊聊你的鱼，都欢迎。')}</p>
      </div>

      <ul className="ct-links">
        {LINKS.map(l => (
          <li key={l.id}>
            <a className={'ct-link ct-' + l.id} href={CONTACT[l.id]} target="_blank" rel="noopener noreferrer">
              <span className="ct-ic"><Icon name={l.icon} size={22} /></span>
              <span className="ct-text">
                <strong>{t(l.title)}</strong>
                <span className="ct-desc">{t(l.desc)}</span>
                <span className="ct-url">{shown(CONTACT[l.id])}</span>
              </span>
              <span className="ct-go"><Icon name="external" size={18} /><span className="sr-only">{t('（在浏览器里打开）')}</span></span>
            </a>
          </li>
        ))}
      </ul>

      <div className="ct-version" role="group" aria-labelledby="ct-ver-h">
        <div className="ct-version-top">
          <h2 id="ct-ver-h">{t('版本信息')}</h2>
          <button type="button" className={'btn small' + (copied ? ' ct-copied' : '')} onClick={() => void copy()}>
            <Icon name={copied ? 'check' : 'copy'} size={16} />{copied ? t('复制好了') : t('复制版本信息')}
          </button>
        </div>
        <dl className="ct-facts">
          <div><dt>{t('版本')}</dt><dd className="num">OpenFish {info.version}</dd></div>
          <div><dt>{t('运行在')}</dt><dd>{info.where}</dd></div>
          <div><dt>{t('界面语言')}</dt><dd>{info.lang}</dd></div>
        </dl>
        <p className="hint">{t('反馈问题时把这几行贴上，能更快找到原因。只有版本、系统和界面语言，没有你的鱼、聊天记录和 key。')}</p>
      </div>
    </section>
  )
}

/** Phone: the way in, at the foot of 设置 (the bottom bar has no room for a sixth button). */
export function ContactEntry() {
  return (
    <div className="ct-entry-wrap">
      <button type="button" className="ct-entry" onClick={() => set({ tab: 'contact' })}>
        <span className="ct-ic"><Icon name="mail" size={22} /></span>
        <span className="ct-text"><strong>{t('联系作者')}</strong><span className="ct-desc">{t('问题反馈、作者的 X 和 GitHub')}</span></span>
        <Icon name="chevron" size={18} />
      </button>
    </div>
  )
}
