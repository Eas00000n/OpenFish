import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import type { OnboardingQuestion, PetProfile } from '../api.ts'
import { applyBoot, boot, errText, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { Avatar } from './Avatar.tsx'
import { SwimFish } from './Live.tsx'
import { ModelSetup } from './ModelSetup.tsx'
import { LangHeading, LangPicker, SizePicker, ThemePicker } from './Look.tsx'
import { applyAvatar, AvatarChooser, type AvatarChoice } from './AvatarPicker.tsx'
import { ImportFlow, type ImportStage } from './ImportFlow.tsx'
import { t, useLang } from '../i18n.ts'
import './onboarding.css'
import './r4.css'

const refresh = async () => { try { applyBoot(await api.boot()) } catch { /* boot() shows offline */ } }

/** Hatched already, but the key is gone (or was never set): only the model block. */
export function KeyStep() {
  const config = useStore(s => s.config)
  return (
    <main className="onb">
      <div className="setup">
        <header className="setup-top">
          <img src="/art/avatar.webp" alt="" />
          <div><h1>{t('先给她接上脑子')}</h1><p>{t('她要用一个 AI 模型来思考和说话。选一家服务商，填上 key 就行。')}</p></div>
        </header>
        <section className="setup-card">{config ? <ModelSetup setup onDone={() => void boot()} /> : <div className="state"><span className="spinner" /></div>}</section>
      </div>
    </main>
  )
}

type Step = 'look' | 'model' | 'ask' | 'avatar'
const STEPS: Step[] = ['look', 'model', 'ask', 'avatar']
const stepName = (s: Step) => ({ look: t('外观'), model: t('模型'), ask: t('认识她'), avatar: t('头像') })[s]

/** First run: look, model, the questions, her avatar, then she hatches. */
export function Setup() {
  const config = useStore(s => s.config)
  const [mode, setMode] = useState<'create' | 'import'>('create')
  const [importRoom, setImportRoom] = useState<'dafeifish' | 'hakimi' | 'none'>('dafeifish')
  const [hasKey, setHasKey] = useState(false)
  const [importStage, setImportStage] = useState<ImportStage>('persona')
  const [step, setStep] = useState<Step>('look')
  const [answers, setAnswers] = useState<Answers>({})
  const [qs, setQs] = useState<OnboardingQuestion[] | null>(null)
  const [qi, setQi] = useState(0)
  const [avatar, setAvatar] = useState<AvatarChoice | null>(null)
  const [born, setBorn] = useState<{ profile: PetProfile; intro: string } | null>(null)
  const [hatching, setHatching] = useState(false)
  const [err, setErr] = useState('')
  const at = STEPS.indexOf(step)

  useEffect(() => {
    let stale = false
    api.boot().then(b => { if (!stale) setHasKey(b.hasKey) }).catch(() => {})
    return () => { stale = true }
  }, [])

  const lang = useLang()
  const loadQs = () => {
    let stale = false
    setErr('')
    api.questions().then(list => {
      if (stale) return
      setQs(list)
      setAnswers(a => ({ ...Object.fromEntries(list.filter(q => q.default !== undefined && q.type !== 'slider').map(q => [q.id, q.default])), ...a }))
    }).catch(e => { if (!stale) setErr(errText(e)) })
    return () => { stale = true }
  }
  // again whenever the language changes (picked on the first screen): the questions follow it, the answers stay
  useEffect(loadQs, [lang])

  const hatch = async () => {
    setHatching(true); setErr('')
    const started = Date.now()
    try {
      let r = await api.hatch(cleanAnswers(answers))
      if (avatar) {
        try { await applyAvatar(avatar); r = { ...r, profile: { ...r.profile, avatar: avatar.url || ('emoji' in avatar ? avatar.emoji : r.profile.avatar) } } }
        catch (e) { toast(t('头像没换成：{reason}', { reason: errText(e) }), 'error') }
      }
      await new Promise(res => setTimeout(res, Math.max(0, 2200 - (Date.now() - started))))
      setBorn(r)
    } catch (e) { setErr(errText(e)); setHatching(false) }
  }

  if (hatching) return <Hatching born={born} />

  if (mode === 'import') {
    const busyOrDone = importStage === 'importing' || importStage === 'done'
    return (
      <main className="onb">
        <SwimFish />
        <div className="setup">
          <header className="setup-top setup-top-split">
            <img src="/art/avatar.webp" alt="" />
            <div className="grow">
              <h1>{t('从其他软件把她接过来')}</h1>
              <p>{t('只需 2 题带入原来的人设和记忆，模型会自动帮你整理。')}</p>
            </div>
            {!busyOrDone && <button type="button" className="btn ghost" onClick={() => setMode('create')}>{t('改用全新创建')}</button>}
          </header>
          {!busyOrDone && (
            <section className="setup-card" style={{ padding: '14px 18px', marginBottom: 14 }} aria-label={t('房间形象')}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div>
                  <span className="field-label" style={{ marginBottom: 2 }}>{t('房间形象')}</span>
                  <small className="hint" style={{ display: 'block' }}>{t('给搬过来的她配一个房间形象，之后随时都能换')}</small>
                </div>
                <div className="presets" role="radiogroup" aria-label={t('房间形象')}>
                  {([
                    ['dafeifish', t('大肥鱼房间')],
                    ['hakimi', t('哈基米房间')],
                    ['none', t('不显示房间')],
                  ] as const).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={importRoom === id}
                      className={'preset' + (importRoom === id ? ' on' : '')}
                      onClick={() => setImportRoom(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}
          <ImportFlow
            needsKey={!hasKey}
            onKeySaved={() => { setHasKey(true); void refresh() }}
            onBack={() => setMode('create')}
            onDone={async () => {
              try {
                if (importRoom === 'dafeifish') await api.setAvatar({ id: 'classic', character: 'whale' })
                else if (importRoom === 'hakimi') await api.setAvatar({ id: 'classic', character: 'hakimi' })
                else if (importRoom === 'none') await api.setAvatar({ emoji: '✨' })
              } catch { /* keep imported default */ }
              void boot()
            }}
            onStageChange={setImportStage}
          />
        </div>
      </main>
    )
  }

  useEffect(() => { setAvatar(null) }, [answers.species])

  const hakimi = answers.species === 'hakimi'
  const whale = !answers.species || answers.species === 'dafeifish'
  const illustrated = whale || hakimi
  const char: 'whale' | 'hakimi' = hakimi ? 'hakimi' : 'whale'
  return (
    <main className="onb">
      <SwimFish />
      <div className="setup">
        {step === 'look' && <div className="onb-banner" aria-hidden="true"><img src="/art/banner.webp" alt="" /></div>}
        <header className="setup-top">
          {step !== 'look' && <img src={hakimi ? '/art/hakimi/avatar.webp' : '/art/avatar.webp'} alt="" />}
          <div><h1>{step === 'ask' ? t('她还在蛋里') : t('先把她的小窝准备好')}</h1><p>{step === 'look' ? t('她马上就要从蛋里出来了。四步就好，之后都能在设置里改。') : t('四步就好，之后都能在设置里改。')}</p></div>
        </header>
        {step === 'look' && (
          <div className="mode-switch" role="group" aria-label={t('选择开始方式')}>
            <button type="button" className="mode-card on" aria-pressed={true} onClick={() => setMode('create')}>
              <span className="mode-emoji" aria-hidden="true">✨</span>
              <span className="mode-body">
                <span className="mode-title">{t('全新认识一个她')}</span>
                <span className="mode-desc">{t('挑好外观和模型，回答几个小问题，从蛋里孵出一个全新的她')}</span>
              </span>
            </button>
            <button type="button" className="mode-card" aria-pressed={false} onClick={() => setMode('import')}>
              <span className="mode-emoji" aria-hidden="true">📦</span>
              <span className="mode-body">
                <span className="mode-title">{t('从其他软件迁移（如 DeepSeek Harness）')}<span className="mode-pill">{t('仅需 2 题')}</span></span>
                <span className="mode-desc">{t('直接粘贴旧人设和记忆，填入 API Key 即可把她原样接过来')}</span>
              </span>
            </button>
          </div>
        )}
        <ol className="steps-bar" aria-label={t('第 {n} 步，一共 {total} 步', { n: at + 1, total: STEPS.length })}>
          {STEPS.map((id, k) => <li key={id} className={k < at ? 'done' : k === at ? 'cur' : ''} aria-current={k === at ? 'step' : undefined}><span>{stepName(id)}</span></li>)}
        </ol>

        {step === 'look' && (
          <section className="setup-card" aria-labelledby="st-look">
            <div className="setup-sub" style={{ marginTop: 0, marginBottom: 22 }}><LangHeading id="onb-lang" /><LangPicker id="onb-lang" /></div>
            <h2 id="st-look">{t('挑一个看着舒服的样子')}</h2>
            <p className="set-desc">{t('颜色和字的大小只记在这台设备上，手机和电脑可以不一样。')}</p>
            <ThemePicker />
            <div className="setup-sub"><h3>{t('字的大小')}</h3><SizePicker /></div>
          </section>
        )}
        {step === 'model' && (
          <section className="setup-card" aria-labelledby="st-model">
            <h2 id="st-model">{t('给她接上脑子')}</h2>
            <p className="set-desc">{t('她要用一个 AI 模型来思考和说话。选一家服务商，填上 key 就行；不知道选哪个，就用 DeepSeek。')}</p>
            {config ? <ModelSetup setup onBack={() => setStep('look')} onDone={() => { setHasKey(true); void refresh(); setStep('ask') }} /> : <div className="state"><span className="spinner" /></div>}
          </section>
        )}
        {step === 'ask' && (
          <>
            <div className="import-banner">
              <span>{t('已经有旧软件（如 DeepSeek Harness）里的人设和记忆？')}</span>
              <button type="button" className="btn small" onClick={() => setMode('import')}>{t('改用 2 题快速导入')}</button>
            </div>
            {qs ? (
              <Questions qs={qs} i={qi} setI={setQi} answers={answers} setAnswers={setAnswers} onBack={() => setStep('model')} onDone={() => setStep('avatar')} />
            ) : err ? <div className="state error" role="alert"><p>{err}</p><button className="btn" type="button" onClick={loadQs}>{t('再试一次')}</button></div>
              : <div className="state" role="status"><span className="spinner" />{t('准备中…')}</div>}
          </>
        )}
        {step === 'avatar' && (
          <section className="setup-card" aria-labelledby="st-av">
            <h2 id="st-av">{t('她长什么样')}</h2>
            <p className="set-desc">{illustrated ? t('选一个头像，或者用你自己的图。以后点她的头像还能再换。') : t('选一个 emoji 或者图片当她的头像。以后点她的头像还能再换。')}</p>
            <AvatarChooser value={avatar ? (avatar.url || ('emoji' in avatar ? avatar.emoji : '')) : ''} character={char} emoji={!illustrated} onPick={setAvatar} />
            {err && <p className="state error" role="alert">{err}</p>}
          </section>
        )}

        {step !== 'model' && step !== 'ask' && (
          <div className="setup-actions">
            {at > 0 && <button type="button" className="btn" onClick={() => setStep(STEPS[at - 1])}>{t('上一步')}</button>}
            <span className="grow" />
            {step === 'avatar' && !avatar && <button type="button" className="btn ghost" onClick={() => void hatch()}>{t('先用默认的')}</button>}
            {step === 'look'
              ? <button type="button" className="btn primary" onClick={() => setStep('model')}>{t('下一步')}</button>
              : <button type="button" className="btn primary big" disabled={!avatar} onClick={() => void hatch()}>{t('让她孵出来')}</button>}
          </div>
        )}
      </div>
    </main>
  )
}

export function Hatching({ born, onGo }: { born: { profile: PetProfile; intro: string } | null; onGo?: () => void }) {
  return (
    <main className="onb center hatch">
      <div className={'hatch-stage' + (born ? ' born' : '')}>
        <div className="hatch-glow" aria-hidden="true" />
        <Egg progress={1} hatching={!born} hatched={!!born} />
        {born && <Avatar profile={born.profile} size={168} className="hatch-avatar" />}
      </div>
      {!born && <p className="hatch-wait" role="status">{t('蛋在动了，她马上就出来……')}</p>}
      {born && (
        <div className="born" role="status">
          <h1 className="born-name">{born.profile.name}</h1>
          {born.profile.tagline && <p className="born-tag">{born.profile.tagline}</p>}
          <p className="born-intro">{born.intro}</p>
          <button type="button" className="btn primary big" onClick={() => onGo ? onGo() : void boot()}>{t('去跟她说话')}</button>
        </div>
      )}
    </main>
  )
}

// The egg cracks a little more with every answered question.
const CRACKS = [
  'M60 52 l8 10 -6 8 9 9', 'M96 60 l-7 9 8 7 -5 10', 'M48 92 l11 4 3 10 10 2', 'M112 98 l-10 3 -2 11 -9 3',
  'M72 120 l6 -8 9 4 6 -7', 'M58 70 l-9 7 4 9', 'M104 80 l9 6 -3 10', 'M80 40 l-4 9 6 6', 'M66 140 l8 -5 7 6 9 -4', 'M92 132 l7 7',
]

function Egg({ progress, hatching, hatched }: { progress: number; hatching?: boolean; hatched?: boolean }) {
  const shown = Math.round(progress * CRACKS.length)
  return (
    <svg className={'egg' + (hatching ? ' wobble' : '') + (hatched ? ' open' : '')} viewBox="0 0 160 200" aria-hidden="true">
      <defs>
        <radialGradient id="eggfill" cx="40%" cy="35%" r="70%">
          <stop offset="0" style={{ stopColor: 'var(--egg-1)' }} /><stop offset=".7" style={{ stopColor: 'var(--egg-2)' }} /><stop offset="1" style={{ stopColor: 'var(--egg-3)' }} />
        </radialGradient>
      </defs>
      <g className="egg-bottom">
        <path d="M14 112 C14 160 44 192 80 192 S146 160 146 112 L128 104 112 116 96 104 80 118 64 104 48 116 32 104z" fill="url(#eggfill)" />
      </g>
      <g className="egg-top">
        <path d="M14 112 C14 56 44 8 80 8 S146 56 146 112 L128 104 112 116 96 104 80 118 64 104 48 116 32 104z" fill="url(#eggfill)" />
        <circle cx="52" cy="62" r="9" style={{ fill: 'var(--egg-spot)' }} opacity=".55" /><circle cx="104" cy="46" r="6" style={{ fill: 'var(--egg-spot)' }} opacity=".55" />
        <circle cx="112" cy="82" r="11" style={{ fill: 'var(--egg-spot)' }} opacity=".45" /><circle cx="70" cy="92" r="5" style={{ fill: 'var(--egg-spot)' }} opacity=".5" />
      </g>
      <g className="cracks" style={{ stroke: 'var(--egg-crack)' }} strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round">
        {CRACKS.map((d, i) => <path key={i} d={d} className={i < shown ? 'on' : ''} />)}
      </g>
    </svg>
  )
}

export type Answers = Record<string, unknown>

/** The text of a 「自己写」 choice lives in `<id>Custom`; it only goes out when that choice is still the picked one. */
export function cleanAnswers(answers: Answers): Answers {
  const a = { ...answers }
  for (const k of Object.keys(a)) {
    const m = k.match(/^(.+)Custom$/)
    if (m && a[m[1]] !== 'custom') delete a[k]
    else if (m) a[k] = String(a[k] ?? '').trim()
  }
  return a
}
const hasCustom = (q: OnboardingQuestion) => q.type === 'single' && !!q.options?.some(o => o.value === 'custom')
/** A long single choice with pictures (her favourite food): a grid of tiles, 「自己写」 as a wide tile under them. */
const tiles = (q: OnboardingQuestion) => q.type === 'single' && (q.options?.length ?? 0) > 6 && !!q.options?.some(o => o.emoji)

export function Questions({ qs, i, setI, answers, setAnswers, onBack, onDone }: {
  qs: OnboardingQuestion[]; i: number; setI: (n: number) => void; answers: Answers; setAnswers: (f: (a: Answers) => Answers) => void
  onBack: () => void; onDone: () => void
}) {
  const q = qs[i]
  const last = i === qs.length - 1
  const val = answers[q.id]
  const setVal = (v: unknown) => setAnswers(a => ({ ...a, [q.id]: v }))
  const customKey = q.id + 'Custom'
  const customMissing = hasCustom(q) && val === 'custom' && !String(answers[customKey] ?? '').trim()
  const blocked = customMissing || (val === undefined || val === '') && !q.optional
  const empty = val === undefined || val === '' || (Array.isArray(val) && !val.length)
  const next = () => { if (last) onDone(); else setI(i + 1) }
  return (
    <div className="ask">
      <aside className="egg-side">
        <Egg progress={i / qs.length} />
        <p className="egg-note" aria-live="polite">{i === 0 ? t('回答几个问题，她就会长成你想要的样子') : i < qs.length / 2 ? t('蛋壳裂开一点了') : t('快出来了')}</p>
        <div className="dots" aria-hidden="true">
          {qs.map((_, k) => <i key={k} className={k < i ? 'done' : k === i ? 'cur' : ''} />)}
        </div>
      </aside>
      <form className="question" onSubmit={e => { e.preventDefault(); if (!blocked) next() }}>
        <p className="q-step">{t('第 {n} 题，共 {total} 题', { n: i + 1, total: qs.length })}</p>
        <h1 id="q-title">{q.title}</h1>
        {q.hint && <p className="q-hint">{q.hint}</p>}
        <QuestionInput q={q} value={val} onChange={setVal} answers={answers} qs={qs} />
        {hasCustom(q) && val === 'custom' && (
          <label className="field custom-species">
            <span className="field-label">{q.id === 'species' ? t('她是什么角色？') : q.id === 'food' ? t('她最喜欢吃的是') : t('写上你想的')}</span>
            <input className="q-text" value={(answers[customKey] as string) ?? ''} autoFocus maxLength={q.id === 'species' ? 40 : 20}
              placeholder={q.placeholder || (q.id === 'species' ? t('比如：傲娇猫娘、温柔学姐、毒舌女仆、二次元同桌') : q.id === 'food' ? t('比如：螺蛳粉、烤冷面') : '')}
              onChange={e => setAnswers(a => ({ ...a, [customKey]: e.target.value }))} />
          </label>
        )}
        <div className="q-actions">
          <button type="button" className="btn" onClick={() => i > 0 ? setI(i - 1) : onBack()}>{i > 0 ? t('上一题') : t('上一步')}</button>
          <span className="grow" />
          {q.optional && empty && !last && <button type="button" className="btn ghost" onClick={next}>{t('跳过')}</button>}
          {!last && <button type="button" className="btn ghost" onClick={onDone}>{t('后面的都随她')}</button>}
          <button type="submit" className="btn primary" disabled={blocked}>{last ? t('下一步：选头像') : t('下一题')}</button>
        </div>
      </form>
    </div>
  )
}

type Opt = NonNullable<OnboardingQuestion['options']>[number]
/** An option some other answer rules out (options carry `excludes: {questionId: [values]}`, either side): the short reason, or ''. */
function ruledOut(q: OnboardingQuestion, o: Opt, answers: Answers, qs: OnboardingQuestion[]): string {
  for (const other of qs) {
    if (other.id === q.id) continue
    const ans = answers[other.id]
    const picked = other.options?.find(x => x.value === ans)
    if (!picked) continue
    if (o.excludes?.[other.id]?.includes(String(ans)) || picked.excludes?.[q.id]?.includes(o.value))
      return t('你已经选了「{label}」，这两个不能一起选', { label: picked.label })
  }
  return ''
}

function QuestionInput({ q, value, onChange, answers, qs }: { q: OnboardingQuestion; value: unknown; onChange: (v: unknown) => void; answers: Answers; qs: OnboardingQuestion[] }) {
  switch (q.type) {
    case 'text':
      return <input className="q-text" aria-labelledby="q-title" value={(value as string) ?? ''} placeholder={q.placeholder} onChange={e => onChange(e.target.value)} autoFocus maxLength={200} />
    case 'time':
      return <input className="q-text" type="time" aria-labelledby="q-title" value={(value as string) ?? ''} onChange={e => onChange(e.target.value)} />
    case 'single':
      if (tiles(q)) {
        const custom = q.options!.filter(o => o.value === 'custom'), rest = q.options!.filter(o => o.value !== 'custom')
        const tile = (o: Opt, wide?: boolean) => (
          <label key={o.value} className={'tile' + (wide ? ' wide' : '') + (value === o.value ? ' on' : '')}>
            <input type="radio" name={q.id} checked={value === o.value} onChange={() => onChange(o.value)}
              onClick={() => { if (value === o.value && q.optional) onChange('') }} />
            <span className="tile-emoji" aria-hidden="true">{o.emoji || (o.value === 'custom' ? '✏️' : '·')}</span>
            <span className="tile-label">{o.label}</span>
          </label>
        )
        return (
          <div className="tile-grid" role="radiogroup" aria-labelledby="q-title">
            {rest.map(o => tile(o))}
            {custom.map(o => tile(o, true))}
          </div>
        )
      }
      return (
        // two choices (the species question) share the row instead of leaving an empty column next to them
        <div className={'choice-grid' + (q.options!.length === 2 ? ' two' : '')} role="radiogroup" aria-labelledby="q-title">
          {q.options!.map(o => {
            const no = ruledOut(q, o, answers, qs)
            return (
              <label key={o.value} className={'choice' + (value === o.value ? ' on' : '') + (no ? ' off' : '')}>
                <input type="radio" name={q.id} checked={value === o.value} disabled={!!no} onChange={() => onChange(o.value)} />
                <span className="choice-title">{o.label}</span>
                {(no || o.desc) && <span className="choice-desc">{no || o.desc}</span>}
              </label>
            )
          })}
        </div>
      )
    case 'multi': {
      const arr = Array.isArray(value) ? value as string[] : []
      return (
        <div className="chips" role="group" aria-labelledby="q-title">
          {q.options!.map(o => {
            const on = arr.includes(o.value)
            return (
              <label key={o.value} className={'chip-choice' + (on ? ' on' : '')}>
                <input type="checkbox" checked={on} onChange={() => onChange(on ? arr.filter(x => x !== o.value) : [...arr, o.value])} />
                {on && <Icon name="check" size={20} />}{o.label}
              </label>
            )
          })}
        </div>
      )
    }
    case 'slider': {
      const min = q.min ?? 0, max = q.max ?? 100
      if (q.options?.length) {
        const obj = (value && typeof value === 'object' ? value : {}) as Record<string, number>
        return (
          <div className="sliders">
            {q.options.map(o => {
              const ends = o.desc?.split('↔').map(s => s.trim()) ?? q.labels ?? []
              const v = obj[o.value] ?? Math.round((min + max) / 2)
              return (
                <div key={o.value} className="slider-q">
                  <span className="slider-name" id={'sl-' + o.value}>{o.label}</span>
                  <div className="slider-row">
                    <span>{ends[0]}</span>
                    <input type="range" min={min} max={max} value={v} aria-labelledby={'sl-' + o.value}
                      aria-valuetext={`${o.label} ${v}`} onChange={e => onChange({ ...obj, [o.value]: Number(e.target.value) })} />
                    <span>{ends[1]}</span>
                  </div>
                </div>
              )
            })}
          </div>
        )
      }
      const v = typeof value === 'number' ? value : Math.round((min + max) / 2)
      return (
        <div className="slider-row">
          <span>{q.labels?.[0]}</span>
          <input type="range" min={min} max={max} value={v} aria-labelledby="q-title" onChange={e => onChange(Number(e.target.value))} />
          <span>{q.labels?.[1]}</span>
        </div>
      )
    }
  }
}
