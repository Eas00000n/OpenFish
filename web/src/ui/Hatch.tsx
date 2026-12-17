import { useEffect, useState } from 'react'
import { api, type OnboardingQuestion, type PetProfile } from '../api.ts'
import { cancelHatch, errText, hatched, toast, useStore } from '../store.ts'
import { onBack } from '../back.ts'
import { SwimFish } from './Live.tsx'
import { Hatching, Questions, type Answers } from './Onboarding.tsx'
import { applyAvatar, AvatarChooser, type AvatarChoice } from './AvatarPicker.tsx'
import { t } from '../i18n.ts'

/** One more pet: the first-run questions and avatar for this egg only. Look and model are shared and already set. */
export function Hatch({ id }: { id: string }) {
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
  const load = () => {
    setErr('')
    api.questions(id).then(list => {
      setQs(list)
      setAnswers(a => ({ ...Object.fromEntries(list.filter(q => q.default !== undefined && q.type !== 'slider').map(q => [q.id, q.default])), ...a }))
    }).catch(e => setErr(errText(e)))
  }
  useEffect(load, [id])

  const hatch = async () => {
    setHatching(true); setErr('')
    const started = Date.now()
    try {
      const a = { ...answers }
      if (a.species !== 'custom') delete a.speciesCustom
      let r = await api.hatch(a, id)
      if (avatar) {
        try { await applyAvatar(avatar); r = { ...r, profile: { ...r.profile, avatar: avatar.url || ('emoji' in avatar ? avatar.emoji : r.profile.avatar) } } }
        catch (e) { toast(t('头像没换成：{why}', { why: errText(e) }), 'error') }
      }
      await new Promise(res => setTimeout(res, Math.max(0, 2200 - (Date.now() - started))))
      setBorn(r)
    } catch (e) { setErr(errText(e)); setHatching(false) }
  }

  if (hatching) return <div className="hatch-layer"><Hatching born={born} onGo={() => void hatched(id)} /></div>

  const whale = !answers.species || answers.species === 'dafeifish'
  return (
    <div className="hatch-layer">
      <main className="onb">
        <SwimFish />
        <div className="setup">
          <header className="setup-top">
            <img src="/art/avatar.webp" alt="" />
            <div>
              <h1>{t('又有一颗蛋')}</h1>
              <p>{t('回答几个问题，她就会长成你想要的样子。外观和模型跟大家共用，不用再设一遍。')}</p>
            </div>
            {others && <button type="button" className="btn ghost" data-act="cancel-hatch" onClick={cancelHatch}>{t('先不孵了')}</button>}
          </header>
          {step === 'ask' && (qs ? (
            <Questions qs={qs} i={qi} setI={setQi} answers={answers} setAnswers={setAnswers} onBack={cancelHatch} onDone={() => setStep('avatar')} />
          ) : err ? <div className="state error" role="alert"><p>{err}</p><button className="btn" type="button" onClick={load}>{t('再试一次')}</button></div>
            : <div className="state" role="status"><span className="spinner" />{t('准备中…')}</div>)}
          {step === 'avatar' && (
            <section className="setup-card" aria-labelledby="hatch-av">
              <h2 id="hatch-av">{t('她长什么样')}</h2>
              <p className="set-desc">{whale ? t('选一个头像，或者用你自己的图。以后点她的头像还能再换。') : t('选一个 emoji 或者图片当她的头像。以后点她的头像还能再换。')}</p>
              <AvatarChooser value={avatar ? (avatar.url || ('emoji' in avatar ? avatar.emoji : '')) : ''} emoji={!whale} onPick={setAvatar} />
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
        </div>
      </main>
    </div>
  )
}
