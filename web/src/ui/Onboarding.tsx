import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import type { OnboardingQuestion, PetProfile } from '../api.ts'
import { applyBoot, boot, errText, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { Avatar } from './Avatar.tsx'
import { SwimFish } from './Live.tsx'
import { KeyFields } from './Settings.tsx'

export function KeyStep() {
  const config = useStore(s => s.config)
  const refresh = async () => { try { applyBoot(await api.boot()) } catch { /* boot() shows offline */ } }
  return (
    <main className="onb">
      <SwimFish />
      <div className="onb-banner" aria-hidden="true"><img src="/art/banner.webp" alt="" /></div>
      <div className="onb-card">
        <h1>先给她接上脑子</h1>
        <p className="onb-lead">她用 DeepSeek 的模型来思考和说话。你需要一个 DeepSeek 的 API key，就像一把钥匙。</p>
        <ol className="steps">
          <li>用浏览器打开 <a href="https://platform.deepseek.com" target="_blank" rel="noopener noreferrer">platform.deepseek.com</a>，用手机号注册并登录。</li>
          <li>在「充值」里充一点钱。聊天很省，几块钱能用挺久。</li>
          <li>点左边的「API keys」，再点「创建 API key」，名字随便写。</li>
          <li>复制那串 sk- 开头的字，贴到下面。它只会保存在你自己的电脑上。</li>
        </ol>
        {config ? <KeyFields initial={config.provider} onSaved={() => void refresh()} compact /> : <div className="state"><span className="spinner" /></div>}
      </div>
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
          <stop offset="0" stopColor="#f6f1e6" /><stop offset=".7" stopColor="#dfe7f7" /><stop offset="1" stopColor="#a9bde6" />
        </radialGradient>
      </defs>
      <g className="egg-bottom">
        <path d="M14 112 C14 160 44 192 80 192 S146 160 146 112 L128 104 112 116 96 104 80 118 64 104 48 116 32 104z" fill="url(#eggfill)" />
      </g>
      <g className="egg-top">
        <path d="M14 112 C14 56 44 8 80 8 S146 56 146 112 L128 104 112 116 96 104 80 118 64 104 48 116 32 104z" fill="url(#eggfill)" />
        <circle cx="52" cy="62" r="9" fill="#7ea4e6" opacity=".55" /><circle cx="104" cy="46" r="6" fill="#7ea4e6" opacity=".55" />
        <circle cx="112" cy="82" r="11" fill="#7ea4e6" opacity=".45" /><circle cx="70" cy="92" r="5" fill="#7ea4e6" opacity=".5" />
      </g>
      <g className="cracks" stroke="#4a5f8f" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round">
        {CRACKS.map((d, i) => <path key={i} d={d} className={i < shown ? 'on' : ''} />)}
      </g>
    </svg>
  )
}

type Answers = Record<string, unknown>

export function Hatchery() {
  const [qs, setQs] = useState<OnboardingQuestion[] | null>(null)
  const [err, setErr] = useState('')
  const [i, setI] = useState(0)
  const [answers, setAnswers] = useState<Answers>({})
  const [stage, setStage] = useState<'ask' | 'hatching' | 'born'>('ask')
  const [born, setBorn] = useState<{ profile: PetProfile; intro: string } | null>(null)

  const load = () => {
    setErr('')
    api.questions().then(list => {
      setQs(list)
      setAnswers(Object.fromEntries(list.filter(q => q.default !== undefined && q.type !== 'slider').map(q => [q.id, q.default])))
    }).catch(e => setErr(errText(e)))
  }
  useEffect(load, [])

  const hatch = async () => {
    setStage('hatching'); setErr('')
    const started = Date.now()
    try {
      const a = { ...answers }
      if (a.species !== 'custom') delete a.speciesCustom
      const r = await api.hatch(a)
      await new Promise(res => setTimeout(res, Math.max(0, 2200 - (Date.now() - started))))
      setBorn(r); setStage('born')
    } catch (e) { setErr(errText(e)); setStage('ask') }
  }

  if (!qs) return (
    <main className="onb center">
      {err ? <div className="state error" role="alert"><p>{err}</p><button className="btn" type="button" onClick={load}>再试一次</button></div>
        : <div className="state" role="status"><span className="spinner" />准备中…</div>}
    </main>
  )

  if (stage !== 'ask') return (
    <main className="onb center hatch">
      <div className={'hatch-stage' + (stage === 'born' ? ' born' : '')}>
        <div className="hatch-glow" aria-hidden="true" />
        <Egg progress={1} hatching={stage === 'hatching'} hatched={stage === 'born'} />
        {born && <Avatar profile={born.profile} size={200} className="hatch-avatar" />}
      </div>
      {stage === 'hatching' && <p className="hatch-wait" role="status">蛋在动了，她马上就出来……</p>}
      {born && (
        <div className="born" role="status">
          <h1 className="born-name">{born.profile.name}</h1>
          {born.profile.tagline && <p className="born-tag">{born.profile.tagline}</p>}
          <p className="born-intro">{born.intro}</p>
          <button type="button" className="btn primary big" onClick={() => void boot()}>去跟她说话</button>
        </div>
      )}
    </main>
  )

  const q = qs[i]
  const last = i === qs.length - 1
  const val = answers[q.id]
  const setVal = (v: unknown) => setAnswers(a => ({ ...a, [q.id]: v }))
  const customMissing = q.id === 'species' && val === 'custom' && !String(answers.speciesCustom ?? '').trim()
  const blocked = customMissing || (val === undefined || val === '') && !q.optional
  const empty = val === undefined || val === '' || (Array.isArray(val) && !val.length)
  const next = () => { if (last) void hatch(); else setI(i + 1) }

  return (
    <main className="onb ask">
      <SwimFish />
      <aside className="egg-side">
        <Egg progress={i / qs.length} />
        <p className="egg-note" aria-live="polite">{i === 0 ? '她还在蛋里，回答几个问题，她就会长成你想要的样子' : i < qs.length / 2 ? '蛋壳裂开一点了' : '快出来了'}</p>
        <div className="dots" aria-label={`第 ${i + 1} 题，一共 ${qs.length} 题`}>
          {qs.map((_, k) => <i key={k} className={k < i ? 'done' : k === i ? 'cur' : ''} />)}
        </div>
      </aside>
      <form className="question" onSubmit={e => { e.preventDefault(); if (!blocked) next() }}>
        <p className="q-step">第 {i + 1} 题 / 共 {qs.length} 题</p>
        <h1 id="q-title">{q.title}</h1>
        {q.hint && <p className="q-hint">{q.hint}</p>}
        <QuestionInput q={q} value={val} onChange={setVal} />
        {q.id === 'species' && val === 'custom' && (
          <label className="field custom-species">
            <span className="field-label">她是什么生物？</span>
            <input className="q-text" value={(answers.speciesCustom as string) ?? ''} autoFocus maxLength={40} placeholder="比如：企鹅、小恐龙、蘑菇精"
              onChange={e => setAnswers(a => ({ ...a, speciesCustom: e.target.value }))} />
          </label>
        )}
        {err && <p className="state error" role="alert">{err}</p>}
        <div className="q-actions">
          {i > 0 && <button type="button" className="btn" onClick={() => setI(i - 1)}>上一题</button>}
          <span className="grow" />
          {q.optional && empty && !last && <button type="button" className="btn ghost" onClick={next}>跳过</button>}
          <button type="submit" className={'btn primary' + (last ? ' big' : '')} disabled={blocked}>
            {last ? '让她孵出来' : '下一题'}
          </button>
        </div>
      </form>
    </main>
  )
}

function QuestionInput({ q, value, onChange }: { q: OnboardingQuestion; value: unknown; onChange: (v: unknown) => void }) {
  switch (q.type) {
    case 'text':
      return <input className="q-text" aria-labelledby="q-title" value={(value as string) ?? ''} placeholder={q.placeholder} onChange={e => onChange(e.target.value)} autoFocus maxLength={200} />
    case 'time':
      return <input className="q-text" type="time" aria-labelledby="q-title" value={(value as string) ?? ''} onChange={e => onChange(e.target.value)} />
    case 'single':
      return (
        <div className="choice-grid" role="radiogroup" aria-labelledby="q-title">
          {q.options!.map(o => (
            <label key={o.value} className={'choice' + (value === o.value ? ' on' : '')}>
              <input type="radio" name={q.id} checked={value === o.value} onChange={() => onChange(o.value)} />
              <span className="choice-title">{o.label}</span>
              {o.desc && <span className="choice-desc">{o.desc}</span>}
            </label>
          ))}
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
