// 「聊天软件」 in Settings (package I): Telegram, QQ, WeChat per pet. Every platform is drawn from the description its
// adapter sends (steps, fields, QR login, why it can't be offered), so a new platform needs no change here.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ChannelInfo, ChannelKind, ChatMessage } from '../api.ts'
import type { SetupField } from '../../../src/channels/types.ts'
import { channelsApi } from '../api-channels.ts'
import { errText, toast, useStore } from '../store.ts'
import { ago, t, uiLang, useLang } from '../i18n.ts'
import { Dialog } from './Viewer.tsx'
import './channels.css'

const NAMES: Record<ChannelKind, string> = { telegram: 'Telegram', qq: 'QQ', wechat: 'WeChat' }
/** Chinese puts a space between Chinese and a Latin name (在 Telegram 上); English sentences already have theirs. */
const pad = (s: string) => (uiLang() === 'en' || !/^[A-Za-z]/.test(s) ? s : ` ${s} `)
export const channelName = (k: ChannelKind) => (k === 'wechat' ? t('微信') : NAMES[k] ?? k)

/** 「来自 Telegram」 under a bubble that came from a chat app. */
export function ViaMark({ via }: { via: NonNullable<ChatMessage['via']> }) {
  return <span className={'via-mark via-' + via.channel}><i aria-hidden="true" />{t('来自{app}', { app: pad(channelName(via.channel)) }).trim()}</span>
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

export function ChannelsSection({ name }: { name: string }) {
  const petId = useStore(s => s.petId)
  const lang = useLang()
  const [list, setList] = useState<ChannelInfo[] | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    setErr('')
    channelsApi.list(petId).then(l => { if (live) setList(l) }).catch(e => { if (live) setErr(errText(e)) })
    const on = (ev: Event) => {
      const d = (ev as CustomEvent<{ petId: string; channel: ChannelInfo }>).detail
      if (d?.petId !== petId) return
      setList(l => l ? l.map(c => (c.kind === d.channel.kind && newer(d.channel, c) ? { ...d.channel, setup: c.setup } : c)) : l)
    }
    window.addEventListener('openfish:channel', on)
    return () => { live = false; window.removeEventListener('openfish:channel', on) }
  }, [petId, lang])
  const put = (c: ChannelInfo) => setList(l => l?.map(x => (x.kind === c.kind && newer(c, x) ? c : x)) ?? l)
  return (
    <Section id="s-chatapps" title={t('聊天软件')} desc={t('不开 OpenFish 也能在手机上的聊天软件里找{name}：还是同一个她，记得你们聊过的一切，也会在那边主动找你。只有你配对过的账号能和她说话。', { name })}>
      {err && <p className="state error" role="alert">{err}</p>}
      {!list && !err && <div className="state" role="status"><span className="spinner" />{t('读取中…')}</div>}
      {list?.length === 0 && <p className="state">{t('这个版本还没有能连的聊天软件。')}</p>}
      <div className="ch-list">
        {list?.map(c => <ChannelCard key={c.kind} c={c} petId={petId} name={name} onChange={put} />)}
      </div>
    </Section>
  )
}

/** An answer can arrive after a later event (the connection is quick): keep whichever is newer. */
const newer = (a: ChannelInfo, b: ChannelInfo) => (a.rev ?? 0) >= (b.rev ?? 0)

const DOT: Record<ChannelInfo['state'], string> = { ok: 'ok', starting: 'busy', connecting: 'busy', login: 'busy', error: 'bad', off: 'off', unavailable: 'off' }

