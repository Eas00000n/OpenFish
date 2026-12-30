import { useEffect, useMemo, useRef, useState } from 'react'
import { PREFIX_LIMIT } from '../../../src/memory/chunks.ts'
import { DEFAULT_VECTOR_WEIGHT } from '../../../src/memory/defaults.ts'
import { api, getMobileMode, isMobileApp } from '../api.ts'
import type { Config, KeyTest, ModelInfo, PetProvider, ProviderPreset, ProviderProfile, ThinkingLevel } from '../api.ts'
import { errText, patchPet, saveSettings, setPet, toast, useStore } from '../store.ts'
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
const SECRET_RE = /auth|token|key|secret|cookie/i

export const fmtCtx = (n?: number) => !n ? '' : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`
const bare = (name: string) => name.replace(/\s*(（默认）|（預設）|\(default\))$/i, '') // the list says which one is the default; sentences don't need it
const host = (u: string) => { try { return new URL(u).host } catch { return '' } }
/** A host name that may break only after a dot (never as open.bigmodel.c / n). */
const hostBreaks = (h: string) => h.split('.').map((part, i) => i ? <span key={i}>.<wbr />{part}</span> : part)
const origin = (u: string) => { try { return new URL(u.trim()).origin.toLowerCase() } catch { return '' } }
const isMaskedVal = (v?: string) => typeof v === 'string' && v.includes('•')
const rowUid = () => Math.random().toString(36).slice(2, 10)

export interface KvRow { id: string; key: string; value: string; masked?: string }

export function recordToKvRows(rec?: Record<string, string>): KvRow[] {
  if (!rec) return []
  return Object.entries(rec).map(([k, v]) => (isMaskedVal(v) ? { id: rowUid(), key: k, value: '', masked: v } : { id: rowUid(), key: k, value: v }))
}

export function kvRowsToRecord(rows: KvRow[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const r of rows) {
    const k = r.key.trim()
    if (!k) continue
    const val = r.value.trim() || r.masked || ''
    if (val) out[k] = val
  }
  return out
}

/** Key-value editor for custom HTTP headers (and MCP headers / env vars). */
export function HeadersEditor({
  rows, onChange, addLabel, hint, keyPlaceholder = 'x-opencode-session', valuePlaceholder, secretPattern = SECRET_RE,
}: {
  rows: KvRow[]
  onChange: (rows: KvRow[]) => void
  addLabel?: string
  hint?: string
  keyPlaceholder?: string
  valuePlaceholder?: string
  secretPattern?: RegExp
}) {
  const update = (id: string, patch: Partial<KvRow>) => onChange(rows.map(r => (r.id === id ? { ...r, ...patch } : r)))
  const remove = (id: string) => onChange(rows.filter(r => r.id !== id))
  const add = () => onChange([...rows, { id: rowUid(), key: '', value: '' }])
  return (
    <div className="kv-editor">
      {rows.map(r => {
        const secret = secretPattern.test(r.key)
        return (
          <div key={r.id} className="kv-row">
            <input value={r.key} onChange={e => update(r.id, { key: e.target.value })} spellCheck={false} autoComplete="off"
              placeholder={keyPlaceholder} aria-label={t('请求头名称')} />
            <input type={secret ? 'password' : 'text'} value={r.value} onChange={e => update(r.id, { value: e.target.value })} spellCheck={false} autoComplete="off"
              placeholder={r.masked ? t('已经填过了（{key}），不换就留空', { key: r.masked }) : (valuePlaceholder ?? t('填值，支持 {session} 或 {uuid}', { session: '{{session}}', uuid: '{{uuid}}' }))}
              aria-label={t('请求头的值')} />
            <button type="button" className="btn small ghost" onClick={() => remove(r.id)} aria-label={t('删除这一行')}>
              <Icon name="trash" size={16} />
            </button>
          </div>
        )
      })}
      <div className="row-actions" style={{ marginTop: 2 }}>
        <button type="button" className="btn small" onClick={add}><Icon name="plus" size={15} />{addLabel ?? t('添加请求头')}</button>
      </div>
      <small className="hint">{hint ?? t('有些网关或代理要求额外的 HTTP 请求头（如 x-opencode-session）。值里写 {session} 会使用稳定的会话 ID（利于缓存），写 {uuid} 会每次生成随机 ID。', { session: '{{session}}', uuid: '{{uuid}}' })}</small>
    </div>
  )
}

/** Same slot rule as the server: the provider id for its own URL, `id@host` for any other. */
function savedKey(c: Config['provider'], p: ProviderPreset | undefined, id: string, baseUrl: string, profileId?: string) {
  if (profileId) {
    const prof = c.profiles?.find(x => x.id === profileId)
    if (prof?.apiKey && origin(baseUrl) === origin(prof.baseUrl)) return prof.apiKey
  }
  const keys = c.keys ?? {}
  const own = p?.baseUrl && origin(baseUrl) === origin(p.baseUrl)
  const k = own ? keys[id] : keys[`${id}@${host(baseUrl)}`] ?? (!p?.baseUrl ? keys[id] : '')
  return k || (id === c.id && baseUrl === c.baseUrl ? c.apiKey : '')
}

/** Provider names and key hints come from the hub in Chinese (src/core/providers.ts); these fixed ones have translations. */
export const PROVIDER_TEXT = [
  tk('DeepSeek（默认）'), tk('阶跃星辰（按量线路）'), tk('阶跃星辰（Step Plan 套餐线路）'), tk('OpenCode Go（套餐线路）'), tk('Command Code（套餐线路）'), tk('OpenDesign（套餐线路）'), tk('Anthropic（Claude）'),
  tk('Kimi（月之暗面）'), tk('LM Studio（本机模型）'), tk('Ollama（本机模型）'), tk('OpenRouter（很多家模型）'), tk('xAI（Grok）'), tk('智谱 GLM'),
  tk('火山方舟（豆包）'), tk('硅基流动'), tk('自定义（OpenAI 兼容接口）'), tk('通义千问（阿里云百炼）'),
  tk('AIza 开头'), tk('MiniMax 开放平台的 API Key'), tk('sk- 开头'), tk('sk- 开头的一串'), tk('sk- 开头；百炼控制台里创建'), tk('sk-ant- 开头'), tk('sk-or- 开头'),
  tk('xai- 开头'), tk('阶跃星辰开放平台的 API Key'), tk('阶跃 Step Plan 套餐专用 API Key'), tk('OpenCode Go 套餐 API Key'), tk('Command Code Studio 的 API Key'), tk('OpenDesign 控制台的 API Key'),
  tk('填服务商给的 key；本机模型可以不填'), tk('方舟控制台里创建的 API Key'), tk('智谱开放平台的 API Key'), tk('本机运行不需要 key'),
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

export interface ProviderOption {
  key: string
  label: string
  providerId: string
  baseUrl: string
  profileId?: string
  preset?: ProviderPreset
}

/** Saved multi-provider profiles + built-in providers with keys, ready for per-pet model selection. */
export function useProviderOptions(config: Config) {
  const { list, err } = useProviders()
  const options = useMemo<ProviderOption[]>(() => {
    if (!list) return []
    const out: ProviderOption[] = []
    for (const prof of config.provider.profiles ?? []) {
      const preset = list.find(p => p.id === prof.providerId)
      const h = host(prof.baseUrl)
      out.push({
        key: `profile:${prof.id}`,
        label: `${prof.name}${h ? ` (${h})` : ''}`,
        providerId: prof.providerId,
        baseUrl: prof.baseUrl,
        profileId: prof.id,
        preset,
      })
    }
    const keyed = (p: ProviderPreset) => !p.needsKey || !!config.provider.keys?.[p.id] || p.id === config.provider.id
    for (const p of list) {
      if (p.id === 'custom') continue
      if (keyed(p)) out.push({ key: `preset:${p.id}`, label: p.name, providerId: p.id, baseUrl: p.baseUrl, preset: p })
    }
    return out
  }, [list, config.provider.profiles, config.provider.keys, config.provider.id])
  return { list, err, options }
}

/** Per-pet provider + model picker supporting both saved profiles (incl. custom URLs & headers) and built-in presets. */
export function PetModelPicker({ config, name }: { config: Config; name: string }) {
  const petId = useStore(s => s.petId)
  const own = config.petProvider ?? null
  const { list, options } = useProviderOptions(config)
  const initialKey = own?.profileId
    ? `profile:${own.profileId}`
    : own
      ? `preset:${own.id}`
      : (config.provider.activeProfile ? `profile:${config.provider.activeProfile}` : `preset:${config.provider.id}`)
  const [on, setOn] = useState(!!own)
  const [selKey, setSelKey] = useState(initialKey)
  const [model, setModel] = useState(own?.model ?? config.provider.model)
  const [thinking, setThinking] = useState<ThinkingLevel | ''>(own?.thinking ?? '')
  const [models, setModels] = useState<ModelInfo[]>([])
  const [busy, setBusy] = useState(false)

  const currentOpt = options.find(o => o.key === selKey) ?? options[0]
  const preset = currentOpt?.preset ?? list?.find(p => p.id === (currentOpt?.providerId ?? own?.id ?? config.provider.id))

  useEffect(() => {
    if (!on || !currentOpt) return
    let gone = false
    const req = {
      providerId: currentOpt.providerId,
      baseUrl: currentOpt.baseUrl || undefined,
      ...(currentOpt.profileId ? { profileId: currentOpt.profileId } : {}),
    } as Parameters<typeof api.models>[0]
    api.models(req).then(r => { if (!gone) setModels(r.models) }).catch(() => { if (!gone) setModels(preset?.models ?? []) })
    return () => { gone = true }
  }, [selKey, on, !!list])

  const apply = async (next: PetProvider | null) => {
    setBusy(true)
    if (await patchPet(petId, { provider: next })) {
      try { const c = await api.settings(petId); setPet(petId, { config: c }) } catch { /* the next boot brings it */ }
      toast(next ? t('好了，{name}以后用 {model}', { name, model: next.model }) : t('好了，{name}跟大家用一样的模型', { name }))
    }
    setBusy(false)
  }

  const levels = (models.find(m => m.id === model)?.thinking ?? preset?.thinking ?? []) as ThinkingLevel[]
  const nextProv: PetProvider | null = currentOpt
    ? { id: currentOpt.providerId, model: model.trim(), ...(thinking ? { thinking } : {}), ...(currentOpt.profileId ? { profileId: currentOpt.profileId } : {}) }
    : null
  const changed = !own || !nextProv || own.id !== nextProv.id || (own.profileId ?? '') !== (nextProv.profileId ?? '') || own.model !== nextProv.model || (own.thinking ?? '') !== thinking

  return (
    <fieldset className="field">
      <legend className="field-label">{t('她用的模型')}</legend>
      <div className="choice-grid two">
        <label className={'choice' + (!on ? ' on' : '')}>
          <input type="radio" name="pet-model" checked={!on} disabled={busy} onChange={() => { setOn(false); if (own) void apply(null) }} />
          <span className="choice-title">{t('跟大家一样')}</span><span className="choice-desc">{t('用下面「模型」里选的那个')}</span>
        </label>
        <label className={'choice' + (on ? ' on' : '')}>
          <input type="radio" name="pet-model" checked={on} disabled={busy} onChange={() => setOn(true)} />
          <span className="choice-title">{t('她自己用别的')}</span><span className="choice-desc">{own ? `${own.model}` : t('比如让她用更聪明、或者更便宜的模型')}</span>
        </label>
      </div>
      {on && list && (
        <div className="pet-model">
          <label className="field">
            <span className="field-label">{t('服务商 / 已存配置')}</span>
            <select value={currentOpt?.key ?? ''} onChange={e => {
              const opt = options.find(x => x.key === e.target.value)
              setSelKey(e.target.value)
              setModel(opt?.preset?.models[0]?.id ?? '')
              setThinking('')
            }}>
              {options.map(o => <option key={o.key} value={o.key}>{o.profileId ? `★ ${o.label}` : o.label}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">{t('模型')}</span>
            <input list="pet-models" value={model} onChange={e => setModel(e.target.value)} spellCheck={false} placeholder={t('搜一下，或者直接填模型名')} />
            <datalist id="pet-models">{models.map(m => <option key={m.id} value={m.id}>{m.name ?? ''}</option>)}</datalist>
          </label>
          {levels.length > 1 && (
            <label className="field">
              <span className="field-label">{t('回复前想多久')}</span>
              <select value={thinking} onChange={e => setThinking(e.target.value as ThinkingLevel | '')}>
                <option value="">{t('跟大家一样')}</option>
                {levels.map(l => <option key={l} value={l}>{LEVELS()[l][0]}</option>)}
              </select>
            </label>
          )}
          <small className="hint">{t('可以选已保存的多服务商配置（含自定义地址和请求头），也可以选填过 key 的服务商。')}</small>
          <div className="row-actions">
            <button type="button" className="btn primary" disabled={busy || !model.trim() || !nextProv || !changed}
              onClick={() => nextProv && void apply(nextProv)}>{busy ? t('保存中…') : t('保存')}</button>
          </div>
        </div>
      )}
    </fieldset>
  )
}

/** Provider, key, model and thinking. The same block is the first-run step and the settings section. */
export function ModelSetup({ onDone, onBack, setup, config: given }: { onDone?: () => void; onBack?: () => void; setup?: boolean; config?: Config }) {
  const fromStore = useStore(s => s.config)!
  const config = given ?? fromStore
  const { list, err: listErr } = useProviders()
  const [pid, setPid] = useState(config.provider.id || 'deepseek')
  const [activeProfile, setActiveProfile] = useState(config.provider.activeProfile ?? '')
  const preset = list?.find(p => p.id === pid)
  const [baseUrl, setBase] = useState(config.provider.baseUrl)
  const [apiKey, setKey] = useState('')
  const [model, setModel] = useState(config.provider.model)
  const [thinking, setThinking] = useState<ThinkingLevel>(config.human.thinking ?? 'low')
  const [headerRows, setHeaderRows] = useState<KvRow[]>(() => recordToKvRows(config.provider.headers))
  const [models, setModels] = useState<{ list: ModelInfo[]; source: string; loading: boolean }>({ list: [], source: '', loading: false })
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = useState<'' | 'test' | 'save'>('')
  const [q, setQ] = useState('')
  const [all, setAll] = useState(false)
  const initHeadersOpen = useRef(Object.keys(config.provider.headers ?? {}).length > 0).current

  const headerRec = useMemo(() => kvRowsToRecord(headerRows), [headerRows])
  const headerJson = useMemo(() => JSON.stringify(headerRec), [headerRec])
  const savedHeaderJson = useMemo(() => JSON.stringify(config.provider.headers ?? {}), [config.provider.headers])

  const pick = (p: ProviderPreset) => {
    if (p.id === pid && !activeProfile) return
    setPid(p.id); setActiveProfile(''); setTest(null); setKey('')
    const same = p.id === config.provider.id && !config.provider.activeProfile
    setBase(same ? config.provider.baseUrl : p.baseUrl)
    setModel(same ? config.provider.model : p.models[0]?.id ?? '')
    setHeaderRows(same ? recordToKvRows(config.provider.headers ?? p.defaultHeaders) : recordToKvRows(p.defaultHeaders))
  }

  const activateSavedProfile = async (prof: ProviderProfile) => {
    const p = list?.find(x => x.id === prof.providerId)
    const nextModel = prof.providerId === pid && model.trim() ? model.trim() : (p?.models[0]?.id ?? model.trim())
    setPid(prof.providerId)
    setActiveProfile(prof.id)
    setBase(prof.baseUrl)
    setKey('')
    setHeaderRows(recordToKvRows(prof.headers))
    if (nextModel) setModel(nextModel)
    setTest(null)
    await saveSettings({
      provider: {
        activeProfile: prof.id,
        id: prof.providerId,
        baseUrl: prof.baseUrl,
        ...(nextModel ? { model: nextModel } : {}),
        headers: prof.headers ?? {},
      },
    } as Parameters<typeof saveSettings>[0])
  }

  // ask the provider which models it has (or get the preset list); a typed key is used for this one request only
  useEffect(() => {
    if (!list) return
    let gone = false
    const tmr = setTimeout(() => {
      setModels(m => m.loading ? m : { ...m, loading: true })
      const req = {
        providerId: pid,
        baseUrl: baseUrl || undefined,
        apiKey: apiKey || undefined,
        ...(Object.keys(headerRec).length ? { headers: headerRec } : {}),
        ...(activeProfile ? { profileId: activeProfile } : {}),
      } as Parameters<typeof api.models>[0]
      api.models(req)
        .then(r => { if (!gone) setModels({ list: r.models, source: r.source, loading: false }) })
        .catch(() => { if (!gone) setModels({ list: preset?.models ?? [], source: 'preset', loading: false }) })
    }, apiKey ? 700 : 0)
    return () => { gone = true; clearTimeout(tmr) }
  }, [pid, baseUrl, apiKey, headerJson, activeProfile, !!list])

  const info = models.list.find(m => m.id === model) ?? preset?.models.find(m => m.id === model)
  const levels = (info?.thinking ?? preset?.thinking ?? ALL).filter(l => ALL.includes(l))
  useEffect(() => {
    if (levels.length && !levels.includes(thinking)) setThinking(levels.includes('low') ? 'low' : levels[0])
  }, [levels.join()])

  const stored = savedKey(config.provider, preset, pid, baseUrl, activeProfile || undefined)
  const needsKey = preset?.needsKey !== false
  const ready = !!model.trim() && (!needsKey || !!apiKey.trim() || !!stored) && (pid !== 'custom' || !!baseUrl.trim())
  const changed = pid !== config.provider.id || baseUrl !== config.provider.baseUrl || model !== config.provider.model
    || !!apiKey || thinking !== config.human.thinking || headerJson !== savedHeaderJson || activeProfile !== (config.provider.activeProfile ?? '')

  const doTest = async () => {
    setBusy('test'); setTest(null)
    try {
      const req = {
        providerId: pid,
        baseUrl,
        apiKey: apiKey || undefined,
        model: model.trim(),
        thinking,
        ...(Object.keys(headerRec).length ? { headers: headerRec } : {}),
        ...(activeProfile ? { profileId: activeProfile } : {}),
      } as KeyTest
      setTest(await api.testKey(req))
    } catch (e) { setTest({ ok: false, message: errText(e) }) }
    setBusy('')
  }
  const doSave = async () => {
    setBusy('save')
    const provider: Record<string, unknown> = {
      id: pid,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      headers: headerRec,
      activeProfile: activeProfile || '',
    }
    if (apiKey.trim()) provider.apiKey = apiKey.trim()
    if (info?.vision !== undefined) provider.vision = info.vision
    if (activeProfile && config.provider.profiles?.some(x => x.id === activeProfile)) {
      provider.profiles = config.provider.profiles.map(x => x.id === activeProfile ? {
        ...x,
        providerId: pid,
        baseUrl: baseUrl.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        headers: headerRec,
      } : x)
    }
    const ok = await saveSettings({ provider, human: { thinking } } as Parameters<typeof saveSettings>[0], !!setup)
    setBusy('')
    if (ok) { setKey(''); onDone?.() }
  }

  const shown = useMemo(() => {
    if (!list) return []
    const s = q.trim().toLowerCase()
    if (s) return list.filter(p => (p.name + p.id + p.baseUrl).toLowerCase().includes(s))
    if (all || list.length <= 8) return list
    const first = list.slice(0, 6) // DeepSeek & StepFun presets come first
    const cur = list.find(p => p.id === pid)
    return [...first, ...(cur && !first.includes(cur) ? [cur] : []), ...list.filter(p => p.id === 'custom' && p !== cur)]
  }, [list, q, all, pid])

  if (!list) return listErr ? <p className="state error" role="alert">{listErr}</p> : <div className="state" role="status"><span className="spinner" />{t('正在读服务商列表…')}</div>

  const activeProfObj = activeProfile ? config.provider.profiles?.find(x => x.id === activeProfile) : undefined
  const headerCount = Object.keys(headerRec).length

  return (
    <div className="fields">
      {activeProfObj && (
        <div className="prof-banner">
          <span>{t('当前使用已保存配置：')}<b>{activeProfObj.name}</b></span>
          <button type="button" className="link-btn" onClick={() => setActiveProfile('')}>{t('脱离该配置单独修改')}</button>
        </div>
      )}

      <fieldset className="field">
        <legend className="field-label">{t('用哪家的模型')}</legend>
        {list.length > 8 && all && (
          <div className="search" style={{ marginBottom: 8 }}>
            <Icon name="search" size={18} />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('搜服务商，比如 阶跃、通义、Kimi、OpenRouter')} aria-label={t('搜服务商')} />
          </div>
        )}
        <div className="prov-grid" role="radiogroup">
          {shown.map(p => (
            <button key={p.id} type="button" role="radio" aria-checked={p.id === pid} className={'prov' + (p.id === pid ? ' on' : '')} onClick={() => pick(p)}>
              <b>{p.name}</b>
              <small>{p.id === 'custom' ? t('任何 OpenAI 兼容的接口') : !p.needsKey ? t('在你电脑上运行，不用 key') : hostBreaks(host(p.baseUrl) + (p.baseUrl.includes('/step_plan') ? '/step_plan/v1' : p.baseUrl.includes('/zen/go') ? '/zen/go/v1' : ''))}</small>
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

      <details className="adv" open={initHeadersOpen || !!preset?.defaultHeaders || undefined}>
        <summary>{t('自定义请求头（可选）')}{headerCount > 0 ? ` (${headerCount})` : ''}</summary>
        {preset?.defaultHeaders && headerCount === 0 && (
          <p className="hint" style={{ marginTop: 6 }}>
            {t('当前线路默认自动携带：{headers}', { headers: Object.entries(preset.defaultHeaders).map(([k, v]) => `${k}: ${v}`).join(', ') })}
          </p>
        )}
        <HeadersEditor rows={headerRows} onChange={rows => { setHeaderRows(rows); setTest(null) }} />
      </details>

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

      {!setup && (
        <MultiProviderSection
          config={config}
          list={list}
          currentDraft={{ providerId: pid, baseUrl, apiKey, headers: headerRec }}
          onActivate={activateSavedProfile}
        />
      )}
    </div>
  )
}

function makeProfileId(name: string, existing: ProviderProfile[]): string {
  const base = name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'profile'
  const ids = new Set(existing.map(p => p.id))
  if (!ids.has(base)) return base
  for (let i = 2; ; i++) if (!ids.has(`${base}-${i}`)) return `${base}-${i}`
}

function MultiProviderSection({
  config, list, currentDraft, onActivate,
}: {
  config: Config
  list: ProviderPreset[]
  currentDraft: { providerId: string; baseUrl: string; apiKey: string; headers: Record<string, string> }
  onActivate: (prof: ProviderProfile) => Promise<void>
}) {
  const profiles = config.provider.profiles ?? []
  const [editing, setEditing] = useState<ProviderProfile | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [uProf, setUProf] = useState(config.provider.utilityProfile ?? '')
  const [uModel, setUModel] = useState(config.provider.utilityModel || config.provider.model)
  const [uModels, setUModels] = useState<ModelInfo[]>([])
  const [busy, setBusy] = useState(false)
  const initMultiOpen = useRef(profiles.length > 0 || !!config.provider.utilityProfile).current

  useEffect(() => { setUProf(config.provider.utilityProfile ?? '') }, [config.provider.utilityProfile])
  useEffect(() => { setUModel(config.provider.utilityModel || config.provider.model) }, [config.provider.utilityModel, config.provider.model])

  useEffect(() => {
    let gone = false
    const prof = uProf ? profiles.find(x => x.id === uProf) : undefined
    const targetPid = prof ? prof.providerId : config.provider.id
    const targetUrl = prof ? prof.baseUrl : config.provider.baseUrl
    const preset = list.find(x => x.id === targetPid)
    const req = {
      providerId: targetPid,
      baseUrl: targetUrl || undefined,
      ...(prof ? { profileId: prof.id } : {}),
    } as Parameters<typeof api.models>[0]
    api.models(req).then(r => { if (!gone) setUModels(r.models) }).catch(() => { if (!gone) setUModels(preset?.models ?? []) })
    return () => { gone = true }
  }, [uProf, profiles.length, config.provider.id, config.provider.baseUrl])

  const startNew = (fromCurrent = false) => {
    const pid = fromCurrent ? currentDraft.providerId : 'deepseek'
    const preset = list.find(x => x.id === pid)
    const defaultName = fromCurrent ? `${bare(preset?.name ?? pid)}` : ''
    setIsNew(true)
    setEditing({
      id: '',
      name: defaultName,
      providerId: pid,
      baseUrl: fromCurrent ? currentDraft.baseUrl : (preset?.baseUrl ?? ''),
      apiKey: fromCurrent ? currentDraft.apiKey : '',
      headers: fromCurrent && Object.keys(currentDraft.headers).length ? currentDraft.headers : undefined,
    })
  }

  const removeProfile = async (id: string) => {
    setBusy(true)
    const next = profiles.filter(p => p.id !== id)
    await saveSettings({ provider: { profiles: next } } as Parameters<typeof saveSettings>[0])
    setBusy(false)
  }

  const saveUtility = async () => {
    setBusy(true)
    await saveSettings({
      provider: {
        utilityProfile: uProf || '',
        utilityModel: uModel.trim() || config.provider.model,
      },
    } as Parameters<typeof saveSettings>[0])
    setBusy(false)
  }

  const utilChanged = uProf !== (config.provider.utilityProfile ?? '') || (uModel.trim() || config.provider.model) !== config.provider.utilityModel

  return (
    <details className="adv multi-prov" open={initMultiOpen || undefined}>
      <summary>{t('多服务商配置（高级）')}{profiles.length > 0 ? ` (${profiles.length})` : ''}</summary>
      <p className="hint" style={{ marginTop: 6 }}>{t('可以保存多套服务商配置（含不同的接口地址、API key 和自定义请求头），分别给当前对话、后台记忆整理，或者不同的鱼使用。')}</p>

      {profiles.length > 0 && (
        <div className="prof-list">
          {profiles.map(p => {
            const preset = list.find(x => x.id === p.providerId)
            const isActive = config.provider.activeProfile === p.id
            const isUtil = config.provider.utilityProfile === p.id
            const hCount = Object.keys(p.headers ?? {}).length
            return (
              <div key={p.id} className="prof-card">
                <div className="prof-head">
                  <div>
                    <div className="prof-title">
                      <b>{p.name}</b>
                      {isActive && <span className="tag accent">{t('当前对话')}</span>}
                      {isUtil && <span className="tag">{t('后台任务')}</span>}
                      {hCount > 0 && <span className="tag">{t('{n} 个请求头', { n: hCount })}</span>}
                    </div>
                    <p className="prof-sub">{preset ? bare(preset.name) : p.providerId} · {host(p.baseUrl) || p.baseUrl}{p.apiKey ? ` · ${p.apiKey}` : ''}</p>
                  </div>
                  <div className="row-actions">
                    {!isActive && (
                      <button type="button" className="btn small" disabled={busy} onClick={() => void onActivate(p)}>
                        {t('用于当前对话')}
                      </button>
                    )}
                    <button type="button" className="btn small" disabled={busy} onClick={() => { setIsNew(false); setEditing(p) }}>
                      {t('编辑')}
                    </button>
                    <button type="button" className="btn small ghost" disabled={busy} onClick={() => void removeProfile(p.id)} aria-label={t('删除配置')}>
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {!editing && (
        <div className="row-actions" style={{ marginTop: 10 }}>
          <button type="button" className="btn small" onClick={() => startNew(false)}><Icon name="plus" size={15} />{t('添加服务商配置')}</button>
          <button type="button" className="btn small ghost" onClick={() => startNew(true)}>{t('把上面当前配置存为档案')}</button>
        </div>
      )}

      {editing && (
        <ProfileForm
          initial={editing}
          isNew={isNew}
          list={list}
          existing={profiles}
          onCancel={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      )}

      {profiles.length > 0 && (
        <div className="util-box">
          <span className="field-label">{t('后台任务模型（记忆提取、对话压缩）')}</span>
          <label className="field">
            <span className="field-label">{t('后台服务商')}</span>
            <select value={uProf} onChange={e => {
              const id = e.target.value
              setUProf(id)
              const pf = profiles.find(x => x.id === id)
              const pr = pf ? list.find(x => x.id === pf.providerId) : undefined
              if (pr?.models[0]?.id) setUModel(pr.models[0].id)
            }}>
              <option value="">{t('跟随当前对话服务商')}</option>
              {profiles.map(p => <option key={p.id} value={p.id}>{p.name} ({host(p.baseUrl) || p.providerId})</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">{t('后台用的模型')}</span>
            <input list="utility-models" value={uModel} onChange={e => setUModel(e.target.value)} spellCheck={false} placeholder={t('填后台任务用的模型名')} />
            <datalist id="utility-models">{uModels.map(m => <option key={m.id} value={m.id}>{m.name ?? ''}</option>)}</datalist>
          </label>
          <div className="row-actions">
            <button type="button" className="btn primary small" disabled={busy || !utilChanged} onClick={() => void saveUtility()}>
              {t('保存后台模型设置')}
            </button>
          </div>
        </div>
      )}
      {profiles.length > 0 && !(isMobileApp() && getMobileMode() === 'standalone') && (
        <EmbeddingSettings provider={config.provider} />
      )}
    </details>
  )
}

function EmbeddingSettings({ provider }: { provider: Config['provider'] }) {
  const current = provider.profiles?.find(p => p.id === provider.embeddingProfile)
  const [selected, setSelected] = useState(current)
  const profile = selected?.id ?? ''
  const stale = selected && !provider.profiles?.some(p => p.id === profile && p.baseUrl === selected.baseUrl)
  const [model, setModel] = useState(provider.embeddingModel ?? '')
  const [query, setQuery] = useState(provider.embeddingQueryPrefix ?? '')
  const [passage, setPassage] = useState(provider.embeddingPassagePrefix ?? '')
  const savedWeight = provider.vectorWeight ?? DEFAULT_VECTOR_WEIGHT
  const [weight, setWeight] = useState(savedWeight)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setSelected(current) }, [current?.id, current?.baseUrl])
  useEffect(() => { setModel(provider.embeddingModel ?? '') }, [provider.embeddingModel])
  useEffect(() => { setQuery(provider.embeddingQueryPrefix ?? '') }, [provider.embeddingQueryPrefix])
  useEffect(() => { setPassage(provider.embeddingPassagePrefix ?? '') }, [provider.embeddingPassagePrefix])
  useEffect(() => { setWeight(savedWeight) }, [savedWeight])
  const changes = {
    ...(profile !== (provider.embeddingProfile ?? '') && { embeddingProfile: profile }),
    ...(model.trim() !== (provider.embeddingModel ?? '') && { embeddingModel: model.trim() }),
    ...(query !== (provider.embeddingQueryPrefix ?? '') && { embeddingQueryPrefix: query }),
    ...(passage !== (provider.embeddingPassagePrefix ?? '') && { embeddingPassagePrefix: passage }),
    ...(weight !== savedWeight && { vectorWeight: weight }),
  }
  const save = async () => {
    setBusy(true)
    await saveSettings({ provider: { ...changes, embeddingBaseUrl: selected?.baseUrl } })
    setBusy(false)
  }
  return (
    <div className="util-box">
      <label className="field">
        <span className="field-label">{t('记忆向量检索')}</span>
        <select value={stale ? '' : profile} onChange={e => setSelected(provider.profiles?.find(p => p.id === e.target.value))}>
          <option value="">{t('已关闭')}</option>
          {provider.profiles?.map(p => <option key={p.id} value={p.id}>{p.name} ({host(p.baseUrl) || p.providerId})</option>)}
        </select>
      </label>
      {stale && <p className="hint">{t('请刷新页面，重新选择并确认向量服务的接口地址。')}</p>}
      {selected && !stale && <>
        <p className="prof-sub" style={{ overflowWrap: 'anywhere' }}>{selected.baseUrl}</p>
        <p className="hint">{t('启用后，所有鱼的长期记忆、情景摘要、搜索词和触发自动召回的聊天消息全文都会发给所选服务商。请使用兼容 OpenAI /embeddings 的接口。')}</p>
        <label className="field">
          <span className="field-label">{t('向量模型')}</span>
          <input value={model} onChange={e => setModel(e.target.value)} spellCheck={false} placeholder="BAAI/bge-m3" />
        </label>
        <label className="field">
          <span className="field-label">{t('Query 前缀')}</span>
          <textarea className="q-text" rows={2} value={query} onChange={e => setQuery(e.target.value)}
            placeholder={t('不加前缀')} maxLength={PREFIX_LIMIT} spellCheck={false} />
        </label>
        <label className="field">
          <span className="field-label">{t('Passage 前缀')}</span>
          <textarea className="q-text" rows={2} value={passage} onChange={e => setPassage(e.target.value)}
            placeholder={t('不加前缀')} maxLength={PREFIX_LIMIT} spellCheck={false} />
        </label>
        <p className="prof-sub">{t('保留空格和换行，留空不加前缀。Query 用于查询，修改后无需重建索引。Passage 用于记忆片段，修改后会自动重建向量索引。')}</p>
        <label className="field">
          <span className="field-label">{t('向量权重')} {Math.round(weight * 100)}% · BM25 {100 - Math.round(weight * 100)}%</span>
          <input type="range" min="0" max="1" step="0.05" value={weight} onChange={e => setWeight(Number(e.target.value))} />
        </label>
      </>}
      <div className="row-actions">
        <button type="button" className="btn primary small" disabled={busy || stale || !Object.keys(changes).length || (!!profile && !model.trim())} onClick={() => void save()}>
          {t('保存检索设置')}
        </button>
      </div>
    </div>
  )
}

function ProfileForm({
  initial, isNew, list, existing, onCancel, onSaved,
}: {
  initial: ProviderProfile
  isNew: boolean
  list: ProviderPreset[]
  existing: ProviderProfile[]
  onCancel: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState(initial.name)
  const [providerId, setProviderId] = useState(initial.providerId)
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl)
  const [apiKey, setApiKey] = useState(isMaskedVal(initial.apiKey) ? '' : initial.apiKey)
  const [rows, setRows] = useState<KvRow[]>(() => recordToKvRows(initial.headers))
  const preset = list.find(p => p.id === providerId)
  const [testModel, setTestModel] = useState(preset?.models[0]?.id ?? '')
  const [testRes, setTestRes] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = useState<'' | 'test' | 'save'>('')

  const maskedKey = isMaskedVal(initial.apiKey) ? initial.apiKey : ''
  const headers = useMemo(() => kvRowsToRecord(rows), [rows])

  const doTest = async () => {
    setBusy('test'); setTestRes(null)
    try {
      const req = {
        providerId,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        model: testModel.trim() || preset?.models[0]?.id || 'gpt-4o-mini',
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(!isNew && initial.id ? { profileId: initial.id } : {}),
      } as KeyTest
      setTestRes(await api.testKey(req))
    } catch (e) { setTestRes({ ok: false, message: errText(e) }) }
    setBusy('')
  }

  const doSave = async () => {
    setBusy('save')
    const id = isNew ? makeProfileId(name || providerId, existing) : initial.id
    const prof: ProviderProfile = {
      id,
      name: name.trim() || bare(preset?.name ?? id),
      providerId,
      baseUrl: baseUrl.trim() || preset?.baseUrl || '',
      apiKey: apiKey.trim() || maskedKey,
      ...(Object.keys(headers).length ? { headers } : {}),
    }
    const next = isNew ? [...existing, prof] : existing.map(p => (p.id === id ? prof : p))
    const ok = await saveSettings({ provider: { profiles: next } } as Parameters<typeof saveSettings>[0])
    setBusy('')
    if (ok) onSaved()
  }

  const canSave = !!name.trim() && (providerId !== 'custom' || !!baseUrl.trim())

  return (
    <div className="prof-form">
      <label className="field">
        <span className="field-label">{t('配置名称')}</span>
        <input value={name} onChange={e => setName(e.target.value)} placeholder={t('比如 阶跃套餐、公司网关、备用线路')} />
      </label>
      <label className="field">
        <span className="field-label">{t('服务商类型')}</span>
        <select value={providerId} onChange={e => {
          const nextId = e.target.value
          const pr = list.find(x => x.id === nextId)
          setProviderId(nextId)
          setBaseUrl(pr?.baseUrl ?? '')
          setTestModel(pr?.models[0]?.id ?? '')
          if (pr?.defaultHeaders && rows.length === 0) setRows(recordToKvRows(pr.defaultHeaders))
          setTestRes(null)
        }}>
          {list.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t('接口地址')}</span>
        <input value={baseUrl} onChange={e => { setBaseUrl(e.target.value); setTestRes(null) }} spellCheck={false} placeholder={preset?.baseUrl || t('比如 https://api.stepfun.com/step_plan/v1')} />
      </label>
      <label className="field">
        <span className="field-label">API key</span>
        <input type="password" value={apiKey} onChange={e => { setApiKey(e.target.value); setTestRes(null) }} spellCheck={false} autoComplete="off"
          placeholder={maskedKey ? t('已经填过了（{key}），不换就留空', { key: maskedKey }) : (preset?.keyHint || t('把 key 贴到这里'))} />
      </label>
      <div className="field">
        <span className="field-label">{t('自定义请求头（可选）')}</span>
        <HeadersEditor rows={rows} onChange={r => { setRows(r); setTestRes(null) }} />
      </div>
      <label className="field">
        <span className="field-label">{t('测试用模型名')}<small>{t('点「测试连接」时用')}</small></span>
        <input value={testModel} onChange={e => setTestModel(e.target.value)} spellCheck={false} placeholder={preset?.models[0]?.id || t('填一个该服务商支持的模型名')} />
      </label>
      {testRes && (
        <div className={'test-result ' + (testRes.ok ? 'ok' : 'bad')} role="status">
          <Icon name={testRes.ok ? 'check' : 'alert'} size={18} />
          <span><b>{testRes.ok ? t('能用') : t('没连上')}</b>{testRes.message.replace(/\s*✓$/, '')}</span>
        </div>
      )}
      <div className="row-actions">
        <button type="button" className="btn ghost small" disabled={!!busy} onClick={onCancel}>{t('取消')}</button>
        <span className="grow" />
        <button type="button" className="btn small" disabled={!!busy || !canSave || !testModel.trim()} onClick={() => void doTest()}>
          {busy === 'test' ? t('正在试…') : t('测试连接')}
        </button>
        <button type="button" className="btn primary small" disabled={!!busy || !canSave} onClick={() => void doSave()}>
          {busy === 'save' ? t('保存中…') : t('保存配置')}
        </button>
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
