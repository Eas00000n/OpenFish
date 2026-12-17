import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api, type ComputerStatus, type Knowledge } from '../api.ts'
import type { Config, ContextStats, OnboardingQuestion } from '../api.ts'
import { errText, saveSettings as save, set, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { petName } from '../util.ts'
import { shell } from '../shell.ts'
import { Dialog } from './Viewer.tsx'
import { Avatar } from './Avatar.tsx'
import { SizePicker, ThemePicker } from './Look.tsx'
import { fmtCtx, ModelSetup } from './ModelSetup.tsx'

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

// Scroll only the settings pane. scrollIntoView() would also scroll every ancestor it can, the app shell included.
function goTo(id: string) {
  const el = document.getElementById(id)
  let pane = el?.parentElement ?? null
  while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
  if (!el || !pane) return
  const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0
  const top = el.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - margin
  pane.scrollTo({ top: Math.max(0, top), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  el.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
}

const TOC: [string, string][] = [
  ['s-look', '外观'], ['s-pet', '她'], ['s-model', '模型'], ['s-human', '像个真人'], ['s-persona', '人设'], ['s-tools', '让她干活'],
  ['s-computer', '电脑操作'], ['s-ctx', '脑容量'], ['s-phone', '手机配对'],
]

export function Settings() {
  const config = useStore(s => s.config)
  const profile = useStore(s => s.profile)
  const desktopApp = !!shell()?.setOpenAtLogin
  if (!config) return <section className="page"><div className="state" role="status"><span className="spinner" />正在读设置…</div></section>
  const name = petName(profile)
  return (
    <div className="page settings-layout">
      <nav className="set-toc" aria-label="设置目录">
        {[...TOC, ...(desktopApp ? [['s-app', '桌面应用'] as [string, string]] : [])].map(([id, label]) => (
          <a key={id} href={'#' + id} onClick={e => { e.preventDefault(); goTo(id) }}>{label}</a>
        ))}
      </nav>
      <section className="settings" aria-labelledby="set-title">
        <header className="page-head"><h1 id="set-title">设置</h1></header>
        <Section id="s-look" title="外观" desc="颜色和字的大小只记在这台设备上，手机和电脑可以不一样。">
          <ThemePicker />
          <div className="field" style={{ marginTop: 18 }}><span className="field-label">字的大小</span><SizePicker /></div>
          <Toggle label="显示「她在想什么」" desc="她回话前的思考过程，默认折叠着，点开才看得到" checked={config.ui.showThinking !== false}
            onChange={v => void save({ ui: { showThinking: v } }, true)} />
          <Notify config={config} />
        </Section>
        <PetSection name={name} />
        <Section id="s-model" title="模型" desc={`${name}用哪家的 AI 模型思考。换服务商的时候，别家的 key 会留着，换回去不用重填。`}>
          <ModelSetup />
          {config.provider.apiKey && (
            <DeleteKey label={`现在这家服务商存着的 key：${config.provider.apiKey}`} what="这个 API key"
              note={`删掉以后${name}就没法回你了，要重新填一个 key 才行。`} onDelete={() => save({ provider: { apiKey: null } } as unknown as Parameters<typeof save>[0])} />
          )}
        </Section>
        <HumanSection config={config} name={name} />
        <PersonaSection name={name} />
        <ToolsSection config={config} />
        <ComputerSection config={config} name={name} />
        <ContextSection config={config} />
        <PhoneSection />
        {desktopApp && <AppSection />}
      </section>
    </div>
  )
}

function Notify({ config }: { config: Config }) {
  const canNotify = 'Notification' in window && window.isSecureContext
  return (
    <>
      <Toggle label="新消息提示音" checked={config.ui.sound} onChange={v => void save({ ui: { sound: v } }, true)} />
      <Toggle label="系统通知" checked={config.ui.notifications && canNotify}
        desc={canNotify ? '页面没在前面的时候，她找你会弹系统通知' : '手机上通过局域网打开时浏览器不允许系统通知，新消息会在页面顶上提醒你'}
        onChange={async v => {
          if (!canNotify) { toast('这个浏览器在这里不能弹系统通知', 'error'); return }
          if (v && Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') {
            toast('浏览器没给通知权限，可以在地址栏左边的设置里打开', 'error'); return
          }
          void save({ ui: { notifications: v } }, true)
        }} />
    </>
  )
}

const KNOW_FALLBACK = [
  { value: 'kid', label: '傻子（小孩）', desc: '懂的东西像个小孩，很多事真的不知道' },
  { value: 'normal', label: '正常人（大学学历）', desc: '像个普通大学生，懂得挺多但不是专家' },
  { value: 'ai', label: 'AI 助手（不设上限）', desc: '知道的都会认真告诉你' },
]

function PetSection({ name }: { name: string }) {
  const profile = useStore(s => s.profile)
  const [opts, setOpts] = useState<NonNullable<OnboardingQuestion['options']>>(KNOW_FALLBACK)
  const level = useStore(s => s.knowledge)
  const [note, setNote] = useState('')
  useEffect(() => {
    api.questions().then(qs => { const k = qs.find(q => q.id === 'knowledge'); if (k?.options?.length) setOpts(k.options) }).catch(() => {})
  }, [])
  const pick = async (v: string) => {
    const old = level
    set({ knowledge: v }); setNote('')
    try {
      const r = await api.setKnowledge(v as Knowledge)
      if (r?.knowledge) set({ knowledge: r.knowledge })
      if (r?.note) setNote(r.note); else toast('改好了，下一句话开始生效')
    } catch (e) { set({ knowledge: old }); toast(errText(e), 'error') }
  }
  return (
    <Section id="s-pet" title={name} desc="她的头像和懂多少东西。">
      <div className="avatar-row field">
        <Avatar profile={profile} size={64} />
        <button type="button" className="btn" onClick={() => set({ avatarPicker: true })}>换头像</button>
      </div>
      <fieldset className="field">
        <legend className="field-label">她懂多少东西</legend>
        <div className="choice-grid three">
          {opts.map(o => (
            <label key={o.value} className={'choice' + (level === o.value ? ' on' : '')}>
              <input type="radio" name="knowledge" checked={level === o.value} onChange={() => void pick(o.value)} />
              <span className="choice-title">{o.label}</span>{o.desc && <span className="choice-desc">{o.desc}</span>}
            </label>
          ))}
        </div>
        {note && <p className="test-result ok" role="status"><Icon name="check" size={18} /><span>{note}</span></p>}
        <small className="hint">超出这个水平的东西她是真的不懂。改了以后只换掉人设里讲「懂多少」的那一段，你自己改过的地方不动。</small>
      </fieldset>
    </Section>
  )
}

const PROACTIVE: [Config['human']['proactive'], string, string][] = [
  ['off', '从不', '只有你找她，她才说话'], ['low', '偶尔', '一天也就一两次'], ['normal', '平常', '像朋友一样时不时来找你'], ['high', '粘人', '经常来找你聊天'],
]

function HumanSection({ config, name }: { config: Config; name: string }) {
  const h = config.human
  const [speed, setSpeed] = useState(h.typingSpeed)
  return (
    <Section id="s-human" title="像个真人" desc={`这些决定${name}打字有多快、会不会主动找你。`}>
      <div className="field">
        <span className="field-label" id="lbl-speed">打字速度<small>大约每秒 {speed} 个字</small></span>
        <div className="slider-row">
          <span>慢慢打</span>
          <input type="range" aria-labelledby="lbl-speed" min={2} max={30} step={1} value={speed}
            onChange={e => setSpeed(Number(e.target.value))} onPointerUp={() => void save({ human: { typingSpeed: speed } }, true)}
            onKeyUp={() => void save({ human: { typingSpeed: speed } }, true)} />
          <span>秒回</span>
        </div>
      </div>
      <fieldset className="field">
        <legend className="field-label">主动找你</legend>
        <div className="choice-grid">
          {PROACTIVE.map(([v, label, desc]) => (
            <label key={v} className={'choice' + (h.proactive === v ? ' on' : '')}>
              <input type="radio" name="proactive" checked={h.proactive === v} onChange={() => void save({ human: { proactive: v } }, true)} />
              <span className="choice-title">{label}</span><span className="choice-desc">{desc}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <Toggle label="到点就睡觉" desc="睡觉时间找她会把她吵醒，她会迷迷糊糊、回得慢一点，有急事就马上回；关掉的话她不睡觉，半夜也像白天一样回你" checked={h.respectSleep} onChange={v => void save({ human: { respectSleep: v } }, true)} />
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
    try { await api.savePersona(text!); setOrig(text!); toast('人设改好了，下一句话开始生效') } catch (e) { toast(errText(e), 'error') }
  }
  return (
    <Section id="s-persona" title="人设" desc={`这是${name}是谁、怎么说话的说明。直接改文字就行，写得越具体她越像。`}>
      {err && <p className="state error" role="alert">{err}</p>}
      {text === null && !err && <div className="state" role="status"><span className="spinner" />读取中…</div>}
      {text !== null && (
        <>
          <label className="sr-only" htmlFor="persona">人设</label>
          <textarea id="persona" className="persona" value={text} onChange={e => setText(e.target.value)} rows={14} spellCheck={false} />
          <div className="row-actions">
            <span className="hint">{text.length} 个字</span>
            <span className="grow" />
            <button type="button" className="btn" disabled={text === orig} onClick={() => setText(orig)}>撤销修改</button>
            <button type="button" className="btn primary" disabled={text === orig || !text.trim()} onClick={() => setConfirm(true)}>保存人设</button>
          </div>
        </>
      )}
      {confirm && (
        <Dialog title="保存新的人设？" onClose={() => setConfirm(false)} actions={<>
          <button type="button" className="btn primary" onClick={() => void doSave()}>保存</button>
          <button type="button" className="btn" data-autofocus onClick={() => setConfirm(false)}>再想想</button>
        </>}>
          <p>{name}会从下一句话开始按新的人设说话。改人设会让下一次回复慢一点、贵一点，因为之前缓存的内容要重新算。</p>
        </Dialog>
      )}
    </Section>
  )
}

function ToolsSection({ config }: { config: Config }) {
  const t = config.tools
  const [ws, setWs] = useState(t.workspace)
  const [sk, setSk] = useState('')
  return (
    <Section id="s-tools" title="让她干活" desc="她能在这个文件夹里读写文件、上网搜东西。">
      <label className="field">
        <span className="field-label">工作文件夹</span>
        <div className="inline-input">
          <input value={ws} onChange={e => setWs(e.target.value)} spellCheck={false} />
          <button type="button" className="btn" disabled={ws === t.workspace || !ws.trim()} onClick={() => void save({ tools: { workspace: ws.trim() } })}>保存</button>
        </div>
        {shell()?.revealWorkspace && ws === t.workspace && <button type="button" className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => void shell()!.revealWorkspace!()}>{shell()!.platform === 'darwin' ? '在访达里打开' : '打开这个文件夹'}</button>}
      </label>
      <fieldset className="field">
        <legend className="field-label">动你电脑上的东西之前</legend>
        <div className="choice-grid two">
          <label className={'choice' + (t.approval === 'ask' ? ' on' : '')}>
            <input type="radio" name="approval" checked={t.approval === 'ask'} onChange={() => void save({ tools: { approval: 'ask' } }, true)} />
            <span className="choice-title">先问我</span><span className="choice-desc">改文件、运行命令、往网上发东西之前，先弹出来让你点允许</span>
          </label>
          <label className={'choice' + (t.approval === 'auto' ? ' on' : '')}>
            <input type="radio" name="approval" checked={t.approval === 'auto'} onChange={() => void save({ tools: { approval: 'auto' } }, true)} />
            <span className="choice-title">不用问</span><span className="choice-desc">她自己决定。省事，但她可能会改错东西。点赞、评论这类别人能看到的事，还是每次都会问你</span>
          </label>
        </div>
      </fieldset>
      <label className="field">
        <span className="field-label">搜索服务的 key<small>可以不填</small></span>
        <div className="inline-input">
          <input type="password" autoComplete="off" value={sk} onChange={e => setSk(e.target.value)} placeholder={t.searchKey ? `已填（${t.searchKey}）` : '不填也能搜，只是结果少一点'} />
          <button type="button" className="btn" disabled={!sk} onClick={() => void save({ tools: { searchKey: sk } }).then(ok => ok && setSk(''))}>保存</button>
        </div>
      </label>
      {t.searchKey && <DeleteKey what="搜索服务的 key" note="删掉以后还能搜，只是结果少一点。"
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
      <button type="button" className="link-btn" onClick={() => setAsk(true)}>删掉这个 key</button>
      {ask && (
        <Dialog title={`删掉${what}？`} onClose={() => setAsk(false)} actions={<>
          <button type="button" className="btn danger" onClick={() => { setAsk(false); void onDelete().then(ok => ok && toast('删掉了')) }}>删掉</button>
          <button type="button" className="btn" data-autofocus onClick={() => setAsk(false)}>先不了</button>
        </>}>
          <p>{note}</p>
        </Dialog>
      )}
    </div>
  )
}

const MINUTES = [10, 20, 30, 60, 120]

function ComputerSection({ config, name }: { config: Config; name: string }) {
  const c = config.computer ?? { enabled: true, desktop: false, maxMinutes: 30 }
  const selfStart = !!c.selfStart
  const [st, setSt] = useState<ComputerStatus | null>(null)
  const [ask, setAsk] = useState(false)
  const load = () => { api.computer().then(setSt).catch(() => setSt(null)) }
  useEffect(load, [c.enabled, c.desktop])
  useEffect(() => { const f = () => { if (!document.hidden) load() }; document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f) }, [])
  const sh = shell()
  const Perm = ({ s }: { s?: { ok: boolean; why?: string } }) => !s ? null : (
    <p className="perm"><Icon name={s.ok ? 'check' : 'alert'} size={16} /><span className={s.ok ? 'ok' : 'bad'}>{s.ok ? '准备好了' : '还不能用'}</span>{s.why && <span>{s.why}</span>}</p>
  )
  return (
    <Section id="s-computer" title="电脑操作" desc={`${name}可以自己刷抖音、逛 B 站，边看边在聊天里跟你说感受。点赞、评论、关注这些别人看得到的事，每次都会先问你；她不会输密码，也不会付钱。`}>
      <Toggle label="她自己的浏览器窗口" checked={c.enabled} onChange={v => void save({ computer: { enabled: v } }, true)}
        desc="一个单独的窗口，和你自己的浏览器分开，登录也是分开的。要登录的网站，她会叫你来扫码。" />
      {c.enabled && <Perm s={st?.browser} />}
      <Toggle label="让她用你真正的屏幕" checked={c.desktop}
        onChange={v => v ? setAsk(true) : void save({ computer: { desktop: false } }, true)}
        desc="默认关着。打开以后，她能看到你屏幕上的所有东西，也能动你的鼠标和键盘。" />
      {c.desktop && (
        <>
          <Perm s={st?.desktop} />
          {st && !st.desktop.ok && sh?.openPrivacySettings && (
            <div className="row-actions" style={{ marginBottom: 8 }}>
              <button type="button" className="btn small" onClick={() => void sh.openPrivacySettings!('screen')}>打开「屏幕录制」权限</button>
              <button type="button" className="btn small" onClick={() => void sh.openPrivacySettings!('accessibility')}>打开「辅助功能」权限</button>
            </div>
          )}
        </>
      )}
      <fieldset className="field" style={{ marginTop: 10 }}>
        <legend className="field-label">每次最多用多久</legend>
        <div className="presets" role="radiogroup">
          {[...new Set([...MINUTES, c.maxMinutes])].sort((a, b) => a - b).map(m => (
            <button key={m} type="button" role="radio" aria-checked={c.maxMinutes === m} className={'preset' + (c.maxMinutes === m ? ' on' : '')}
              onClick={() => void save({ computer: { maxMinutes: m } }, true)}>{m >= 60 ? `${m / 60} 小时` : `${m} 分钟`}</button>
          ))}
        </div>
        <small className="hint">到时间她会自己停下，跟你说说都看了什么。</small>
      </fieldset>
      <Toggle label="闲着的时候可以自己去刷" checked={selfStart} disabled={!c.enabled}
        onChange={v => void save({ computer: { selfStart: v } }, true)}
        desc="默认关着。打开以后，她没事干的时候偶尔会自己去刷一会儿抖音，看到有意思的会来找你说。" />
      {ask && (
        <Dialog title="让她用你真正的屏幕？" onClose={() => setAsk(false)} actions={<>
          <button type="button" className="btn danger" onClick={() => { setAsk(false); void save({ computer: { desktop: true } }, true) }}>我知道了，打开</button>
          <button type="button" className="btn" data-autofocus onClick={() => setAsk(false)}>先不了</button>
        </>}>
          <div className="warn-box">
            <p><b>她能看到你屏幕上的所有东西</b>，包括聊天、文件和网页。截图会发给你选的模型服务商。</p>
            <p>她能动你的鼠标和键盘，可能会点错。</p>
          </div>
          <p>每次开始前她都会先问你。用的时候你按 Esc、动一下鼠标，或者点「停下」，她马上就停。</p>
          <p>只是想让她刷抖音、逛网页的话，用她自己的浏览器窗口就够了，不用打开这个。</p>
        </Dialog>
      )}
    </Section>
  )
}

const fmtTok = (n: number) => n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万' : n.toLocaleString('zh-CN')
const PARTS: [keyof ContextStats['parts'], string, string][] = [
  ['persona', '人设', 'p1'], ['tools', '工具说明', 'p2'], ['misc', '长期记忆和前情提要', 'p3'], ['messages', '最近的聊天', 'p4'], ['reserve', '留给回复的空间', 'p5'],
]
const MIN_CTX = 16_000
const CTX_PRESETS: [number, string][] = [[128_000, '省钱'], [256_000, '默认'], [512_000, '']]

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
  const presets: [number, string][] = [...CTX_PRESETS.filter(([v]) => v < max), [max, CTX_PRESETS.find(([v]) => v === max)?.[1] || '最大']]
  const compact = async () => {
    setBusy(true)
    try { await api.compact() } catch (e) { toast(errText(e), 'error') }
    setBusy(false)
  }
  return (
    <Section id="s-ctx" title="脑容量" desc="她每次回话，都要把人设、记忆和最近的聊天一起读一遍。这里决定一次最多读多少。">
      <div className="field">
        <span className="field-label" id="lbl-ctx">最多记住多少<small>{limit ? `这个模型最多 ${fmtCtx(limit)}` : '这个模型的上限不清楚，太大的话服务商可能会报错'}</small></span>
        <div className="ctx-size">
          <input type="range" min={0} max={1000} step={1} value={toPos(val)} aria-labelledby="lbl-ctx" aria-valuetext={fmtCtx(val)}
            onChange={e => setVal(fromPos(Number(e.target.value)))} onPointerUp={() => void commit(val)} onKeyUp={() => void commit(val)} />
          <label className="sr-only" htmlFor="ctx-num">多少千 token</label>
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
          <p><b>大概能装下 {fmtTok(Math.round(val * 1.3)).replace(' ', '')}个字的聊天。</b>k 就是千；token 是模型数文字的单位，一个汉字差不多一个 token。</p>
          <p><b>越大</b>，她越不容易忘了前面聊过什么；但每次回话都要重新读一遍，所以会更慢、更贵。重复读的部分有缓存，便宜很多。</p>
          <p><b>满了也不怕</b>：她会把旧的聊天整理成长期记忆，重要的事不会丢。</p>
        </div>
      </div>
      {!ctx ? <div className="state" role="status"><span className="spinner" />读取中…</div> : (
        <>
          <span className="field-label">现在用了多少</span>
          <div className="ctx-bar" role="img" aria-label={`用了 ${fmtTok(ctx.used)} / ${fmtTok(ctx.max)} tokens`}>
            {PARTS.map(([k, , cls]) => <span key={k} className={cls} style={{ width: (ctx.parts[k] / ctx.max) * 100 + '%' }} />)}
          </div>
          <ul className="ctx-legend">
            {PARTS.map(([k, label, cls]) => <li key={k}><i className={cls} /><span>{label}</span><span className="num">{fmtTok(ctx.parts[k])}</span></li>)}
            <li><i className="free" /><span>空着</span><span className="num">{fmtTok(Math.max(0, ctx.max - Object.values(ctx.parts).reduce((a, b) => a + b, 0)))}</span></li>
          </ul>
          <dl className="ctx-stats">
            <div><dt>已用</dt><dd>{Math.round((ctx.used / ctx.max) * 100)}%</dd></div>
            <div><dt>缓存命中</dt><dd>{Math.round(ctx.cacheHitRate * 100)}%</dd></div>
            <div><dt>整理过</dt><dd>{ctx.compactions} 次</dd></div>
            <div><dt>一共用了</dt><dd>{fmtTok(ctx.tokensTotal)}</dd></div>
          </dl>
          <p className="hint">缓存命中越高，回得越快也越省钱。</p>
          <div className="row-actions">
            <button type="button" className="btn" disabled={busy || compaction === 'start'} onClick={() => void compact()}>
              {compaction === 'start' ? <><span className="spinner" />正在整理…</> : '现在整理一次'}
            </button>
          </div>
        </>
      )}
    </Section>
  )
}

function PhoneSection() {
  const [info, setInfo] = useState<{ url: string; pin: string; svg: string } | null>(null)
  const [err, setErr] = useState('')
  const [lanAsk, setLanAsk] = useState(false)
  const config = useStore(s => s.config)
  const local = useStore(s => s.local)
  useEffect(() => { if (local) api.pairInfo().then(setInfo).catch(e => setErr(errText(e))) }, [config?.server.lan, local])
  if (!local) return (
    <Section id="s-phone" title="手机配对" desc="这台设备已经配好对了。要再连一部手机，请在电脑上打开这一页，那里会显示二维码和配对码。">
      <></>
    </Section>
  )
  return (
    <Section id="s-phone" title="手机配对" desc="手机和这台电脑连同一个 Wi-Fi，用手机相机扫下面的码，再输入配对码。">
      {config && !config.server.lan && (
        <div className="state">
          <p>现在只有这台电脑能打开。要在手机上用，得先允许同一个 Wi-Fi 里的设备连进来。</p>
          <button type="button" className="btn primary" onClick={() => setLanAsk(true)}>允许手机连接</button>
        </div>
      )}
      {err && <p className="state" role="status">{err}</p>}
      {info && config?.server.lan !== false && (
        <div className="pair-box">
          <img className="qr" src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(info.svg)} alt={'扫码打开 ' + info.url} width={190} height={190} />
          <div>
            <p className="field-label">或者在手机浏览器里输入</p>
            <p className="pair-url">{info.url}</p>
            <p className="field-label">配对码</p>
            <p className="pin" aria-label={'配对码 ' + info.pin.split('').join(' ')}>{info.pin}</p>
          </div>
        </div>
      )}
      {lanAsk && (
        <Dialog title="允许手机连接？" onClose={() => setLanAsk(false)} actions={<>
          <button type="button" className="btn primary" onClick={() => { setLanAsk(false); void save({ server: { lan: true } }) }}>允许</button>
          <button type="button" className="btn" data-autofocus onClick={() => setLanAsk(false)}>先不了</button>
        </>}>
          <p>同一个 Wi-Fi 里的设备都能看到这个页面，但没有配对码进不来。</p>
        </Dialog>
      )}
    </Section>
  )
}

function AppSection() {
  const sh = shell()!
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => { Promise.resolve(sh.getOpenAtLogin?.()).then(v => setOn(!!v)).catch(() => setOn(false)) }, [])
  return (
    <Section id="s-app" title="桌面应用">
      <Toggle label="开机自动打开" desc="电脑一开机她就在，不用每次自己点开" checked={!!on} disabled={on === null}
        onChange={async v => { setOn(v); try { await sh.setOpenAtLogin!(v) } catch (e) { setOn(!v); toast(errText(e), 'error') } }} />
    </Section>
  )
}
