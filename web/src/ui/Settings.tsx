import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { api, type ComputerStatus, type Knowledge } from '../api.ts'
import type { Config, ContextStats, Lang, OnboardingQuestion, SkillInfo } from '../api.ts'
import { errText, focusPet, patchPet, profileOf, refreshWardrobe, removePet, saveSettings as save, set, setPet, setProfile, toast, useStore } from '../store.ts'
import { Icon, type IconName } from '../icons.tsx'
import { isHakimi, isWhale, petName } from '../util.ts'
import { shell } from '../shell.ts'
import { t, tk, num, fmtCompact, useLang, LANGS, LANG_NAMES } from '../i18n.ts'
import { Dialog } from './Viewer.tsx'
import { Avatar } from './Avatar.tsx'
import { LangHeading, LangPicker, SizePicker, ThemePicker } from './Look.tsx'
import { fmtCtx, ModelSetup, PetModelPicker } from './ModelSetup.tsx'
import { McpSection } from './McpSettings.tsx'
import { LanPairSection } from './LanPairSection.tsx'
import { BackupSection } from './BackupSection.tsx'
import { TutorialTrigger } from './Tutorial.tsx'
import { UpdateSettingsCard } from './UpdateBanner.tsx'
import { MobileConnectionSection } from '../mobile/ConnectScreen.tsx'
import { isMobileApp, isMobileNotifySupported, requestMobileNotifyPermission, useMobileMode } from '../mobile/bridge.ts'
import { SleepSection, WeatherSection } from './SettingsR4.tsx'
import { ChannelsSection } from './Channels.tsx'
import './settings.css'

export type SettingsCat = 'general' | 'pet' | 'ai' | 'computer' | 'connect'

export const SECTION_TO_CAT: Record<string, SettingsCat> = {
  's-look': 'general',
  's-weather': 'general',
  's-update': 'general',
  's-app': 'general',
  's-pet': 'pet',
  's-persona': 'pet',
  's-human': 'pet',
  's-sleep': 'pet',
  's-model': 'ai',
  's-ctx': 'ai',
  's-tools': 'ai',
  's-skills': 'ai',
  's-mcp': 'ai',
  's-computer': 'computer',
  's-phone': 'connect',
  's-backup': 'connect',
  's-chatapps': 'connect',
}

let pendingSection: string | null = null

/** Switch Settings to the category owning `sectionId` and scroll smoothly to it (for Tutorial / quick-jump callers). */
export function jumpToSettingsSection(sectionId: string): void {
  pendingSection = sectionId
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('openfish:settings-jump', { detail: sectionId }))
  }
}

function Section({ id, title, desc, children }: { id: string; title: string; desc?: string; children: ReactNode }) {
  return (
    <section className="set-section" id={id} aria-labelledby={id + '-h'}>
      <h2 id={id + '-h'} tabIndex={-1}>{title}</h2>
      {desc && <p className="set-desc">{desc}</p>}
      {children}
    </section>
  )
}

function Toggle({ label, desc, checked, onChange, disabled }: { label: string; desc?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="toggle-row">
      <span className="toggle-text"><span>{label}</span>{desc && <small>{desc}</small>}</span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
    </label>
  )
}

function findScrollPane(from: HTMLElement | null): HTMLElement | null {
  let pane = from?.parentElement ?? null
  while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
  return pane
}

