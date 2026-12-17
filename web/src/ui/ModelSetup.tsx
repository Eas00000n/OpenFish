import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api.ts'
import type { Config, ModelInfo, ProviderPreset, ThinkingLevel } from '../api.ts'
import { errText, saveSettings, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { openExternal } from '../shell.ts'
import { t, tk, useLang } from '../i18n.ts'
import './model.css'

export const LEVELS = (): Record<ThinkingLevel, [string, string]> => ({
  off: [t('不想'), t('直接回，最快也最省')],
  low: [t('想一下'), t('回之前稍微想想，不容易说错')],
  medium: [t('认真想'), t('慢一点，想得更周全')],
  high: [t('想很久'), t('最慢也最贵，适合难题')],
})
const ALL: ThinkingLevel[] = ['off', 'low', 'medium', 'high']

export const fmtCtx = (n?: number) => !n ? '' : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`
const bare = (name: string) => name.replace(/\s*(（默认）|（預設）|\(default\))$/i, '') // the list says which one is the default; sentences don't need it
const host = (u: string) => { try { return new URL(u).host } catch { return '' } }
/** A host name that may break only after a dot (never as open.bigmodel.c / n). */
const hostBreaks = (h: string) => h.split('.').map((part, i) => i ? <span key={i}>.<wbr />{part}</span> : part)
const origin = (u: string) => { try { return new URL(u.trim()).origin.toLowerCase() } catch { return '' } }

/** Same slot rule as the server: the provider id for its own URL, `id@host` for any other. */
function savedKey(c: Config['provider'], p: ProviderPreset | undefined, id: string, baseUrl: string) {
  const keys = c.keys ?? {}
  const own = p?.baseUrl && origin(baseUrl) === origin(p.baseUrl)
  const k = own ? keys[id] : keys[`${id}@${host(baseUrl)}`] ?? (!p?.baseUrl ? keys[id] : '')
  return k || (id === c.id && baseUrl === c.baseUrl ? c.apiKey : '')
}

/** Provider names and key hints come from the hub in Chinese (src/core/providers.ts); these fixed ones have translations. */
export const PROVIDER_TEXT = [
  tk('DeepSeek（默认）'), tk('Kimi（月之暗面）'), tk('LM Studio（本机模型）'), tk('Ollama（本机模型）'), tk('OpenRouter（很多家模型）'), tk('智谱 GLM'),
  tk('火山方舟（豆包）'), tk('硅基流动'), tk('自定义（OpenAI 兼容接口）'), tk('通义千问（阿里云百炼）'),
  tk('AIza 开头'), tk('MiniMax 开放平台的 API Key'), tk('sk- 开头'), tk('sk- 开头的一串'), tk('sk- 开头；百炼控制台里创建'), tk('sk-ant- 开头'), tk('sk-or- 开头'),
  tk('xai- 开头'), tk('填服务商给的 key；本机模型可以不填'), tk('方舟控制台里创建的 API Key'), tk('智谱开放平台的 API Key'), tk('本机运行不需要 key'),
]
const known = new Set(PROVIDER_TEXT)
const local = (s: string) => known.has(s) ? t(s) : s
export const localProvider = (p: ProviderPreset): ProviderPreset => ({ ...p, name: local(p.name), keyHint: local(p.keyHint) })
export const useProviders = () => {
  const [list, setList] = useState<ProviderPreset[] | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { api.providers().then(setList).catch(e => setErr(errText(e))) }, [])
  const lang = useLang()
  const shown = useMemo(() => list?.map(localProvider) ?? null, [list, lang])
  return { list: shown, err }
}

/** Provider, key, model and thinking. The same block is the first-run step and the settings section. */
export function ModelSetup({ onDone, onBack, setup, config: given }: { onDone?: () => void; onBack?: () => void; setup?: boolean; config?: Config }) {
  const fromStore = useStore(s => s.config)!
  const config = given ?? fromStore
  const { list, err: listErr } = useProviders()
  const [pid, setPid] = useState(config.provider.id || 'deepseek')
  const preset = list?.find(p => p.id === pid)
  const [baseUrl, setBase] = useState(config.provider.baseUrl)
  const [apiKey, setKey] = useState('')
  const [model, setModel] = useState(config.provider.model)
  const [thinking, setThinking] = useState<ThinkingLevel>(config.human.thinking ?? 'low')
  const [models, setModels] = useState<{ list: ModelInfo[]; source: string; loading: boolean }>({ list: [], source: '', loading: false })
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = useState<'' | 'test' | 'save'>('')
  const [q, setQ] = useState('')
  const [all, setAll] = useState(false)

  const pick = (p: ProviderPreset) => {
    if (p.id === pid) return
    setPid(p.id); setTest(null); setKey('')
    const same = p.id === config.provider.id
    setBase(same ? config.provider.baseUrl : p.baseUrl)
    setModel(same ? config.provider.model : p.models[0]?.id ?? '')
  }

  // ask the provider which models it has (or get the preset list); a typed key is used for this one request only
  useEffect(() => {
    if (!list) return
    let gone = false
    // no state change here: an effect that sets state on every keystroke makes React give up on fast typing
    const t = setTimeout(() => {
      setModels(m => m.loading ? m : { ...m, loading: true })
      api.models({ providerId: pid, baseUrl: baseUrl || undefined, apiKey: apiKey || undefined })
        .then(r => { if (!gone) setModels({ list: r.models, source: r.source, loading: false }) })
        .catch(() => { if (!gone) setModels({ list: preset?.models ?? [], source: 'preset', loading: false }) })
    }, apiKey ? 700 : 0)
    return () => { gone = true; clearTimeout(t) }
  }, [pid, baseUrl, apiKey, !!list])

  const info = models.list.find(m => m.id === model) ?? preset?.models.find(m => m.id === model)
  const levels = (info?.thinking ?? preset?.thinking ?? ALL).filter(l => ALL.includes(l))
  useEffect(() => {
    if (levels.length && !levels.includes(thinking)) setThinking(levels.includes('low') ? 'low' : levels[0])
  }, [levels.join()])

  const stored = savedKey(config.provider, preset, pid, baseUrl)
  const needsKey = preset?.needsKey !== false
  const ready = !!model.trim() && (!needsKey || !!apiKey.trim() || !!stored) && (pid !== 'custom' || !!baseUrl.trim())
  const changed = pid !== config.provider.id || baseUrl !== config.provider.baseUrl || model !== config.provider.model || !!apiKey || thinking !== config.human.thinking

  const doTest = async () => {
    setBusy('test'); setTest(null)
    try { setTest(await api.testKey({ providerId: pid, baseUrl, apiKey: apiKey || undefined, model: model.trim(), thinking })) }
    catch (e) { setTest({ ok: false, message: errText(e) }) }
    setBusy('')
  }
  const doSave = async () => {
    setBusy('save')
    const provider: Record<string, unknown> = { id: pid, baseUrl: baseUrl.trim(), model: model.trim() }
    if (apiKey.trim()) provider.apiKey = apiKey.trim()
    if (info?.vision !== undefined) provider.vision = info.vision
    const ok = await saveSettings({ provider, human: { thinking } } as Parameters<typeof saveSettings>[0], !!setup)
    setBusy('')
    if (ok) { setKey(''); onDone?.() }
  }

  const shown = useMemo(() => {
    if (!list) return []
    const s = q.trim().toLowerCase()
    if (s) return list.filter(p => (p.name + p.id + p.baseUrl).toLowerCase().includes(s))
    if (all || list.length <= 8) return list
    const first = list.slice(0, 5) // the presets come in order of how common they are, DeepSeek first
    const cur = list.find(p => p.id === pid)
    return [...first, ...(cur && !first.includes(cur) ? [cur] : []), ...list.filter(p => p.id === 'custom' && p !== cur)]
  }, [list, q, all, pid])

  if (!list) return listErr ? <p className="state error" role="alert">{listErr}</p> : <div className="state" role="status"><span className="spinner" />{t('正在读服务商列表…')}</div>

  return (
    <div className="fields">
      <fieldset className="field">
        <legend className="field-label">{t('用哪家的模型')}</legend>
        {list.length > 8 && all && (
          <div className="search" style={{ marginBottom: 8 }}>
            <Icon name="search" size={18} />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('搜服务商，比如 通义、Kimi、OpenRouter')} aria-label={t('搜服务商')} />
          </div>
        )}
        <div className="prov-grid" role="radiogroup">
          {shown.map(p => (
            <button key={p.id} type="button" role="radio" aria-checked={p.id === pid} className={'prov' + (p.id === pid ? ' on' : '')} onClick={() => pick(p)}>
              <b>{p.name}</b>
              <small>{p.id === 'custom' ? t('任何 OpenAI 兼容的接口') : !p.needsKey ? t('在你电脑上运行，不用 key') : hostBreaks(host(p.baseUrl))}</small>
            </button>
          ))}
          {shown.length === 0 && <p className="hint">{t('没找到。可以选「自定义」，自己填接口地址。')}</p>}
        </div>
        {list.length > 8 && !all && <button type="button" className="link-btn prov-more" onClick={() => setAll(true)}>{t('还有 {n} 家，展开看看', { n: list.length - shown.length })}</button>}
      </fieldset>

      {preset && (needsKey || preset.keyUrl) && pid !== 'custom' && (
        <div className="key-help">
          <p>{preset.keyUrl ? <>{t('到 {name} 的网站注册、充一点钱，再创建一个 API key。', { name: bare(preset.name) })}{preset.keyHint && <>{t('它一般是 {hint}。', { hint: preset.keyHint })}</>}</> : preset.keyHint}</p>
          {preset.keyUrl && <button type="button" className="btn small" onClick={() => openExternal(preset.keyUrl)}><Icon name="external" size={16} />{t('打开 {name} 拿 key', { name: bare(preset.name) })}</button>}
        </div>
      )}

      {pid === 'custom' && (
        <label className="field">
          <span className="field-label">{t('接口地址')}</span>
          <input value={baseUrl} onChange={e => { setBase(e.target.value); setTest(null) }} spellCheck={false} placeholder={t('比如 http://localhost:11434/v1')} />
        </label>
      )}

      <label className="field">
        <span className="field-label">API key{!needsKey && <small>{t('可以不填')}</small>}</span>
        <input type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={e => { setKey(e.target.value); setTest(null) }}
          placeholder={stored ? t('已经填过了（{key}），不换就留空', { key: stored }) : preset?.keyHint || t('把 key 贴到这里')} />
        <small className="hint">{t('key 只存在你自己的电脑上，只会发给 {host}。', { host: host(baseUrl) || t('这家服务商') })}</small>
      </label>

      <ModelPicker value={model} onChange={m => { setModel(m); setTest(null) }} models={models.list} loading={models.loading} source={models.source} />
      <div className="model-meta" aria-live="polite">
        {info?.contextTokens && <span className="tag">{t('上下文 {size}', { size: fmtCtx(info.contextTokens) })}</span>}
        {info?.vision !== undefined && <span className={'tag' + (info.vision ? ' accent' : '')}>{info.vision ? t('能看图') : t('看不了图')}</span>}
        {!info && model && <span>{t('列表里没有这个名字，也可以直接用，先试一下能不能连上')}</span>}
      </div>

      {levels.length > 1 && (
        <fieldset className="field">
          <legend className="field-label">{t('回复前想多久')}</legend>
          <div className="levels" role="radiogroup">
            {levels.map(l => (
              <button key={l} type="button" role="radio" aria-checked={thinking === l} className={'level' + (thinking === l ? ' on' : '')} onClick={() => setThinking(l)}>
                <b>{LEVELS()[l][0]}</b><small>{LEVELS()[l][1]}</small>
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {pid !== 'custom' && (
        <details className="adv">
          <summary>{t('换接口地址（一般不用动）')}</summary>
          <label className="field">
            <span className="field-label">{t('接口地址')}</span>
            <input value={baseUrl} onChange={e => { setBase(e.target.value); setTest(null) }} spellCheck={false} />
            {preset && baseUrl !== preset.baseUrl && <button type="button" className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => setBase(preset.baseUrl)}>{t('改回 {host}', { host: host(preset.baseUrl) })}</button>}
          </label>
        </details>
      )}

      {test && (
        <div className={'test-result ' + (test.ok ? 'ok' : 'bad')} role="status">
          <Icon name={test.ok ? 'check' : 'alert'} size={20} />
          <span><b>{test.ok ? t('能用') : t('没连上')}</b>{test.message.replace(/\s*✓$/, '')}</span>
        </div>
      )}
      <div className="row-actions">
        {onBack && <button type="button" className="btn ghost" onClick={onBack}>{t('上一步')}</button>}
        {onBack && <span className="grow" />}
        <button type="button" className="btn" disabled={!!busy || !ready} onClick={() => void doTest()}>
          {busy === 'test' ? <><span className="spinner" />{t('正在试…')}</> : t('试一下能不能用')}
        </button>
        {setup ? (
          <button type="button" className="btn primary" disabled={!!busy || !ready} onClick={() => void (changed ? doSave() : onDone?.())}>
            {busy === 'save' ? t('保存中…') : t('下一步')}
          </button>
        ) : (
          <button type="button" className="btn primary" disabled={!!busy || !ready || !changed} onClick={() => void doSave()}>
            {busy === 'save' ? t('保存中…') : t('保存')}
          </button>
        )}
      </div>
    </div>
  )
}

function ModelPicker({ value, onChange, models, loading, source }: { value: string; onChange: (m: string) => void; models: ModelInfo[]; loading: boolean; source: string }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState<string | null>(null) // null: show the whole list, not filtered by the current value
  const [hi, setHi] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const s = (q ?? '').trim().toLowerCase()
  const shown = models.filter(m => !s || (m.id + ' ' + (m.name ?? '')).toLowerCase().includes(s)).slice(0, 80)
  useEffect(() => {
    const f = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) { setOpen(false); setQ(null) } }
    document.addEventListener('pointerdown', f)
    return () => document.removeEventListener('pointerdown', f)
  }, [])
  const choose = (m: string) => { onChange(m); setOpen(false); setQ(null) }
  return (
    <div className="field combo" ref={box}>
      <label className="field-label" htmlFor="model-in">{t('模型')}
        <small>{loading ? t('正在问服务商有哪些模型…') : source === 'live' ? t('服务商那边有 {n} 个', { n: models.length }) : models.length ? t('常用的几个，也可以自己填') : t('自己填模型名')}</small>
      </label>
      <input id="model-in" role="combobox" aria-expanded={open} aria-controls="model-list" aria-autocomplete="list" autoComplete="off" spellCheck={false}
        value={q ?? value} placeholder={t('搜一下，或者直接填模型名')}
        onFocus={() => { setOpen(true); setHi(0) }}
        onChange={e => { setQ(e.target.value); onChange(e.target.value); setOpen(true); setHi(0) }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi(h => Math.min(shown.length - 1, h + 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(0, h - 1)) }
          else if (e.key === 'Enter' && open && shown[hi]) { e.preventDefault(); choose(shown[hi].id) }
          else if (e.key === 'Escape') { setOpen(false); setQ(null) }
        }} />
      {open && (shown.length > 0 || loading) && (
        <ul className="combo-list" id="model-list" role="listbox">
          {loading && !shown.length && <li className="combo-empty">{t('读取中…')}</li>}
          {shown.map((m, i) => (
            <li key={m.id} role="option" aria-selected={i === hi} className="combo-opt" onPointerDown={e => { e.preventDefault(); choose(m.id) }} onMouseEnter={() => setHi(i)}>
              <span className="grow">{m.name && m.name !== m.id ? <>{m.name} <small>{m.id}</small></> : m.id}</span>
              {m.vision && <span className="tag accent">{t('能看图')}</span>}
              {m.contextTokens && <span className="tag">{fmtCtx(m.contextTokens)}</span>}
              {m.id === value && <Icon name="check" size={16} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