function ChannelCard({ c, petId, name, onChange }: { c: ChannelInfo; petId: string; name: string; onChange: (c: ChannelInfo) => void }) {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState('')
  const [ask, setAsk] = useState<'' | 'remove' | 'unpair'>('')
  const run = async (what: string, fn: () => Promise<ChannelInfo>, done?: string) => {
    setBusy(what)
    try { onChange(await fn()); if (done) toast(done) } catch (e) { toast(errText(e), 'error') }
    setBusy('')
  }
  const s = c.setup
  const title = s.title || channelName(c.kind)
  const head = (
    <header className="ch-head">
      <span className={'ch-badge ch-' + c.kind} aria-hidden="true">{title.slice(0, 1)}</span>
      <div className="ch-title">
        <h3>{title}</h3>
        <p className="ch-status" role="status"><i className={'ch-dot ' + DOT[c.state]} aria-hidden="true" />
          <span>{c.text}{c.botName && c.state === 'ok' ? ' · ' + c.botName : ''}</span></p>
      </div>
    </header>
  )
  if (s.unavailable) return <article className="ch-card off" aria-label={title}>{head}</article>
  const showForm = !c.configured || editing
  return (
    <article className="ch-card" aria-label={title}>
      {head}
      {!c.configured && <p className="ch-intro">{s.intro}</p>}
      {showForm && <SetupForm c={c} petId={petId} onSaved={x => { onChange(x); setEditing(false) }} onCancel={c.configured ? () => setEditing(false) : undefined} />}
      {c.configured && !editing && (
        <>
          {s.login === 'qr' && c.state !== 'ok' && <QrLogin c={c} petId={petId} busy={busy === 'login'} onLogin={() => void run('login', () => channelsApi.login(petId, c.kind))} onChange={onChange} />}
          <Pairing c={c} name={name} busy={busy} onPair={() => void run('pair', () => channelsApi.pair(petId, c.kind))}
            onCancel={() => void run('cancel', () => channelsApi.cancelPair(petId, c.kind))} onUnpair={() => setAsk('unpair')} />
          {c.kind === 'qq' && (
            <label className="toggle-row">
              <span className="toggle-text">
                <span>{t('允许在 QQ 群里聊天')}</span>
                <small>{t('把机器人拉进群后，群友 @它 说话就会回复。需要先完成上面的私聊配对。')}</small>
              </span>
              <input type="checkbox" role="switch" checked={c.allowGroups ?? true} disabled={!!busy}
                onChange={e => void run('allowGroups', () => channelsApi.save(petId, c.kind, { allowGroups: e.target.checked }))} />
              <span className="switch" aria-hidden="true" />
            </label>
          )}
          {c.kind === 'qq' && c.groups.length > 0 && (
            <div className="ch-groups">
              <p className="ch-groups-title">{t('已加入的 QQ 群')}</p>
              {c.groups.map((g, i) => {
                const shortId = g.id.replace(/^group:/, '').slice(-6)
                const label = g.title && g.title !== t('一个 QQ 群') ? g.title : `${t('QQ 群')} #${i + 1} (${shortId})`
                const on = (c.allowGroups ?? true) && (g.enabled ?? true)
                return (
                  <label key={g.id} className="toggle-row ch-group-row">
                    <span className="toggle-text">
                      <span>{label}</span>
                      <small>{on ? t('在群里 @她 就会回复') : t('已在这个群里静音')}</small>
                    </span>
                    <input type="checkbox" role="switch" checked={g.enabled ?? true} disabled={!!busy || !(c.allowGroups ?? true)}
                      onChange={e => void run('group:' + g.id, () => channelsApi.save(petId, c.kind, { groupToggle: { id: g.id, enabled: e.target.checked } }))} />
                    <span className="switch" aria-hidden="true" />
                  </label>
                )
              })}
            </div>
          )}
          {c.kind !== 'qq' && c.groups.length > 0 && (
            <p className="ch-note" role="note">{t('有人把她拉进了群：{names}。她在群里不说话，只和配对过的你私聊。', { names: c.groups.map(g => t('「{title}」', { title: g.title || t('没名字的群') })).join(t('、')) })}</p>
          )}
          <label className="toggle-row">
            <span className="toggle-text"><span>{t('她可以在{app}上主动找你', { app: pad(title) })}</span>
              <small>{t('想你了、提醒你的事，也会发到这里。你正在 OpenFish 里和她聊的时候，只在 OpenFish 里说。')}</small></span>
            <input type="checkbox" role="switch" checked={c.proactive} disabled={!!busy}
              onChange={e => void run('proactive', () => channelsApi.save(petId, c.kind, { proactive: e.target.checked }))} />
            <span className="switch" aria-hidden="true" />
          </label>
          <label className="toggle-row">
            <span className="toggle-text"><span>{t('连着{app}', { app: pad(title) })}</span><small>{t('关掉以后机器人就不收消息了，设置和配对都留着。')}</small></span>
            <input type="checkbox" role="switch" checked={c.enabled} disabled={!!busy}
              onChange={e => void run('enabled', () => channelsApi.save(petId, c.kind, { enabled: e.target.checked }))} />
            <span className="switch" aria-hidden="true" />
          </label>
          <div className="row-actions ch-actions">
            <button type="button" className="btn small" onClick={() => setEditing(true)}>{t('改设置')}</button>
            <button type="button" className="btn small danger" onClick={() => setAsk('remove')}>{t('断开并删除')}</button>
          </div>
        </>
      )}
      {ask === 'remove' && (
        <Dialog title={t('断开{app}？', { app: pad(title) })} onClose={() => setAsk('')} actions={<>
          <button type="button" className="btn danger" onClick={() => { setAsk(''); void run('remove', () => channelsApi.remove(petId, c.kind), t('已经断开了')) }}>{t('断开并删除')}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setAsk('')}>{t('先不了')}</button>
        </>}>
          <p>{t('会删掉这台电脑上存的{app}设置和配对，{name}在那边就不再回消息了。聊过的话都还在 OpenFish 里。', { app: pad(title), name })}</p>
        </Dialog>
      )}
      {ask === 'unpair' && (
        <Dialog title={t('解除配对？')} onClose={() => setAsk('')} actions={<>
          <button type="button" className="btn danger" onClick={() => { setAsk(''); void run('unpair', () => channelsApi.unpair(petId, c.kind), t('已经解除配对')) }}>{t('解除配对')}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setAsk('')}>{t('先不了')}</button>
        </>}>
          <p>{t('{who}就不能再在{app}上和{name}聊天了，要聊得重新配对。', { who: c.owner?.name ?? '', app: pad(title), name })}</p>
        </Dialog>
      )}
    </article>
  )
}

