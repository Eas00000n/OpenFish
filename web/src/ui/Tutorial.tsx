import { useEffect, useRef, useSyncExternalStore } from 'react'
import { Icon, type IconName } from '../icons.tsx'
import { t, tk, useLang } from '../i18n.ts'
import { onBack } from '../back.ts'
import { set, type Tab } from '../store.ts'
import './tutorial.css'

export const TUTORIAL_DONE_KEY = 'openfish:tutorial_done'

interface Bullet {
  icon: IconName
  title: string
  desc: string
  tip?: boolean
}

interface StepDef {
  id: string
  badge: string
  icon: IconName
  mascot?: boolean
  pills?: string[]
  title: string
  subtitle: string
  bullets: Bullet[]
  jump?: { label: string; tab: Tab; sectionId?: string }
}

const STEPS: StepDef[] = [
  {
    id: 'welcome',
    badge: tk('欢迎'),
    icon: 'whale',
    mascot: true,
    pills: [tk('会饿会困'), tk('有小脾气'), tk('记得你说过的话')],
    title: tk('欢迎来到 OpenFish'),
    subtitle: tk('这里养的不是冷冰冰的问答框，而是一条有自己生活、房间和记忆的鱼。'),
    bullets: [
      {
        icon: 'sun',
        title: tk('她有自己的小日子'),
        desc: tk('她会饿、会困、有心情起伏，也会看天气换穿搭，平时就在自己的房间里发呆、玩耍或睡觉。'),
      },
      {
        icon: 'shell',
        title: tk('越聊越懂你的记忆'),
        desc: tk('聊过的喜好、日常和约定都会记下来；不找她的时候，她也会想起你、主动给你发消息。'),
      },
      {
        icon: 'spark',
        title: tk('1 分钟上手，随时可跳过'),
        desc: tk('后面 6 页都是大白话说明；不想看随时点「跳过教程」，以后想再看随时能打开。'),
        tip: true,
      },
    ],
  },
  {
    id: 'apikey',
    badge: tk('第 1 步'),
    icon: 'key',
    title: tk('第 1 步：接上 AI 大脑（API Key）'),
    subtitle: tk('先给鱼接上 AI 服务商的 Key，她就能思考和说话；配好一次就能一直用。'),
    bullets: [
      {
        icon: 'globe',
        title: tk('选一家服务商，填上 API Key'),
        desc: tk('新手推荐先选 DeepSeek 或阶跃星辰，也支持 OpenAI、Claude、Gemini、Kimi 等多家服务商。'),
      },
      {
        icon: 'alert',
        title: tk('阶跃星辰注意区分线路'),
        desc: tk('阶跃星辰分「按量付费」和「Step Plan 套餐」两条线路，选错会连不上——买的是哪种就选哪条。'),
        tip: true,
      },
      {
        icon: 'check',
        title: tk('点「试一下能不能用」确认连上'),
        desc: tk('测试通过就搞定了！你还可以同时保存多家服务商的 Key，以后随时切换，不用重新填。'),
      },
    ],
    jump: { label: tk('跳去设置看看'), tab: 'settings', sectionId: 's-model' },
  },
  {
    id: 'hatch-chat',
    badge: tk('第 2 步'),
    icon: 'egg',
    title: tk('第 2 步：孵出你的大肥鱼 & 日常聊天'),
    subtitle: tk('答几道轻松小题就能孵出专属的她，然后像发微信一样想聊什么就聊什么。'),
    bullets: [
      {
        icon: 'egg',
        title: tk('10 道好玩小题，全部可以跳过'),
        desc: tk('孵化时会通过 10 个小问题定下她的性格，懒得答直接点跳过也行，以后在设置里都能随时改。'),
      },
      {
        icon: 'chat',
        title: tk('文字、图片、表情包，还能看她在想什么'),
        desc: tk('聊天框支持发图和挑表情包；点她回复上面的「她在想什么」，就能展开看她的思考过程。'),
      },
      {
        icon: 'stop',
        title: tk('她还在打字？随时可以喊停'),
        desc: tk('想打断或换个话题，直接点输入框旁的「停止」按钮就能立刻停下来，不用干等。'),
      },
    ],
    jump: { label: tk('去聊天看看'), tab: 'chat' },
  },
  {
    id: 'room-care',
    badge: tk('第 3 步'),
    icon: 'whale',
    title: tk('第 3 步：去她的房间陪她玩'),
    subtitle: tk('打开右侧房间画面（手机端点「直播」），能实时看她在干嘛并直接互动。'),
    bullets: [
      {
        icon: 'whale',
        title: tk('戳一戳她，但别戳太狠'),
        desc: tk('点一点房间里的她会有可爱反应，不过一直猛戳她可是会嫌烦、闹小脾气的哦。'),
      },
      {
        icon: 'smile',
        title: tk('喂零食饮料、送小礼物'),
        desc: tk('可以在房间里投喂零食饮料或送礼物；聊天输入框旁边也能顺手直接投喂，边聊边喂。'),
      },
      {
        icon: 'moon',
        title: tk('天气穿搭、衣柜 & 随时调作息'),
        desc: tk('在设置里填上所在城市，她会按当地天气换衣服逛衣柜；几点睡觉起床，在设置或聊天里都能改。'),
      },
    ],
    jump: { label: tk('去设置天气和作息'), tab: 'settings', sectionId: 's-sleep' },
  },
  {
    id: 'multi-group',
    badge: tk('第 4 步'),
    icon: 'people',
    title: tk('第 4 步：养多条鱼 & 拉群聊'),
    subtitle: tk('一条不够热闹？再孵几条性格各异的鱼，把她们拉进群里一起唠嗑斗嘴。'),
    bullets: [
      {
        icon: 'plus',
        title: tk('点「+」随时再孵新鱼'),
        desc: tk('在侧边栏或列表点「+」即可孵出更多宠物，每条鱼都有独立的记忆、房间和性格。'),
      },
      {
        icon: 'gear',
        title: tk('每条鱼都能单独配模型和语言'),
        desc: tk('可以让一条用 DeepSeek 说中文，另一条用 Claude 说英文或日语，在各自的设置里分开选就行。'),
      },
      {
        icon: 'people',
        title: tk('建个群聊看她们互相接梗'),
        desc: tk('点「+」新建群聊把几条鱼拉进来，你可以随时插话或 @ 某一条，她们之间也会自己斗嘴聊天。'),
      },
    ],
  },
  {
    id: 'mobile-channels',
    badge: tk('第 5 步'),
    icon: 'phone',
    title: tk('第 5 步：手机端 & 微信 / QQ / Telegram'),
    subtitle: tk('离开电脑也能随时找她：用安卓手机 App，或者直接接入你平时用的聊天软件。'),
    bullets: [
      {
        icon: 'phone',
        title: tk('安卓手机端：独立养鱼 / Wi-Fi 同步任选'),
        desc: tk('安卓 App 既能在手机上直接填 Key 独立运行，也能连同一个 Wi-Fi 和电脑同步家里的鱼。'),
      },
      {
        icon: 'chat',
        title: tk('接入微信、QQ（支持 QQ 群）和 Telegram'),
        desc: tk('在「设置 → 聊天软件」按步骤配好后，就能直接在微信、QQ（私聊和 QQ 群都支持）或 Telegram 找她。'),
        tip: true,
      },
      {
        icon: 'link',
        title: tk('换个地方聊，还是同一个她'),
        desc: tk('无论在电脑、手机还是聊天软件里说话，记忆都是打通的，她都记得你们刚才聊到哪。'),
      },
    ],
    jump: { label: tk('去设置聊天软件'), tab: 'settings', sectionId: 's-chatapps' },
  },
  {
    id: 'tools-safety',
    badge: tk('第 6 步'),
    icon: 'spark',
    title: tk('第 6 步：帮手能力 & 安全放心'),
    subtitle: tk('她不只会陪聊，还能上网查资料、逛视频站、处理文件——所有敏感操作都会先问你。'),
    bullets: [
      {
        icon: 'tv',
        title: tk('上网搜资料、读文件、逛 B 站 / 抖音'),
        desc: tk('在设置里按需开启后，她能帮你上网搜索、读写工作目录文件，还能用自己的浏览器刷 B 站和抖音。'),
      },
      {
        icon: 'terminal',
        title: tk('技能（Skills）& MCP 工具扩展'),
        desc: tk('技能是写好的实用说明书，MCP 可连接更多外部工具；想用哪个就开哪个，用不到随时关。'),
      },
      {
        icon: 'check',
        title: tk('「先问我」审批卡，本教程随时可重开'),
        desc: tk('涉及删文件、发评论等敏感操作，都会先弹「先问我」卡片等你点允许。以后在设置或「?」按钮里随时能重看本教程！'),
        tip: true,
      },
    ],
    jump: { label: tk('去设置帮手能力'), tab: 'settings', sectionId: 's-tools' },
  },
]

