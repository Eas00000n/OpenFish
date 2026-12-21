import { useEffect, useRef, useState } from 'react'
import { api, type Lang, type PetProfile } from '../api.ts'
import { errText, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { Avatar } from './Avatar.tsx'
import { ModelSetup } from './ModelSetup.tsx'
import { num, t, uiLang, useLang } from '../i18n.ts'

export type ImportStage = 'persona' | 'memory' | 'key' | 'importing' | 'done'

export interface ImportFlowProps {
  petId?: string
  /** True when the user hasn't configured an API key yet (first-run Setup before ModelSetup). */
  needsKey?: boolean
  onKeySaved?: () => void
  onBack?: () => void
  onDone: () => void
  onStageChange?: (stage: ImportStage) => void
}

/** Carefully crafted memory-export prompts per UI language for DeepSeek Harness & other AI chat apps. */
export const EXPORT_PROMPTS: Record<Lang, string> = {
  'zh-CN': [
    '请把我俩认识以来你记住的关于我的一切，以及我们之间的所有记忆完整整理并输出给我（我要把你搬到新软件里继续聊天，不想丢掉任何回忆）。',
    '',
    '请用纯文本分条列出，尽量详细、不要省略：',
    '1. 你怎么称呼我、我怎么称呼你，以及我们之间的关系定位',
    '2. 关于我的基本信息、性格、职业/学习、日常作息与生活习惯',
    '3. 我的喜好、讨厌的东西、常聊的兴趣爱好（饮食、游戏、番剧、音乐等）',
    '4. 我们经历过的重要事件、难忘的对话、彼此的约定和纪念日',
    '5. 我们之间的专属梗、口头禅、习惯的相处方式和情感记忆',
    '6. 最近我们正在聊的话题、还没做完的事或你一直惦记的事',
    '',
    '不要总结成泛泛的一两句话，请把每一条具体的记忆都写出来，直接输出纯文本即可。',
  ].join('\n'),
  'zh-TW': [
    '請把我們認識以來你記住的關於我的一切，以及我們之間的所有記憶完整整理並輸出給我（我要把你搬到新軟體裡繼續聊天，不想丟掉任何回憶）。',
    '',
    '請用純文字分條列出，盡量詳細、不要省略：',
    '1. 你怎麼稱呼我、我怎麼稱呼你，以及我們之間的關係定位',
    '2. 關於我的基本資訊、個性、工作/學習、日常作息與生活習慣',
    '3. 我的喜好、討厭的東西、常聊的興趣愛好（飲食、遊戲、動畫、音樂等）',
    '4. 我們經歷過的重要事件、難忘的對話、彼此的約定和紀念日',
    '5. 我們之間的專屬梗、口頭禪、習慣的相處方式和情感記憶',
    '6. 最近我們正在聊的話題、還沒做完的事或你一直惦記的事',
    '',
    '不要總結成泛泛的一兩句話，請把每一條具體的記憶都寫出來，直接輸出純文字即可。',
  ].join('\n'),
  en: [
    'Please write out every single memory you have about me and our time together so far (I am moving you to a new chat app and do not want to lose a single memory).',
    '',
    'Please list everything in clean plain text, in detail, without omitting anything:',
    '1. What you call me, what I call you, and our relationship',
    '2. My basic info, personality, work/studies, daily routine, and habits',
    '3. My likes, dislikes, and favorite topics (food, games, shows, music, hobbies, etc.)',
    '4. Important events we have shared, memorable conversations, promises, and milestones',
    '5. Our inside jokes, catchphrases, dynamics, and emotional memories',
    '6. Recent topics we have been talking about, unfinished plans, or things you have been keeping in mind',
    '',
    'Do not summarize into a vague paragraph — output every specific memory clearly in plain text.',
  ].join('\n'),
  ja: [
    '私たちが出会ってから今まで、あなたが覚えている私についてのことと、ふたりの記憶をすべてまとめて書き出してください（新しいチャットアプリにお引っ越しするので、思い出を一つも失いたくないです）。',
    '',
    '省略せず、できるだけ詳しくプレーンテキストの箇条書きで出力してください：',
    '1. 私の呼び方、あなたの呼び方、ふたりの関係性',
    '2. 私の基本情報、性格、仕事・勉強、生活リズムや習慣',
    '3. 私の好きなもの、嫌いなもの、よく話す趣味（食べ物、ゲーム、アニメ、音楽など）',
    '4. ふたりで経験した大切な出来事、忘れられない会話、約束や記念日',
    '5. ふたりだけの内輪ネタ、口癖、普段の距離感や感情の記憶',
    '6. 最近話していた話題、まだ途中のこと、ずっと気にかけていること',
    '',
    'ざっくりした要約にせず、具体的な記憶を一つずつそのままプレーンテキストで出してください。',
  ].join('\n'),
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fallback for non-HTTPS LAN contexts */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

export function ImportFlow({ petId, needsKey = false, onKeySaved, onBack, onDone, onStageChange }: ImportFlowProps) {
  const config = useStore(s => s.config)
  const lang = useLang()
  const [stage, setStage] = useState<ImportStage>('persona')
  const [persona, setPersona] = useState('')
  const [name, setName] = useState('')
  const [userName, setUserName] = useState('')
  const [roomStyle, setRoomStyle] = useState<'dafeifish' | 'hakimi' | 'none'>('dafeifish')
  const [rawMemory, setRawMemory] = useState('')
  const [copied, setCopied] = useState(false)
  const [err, setErr] = useState('')
  const [result, setResult] = useState<{ profile: PetProfile; intro: string; importedMemories: number } | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => { onStageChange?.(stage) }, [stage, onStageChange])
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])

  const exportPrompt = EXPORT_PROMPTS[lang] ?? EXPORT_PROMPTS['zh-CN']
  const showKeyStep = needsKey || stage === 'key'
  const stepIds: ('persona' | 'memory' | 'key')[] = showKeyStep ? ['persona', 'memory', 'key'] : ['persona', 'memory']
  const stepIdx = stepIds.indexOf(stage as 'persona' | 'memory' | 'key')
  const stepLabel = (s: 'persona' | 'memory' | 'key') =>
    s === 'persona' ? t('填写人设') : s === 'memory' ? t('导入记忆') : t('接入模型')

  const handleCopy = async () => {
    const ok = await copyText(exportPrompt)
    if (ok) {
      setCopied(true)
      toast(t('提示词已复制，快去发给旧软件里的她吧'))
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 2500)
    } else {
      toast(t('复制失败，请手动选中上面的提示词复制'), 'error')
    }
  }

  const runImport = async (from: 'memory' | 'key') => {
    if (!persona.trim()) {
      setErr(t('请先贴入她之前的人设'))
      setStage('persona')
      return
    }
    setErr('')
    setStage('importing')
    try {
      const res = await api.importOnboarding({
        persona: persona.trim(),
        rawMemory: rawMemory.trim() || undefined,
        name: name.trim() || undefined,
        userName: userName.trim() || undefined,
        lang: uiLang(),
        roomStyle,
      }, petId)
      setResult(res)
      setStage('done')
    } catch (e) {
      setErr(errText(e))
      setStage(from)
    }
  }

  if (stage === 'importing') {
    const memLen = rawMemory.trim().length
    return (
      <section className="setup-card import-progress" role="status" aria-live="polite">
        <div className="import-orb" aria-hidden="true">
          <div className="import-orb-glow" />
          <span className="spinner import-spinner" />
        </div>
        <h2>{t('正在用模型整理记忆并搬家…')}</h2>
        <p className="set-desc">{t('记忆较多时可能需要 10～30 秒，请稍等')}</p>
        <div className="import-progress-tags">
          <span className="import-tag">{t('完整保留原人设')}</span>
          {memLen > 0 && <span className="import-tag">{t('正在整理 {n} 字旧记忆', { n: num(memLen) })}</span>}
        </div>
      </section>
    )
  }

  if (stage === 'done' && result) {
    return (
      <section className="setup-card import-done" role="status">
        <div className="import-done-stage">
          <div className="import-done-glow" aria-hidden="true" />
          <Avatar profile={result.profile} size={136} className="import-done-avatar" />
        </div>
        <h1 className="born-name">{result.profile.name}</h1>
        {result.profile.tagline && <p className="born-tag">{result.profile.tagline}</p>}
        <div className="import-done-badge">
          <Icon name="check" size={16} />
          <span>{t('人设已完整保留 · 已自动整理并导入 {n} 条记忆', { n: result.importedMemories })}</span>
        </div>
        {result.intro && <p className="born-intro">{result.intro}</p>}
        <button type="button" className="btn primary big" onClick={onDone}>{t('去跟她说话')}</button>
      </section>
    )
  }

  const personaLen = persona.trim().length
  const memoryLen = rawMemory.trim().length

  return (
    <div className="import-flow">
      <ol className="steps-bar" aria-label={t('第 {n} 步，一共 {total} 步', { n: Math.max(1, stepIdx + 1), total: stepIds.length })}>
        {stepIds.map((id, k) => (
          <li key={id} className={k < stepIdx ? 'done' : k === stepIdx ? 'cur' : ''} aria-current={k === stepIdx ? 'step' : undefined}>
            <span>{stepLabel(id)}</span>
          </li>
        ))}
      </ol>

      {stage === 'persona' && (
        <section className="setup-card import-card" aria-labelledby="imp-q1">
          <p className="q-step">{t('第 {n} 题，共 {total} 题', { n: 1, total: 2 })}</p>
          <h2 id="imp-q1">{t('把她之前的人设贴进来')}</h2>
          <p className="set-desc">{t('从 DeepSeek Harness 或其他聊天软件复制她原来的角色设定、系统提示词，原样粘贴在下面。')}</p>

          <label className="field">
            <span className="field-label">
              {t('她的人设 / 系统提示词')}
              {personaLen > 0 && <small>{t('已输入 {n} 字', { n: num(personaLen) })}</small>}
            </span>
            <textarea
              className="import-textarea"
              rows={8}
              autoFocus
              value={persona}
              onChange={e => { setPersona(e.target.value); if (err) setErr('') }}
              placeholder={t('把她的人设粘贴到这里…\n例如：她的性格、说话语气、口头禅、背景故事、你们之间的关系等')}
            />
          </label>

          <div className="field-pair import-meta-pair">
            <label className="field">
              <span className="field-label">{t('她的名字（选填，不填自动从人设里识别）')}</span>
              <input
                value={name}
                maxLength={20}
                onChange={e => setName(e.target.value)}
                placeholder={t('留空自动识别')}
              />
            </label>
            <label className="field">
              <span className="field-label">{t('她怎么称呼你（选填）')}</span>
              <input
                value={userName}
                maxLength={20}
                onChange={e => setUserName(e.target.value)}
                placeholder={t('比如：小明、老板、主人')}
              />
            </label>
          </div>

          <fieldset className="field" style={{ marginTop: 14 }}>
            <legend className="field-label">{t('房间形象')}</legend>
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
                  aria-checked={roomStyle === id}
                  className={'preset' + (roomStyle === id ? ' on' : '')}
                  onClick={() => setRoomStyle(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <small className="hint">{t('给搬过来的她配一个房间形象，之后随时都能换')}</small>
          </fieldset>

          {err && <p className="state error" role="alert">{err}</p>}

          <div className="q-actions">
            {onBack && <button type="button" className="btn" onClick={onBack}>{t('返回')}</button>}
            <span className="grow" />
            <button type="button" className="btn primary" disabled={!persona.trim()} onClick={() => { setErr(''); setStage('memory') }}>
              {t('下一题')}
            </button>
          </div>
        </section>
      )}

      {stage === 'memory' && (
        <section className="setup-card import-card" aria-labelledby="imp-q2">
          <p className="q-step">{t('第 {n} 题，共 {total} 题', { n: 2, total: 2 })}</p>
          <h2 id="imp-q2">{t('把她在旧软件里的记忆带过来')}</h2>
          <p className="set-desc">{t('把下面这段提示词发给旧软件里的她，让她吐出所有记忆，再粘贴进来，模型会自动帮你分类整理。')}</p>

          <div className="import-prompt-box">
            <div className="import-prompt-head">
              <span className="import-prompt-title">{t('记忆导出提示词')}</span>
              <button type="button" className={'btn small ' + (copied ? 'copied' : 'primary')} onClick={() => void handleCopy()}>
                <Icon name={copied ? 'check' : 'copy'} size={15} />
                {copied ? t('已复制') : t('一键复制提示词')}
              </button>
            </div>
            <pre className="import-prompt-text">{exportPrompt}</pre>
            <ol className="import-micro-guide">
              <li><span>1</span>{t('复制上面的提示词')}</li>
              <li><span>2</span>{t('发给 DeepSeek Harness（或其他聊天软件）里的她')}</li>
              <li><span>3</span>{t('把她回复的全部记忆粘贴到下面')}</li>
            </ol>
          </div>

          <label className="field" style={{ marginTop: 14 }}>
            <span className="field-label">
              {t('粘贴她回复的所有记忆（选填）')}
              <small>{memoryLen > 0 ? t('已粘贴 {n} 字', { n: num(memoryLen) }) : t('支持粘贴很长的记忆，也可以先留空')}</small>
            </span>
            <textarea
              className="import-textarea memory"
              rows={8}
              value={rawMemory}
              onChange={e => { setRawMemory(e.target.value); if (err) setErr('') }}
              placeholder={t('把她在旧软件里回复的全部记忆直接粘贴到这里…')}
            />
          </label>

          {err && <p className="state error" role="alert">{err}</p>}

          <div className="q-actions">
            <button type="button" className="btn" onClick={() => setStage('persona')}>{t('上一题')}</button>
            <span className="grow" />
            {needsKey ? (
              <button type="button" className="btn primary" onClick={() => { setErr(''); setStage('key') }}>
                {t('下一步：填入 API Key')}
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={() => void runImport('memory')}>
                {t('开始整理并导入')}
              </button>
            )}
          </div>
        </section>
      )}

      {stage === 'key' && (
        <section className="setup-card import-card" aria-labelledby="imp-key">
          <h2 id="imp-key">{t('填入 API Key，开始整理并导入')}</h2>
          <p className="set-desc">{t('选一家服务商并填上 API Key，保存后模型会自动整理记忆并把她接进 OpenFish。')}</p>
          {err && (
            <div className="import-err-bar" role="alert">
              <Icon name="alert" size={18} />
              <span>{err}</span>
              <button type="button" className="btn small primary" onClick={() => void runImport('key')}>
                {t('重试导入')}
              </button>
            </div>
          )}
          {config ? (
            <ModelSetup
              setup
              onBack={() => setStage('memory')}
              onDone={() => {
                onKeySaved?.()
                void runImport('key')
              }}
            />
          ) : (
            <div className="state"><span className="spinner" /></div>
          )}
        </section>
      )}
    </div>
  )
}