function SetupForm({ c, petId, onSaved, onCancel }: { c: ChannelInfo; petId: string; onSaved: (c: ChannelInfo) => void; onCancel?: () => void }) {
  const s = c.setup
  const [vals, setVals] = useState<Record<string, string | boolean>>(() => {
    const v: Record<string, string | boolean> = {}
    for (const f of s.fields) v[f.key] = f.kind === 'secret' ? '' : (c.config[f.key] ?? f.default ?? (f.kind === 'toggle' ? false : ''))
    return v
  })
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(!c.configured)
  const missing = s.fields.filter(f => f.required && f.kind !== 'toggle' && !String(vals[f.key] ?? '').trim() && !(f.kind === 'secret' && c.config[f.key]))
  const save = async () => {
    setBusy(true); setErr('')
    try {
      let r = await channelsApi.save(petId, c.kind, { config: vals, enabled: true })
      if (s.login === 'qr' && !c.configured) r = await channelsApi.login(petId, c.kind) // a platform you log in to by scanning: show the code at once
      onSaved(r)
    } catch (e) { setErr(errText(e)) }
    setBusy(false)
  }
  const basic = s.fields.filter(f => !f.advanced), adv = s.fields.filter(f => f.advanced)
  return (
    <form className="ch-form" onSubmit={e => { e.preventDefault(); if (!missing.length) void save() }}>
      {s.steps.length > 0 && (
        <details className="ch-steps" open={open} onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
          <summary>{t('怎么连')}</summary>
          <ol>
            {s.steps.map((st, i) => (
              <li key={i}>{st.text}{st.link && <> <a href={st.link.url} target="_blank" rel="noreferrer noopener">{st.link.label}</a></>}</li>
            ))}
          </ol>
        </details>
      )}
      {basic.map(f => <Field key={f.key} f={f} c={c} value={vals[f.key]} onChange={v => setVals(o => ({ ...o, [f.key]: v }))} />)}
      {adv.length > 0 && (
        <details className="ch-adv" open={adv.some(f => !!c.config[f.key])}>
          <summary>{t('高级')}</summary>
          {adv.map(f => <Field key={f.key} f={f} c={c} value={vals[f.key]} onChange={v => setVals(o => ({ ...o, [f.key]: v }))} />)}
        </details>
      )}
      {err && <p className="state error" role="alert">{err}</p>}
      <div className="row-actions">
        <button type="submit" className="btn primary" disabled={busy || missing.length > 0}>{busy ? <><span className="spinner" />{t('正在连接……')}</> : s.login === 'qr' && !c.configured ? t('扫码登录') : t('保存并连接')}</button>
        {onCancel && <button type="button" className="btn" onClick={onCancel}>{t('取消')}</button>}
      </div>
    </form>
  )
}

function Field({ f, c, value, onChange }: { f: SetupField; c: ChannelInfo; value: string | boolean | undefined; onChange: (v: string | boolean) => void }) {
  const id = `ch-${c.kind}-${f.key}`
  const saved = f.kind === 'secret' && c.config[f.key] ? String(c.config[f.key]) : ''
  if (f.kind === 'toggle') return (
    <label className="toggle-row">
      <span className="toggle-text"><span>{f.label}</span>{f.help && <small>{f.help}</small>}</span>
      <input type="checkbox" role="switch" checked={!!value} onChange={e => onChange(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
    </label>
  )
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>{f.label}{f.required && !saved ? <span className="ch-req" aria-hidden="true"> *</span> : null}</label>
      {f.kind === 'select'
        ? <select id={id} value={String(value ?? '')} onChange={e => onChange(e.target.value)}>{f.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        : <input id={id} type={f.kind === 'secret' ? 'password' : 'text'} autoComplete="off" spellCheck={false} value={String(value ?? '')}
            placeholder={saved ? t('已保存：{v}（要换才填）', { v: saved }) : f.placeholder} onChange={e => onChange(e.target.value)} aria-describedby={f.help ? id + '-h' : undefined} />}
      {f.help && <small className="hint" id={id + '-h'}>{f.help}</small>}
    </div>
  )
}

function useCountdown(until?: number) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!until) return
    const i = setInterval(() => tick(x => x + 1), 1000)
    return () => clearInterval(i)
  }, [until])
  return until ? Math.max(0, Math.round((until - Date.now()) / 1000)) : 0
}