// ---------- shared lightweight store so openTutorial() works from anywhere ----------
interface TutState {
  open: boolean
  step: number
  dir: 'next' | 'prev'
}

let state: TutState = { open: false, step: 0, dir: 'next' }
let autoChecked = false
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function snapshot() {
  return state
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** True only on first ready launch before the user has skipped or completed the tutorial. */
export function shouldAutoShowTutorial(): boolean {
  const s = safeStorage()
  if (!s) return false
  try {
    return !s.getItem(TUTORIAL_DONE_KEY)
  } catch {
    return false
  }
}

/** Persist that the user has seen or skipped the tutorial so it never auto-opens again. */
export function markTutorialDone(): void {
  const s = safeStorage()
  if (!s) return
  try {
    s.setItem(TUTORIAL_DONE_KEY, '1')
  } catch {
    /* private mode or quota full */
  }
}

/** Open the tutorial overlay from anywhere (Settings, sidebar, header button). */
export function openTutorial(step = 0): void {
  const clamped = Math.max(0, Math.min(STEPS.length - 1, Math.floor(step)))
  state = { open: true, step: clamped, dir: 'next' }
  emit()
}

/** Close the tutorial overlay; marks done by default so it never nags again. */
export function closeTutorial(markDone = true): void {
  if (markDone) markTutorialDone()
  if (!state.open) return
  state = { ...state, open: false }
  emit()
}

function goStep(next: number) {
  const clamped = Math.max(0, Math.min(STEPS.length - 1, next))
  if (clamped === state.step) return
  state = { ...state, step: clamped, dir: clamped >= state.step ? 'next' : 'prev' }
  emit()
}

function defaultJumpTab(tab: string, sectionId?: string) {
  set({ tab: tab as Tab })
  if (!sectionId) return
  let tries = 0
  const scroll = () => {
    const el = document.getElementById(sectionId)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    if (++tries < 8) setTimeout(scroll, 60)
  }
  requestAnimationFrame(scroll)
}

/** Crisp "?" help icon matching OpenFish's 24px 1.9-stroke icon language. */
function HelpIcon({ size = 20 }: { size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="8.8" />
      <path d="M9.6 9.5a2.6 2.6 0 0 1 4.9.9c0 1.6-2.5 2-2.5 3.4" />
      <circle cx="12" cy="16.9" r=".8" fill="currentColor" stroke="none" />
    </svg>
  )
}

export interface TutorialProps {
  /** Called when the user clicks a step's quick-jump button (e.g. jump to Settings -> s-model). */
  onJumpTab?: (tab: string, sectionId?: string) => void
  /** Auto-open once on first ready launch if not yet dismissed/completed. Defaults to true. */
  autoShow?: boolean
}

export function Tutorial({ onJumpTab, autoShow = true }: TutorialProps) {
  useLang()
  const { open, step, dir } = useSyncExternalStore(subscribe, snapshot)
  const modalRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const touchRef = useRef<{ x: number; y: number } | null>(null)

  // Auto-show once on first ready launch; never nags again once dismissed or completed.
  useEffect(() => {
    if (!autoShow || autoChecked) return
    autoChecked = true
    if (shouldAutoShowTutorial()) openTutorial(0)
  }, [autoShow])

  // Mobile back button / gesture closes the tutorial instead of leaving the app.
  useEffect(() => {
    if (!open) return
    return onBack(() => closeTutorial(true))
  }, [open])

  // Focus modal on open and support keyboard navigation (Left / Right / Escape).
  useEffect(() => {
    if (!open) return
    modalRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeTutorial(true)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        if (state.step < STEPS.length - 1) goStep(state.step + 1)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        if (state.step > 0) goStep(state.step - 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Reset scroll to top when switching steps so mobile readers see the top of each page.
  useEffect(() => {
    if (!open) return
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }, [open, step])

  if (!open) return null

  const cur = STEPS[step] ?? STEPS[0]
  const total = STEPS.length
  const isFirst = step === 0
  const isLast = step === total - 1
  const progressPct = Math.round(((step + 1) / total) * 100)

  const handleSkip = () => closeTutorial(true)

  const handleNext = () => {
    if (isLast) closeTutorial(true)
    else goStep(step + 1)
  }

  const handleJump = () => {
    if (!cur.jump) return
    const { tab, sectionId } = cur.jump
    closeTutorial(true)
    if (onJumpTab) onJumpTab(tab, sectionId)
    else defaultJumpTab(tab, sectionId)
  }

  const onTouchStart = (e: React.TouchEvent) => {
    const pt = e.touches[0]
    if (!pt) return
    touchRef.current = { x: pt.clientX, y: pt.clientY }
  }

  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touchRef.current
    touchRef.current = null
    const pt = e.changedTouches[0]
    if (!start || !pt) return
    const dx = pt.clientX - start.x
    const dy = pt.clientY - start.y
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.25) return
    if (dx < 0 && !isLast) goStep(step + 1)
    else if (dx > 0 && !isFirst) goStep(step - 1)
  }

  return (
    <div
      className="tut-veil"
      role="presentation"
      onClick={e => { if (e.target === e.currentTarget) handleSkip() }}
    >
      <div
        ref={modalRef}
        className="tut-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tut-title"
        tabIndex={-1}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <div className="tut-handle" aria-hidden="true" />
        <div className="tut-progress" aria-hidden="true">
          <div className="tut-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>

        <header className="tut-head">
          <div className="tut-head-left">
            <span className="tut-step-badge">{t(cur.badge)}</span>
            <span className="tut-step-num" aria-live="polite">{t('{cur} / {total}', { cur: step + 1, total })}</span>
          </div>
          <div className="tut-head-right">
            <button type="button" className="tut-skip-top" onClick={handleSkip}>
              {t('跳过教程')}
            </button>
            <button
              type="button"
              className="icon-btn tut-close-btn"
              onClick={handleSkip}
              aria-label={t('关闭教程')}
              title={t('关闭')}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        </header>

        <div ref={bodyRef} className="tut-body">
          <div key={cur.id} className={'tut-stage dir-' + dir}>
            <div className="tut-hero">
              <div className={'tut-hero-art' + (cur.mascot ? ' mascot' : '')} aria-hidden="true">
                {cur.mascot
                  ? <img src="/art/icons/icon-192.png" alt="" width={54} height={54} />
                  : <Icon name={cur.icon} size={26} />}
              </div>
              <div className="tut-hero-text">
                <h2 id="tut-title" className="tut-title">{t(cur.title)}</h2>
                <p className="tut-sub">{t(cur.subtitle)}</p>
                {cur.pills && (
                  <div className="tut-pills">
                    {cur.pills.map(p => (
                      <span key={p} className="tut-pill">{t(p)}</span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <ul className="tut-cards">
              {cur.bullets.map(b => (
                <li key={b.title} className={'tut-card' + (b.tip ? ' tip' : '')}>
                  <span className="tut-card-ic" aria-hidden="true">
                    <Icon name={b.icon} size={19} />
                  </span>
                  <div className="tut-card-body">
                    <strong>{t(b.title)}</strong>
                    <p>{t(b.desc)}</p>
                  </div>
                </li>
              ))}
            </ul>

            {cur.jump && (
              <div className="tut-jump-row">
                <button type="button" className="tut-jump-btn" onClick={handleJump}>
                  <span>{t(cur.jump.label)}</span>
                  <Icon name="chevron" size={16} />
                </button>
              </div>
            )}
          </div>
        </div>

        <footer className="tut-foot">
          <div className="tut-dots-row">
            <div className="tut-dots" role="tablist" aria-label={t('教程步骤')}>
              {STEPS.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === step}
                  aria-label={t('第 {n} 页：{title}', { n: idx + 1, title: t(s.title) })}
                  title={t(s.title)}
                  className={'tut-dot-btn' + (idx === step ? ' on' : idx < step ? ' done' : '')}
                  onClick={() => goStep(idx)}
                >
                  <span className="tut-dot" aria-hidden="true" />
                </button>
              ))}
            </div>
            <span className="tut-kbd-hint" aria-hidden="true">{t('← / → 翻页 · Esc 关闭')}</span>
          </div>

          <div className="tut-actions">
            <button type="button" className="btn ghost tut-skip-foot" onClick={handleSkip}>
              {t('跳过教程')}
            </button>
            <div className="tut-actions-right">
              {!isFirst && (
                <button type="button" className="btn" onClick={() => goStep(step - 1)}>
                  <Icon name="back" size={16} />
                  <span>{t('上一步')}</span>
                </button>
              )}
              <button type="button" className="btn primary" onClick={handleNext}>
                <span>{isLast ? t('开始养鱼') : t('下一步')}</span>
                <Icon name={isLast ? 'check' : 'chevron'} size={16} />
              </button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  )
}

export interface TutorialTriggerProps {
  /** Visual style for where it is placed: compact button (default), icon-only header button, desktop sidebar nav item, or Settings entry card. */
  variant?: 'button' | 'icon' | 'nav' | 'card'
  /** Optional step index (0–6) to open directly on. */
  step?: number
  className?: string
}

/** Small unobtrusive entry point to reopen the tutorial anytime (sidebar, header, or Settings). */
export function TutorialTrigger({ variant = 'button', step = 0, className }: TutorialTriggerProps) {
  useLang()
  const onClick = () => openTutorial(step)
  const cls = (base: string) => (className ? `${base} ${className}` : base)

  if (variant === 'icon') {
    return (
      <button
        type="button"
        className={cls('icon-btn tut-trigger-icon')}
        onClick={onClick}
        title={t('查看新手教程')}
        aria-label={t('查看新手教程')}
      >
        <HelpIcon size={20} />
      </button>
    )
  }

  if (variant === 'nav') {
    return (
      <button
        type="button"
        className={cls('nav-btn tut-trigger-nav')}
        onClick={onClick}
        title={t('查看新手教程')}
      >
        <span className="nav-ic"><HelpIcon size={22} /></span>
        <span>{t('教程')}</span>
      </button>
    )
  }

  if (variant === 'card') {
    return (
      <button type="button" className={cls('tut-trigger-card')} onClick={onClick}>
        <span className="tut-trigger-card-ic" aria-hidden="true"><HelpIcon size={22} /></span>
        <span className="tut-trigger-card-text">
          <strong>{t('使用教程')}</strong>
          <span>{t('7 页上手指南，配 Key、喂鱼、拉群、连手机一看就会')}</span>
        </span>
        <Icon name="chevron" size={18} />
      </button>
    )
  }

  return (
    <button
      type="button"
      className={cls('tut-trigger-btn')}
      onClick={onClick}
      title={t('查看新手教程')}
    >
      <HelpIcon size={17} />
      <span>{t('使用教程')}</span>
    </button>
  )
}