// Scroll only the settings panel. scrollIntoView() would also scroll every ancestor it can, the app shell included.
function goTo(id: string, paneOverride?: HTMLElement | null) {
  const el = document.getElementById(id)
  const pane = paneOverride ?? findScrollPane(el)
  if (!el || !pane) return
  const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0
  const top = el.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - margin
  pane.scrollTo({ top: Math.max(0, top), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  el.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
}

interface CatItem {
  id: SettingsCat
  label: string
  icon: IconName
}

function buildCategories(hideComputer: boolean): CatItem[] {
  const items: CatItem[] = [
    { id: 'general', label: t('外观与通用'), icon: 'sun' },
    { id: 'pet', label: t('角色与人设'), icon: 'smile' },
    { id: 'ai', label: t('模型与能力'), icon: 'spark' },
  ]
  if (!hideComputer) {
    items.push({ id: 'computer', label: t('电脑与浏览器'), icon: 'monitor' })
  }
  items.push({ id: 'connect', label: t('多端与接入'), icon: 'link' })
  return items
}

export function Settings() {
  const config = useStore(s => s.config)
  const profile = useStore(s => s.profile)
  const petId = useStore(s => s.petId)
  const desktopApp = !!shell()?.setOpenAtLogin
  const mobileApp = isMobileApp()
  const mobileMode = useMobileMode()
  const hideComputer = mobileApp && mobileMode === 'standalone'
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && !matchMedia('(min-width: 900px)').matches)
  useEffect(() => {
    const mq = matchMedia('(min-width: 900px)')
    const onChange = () => setPhone(!mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const [cat, setCat] = useState<SettingsCat>(() => {
    if (pendingSection && SECTION_TO_CAT[pendingSection]) {
      const target = SECTION_TO_CAT[pendingSection]
      return hideComputer && target === 'computer' ? 'general' : target
    }
    return 'general'
  })
  const panelRef = useRef<HTMLElement>(null)
  const navRef = useRef<HTMLDivElement>(null)

  const cats = buildCategories(hideComputer)
  const activeCat: SettingsCat = cats.some(c => c.id === cat) ? cat : 'general'

  const scrollTop = (smooth = true) => {
    const pane = panelRef.current
    if (!pane || pane.scrollTop <= 0) return
    pane.scrollTo({
      top: 0,
      behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto',
    })
  }

  const revealTabPill = (id: SettingsCat) => {
    const nav = navRef.current
    if (!nav || nav.scrollWidth <= nav.clientWidth) return
    const btn = nav.querySelector<HTMLElement>(`#set-tab-${id}`)
    if (!btn) return
    const targetLeft = btn.offsetLeft - (nav.clientWidth - btn.offsetWidth) / 2
    nav.scrollTo({
      left: Math.max(0, targetLeft),
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
  }

  const selectCat = (next: SettingsCat) => {
    if (next === activeCat) {
      scrollTop(true)
      return
    }
    setCat(next)
    panelRef.current?.scrollTo({ top: 0 })
    requestAnimationFrame(() => {
      scrollTop(false)
      revealTabPill(next)
    })
  }

  useEffect(() => {
    const applyJump = (sectionId: string | null) => {
      if (!sectionId) return
      const target = SECTION_TO_CAT[sectionId]
      if (!target || (hideComputer && target === 'computer')) return
      pendingSection = null
      setCat(target)
      requestAnimationFrame(() => {
        revealTabPill(target)
        setTimeout(() => goTo(sectionId, panelRef.current), 40)
      })
    }
    if (config && pendingSection) applyJump(pendingSection)
    const onJump = (e: Event) => {
      const id = (e as CustomEvent<string>).detail
      if (typeof id === 'string') applyJump(id)
    }
    window.addEventListener('openfish:settings-jump', onJump)
    return () => window.removeEventListener('openfish:settings-jump', onJump)
  }, [hideComputer, !!config])

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % cats.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + cats.length) % cats.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = cats.length - 1
    if (nextIdx < 0) return
    e.preventDefault()
    const next = cats[nextIdx]
    selectCat(next.id)
    navRef.current?.querySelector<HTMLButtonElement>(`#set-tab-${next.id}`)?.focus()
  }

  if (!config) return <section className="page"><div className="state" role="status"><span className="spinner" />{t('正在读设置…')}</div></section>
  const name = petName(profile)

  return (
    <div className="page set-shell">
      <aside className="set-sidebar" aria-label={t('设置分类')}>
        <header className="page-head set-head">
          <h1 id="set-title">{t('设置')}</h1>
        </header>
        <div className="set-nav" ref={navRef} role="tablist" aria-label={t('设置分类')}>
          {cats.map((item, idx) => {
            const on = item.id === activeCat
            return (
              <button
                key={item.id}
                id={`set-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={on}
                aria-controls={`set-panel-${item.id}`}
                tabIndex={on ? 0 : -1}
                className={'set-nav-btn' + (on ? ' on' : '')}
                onClick={() => selectCat(item.id)}
                onKeyDown={e => onTabKeyDown(e, idx)}
              >
                <span className="set-nav-ic" aria-hidden="true"><Icon name={item.icon} size={18} /></span>
                <span className="set-nav-label">{item.label}</span>
                {item.id === 'pet' && on && <span className="set-nav-badge" title={name}>{name}</span>}
              </button>
            )
          })}
        </div>
      </aside>

      <section
        ref={panelRef}
        className="settings set-panel"
        id={`set-panel-${activeCat}`}
        role="tabpanel"
        aria-labelledby={`set-tab-${activeCat}`}
      >
        <div className="set-panel-inner" key={activeCat}>
        {activeCat === 'general' && (
          <>
            <Section id="s-look" title={t('外观')} desc={t('颜色和字的大小只记在这台设备上，手机和电脑可以不一样。')}>
              <div className="field" role="group" aria-labelledby="set-lang-h"><LangHeading id="set-lang" as="span" /><LangPicker id="set-lang" />
                <small className="hint">{t('按钮、菜单和提示用的语言。每条鱼自己说什么话，在她的设置里选。')}</small></div>
              <ThemePicker />
              <div className="field" style={{ marginTop: 18 }}><span className="field-label">{t('字的大小')}</span><SizePicker /></div>
              <Toggle label={t('显示「她在想什么」')} desc={t('她回话前的思考过程，默认折叠着，点开才看得到')} checked={config.ui.showThinking !== false}
                onChange={v => void save({ ui: { showThinking: v } }, true)} />
              <Notify config={config} />
            </Section>
            <WeatherSection name={name} />
            {mobileApp && <MobileConnectionSection />}
            <TutorialTrigger variant="card" />
            <UpdateSettingsCard />
            {phone && (
              <section className="set-section set-mobile-stats" aria-label={t('统计')}>
                <button type="button" className="set-mobile-stats-btn" onClick={() => set({ tab: 'stats' })}>
                  <span className="set-mobile-stats-ic" aria-hidden="true"><Icon name="chart" size={20} /></span>
                  <span className="set-mobile-stats-text">{t('查看 Token 用量统计')}</span>
                  <Icon name="chevron" size={18} />
                </button>
              </section>
            )}
            {desktopApp && <AppSection />}
          </>
        )}

        {activeCat === 'pet' && (
          <div className="set-group" key={petId} role="group" aria-labelledby="set-pet-h">
            <PetHead name={name} />
            <PetSection name={name} config={config} />
            <PersonaSection name={name} />
            <HumanSection config={config} name={name} />
            <SleepSection config={config} name={name} />
          </div>
        )}

        {activeCat === 'ai' && (
          <>
            <Section id="s-model" title={t('模型')} desc={t('鱼们用哪家的 AI 模型思考。换服务商的时候，别家的 key 会留着，换回去不用重填。')}>
              <SharedModel config={config} name={name} />
              {config.provider.apiKey && !config.petProvider && (
                <DeleteKey label={t('现在这家服务商存着的 key：{key}', { key: config.provider.apiKey })} what={t('这个 API key')}
                  note={t('删掉以后{name}就没法回你了，要重新填一个 key 才行。', { name })} onDelete={() => save({ provider: { apiKey: null } } as unknown as Parameters<typeof save>[0])} />
              )}
            </Section>
            <ContextSection key={petId} config={config} />
            <ToolsSection config={config} />
            <SkillsSection />
            <McpSection />
          </>
        )}

        {activeCat === 'computer' && (
          <ComputerSection config={config} name={name} />
        )}

        {activeCat === 'connect' && (
          <>
            <LanPairSection />
            <BackupSection />
            <ChannelsSection key={petId} name={name} />
          </>
        )}
        </div>
      </section>
    </div>
  )
}

/** Which pet the character tab is editing, with pet switcher and prominent "+ 新建角色 / 建群" action. */
function PetHead({ name }: { name: string }) {
  const profile = useStore(s => s.profile)
  const petId = useStore(s => s.petId)
  const all = useStore(s => s.pets)
  const pets = all.filter(p => p.onboarded)
  return (
    <header className="set-group-head set-pet-head">
      <Avatar profile={profile} size={46} />
      <div className="grow">
        <h2 id="set-pet-h" className="set-group-title">{t('她：{name}', { name })}</h2>
        <p className="set-desc">{pets.length > 1 ? t('下面这些只改{name}，别的鱼不受影响。', { name }) : t('下面这些是她自己的。以后养了别的鱼，每条都有自己的一份。')}</p>
      </div>
      <div className="set-pet-actions">
        {pets.length > 1 && (
          <label className="set-pet-switch">
            <span>{t('换一条鱼')}</span>
            <select value={petId} onChange={e => focusPet(e.target.value)}>
              {pets.map(p => <option key={p.id} value={p.id}>{petName(p.profile)}</option>)}
            </select>
          </label>
        )}
        <button type="button" className="btn primary small set-new-btn" onClick={() => set({ sheet: { kind: 'new' } })}>
          <Icon name="plus" size={16} />
          <span>{t('新建角色 / 建群')}</span>
        </button>
      </div>
    </header>
  )
}

function Notify({ config }: { config: Config }) {
  const mobileNotify = isMobileNotifySupported()
  const webNotify = typeof window !== 'undefined' && 'Notification' in window && window.isSecureContext
  const canNotify = mobileNotify || webNotify
  return (
    <>
      <Toggle label={t('新消息提示音')} checked={config.ui.sound} onChange={v => void save({ ui: { sound: v } }, true)} />
      <Toggle label={t('系统通知')} checked={config.ui.notifications && canNotify}
        desc={canNotify ? t('页面没在前面的时候，她找你会弹系统通知') : t('手机上通过局域网打开时浏览器不允许系统通知，新消息会在页面顶上提醒你')}
        onChange={async v => {
          if (!canNotify) { toast(t('这个浏览器在这里不能弹系统通知'), 'error'); return }
          if (mobileNotify) {
            if (v) {
              const granted = await requestMobileNotifyPermission()
              if (!granted) {
                toast(t('系统没给通知权限，请在手机系统设置里为 OpenFish 打开通知'), 'error')
                return
              }
            }
            void save({ ui: { notifications: v } }, true)
            return
          }
          if (v && Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') {
            toast(t('浏览器没给通知权限，可以在地址栏左边的设置里打开'), 'error'); return
          }
          void save({ ui: { notifications: v } }, true)
        }} />
    </>
  )
}

const KNOW_FALLBACK = () => [
  { value: 'kid', label: t('傻子（小孩）'), desc: t('懂的东西像个小孩，很多事真的不知道') },
  { value: 'normal', label: t('正常人（大学学历）'), desc: t('像个普通大学生，懂得挺多但不是专家') },
  { value: 'ai', label: t('AI 助手（不设上限）'), desc: t('知道的都会认真告诉你') },
]

function PetSection({ name, config }: { name: string; config: Config }) {
  const petId = useStore(s => s.petId)
  const profile = useStore(s => s.profile)
  const count = useStore(s => s.pets.length)
  const lang = useLang()
  const [loaded, setOpts] = useState<NonNullable<OnboardingQuestion['options']> | null>(null)
  const opts = loaded ?? KNOW_FALLBACK()
  const level = useStore(s => s.knowledge)
  const [note, setNote] = useState('')
  const [petNameInput, setPetNameInput] = useState(profile?.name ?? '')
  const [renaming, setRenaming] = useState(false)
  const [roomBusy, setRoomBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [typed, setTyped] = useState('')
  const [removing, setRemoving] = useState(false)

  useEffect(() => { setPetNameInput(profile?.name ?? '') }, [profile?.name, petId])
  useEffect(() => { // the server words them in the page language
    api.questions().then(qs => { const k = qs.find(q => q.id === 'knowledge'); if (k?.options?.length) setOpts(k.options) }).catch(() => {})
  }, [lang])

  const pick = async (v: string) => {
    const old = level
    set({ knowledge: v }); setNote('')
    try {
      const r = await api.setKnowledge(v as Knowledge)
      if (r?.knowledge) set({ knowledge: r.knowledge })
      if (r?.note) setNote(r.note); else toast(t('改好了，下一句话开始生效'))
    } catch (e) { set({ knowledge: old }); toast(errText(e), 'error') }
  }

  const rename = async () => {
    const n = petNameInput.trim()
    if (!n || n === profile?.name) return
    setRenaming(true)
    if (await patchPet(petId, { name: n })) {
      if (profileOf(petId)?.name !== n) toast(t('这个版本的服务还不能改名，更新 OpenFish 以后再试'), 'error')
      else toast(t('改好了'))
    }
    setRenaming(false)
  }

  const roomStyle: 'dafeifish' | 'hakimi' | 'none' = isHakimi(profile) ? 'hakimi' : isWhale(profile) ? 'dafeifish' : 'none'
  const pickRoomStyle = async (nextStyle: 'dafeifish' | 'hakimi' | 'none') => {
    if (nextStyle === roomStyle || roomBusy) return
    setRoomBusy(true)
    try {
      const next = nextStyle === 'dafeifish'
        ? await api.setAvatar({ id: 'classic', character: 'whale', roomStyle: 'dafeifish' }, petId)
        : nextStyle === 'hakimi'
          ? await api.setAvatar({ id: 'classic', character: 'hakimi', roomStyle: 'hakimi' }, petId)
          : await api.setAvatar({ emoji: '✨', roomStyle: 'none' }, petId)
      setProfile(next)
      void refreshWardrobe(petId)
      toast(t('改好了'))
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setRoomBusy(false)
    }
  }

  const deleteOk = typed.trim() === name

  return (
    <Section id="s-pet" title={t('她')} desc={t('{name}的头像、懂多少东西、说哪种话，还有她用的模型。', { name })}>
      <div className="avatar-row field">
        <Avatar profile={profile} size={64} />
        <button type="button" className="btn" onClick={() => set({ avatarPicker: true })}>{t('换头像')}</button>
      </div>
      <fieldset className="field">
        <legend className="field-label">{t('房间形象')}</legend>
        <div className="presets" role="radiogroup">
          {([
            ['dafeifish', t('大肥鱼房间')],
            ['hakimi', t('哈基米房间')],
            ['none', t('不显示房间')],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={roomStyle === id}
              disabled={roomBusy}
              className={'preset' + (roomStyle === id ? ' on' : '')}
              onClick={() => void pickRoomStyle(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <small className="hint">{t('可以随时为她开启或切换房间形象，不影响原有人设和记忆。')}</small>
      </fieldset>
      <form className="field" onSubmit={e => { e.preventDefault(); void rename() }}>
        <label className="field-label" htmlFor="set-pet-name">{t('名字')}</label>
        <div className="inline-input">
          <input id="set-pet-name" value={petNameInput} maxLength={24} onChange={e => setPetNameInput(e.target.value)} />
          <button type="submit" className="btn" disabled={renaming || !petNameInput.trim() || petNameInput.trim() === profile?.name}>{t('改名')}</button>
        </div>
      </form>
      <fieldset className="field">
        <legend className="field-label">{t('她懂多少东西')}<small>{t('认知档位')}</small></legend>
        <div className="choice-grid three">
          {opts.map(o => (
            <label key={o.value} className={'choice' + (level === o.value ? ' on' : '')}>
              <input type="radio" name="knowledge" checked={level === o.value} onChange={() => void pick(o.value)} />
              <span className="choice-title">{o.label}</span>{o.desc && <span className="choice-desc">{o.desc}</span>}
            </label>
          ))}
        </div>
        {note && <p className="test-result ok" role="status"><Icon name="check" size={18} /><span>{note}</span></p>}
        <small className="hint">{t('超出这个水平的东西她是真的不懂。改了以后只换掉人设里讲「懂多少」的那一段，你自己改过的地方不动。')}</small>
      </fieldset>
      <PetLang config={config} name={name} />
      <PetModelPicker config={config} name={name} />
      <div className="set-danger-zone">
        <button type="button" className="btn danger small" disabled={count < 2} onClick={() => { setTyped(''); setDeleting(true) }}>
          <Icon name="trash" size={16} />{t('送走她')}
        </button>
        {count < 2 && <span className="hint">{t('这是唯一的一条，至少要留一条。')}</span>}
      </div>
      {deleting && (
        <Dialog title={t('送走{name}？', { name })} onClose={() => setDeleting(false)} actions={<>
          <button type="button" className="btn danger" disabled={!deleteOk || removing} onClick={async () => {
            setRemoving(true)
            if (await removePet(petId)) setDeleting(false)
            setRemoving(false)
          }}>{t('送走她')}</button>
          <button type="button" className="btn" onClick={() => setDeleting(false)}>{t('算了')}</button>
        </>}>
          <p>{t('她会从列表和所有群里消失，不再说话，也不会再花钱调用模型。')}</p>
          <p>{t('她的一切（聊天、记忆、日记）会整个移到 OpenFish 数据文件夹里的 trash 文件夹，不会自动删掉，一直留着，想找回她可以从那里拿。真想彻底删掉，就自己去 trash 里删。')}</p>
          <label className="field">
            <span className="field-label">{t('输入她的名字「{name}」确认', { name })}</span>
            <input value={typed} onChange={e => setTyped(e.target.value)} autoFocus autoComplete="off" spellCheck={false} aria-describedby="set-del-hint" />
          </label>
          {!deleteOk && typed && <p id="set-del-hint" className="hint">{t('名字还对不上')}</p>}
        </Dialog>
      )}
    </Section>
  )
}

/** The language she herself speaks; the page language is a separate, shared choice. */
function PetLang({ config, name }: { config: Config; name: string }) {
  const petId = useStore(s => s.petId)
  const sum = useStore(s => s.pets.find(p => p.id === s.petId))
  const cur: Lang | undefined = config.lang ?? sum?.lang
  const [busy, setBusy] = useState(false)
  const pick = async (l: Lang) => {
    if (l === cur || busy) return
    setBusy(true)
    if (await patchPet(petId, { lang: l })) {
      setPet(petId, s => ({ config: s.config ? { ...s.config, lang: l } : s.config }))
      toast(t('好了，{name}从下一段聊天开始用新的语言说话', { name }))
    }
    setBusy(false)
  }
  return (
    <fieldset className="field">
      <legend className="field-label">{t('她说哪种话')}</legend>
      <div className="presets" role="radiogroup">
        {LANGS.map(l => (
          <button key={l} type="button" role="radio" lang={l} aria-checked={cur === l} disabled={busy} className={'preset' + (cur === l ? ' on' : '')} onClick={() => void pick(l)}>{LANG_NAMES[l]}</button>
        ))}
      </div>
      <small className="hint">{t('她平时用这种语言聊天、写日记、自言自语。你用别的语言跟她说话，她会跟着你换。')}</small>
    </fieldset>
  )
}

/** The shared model block. When this pet has her own model, the block still edits the shared one. */
function SharedModel({ config, name }: { config: Config; name: string }) {
  const pets = useStore(s => s.pets)
  const petId = useStore(s => s.petId)
  const [shared, setShared] = useState<Config | null>(null)
  const own = config.petProvider
  useEffect(() => {
    if (!own) { setShared(null); return }
    // the effective config of a pet without her own model is the shared one
    const plain = pets.find(p => p.id !== petId && p.onboarded && !p.provider)
    if (plain) api.settings(plain.id).then(setShared).catch(() => setShared(null))
    else setShared(null)
  }, [!!own, petId, pets.length])
  return (
    <>
      {own && <p className="hint set-note"><Icon name="alert" size={16} />{t('{name}现在用她自己的模型（{model}），在上面「她」里改。这里改的是别的鱼共用的那个。', { name, model: own.model })}</p>}
      <ModelSetup key={shared ? 'shared' : 'own'} config={shared ?? config} />
    </>
  )
}

const PROACTIVE = (): [Config['human']['proactive'], string, string][] => [
  ['off', t('从不'), t('只有你找她，她才说话')], ['low', t('偶尔'), t('一天也就一两次')], ['normal', t('平常'), t('像朋友一样时不时来找你')], ['high', t('粘人'), t('经常来找你聊天')],
]

function HumanSection({ config, name }: { config: Config; name: string }) {
  const h = config.human
  const [speed, setSpeed] = useState(h.typingSpeed)
  return (
    <Section id="s-human" title={t('像个真人')} desc={t('这些决定{name}打字有多快、会不会主动找你。', { name })}>
      <div className="field">
        <span className="field-label" id="lbl-speed">{t('打字速度')}<small>{t('大约每秒 {n} 个字', { n: speed })}</small></span>
        <div className="slider-row">
          <span>{t('慢慢打')}</span>
          <input type="range" aria-labelledby="lbl-speed" min={2} max={30} step={1} value={speed}
            onChange={e => setSpeed(Number(e.target.value))} onPointerUp={() => void save({ human: { typingSpeed: speed } }, true)}
            onKeyUp={() => void save({ human: { typingSpeed: speed } }, true)} />
          <span>{t('秒回')}</span>
        </div>
      </div>
      <fieldset className="field">
        <legend className="field-label">{t('主动找你')}</legend>
        <div className="choice-grid">
          {PROACTIVE().map(([v, label, desc]) => (
            <label key={v} className={'choice' + (h.proactive === v ? ' on' : '')}>
              <input type="radio" name="proactive" checked={h.proactive === v} onChange={() => void save({ human: { proactive: v } }, true)} />
              <span className="choice-title">{label}</span><span className="choice-desc">{desc}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <Toggle label={t('到点就睡觉')} desc={t('睡觉时间找她会把她吵醒，她会迷迷糊糊、回得慢一点，有急事就马上回；关掉的话她不睡觉，半夜也像白天一样回你')} checked={h.respectSleep} onChange={v => void save({ human: { respectSleep: v } }, true)} />
    </Section>
  )
}

function PersonaSection({ name }: { name: string }) {
  const [text, setText] = useState<string | null>(null)
  const [orig, setOrig] = useState('')
  const [err, setErr] = useState('')
  const [confirm, setConfirm] = useState(false)
  useEffect(() => { api.persona().then(p => { setText(p.text); setOrig(p.text) }).catch(e => setErr(errText(e))) }, [])
  const doSave = async () => {
    setConfirm(false)
    try { await api.savePersona(text!); setOrig(text!); toast(t('人设改好了，下一句话开始生效')) } catch (e) { toast(errText(e), 'error') }
  }
  return (
    <Section id="s-persona" title={t('人设')} desc={t('这是{name}是谁、怎么说话的说明。直接改文字就行，写得越具体她越像。', { name })}>
      {err && <p className="state error" role="alert">{err}</p>}
      {text === null && !err && <div className="state" role="status"><span className="spinner" />{t('读取中…')}</div>}
      {text !== null && (
        <>
          <label className="sr-only" htmlFor="persona">{t('人设')}</label>
          <textarea id="persona" className="persona" value={text} onChange={e => setText(e.target.value)} rows={14} spellCheck={false} />
          <div className="row-actions">
            <span className="hint">{t('{n} 个字', { n: text.length })}</span>
            <span className="grow" />
            <button type="button" className="btn" disabled={text === orig} onClick={() => setText(orig)}>{t('撤销修改')}</button>
            <button type="button" className="btn primary" disabled={text === orig || !text.trim()} onClick={() => setConfirm(true)}>{t('保存人设')}</button>
          </div>
        </>
      )}
      {confirm && (
        <Dialog title={t('保存新的人设？')} onClose={() => setConfirm(false)} actions={<>
          <button type="button" className="btn primary" onClick={() => void doSave()}>{t('保存')}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setConfirm(false)}>{t('再想想')}</button>
        </>}>
          <p>{t('{name}会从下一句话开始按新的人设说话。改人设会让下一次回复慢一点、贵一点，因为之前缓存的内容要重新算。', { name })}</p>
        </Dialog>
      )}
    </Section>
  )
}

function ToolsSection({ config }: { config: Config }) {
  const tc = config.tools
  const [ws, setWs] = useState(tc.workspace)
  const [sk, setSk] = useState('')
  return (
    <Section id="s-tools" title={t('让她干活')} desc={t('她能在这个文件夹里读写文件、上网搜东西。')}>
      <label className="field">
        <span className="field-label">{t('工作文件夹')}</span>
        <div className="inline-input">
          <input value={ws} onChange={e => setWs(e.target.value)} spellCheck={false} />
          <button type="button" className="btn" disabled={ws === tc.workspace || !ws.trim()} onClick={() => void save({ tools: { workspace: ws.trim() } })}>{t('保存')}</button>
        </div>
        {shell()?.revealWorkspace && ws === tc.workspace && <button type="button" className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => void shell()!.revealWorkspace!()}>{shell()!.platform === 'darwin' ? t('在访达里打开') : t('打开这个文件夹')}</button>}
      </label>
      <fieldset className="field">
        <legend className="field-label">{t('动你电脑上的东西之前')}</legend>
        <div className="choice-grid two">
          <label className={'choice' + (tc.approval === 'ask' ? ' on' : '')}>
            <input type="radio" name="approval" checked={tc.approval === 'ask'} onChange={() => void save({ tools: { approval: 'ask' } }, true)} />
            <span className="choice-title">{t('先问我')}</span><span className="choice-desc">{t('改文件、运行命令、往网上发东西之前，先弹出来让你点允许')}</span>
          </label>
          <label className={'choice' + (tc.approval === 'auto' ? ' on' : '')}>
            <input type="radio" name="approval" checked={tc.approval === 'auto'} onChange={() => void save({ tools: { approval: 'auto' } }, true)} />
            <span className="choice-title">{t('不用问')}</span><span className="choice-desc">{t('她自己决定。省事，但她可能会改错东西。点赞、评论这类别人能看到的事，还是每次都会问你')}</span>
          </label>
        </div>
      </fieldset>
      <Toggle
        label={t('允许执行终端指令')}
        checked={!(tc.disabled ?? []).includes('run_command')}
        onChange={v => {
          const cur = tc.disabled ?? []
          const next = v ? cur.filter(x => x !== 'run_command') : [...new Set([...cur, 'run_command'])]
          void save({ tools: { disabled: next } }, true)
        }}
        desc={t('默认开启。关闭后她不能运行命令行/终端指令，但不影响读写文件、联网搜索和记事。')}
      />
      <label className="field">
        <span className="field-label">{t('搜索服务的 key')}<small>{t('可以不填')}</small></span>
        <div className="inline-input">
          <input type="password" autoComplete="off" value={sk} onChange={e => setSk(e.target.value)} placeholder={tc.searchKey ? t('已填（{key}）', { key: tc.searchKey }) : t('不填也能搜，只是结果少一点')} />
          <button type="button" className="btn" disabled={!sk} onClick={() => void save({ tools: { searchKey: sk } }).then(ok => ok && setSk(''))}>{t('保存')}</button>
        </div>
      </label>
      {tc.searchKey && <DeleteKey what={t('搜索服务的 key')} note={t('删掉以后还能搜，只是结果少一点。')}
        onDelete={() => save({ tools: { searchKey: null } } as unknown as Parameters<typeof save>[0])} />}
    </Section>
  )
}

/** 「删掉这个 key」 under a saved key, with a confirm. */
function DeleteKey({ label, what, note, onDelete }: { label?: string; what: string; note: string; onDelete: () => Promise<boolean> }) {
  const [ask, setAsk] = useState(false)
  return (
    <div className="row-actions" style={{ marginTop: 6 }}>
      {label && <span className="hint">{label}</span>}
      <button type="button" className="link-btn" onClick={() => setAsk(true)}>{t('删掉这个 key')}</button>
      {ask && (
        <Dialog title={t('删掉{what}？', { what })} onClose={() => setAsk(false)} actions={<>
          <button type="button" className="btn danger" onClick={() => { setAsk(false); void onDelete().then(ok => ok && toast(t('删掉了'))) }}>{t('删掉')}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setAsk(false)}>{t('先不了')}</button>
        </>}>
          <p>{note}</p>
        </Dialog>
      )}
    </div>
  )
}

// GET /api/skills -> SkillInfo[], PATCH /api/skills/:name {enabled} -> SkillInfo[]
async function skillsCall(method: 'GET' | 'PATCH', name?: string, body?: unknown): Promise<SkillInfo[]> {
  let res: Response
  try {
    res = await fetch('/api/skills' + (name ? '/' + encodeURIComponent(name) : ''), {
      method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined,
    })
  } catch { throw new Error(t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了')) }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(data?.error || t('出错了（{status}）', { status: res.status }))
  return Array.isArray(data) ? data : data?.skills ?? []
}

function SkillsSection() {
  const [list, setList] = useState<SkillInfo[] | null>(null)
  const [err, setErr] = useState('')
  const lang = useLang()
  useEffect(() => { skillsCall('GET').then(l => { setList(l); setErr('') }).catch(e => setErr(errText(e))) }, [lang])
  const flip = async (s: SkillInfo, on: boolean) => {
    setList(l => l?.map(x => x.name === s.name ? { ...x, enabled: on } : x) ?? null)
    try { setList(await skillsCall('PATCH', s.name, { enabled: on })) } catch (e) {
      setList(l => l?.map(x => x.name === s.name ? { ...x, enabled: !on } : x) ?? null); toast(errText(e), 'error')
    }
  }
  const builtin = list?.filter(s => s.source === 'builtin') ?? [], mine = list?.filter(s => s.source === 'user') ?? []
  return (
    <Section id="s-skills" title={t('技能')} desc={t('技能是写好的说明书，她碰到相关的事会自己翻出来看，比如怎么改设置、怎么连手机。关掉的她就不会去看。')}>
      {err && <p className="state error" role="alert">{err}</p>}
      {!list && !err && <div className="state" role="status"><span className="spinner" />{t('读取中…')}</div>}
      {builtin.map(s => <Toggle key={s.name} label={s.name} desc={s.description} checked={s.enabled} onChange={v => void flip(s, v)} />)}
      {mine.length > 0 && <span className="field-label set-sub">{t('你自己加的')}</span>}
      {mine.map(s => (
        <Toggle key={s.name} label={s.name} checked={s.enabled && !s.error} disabled={!!s.error} onChange={v => void flip(s, v)}
          desc={s.error ? <span className="bad">{t('用不了：{reason}', { reason: s.error })}</span> : s.description} />
      ))}
      <details className="adv">
        <summary>{t('怎么加自己的技能')}</summary>
        <p className="hint">{t('OpenFish 的数据文件夹里有一个 skills 文件夹，没有就自己建一个（电脑版小鲸鱼菜单里的「打开数据文件夹」能打开数据文件夹）。每个技能放一个文件夹，里面一个 SKILL.md：开头写上 name 和 description，下面写正文。')}</p>
        <p className="hint">{t('只能放文字，每个文件不超过 64 KB。她只会读，不会运行里面的任何程序。放进去以后重新打开这一页就能看到。')}</p>
      </details>
    </Section>
  )
}

const MINUTES = [10, 20, 30, 60, 120, 240, 0]
const PACE: ['fast' | 'normal' | 'slow', string, string][] = [
  ['fast', tk('偏快'), tk('原版快节奏：几秒一翻，看到什么随时发消息（token 消耗也更快）。')],
  ['normal', tk('适中'), tk('推荐：每条多看一会儿，评论隔开一点发，刷着不累也更省额度。')],
  ['slow', tk('悠闲'), tk('慢慢看：每条停留更久，偶尔挑最想说的发一句，绝不刷屏。')],
]

function ComputerSection({ config, name }: { config: Config; name: string }) {
  const c = config.computer ?? { enabled: true, desktop: false, maxMinutes: 30 }
  const pace = c.pace ?? 'normal'
  const selfStart = !!c.selfStart
  const allowAll = !!c.allowAll
  const browserSound = !!c.browserSound
  const browserHidden = !!c.browserHidden
  const [st, setSt] = useState<ComputerStatus | null>(null)
  const [ask, setAsk] = useState(false)
  const load = () => { api.computer().then(setSt).catch(() => setSt(null)) }
  useEffect(load, [c.enabled, c.desktop])
  useEffect(() => { const f = () => { if (!document.hidden) load() }; document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f) }, [])
  const sh = shell()
  const Perm = ({ s }: { s?: { ok: boolean; why?: string } }) => !s ? null : (
    <p className="perm"><Icon name={s.ok ? 'check' : 'alert'} size={16} /><span className={s.ok ? 'ok' : 'bad'}>{s.ok ? t('准备好了') : t('还不能用')}</span>{s.why && <span>{s.why}</span>}</p>
  )
  const minuteChoices = [...new Set([...MINUTES, c.maxMinutes])].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b))
  return (
    <Section id="s-computer" title={t('电脑操作')} desc={t('{name}可以自己刷抖音、逛 B 站，边看边在聊天里跟你说感受。点赞、评论、关注这些别人看得到的事，每次都会先问你；她不会输密码，也不会付钱。', { name })}>
      <Toggle label={t('她自己的浏览器窗口')} checked={c.enabled} onChange={v => void save({ computer: { enabled: v } }, true)}
        desc={t('一个单独的窗口，和你自己的浏览器分开，登录也是分开的。要登录的网站，她会叫你来扫码。')} />
      {c.enabled && <Perm s={st?.browser} />}
      <Toggle label={t('在后台刷，不弹出她的浏览器窗口')} checked={browserHidden} disabled={!c.enabled}
        onChange={v => void save({ computer: { browserHidden: v } }, true)}
        desc={t('打开后，她刷抖音、逛网页时不弹出窗口；需要你登录或过验证码时才弹出来。点「显示她的窗口」能看到她现在这个页面，也能直接在上面操作，不会打断她。')} />
      {/* Windows has no real-screen driver yet: the switch stays off and says why */}
      <Toggle label={t('让她用你真正的屏幕')} checked={c.desktop && !st?.desktop.unsupported} disabled={!!st?.desktop.unsupported}
        onChange={v => v ? setAsk(true) : void save({ computer: { desktop: false } }, true)}
        desc={st?.desktop.unsupported ? st.desktop.why : t('默认关着。打开以后，她能看到你屏幕上的所有东西，也能动你的鼠标和键盘。')} />
      {c.desktop && !st?.desktop.unsupported && (
        <>
          <Perm s={st?.desktop} />
          {st && !st.desktop.ok && sh?.openPrivacySettings && (
            <div className="row-actions" style={{ marginBottom: 8 }}>
              <button type="button" className="btn small" onClick={() => void sh.openPrivacySettings!('screen')}>{t('打开「屏幕录制」权限')}</button>
              <button type="button" className="btn small" onClick={() => void sh.openPrivacySettings!('accessibility')}>{t('打开「辅助功能」权限')}</button>
            </div>
          )}
        </>
      )}
      <fieldset className="field" style={{ marginTop: 10 }}>
        <legend className="field-label">{t('每次最多用多久')}</legend>
        <div className="presets" role="radiogroup">
          {minuteChoices.map(m => (
            <button key={m} type="button" role="radio" aria-checked={c.maxMinutes === m} className={'preset' + (c.maxMinutes === m ? ' on' : '')}
              onClick={() => void save({ computer: { maxMinutes: m } }, true)}>{m === 0 ? t('不限时长') : m >= 60 ? t('{n} 小时', { n: m / 60 }) : t('{n} 分钟', { n: m })}</button>
          ))}
        </div>
        <small className="hint">{c.maxMinutes === 0 ? t('不限时长：她会一直陪你看长视频或逛网页，直到你手动点「停下」。') : t('到时间她会自己停下，跟你说说都看了什么。')}</small>
      </fieldset>
      <fieldset className="field" style={{ marginTop: 10 }}>
        <legend className="field-label">{t('浏览节奏')}</legend>
        <div className="presets" role="radiogroup">
          {PACE.map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={pace === v} className={'preset' + (pace === v ? ' on' : '')}
              onClick={() => void save({ computer: { pace: v } }, true)}>{t(label)}</button>
          ))}
        </div>
        <small className="hint">{t(PACE.find(p => p[0] === pace)?.[2] ?? '')}</small>
      </fieldset>
      <Toggle label={t('内置浏览器默认开启声音')} checked={browserSound} disabled={!c.enabled}
        onChange={v => void save({ computer: { browserSound: v } }, true)}
        desc={t('打开后，她刷视频或逛网页时能直接听到声音；也可以随时在浏览器窗口顶部栏一键开关。')} />
      <Toggle label={t('浏览时全部自动允许（风险自负）')} checked={allowAll} disabled={!c.enabled}
        onChange={v => void save({ computer: { allowAll: v } }, true)}
        desc={t('打开后，她在内置浏览器里点赞、发评论等互动不再弹窗询问。付款、输密码、改账号安全设置仍会强制拦截。')} />
      <Toggle label={t('闲着的时候可以自己去刷')} checked={selfStart} disabled={!c.enabled}
        onChange={v => void save({ computer: { selfStart: v } }, true)}
        desc={t('默认关着。打开以后，她没事干的时候偶尔会自己去刷一会儿抖音，看到有意思的会来找你说。')} />
      {ask && (
        <Dialog title={t('让她用你真正的屏幕？')} onClose={() => setAsk(false)} actions={<>
          <button type="button" className="btn danger" onClick={() => { setAsk(false); void save({ computer: { desktop: true } }, true) }}>{t('我知道了，打开')}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setAsk(false)}>{t('先不了')}</button>
        </>}>
          <div className="warn-box">
            <p><b>{t('她能看到你屏幕上的所有东西')}</b>{t('，包括聊天、文件和网页。截图会发给你选的模型服务商。')}</p>
            <p>{t('她能动你的鼠标和键盘，可能会点错。')}</p>
          </div>
          <p>{t('每次开始前她都会先问你。用的时候你按 Esc、动一下鼠标，或者点「停下」，她马上就停。')}</p>
          <p>{t('只是想让她刷抖音、逛网页的话，用她自己的浏览器窗口就够了，不用打开这个。')}</p>
        </Dialog>
      )}
    </Section>
  )
}

const fmtTok = (n: number) => n >= 10000 ? fmtCompact(n) : num(n)
const PARTS = (): [keyof ContextStats['parts'], string, string][] => [
  ['persona', t('人设'), 'p1'], ['tools', t('工具说明'), 'p2'], ['misc', t('长期记忆和前情提要'), 'p3'], ['messages', t('最近的聊天'), 'p4'], ['reserve', t('留给回复的空间'), 'p5'],
]
const MIN_CTX = 16_000
const CTX_PRESETS = (): [number, string][] => [[128_000, t('省钱')], [256_000, t('默认')], [512_000, '']]

function ContextSection({ config }: { config: Config }) {
  const ctx = useStore(s => s.context)
  const compaction = useStore(s => s.compaction)
  const [busy, setBusy] = useState(false)
  const [limit, setLimit] = useState<number | null>(null)
  const [val, setVal] = useState(config.context.maxTokens)
  const [typed, setTyped] = useState<string | null>(null)
  const saving = useRef(false)
  useEffect(() => { api.context().then(c => set({ context: c })).catch(() => {}) }, [])
  useEffect(() => { if (!saving.current) setVal(config.context.maxTokens) }, [config.context.maxTokens])
  useEffect(() => {
    const p = config.provider
    api.models({ providerId: p.id }).then(r => setLimit(r.models.find(m => m.id === p.model)?.contextTokens ?? null)).catch(() => setLimit(null))
  }, [config.provider.id, config.provider.model])
  const max = Math.max(MIN_CTX * 2, limit ?? 1_000_000)
  const toPos = (v: number) => Math.round(1000 * Math.log(v / MIN_CTX) / Math.log(max / MIN_CTX))
  const fromPos = (p: number) => Math.round(MIN_CTX * Math.pow(max / MIN_CTX, p / 1000) / 1000) * 1000
  const commit = async (v: number) => {
    const n = Math.min(max, Math.max(MIN_CTX, Math.round(v)))
    setVal(n); setTyped(null)
    if (n === config.context.maxTokens) return
    saving.current = true
    await save({ context: { maxTokens: n } }, true)
    saving.current = false
  }
  const presets: [number, string][] = [...CTX_PRESETS().filter(([v]) => v < max), [max, CTX_PRESETS().find(([v]) => v === max)?.[1] || t('最大')]]
  const compact = async () => {
    setBusy(true)
    try { await api.compact() } catch (e) { toast(errText(e), 'error') }
    setBusy(false)
  }
  return (
    <Section id="s-ctx" title={t('脑容量')} desc={t('她每次回话，都要把人设、记忆和最近的聊天一起读一遍。这里决定一次最多读多少。')}>
      <div className="field">
        <span className="field-label" id="lbl-ctx">{t('最多记住多少')}<small>{limit ? t('这个模型最多 {size}', { size: fmtCtx(limit) }) : t('这个模型的上限不清楚，太大的话服务商可能会报错')}</small></span>
        <div className="ctx-size">
          <input type="range" min={0} max={1000} step={1} value={toPos(val)} aria-labelledby="lbl-ctx" aria-valuetext={fmtCtx(val)}
            onChange={e => setVal(fromPos(Number(e.target.value)))} onPointerUp={() => void commit(val)} onKeyUp={() => void commit(val)} />
          <label className="sr-only" htmlFor="ctx-num">{t('多少千 token')}</label>
          <input id="ctx-num" type="number" min={16} max={Math.round(max / 1000)} step={1} value={typed ?? Math.round(val / 1000)}
            onChange={e => setTyped(e.target.value)} onBlur={() => typed !== null && void commit(Number(typed) * 1000)}
            onKeyDown={e => { if (e.key === 'Enter' && typed !== null) void commit(Number(typed) * 1000) }} />
          <span className="hint">k</span>
        </div>
        <div className="presets">
          {presets.map(([v, label]) => (
            <button key={v} type="button" className={'preset' + (val === v ? ' on' : '')} onClick={() => void commit(v)}>{fmtCtx(v)}{label && ` ${label}`}</button>
          ))}
        </div>
        <div className="explain">
          <p><b>{t('大概能装下 {size}个字的聊天。', { size: fmtTok(Math.round(val * 1.3)).replace(' ', '') })}</b>{t('k 就是千；token 是模型数文字的单位，一个汉字差不多一个 token。')}</p>
          <p><b>{t('越大')}</b>{t('，她越不容易忘了前面聊过什么；但每次回话都要重新读一遍，所以会更慢、更贵。重复读的部分有缓存，便宜很多。')}</p>
          <p><b>{t('满了也不怕')}</b>{t('：她会把旧的聊天整理成长期记忆，重要的事不会丢。')}</p>
        </div>
      </div>
      {!ctx ? <div className="state" role="status"><span className="spinner" />{t('读取中…')}</div> : (
        <>
          <span className="field-label">{t('现在用了多少')}</span>
          <div className="ctx-bar" role="img" aria-label={t('用了 {used} / {max} tokens', { used: fmtTok(ctx.used), max: fmtTok(ctx.max) })}>
            {PARTS().map(([k, , cls]) => <span key={k} className={cls} style={{ width: (ctx.parts[k] / ctx.max) * 100 + '%' }} />)}
          </div>
          <ul className="ctx-legend">
            {PARTS().map(([k, label, cls]) => <li key={k}><i className={cls} /><span>{label}</span><span className="num">{fmtTok(ctx.parts[k])}</span></li>)}
            <li><i className="free" /><span>{t('空着')}</span><span className="num">{fmtTok(Math.max(0, ctx.max - Object.values(ctx.parts).reduce((a, b) => a + b, 0)))}</span></li>
          </ul>
          <dl className="ctx-stats">
            <div><dt>{t('已用')}</dt><dd>{Math.round((ctx.used / ctx.max) * 100)}%</dd></div>
            <div><dt>{t('缓存命中')}</dt><dd>{Math.round(ctx.cacheHitRate * 100)}%</dd></div>
            <div><dt>{t('整理过')}</dt><dd>{t('{n} 次', { n: ctx.compactions })}</dd></div>
            <div><dt>{t('一共用了')}</dt><dd>{fmtTok(ctx.tokensTotal)}</dd></div>
          </dl>
          <p className="hint">{t('缓存命中越高，回得越快也越省钱。')}</p>
          <div className="row-actions">
            <button type="button" className="btn" disabled={busy || compaction === 'start'} onClick={() => void compact()}>
              {compaction === 'start' ? <><span className="spinner" />{t('正在整理…')}</> : t('现在整理一次')}
            </button>
          </div>
        </>
      )}
    </Section>
  )
}

function AppSection() {
  const sh = shell()!
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => { Promise.resolve(sh.getOpenAtLogin?.()).then(v => setOn(!!v)).catch(() => setOn(false)) }, [])
  return (
    <Section id="s-app" title={t('桌面应用')}>
      <Toggle label={t('开机自动打开')} desc={t('电脑一开机她就在，不用每次自己点开')} checked={!!on} disabled={on === null}
        onChange={async v => { setOn(v); try { await sh.setOpenAtLogin!(v) } catch (e) { setOn(!v); toast(errText(e), 'error') } }} />
    </Section>
  )
}