function Pairing({ c, name, busy, onPair, onCancel, onUnpair }: { c: ChannelInfo; name: string; busy: string; onPair: () => void; onCancel: () => void; onUnpair: () => void }) {
  const left = useCountdown(c.pairing?.expiresAt)
  const codeRef = useRef<HTMLSpanElement>(null)
  const title = c.setup.title || channelName(c.kind)
  if (c.pairing && left > 0) {
    const mm = Math.floor(left / 60), ss = String(left % 60).padStart(2, '0')
    return (
      <div className="ch-pair" role="group" aria-label={t('配对码')}>
        <p className="ch-pair-hint">{c.setup.pairHint ?? t('把这串数字发给{app}上的她。', { app: pad(title) })}</p>
        <div className="ch-code-row">
          <span className="ch-code" ref={codeRef} aria-label={t('配对码 {pin}', { pin: c.pairing.code.split('').join(' ') })}>{c.pairing.code}</span>
          <button type="button" className="btn small" onClick={() => { void navigator.clipboard?.writeText(c.pairing!.code).then(() => toast(t('复制好了'))).catch(() => {}) }}>{t('复制')}</button>
        </div>
        {c.pairing.link && <p><a className="btn small primary" href={c.pairing.link} target="_blank" rel="noreferrer noopener">{t('在{app}里打开', { app: pad(title) })}</a></p>}
        <p className="hint">{t('{m}:{s} 后失效，只能用一次。', { m: mm, s: ss })} <button type="button" className="link-btn" onClick={onCancel} disabled={!!busy}>{t('取消配对')}</button></p>
      </div>
    )
  }
  if (c.owner) return (
    <div className="ch-owner">
      <p><span className="ch-owner-name">{t('已配对：{who}', { who: c.owner.name })}</span> <small>{ago(c.owner.since)}</small></p>
      <p className="hint">{t('只有这个账号能和{name}聊天，别人发消息她只会回一句「不认识你」。', { name })}</p>
      <div className="row-actions">
        <button type="button" className="btn small" onClick={onPair} disabled={!!busy || c.state !== 'ok'}>{t('换一个账号配对')}</button>
        <button type="button" className="btn small ghost" onClick={onUnpair} disabled={!!busy}>{t('解除配对')}</button>
      </div>
    </div>
  )
  return (
    <div className="ch-owner">
      <p className="hint">{c.state === 'ok' ? t('连上了。还差最后一步：配对，让她认得你的账号。') : t('连上以后再配对。')}</p>
      <div className="row-actions">
        <button type="button" className="btn primary" onClick={onPair} disabled={!!busy || c.state !== 'ok'}>{busy === 'pair' ? <span className="spinner" /> : null}{t('配对')}</button>
      </div>
    </div>
  )
}

function QrLogin({ c, petId, busy, onLogin, onChange }: { c: ChannelInfo; petId: string; busy: boolean; onLogin: () => void; onChange: (c: ChannelInfo) => void }) {
  const q = c.qr
  const [code, setCode] = useState('')
  const [sending, setSending] = useState(false)
  const sendCode = async () => {
    setSending(true)
    try { onChange(await channelsApi.code(petId, c.kind, code)); setCode('') } catch (e) { toast(errText(e), 'error') }
    setSending(false)
  }
  const words: Record<string, string> = { wait: t('用手机扫这个码登录'), scanned: t('扫好了，在手机上点「确认登录」'), expired: t('二维码过期了'), done: t('登录好了') }
  return (
    <div className="ch-qr">
      {q && q.state !== 'expired' && q.state !== 'done' && <img src={q.image} alt={t('登录用的二维码')} width={180} height={180} />}
      <div>
        {q && <p className="ch-qr-state" role="status">{q.askCode ? c.text || t('手机上出现了几位数字，把它填进来。') : words[q.state]}</p>}
        {q?.askCode && (
          <form className="ch-code-form" onSubmit={e => { e.preventDefault(); if (code.trim()) void sendCode() }}>
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={12} value={code} onChange={e => setCode(e.target.value)} aria-label={t('手机上显示的数字')} />
            <button type="submit" className="btn small primary" disabled={sending || !code.trim()}>{t('提交')}</button>
          </form>
        )}
        <p className="hint">{t('二维码只在这台电脑上显示，你自己用手机扫，OpenFish 不会替你登录。')}</p>
        {(!q || q.state === 'expired') && <button type="button" className="btn primary small" disabled={busy} onClick={onLogin}>{busy ? <span className="spinner" /> : null}{q ? t('重新获取二维码') : t('扫码登录')}</button>}
      </div>
    </div>
  )
}
