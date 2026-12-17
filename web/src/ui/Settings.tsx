import { useEffect, useState, type ReactNode } from 'react'
import { api } from '../api.ts'
import type { Config, ContextStats, DeepPartial } from '../api.ts'
import { applyFontScale, errText, set, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { petName } from '../util.ts'
import { Dialog } from './Viewer.tsx'

async function save(p: DeepPartial<Config>, quiet = false) {
  try {
    const config = await api.patchSettings(p)
    set({ config })
    if (!quiet) toast('保存好了')
    return true
  } catch (e) { toast(errText(e), 'error'); return false }
}

function Section({ id, title, desc, children }: { id: string; title: string; desc?: string; children: ReactNode }) {
  return (
    <section className="set-section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {desc && <p className="set-desc">{desc}</p>}
      {children}
    </section>
  )
}

function Toggle({ label, desc, checked, onChange }: { label: string; desc?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle-row">
      <span className="toggle-text"><span>{label}</span>{desc && <small>{desc}</small>}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
    </label>
  )
}

export function Settings() {
  const config = useStore(s => s.config)
  const profile = useStore(s => s.profile)
  if (!config) return <section className="page"><div className="state" role="status"><span className="spinner" />正在读设置…</div></section>
  return (
    <section className="page settings" aria-labelledby="set-title">
      <header className="page-head"><h1 id="set-title">设置</h1></header>
      <ModelSection config={config} />
      <HumanSection config={config} name={petName(profile)} />
      <PersonaSection name={petName(profile)} />
      <ToolsSection config={config} />
      <DisplaySection config={config} />
      <ContextSection />
      <PhoneSection />
    </section>
  )
}

export function KeyFields({ initial, onSaved, compact }: { initial: Config['provider']; onSaved?: () => void; compact?: boolean }) {
  const [apiKey, setKey] = useState('')
  const [baseUrl, setBase] = useState(initial.baseUrl || 'https://api.deepseek.com')
  const [model, setModel] = useState(initial.model || 'deepseek-chat')
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = useState<'' | 'test' | 'save'>('')
  const hasKey = !!initial.apiKey
  const doTest = async () => {
    setBusy('test'); setTest(null)
    try { setTest(await api.testKey(compact ? { apiKey, baseUrl: initial.baseUrl, model: initial.model } : { apiKey, baseUrl, model })) } catch (e) { setTest({ ok: false, message: errText(e) }) }
    setBusy('')
  }
  const doSave = async () => {
    setBusy('save')
    if (await save({ provider: compact ? { apiKey } : { apiKey, baseUrl, model } }, !!onSaved)) { setKey(''); onSaved?.() }
    setBusy('')
  }
  return (
    <div className="fields">
      <label className="field">
        <span className="field-label">DeepSeek API key</span>
        <input type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={e => { setKey(e.target.value); setTest(null) }}
          placeholder={hasKey ? `已经填过了（${initial.apiKey}），不改就留空` : 'sk- 开头的一串字母和数字'} />
      </label>
      {!compact && (
        <div className="field-pair">
          <label className="field"><span className="field-label">接口地址</span><input value={baseUrl} onChange={e => setBase(e.target.value)} spellCheck={false} /></label>
          <label className="field"><span className="field-label">模型</span><input value={model} onChange={e => setModel(e.target.value)} spellCheck={false} /></label>
        </div>
      )}
      {test && <p className={'test-result ' + (test.ok ? 'ok' : 'bad')} role="status"><Icon name={test.ok ? 'check' : 'alert'} size={24} />{test.message}</p>}
      <div className="row-actions">
        <button type="button" className="btn" disabled={!!busy || (!apiKey && !hasKey)} onClick={() => void doTest()}>{busy === 'test' ? '正在试…' : '试一下能不能用'}</button>
        <button type="button" className="btn primary" disabled={!!busy || (!apiKey && !hasKey) || (!!onSaved && !apiKey && !hasKey)} onClick={() => void doSave()}>
          {busy === 'save' ? '保存中…' : onSaved ? '保存，下一步' : '保存'}
        </button>
      </div>
    </div>
  )
}

function ModelSection({ config }: { config: Config }) {
  return (
    <Section id="s-model" title="模型" desc="她用哪个 AI 模型思考。一般只要填 key，别的不用动。">
      <KeyFields initial={config.provider} />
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
        <span className="field-label" id="lbl-speed">打字速度</span>
        <div className="slider-row">
          <span>慢慢打</span>
          <input type="range" aria-labelledby="lbl-speed" min={2} max={30} step={1} value={speed}
            onChange={e => setSpeed(Number(e.target.value))} onPointerUp={() => void save({ human: { typingSpeed: speed } }, true)}
            onKeyUp={() => void save({ human: { typingSpeed: speed } }, true)} />
          <span>秒回</span>
        </div>
        <small className="hint">大约每秒 {speed} 个字</small>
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
      <Toggle label="回复前先想一想" desc="更不容易说错话，但会慢一点" checked={(h as { thinking?: string }).thinking === 'low'}
        onChange={v => void save({ human: { thinking: v ? 'low' : 'off' } } as DeepPartial<Config>, true)} />
      <Toggle label="到点就睡觉" desc="睡着的时候她不会回消息，第二天醒了再回" checked={h.respectSleep} onChange={v => void save({ human: { respectSleep: v } }, true)} />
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
            <span className="choice-title">不用问</span><span className="choice-desc">她自己决定。省事，但她可能会改错东西</span>
          </label>
        </div>
      </fieldset>
      <label className="field">
        <span className="field-label">搜索服务的 key（可以不填）</span>
        <div className="inline-input">
          <input type="password" autoComplete="off" value={sk} onChange={e => setSk(e.target.value)} placeholder={t.searchKey ? `已填（${t.searchKey}）` : '不填也能搜，只是结果少一点'} />
          <button type="button" className="btn" disabled={!sk} onClick={() => void save({ tools: { searchKey: sk } }).then(ok => ok && setSk(''))}>保存</button>
        </div>
      </label>
    </Section>
  )
}

function DisplaySection({ config }: { config: Config }) {
  const pct = config.ui.fontScale > 3
  const [scale, setScale] = useState(Math.round((pct ? config.ui.fontScale / 100 : config.ui.fontScale || 1) * 100))
  const canNotify = 'Notification' in window && window.isSecureContext
  const commit = () => void save({ ui: { fontScale: pct ? scale : scale / 100 } }, true)
  return (
    <Section id="s-display" title="看着舒服" desc="字太小就往右拉。">
      <div className="field">
        <span className="field-label" id="lbl-fs">字号 {scale}%</span>
        <div className="slider-row">
          <span style={{ fontSize: '1rem' }}>字</span>
          <input type="range" aria-labelledby="lbl-fs" min={100} max={160} step={10} value={scale}
            onChange={e => { const v = Number(e.target.value); setScale(v); applyFontScale(v) }} onPointerUp={commit} onKeyUp={commit} />
          <span style={{ fontSize: '1.6rem' }}>字</span>
        </div>
      </div>
      <Toggle label="新消息提示音" checked={config.ui.sound} onChange={v => void save({ ui: { sound: v } }, true)} />
      <Toggle label="系统通知" checked={config.ui.notifications && canNotify}
        desc={canNotify ? '页面没打开的时候，她找你会弹系统通知' : '手机上通过局域网打开时浏览器不允许系统通知，新消息会在页面顶上提醒你'}
        onChange={async v => {
          if (!canNotify) { toast('这个浏览器在这里不能弹系统通知', 'error'); return }
          if (v && Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') {
            toast('浏览器没给通知权限，可以在地址栏左边的设置里打开', 'error'); return
          }
          void save({ ui: { notifications: v } }, true)
        }} />
    </Section>
  )
}

const fmtTok = (n: number) => n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万' : n.toLocaleString('zh-CN')
const PARTS: [keyof ContextStats['parts'], string, string][] = [
  ['persona', '人设', 'p1'], ['tools', '工具说明', 'p2'], ['misc', '长期记忆和前情提要', 'p3'], ['messages', '最近的聊天', 'p4'], ['reserve', '留给回复的空间', 'p5'],
]

function ContextSection() {
  const ctx = useStore(s => s.context)
  const compaction = useStore(s => s.compaction)
  const [busy, setBusy] = useState(false)
  useEffect(() => { api.context().then(c => set({ context: c })).catch(() => {}) }, [])
  const compact = async () => {
    setBusy(true)
    try { await api.compact() } catch (e) { toast(errText(e), 'error') }
    setBusy(false)
  }
  return (
    <Section id="s-ctx" title="她的脑容量" desc="她每次回话都要把下面这些一起读一遍。快满的时候会自动把旧的聊天整理成记忆，不会丢重要的事。">
      {!ctx ? <div className="state" role="status"><span className="spinner" />读取中…</div> : (
        <>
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
          <img className="qr" src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(info.svg)} alt={'扫码打开 ' + info.url} width={220} height={220} />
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
          <p>同一个 Wi-Fi 里的设备都能看到这个页面，但没有配对码进不来。可能要重启 OpenFish 才生效。</p>
        </Dialog>
      )}
    </Section>
  )
}
