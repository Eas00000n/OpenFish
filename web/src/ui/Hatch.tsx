import { useEffect, useState } from 'react'
import { api, type OnboardingQuestion, type PetProfile } from '../api.ts'
import { cancelHatch, errText, hatched, toast, useStore } from '../store.ts'
import { onBack } from '../back.ts'
import { SwimFish } from './Live.tsx'
import { cleanAnswers, Hatching, Questions, type Answers } from './Onboarding.tsx'
import { applyAvatar, AvatarChooser, type AvatarChoice } from './AvatarPicker.tsx'
import { ImportFlow, type ImportStage } from './ImportFlow.tsx'
import { t, useLang } from '../i18n.ts'

/** One more pet: the first-run questions and avatar for this egg only. Look and model are shared and already set. */
export function Hatch({ id }: { id: string }) {
  const [mode, setMode] = useState<'create' | 'import'>('create')
  const [importStage, setImportStage] = useState<ImportStage>('persona')
  const [step, setStep] = useState<'ask' | 'avatar'>('ask')
  const [qs, setQs] = useState<OnboardingQuestion[] | null>(null)
  const [qi, setQi] = useState(0)
  const [answers, setAnswers] = useState<Answers>({})
  const [avatar, setAvatar] = useState<AvatarChoice | null>(null)
  const [born, setBorn] = useState<{ profile: PetProfile; intro: string } | null>(null)
  const [hatching, setHatching] = useState(false)
  const [err, setErr] = useState('')
  const others = useStore(s => s.pets.some(p => p.onboarded && p.id !== id))

  useEffect(() => onBack(cancelHatch), [])
  const lang = useLang()
  const load = () => {
    let stale = false
    setErr('')
    api.questions(id).then(list => {
      if (stale) return
      setQs(list)
      setAnswers(a => ({ ...Object.fromEntries(list.filter(q => q.default !== undefined && q.type !== 'slider').map(q => [q.id, q.default])), ...a }))
    }).catch(e => { if (!stale) setErr(errText(e)) })
    return () => { stale = true }
  }
  useEffect(load, [id, lang]) // the questions follow the page language, the answers stay

  const hatch = async () => {
    setHatching(true); setErr('')
    const started = Date.now()
    try {
      let r = await api.hatch(cleanAnswers(answers), id)
      if (avatar) {
        try { await applyAvatar(avatar, id); r = { ...r, profile: { ...r.profile, avatar: avatar.url || ('emoji' in avatar ? avatar.emoji : r.profile.avatar) } } }
        catch (e) { toast(t('头像没换成：{why}', { why: errText(e) }), 'error') }
      }
      await new Promise(res => setTimeout(res, Math.max(0, 2200 - (Date.now() - started))))
      setBorn(r)
    } catch (e) { setErr(errText(e)); setHatching(false) }
  }

  if (hatching) return <div className="hatch-layer"><Hatching born={born} onGo={() => void hatched(id)} /></div>

  useEffect(() => { setAvatar(null) }, [answers.species])

  const hakimi = answers.species === 'hakimi'
  const whale = !answers.species || answers.species === 'dafeifish'
  const illustrated = whale || hakimi
  const char: 'whale' | 'hakimi' = hakimi ? 'hakimi' : 'whale'
  const importLocked = mode === 'import' && (importStage === 'importing' || importStage === 'done')
  return (
    <div className="hatch-layer">
      <main className="onb">
        <SwimFish />
        <div className="setup">
          <header className="setup-top">
            <img src={hakimi ? '/art/hakimi/avatar.webp' : '/art/avatar.webp'} alt="" />
            <div>
              <h1>{mode === 'import' ? t('从其他软件把她接过来') : t('又有一颗蛋')}</h1>
              <p>{mode === 'import' ? t('只需 2 题带入原来的人设和记忆；外观和模型跟大家共用，不用再设一遍。') : t('回答几个问题，她就会长成你想要的样子。外观和模型跟大家共用，不用再设一遍。')}</p>
            </div>
            {others && !importLocked && <button type="button" className="btn ghost" data-act="cancel-hatch" onClick={cancelHatch}>{t('先不孵了')}</button>}
          </header>
          {!importLocked && (
            <div className="mode-switch" role="tablist" aria-label={t('选择开始方式')}>
              <button type="button" role="tab" aria-selected={mode === 'create'} className={'mode-card' + (mode === 'create' ? ' on' : '')} onClick={() => setMode('create')}>
                <span className="mode-emoji" aria-hidden="true">✨</span>
                <span className="mode-body">
                  <span className="mode-title">{t('全新创建')}</span>
                  <span className="mode-desc">{t('回答几个小问题，孵出一个全新的她')}</span>
                </span>
              </button>
              <button type="button" role="tab" aria-selected={mode === 'import'} className={'mode-card' + (mode === 'import' ? ' on' : '')} onClick={() => setMode('import')}>
                <span className="mode-emoji" aria-hidden="true">📦</span>
                <span className="mode-body">
                  <span className="mode-title">{t('从其他软件导入（如 DeepSeek Harness）')}<span className="mode-pill">{t('仅需 2 题')}</span></span>
                  <span className="mode-desc">{t('直接粘贴旧人设和记忆，模型自动整理搬家')}</span>
                </span>
              </button>
            </div>
          )}
          {mode === 'import' ? (
            <ImportFlow
              petId={id}
              needsKey={false}
              onBack={() => setMode('create')}
              onDone={() => void hatched(id)}
              onStageChange={setImportStage}
            />
          ) : (
            <>
              {step === 'ask' && (qs ? (
                <Questions qs={qs} i={qi} setI={setQi} answers={answers} setAnswers={setAnswers} onBack={cancelHatch} onDone={() => setStep('avatar')} />
              ) : err ? <div className="state error" role="alert"><p>{err}</p><button className="btn" type="button" onClick={load}>{t('再试一次')}</button></div>
                : <div className="state" role="status"><span className="spinner" />{t('准备中…')}</div>)}
              {step === 'avatar' && (
                <section className="setup-card" aria-labelledby="hatch-av">
                  <h2 id="hatch-av">{t('她长什么样')}</h2>
                  <p className="set-desc">{illustrated ? t('选一个头像，或者用你自己的图。以后点她的头像还能再换。') : t('选一个 emoji 或者图片当她的头像。以后点她的头像还能再换。')}</p>
                  <AvatarChooser value={avatar ? (avatar.url || ('emoji' in avatar ? avatar.emoji : '')) : ''} character={char} emoji={!illustrated} onPick={setAvatar} />
                  {err && <p className="state error" role="alert">{err}</p>}
                </section>
              )}
              {step === 'avatar' && (
                <div className="setup-actions">
                  <button type="button" className="btn" onClick={() => setStep('ask')}>{t('上一步')}</button>
                  <span className="grow" />
                  {!avatar && <button type="button" className="btn ghost" onClick={() => void hatch()}>{t('先用默认的')}</button>}
                  <button type="button" className="btn primary big" disabled={!avatar} onClick={() => void hatch()}>{t('让她孵出来')}</button>
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  )
}
