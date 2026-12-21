import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, resolveAssetUrl } from '../api.ts'
import type { DiaryEntry, MomentComment, MomentPost, PetProfile, PetSummary } from '../api.ts'
import { errText, profileOf, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { Avatar } from './Avatar.tsx'
import { Dialog, Viewer } from './Viewer.tsx'
import { ago, petName } from '../util.ts'
import { t, uiLang, useLang } from '../i18n.ts'
import './feed.css'

type FeedSubTab = 'moments' | 'diary'

function localTodayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function formatDiaryDate(day: string): { date: string; weekday: string } {
  const parts = day.split('-').map(Number)
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return { date: day, weekday: '' }
  const dt = new Date(parts[0], parts[1] - 1, parts[2], 12)
  const lang = uiLang()
  const loc = lang === 'en' ? 'en-US' : lang === 'ja' ? 'ja-JP' : lang
  const weekday = new Intl.DateTimeFormat(loc, { weekday: 'short' }).format(dt)
  return { date: day, weekday }
}

function resolvePetProfile(
  petId: string,
  pets: PetSummary[],
  fallbackName?: string,
  fallbackAvatar?: string,
): PetProfile | null {
  const known = profileOf(petId) ?? pets.find(p => p.id === petId)?.profile ?? null
  if (known) return known
  if (fallbackName || fallbackAvatar) {
    return {
      name: fallbackName || '',
      species: '',
      avatar: fallbackAvatar || '/art/avatar.webp',
      tagline: '',
      userName: '',
      bornAt: 0,
    }
  }
  return null
}

function resolveAuthorName(authorId: string, pets: PetSummary[], fallbackName?: string): string {
  if (authorId === 'user') return t('我')
  const known = profileOf(authorId) ?? pets.find(p => p.id === authorId)?.profile ?? null
  if (known?.name) return known.name
  if (fallbackName) return fallbackName
  return known ? petName(known) : authorId
}

function mergeMoments(list: MomentPost[], incoming: MomentPost): MomentPost[] {
  const next = list.filter(x => x.id !== incoming.id)
  next.push(incoming)
  return next.sort((a, b) => b.createdAt - a.createdAt)
}

function mergeDiary(list: DiaryEntry[], incoming: DiaryEntry): DiaryEntry[] {
  const next = list.filter(x => x.day !== incoming.day)
  next.push(incoming)
  return next.sort((a, b) => b.day.localeCompare(a.day))
}

export function Feed() {
  useLang()
  const [sub, setSub] = useState<FeedSubTab>('moments')

  return (
    <section className="page feed-page" aria-labelledby="feed-title">
      <header className="page-head feed-head">
        <h1 id="feed-title">{t('动态')}</h1>
        <div className="feed-seg" role="tablist" aria-label={t('看什么')}>
          <button
            type="button"
            role="tab"
            aria-selected={sub === 'moments'}
            onClick={() => setSub('moments')}
          >
            <Icon name="heart" size={16} />
            <span>{t('朋友圈')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sub === 'diary'}
            onClick={() => setSub('diary')}
          >
            <Icon name="book" size={16} />
            <span>{t('秘密日记')}</span>
          </button>
        </div>
      </header>
      {sub === 'moments' ? <MomentsView /> : <DiaryView />}
    </section>
  )
}

function MomentsView() {
  const pets = useStore(s => s.pets)
  const onboardedPets = useMemo(() => pets.filter(p => p.onboarded), [pets])
  const [posts, setPosts] = useState<MomentPost[] | null>(null)
  const [err, setErr] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [posting, setPosting] = useState(false)
  const [selectedPetId, setSelectedPetId] = useState('')
  const [deleting, setDeleting] = useState<MomentPost | null>(null)
  const [viewerUrl, setViewerUrl] = useState<string | null>(null)

  const seq = useRef(0)
  const mounted = useRef(true)
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      for (const id of timers.current) clearTimeout(id)
      timers.current.clear()
    }
  }, [])

  useEffect(() => {
    if (selectedPetId && !onboardedPets.some(p => p.id === selectedPetId)) {
      setSelectedPetId('')
    }
  }, [onboardedPets, selectedPetId])

  const load = useCallback(async (quiet = false) => {
    const n = ++seq.current
    if (!quiet) setRefreshing(true)
    try {
      const list = await api.moments(30)
      if (!mounted.current || n !== seq.current) return
      setPosts([...list].sort((a, b) => b.createdAt - a.createdAt))
      setErr('')
    } catch (e) {
      if (!mounted.current || n !== seq.current) return
      if (!quiet) setErr(errText(e))
    } finally {
      if (mounted.current && !quiet) setRefreshing(false)
    }
  }, [])

  const scheduleQuietRefresh = useCallback((delays: number[]) => {
    for (const ms of delays) {
      const id = setTimeout(() => {
        timers.current.delete(id)
        void load(true)
      }, ms)
      timers.current.add(id)
    }
  }, [load])

  useEffect(() => { void load(false) }, [load])

  const handleCreate = async () => {
    if (posting) return
    setPosting(true)
    try {
      const created = await api.createMoment(selectedPetId ? { petId: selectedPetId } : {})
      if (!mounted.current) return
      setPosts(prev => mergeMoments(prev ?? [], created))
      setErr('')
      scheduleQuietRefresh([3000, 7000])
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      if (mounted.current) setPosting(false)
    }
  }

  const handleLike = async (moment: MomentPost) => {
    const alreadyLiked = moment.likes.includes('user')
    const optimisticLikes = alreadyLiked
      ? moment.likes.filter(id => id !== 'user')
      : [...moment.likes, 'user']
    setPosts(prev => prev?.map(p => p.id === moment.id ? { ...p, likes: optimisticLikes } : p) ?? null)
    try {
      const updated = await api.likeMoment(moment.id)
      if (!mounted.current) return
      setPosts(prev => prev?.map(p => p.id === moment.id ? updated : p) ?? null)
    } catch (e) {
      if (mounted.current) {
        setPosts(prev => prev?.map(p => p.id === moment.id ? { ...p, likes: moment.likes } : p) ?? null)
      }
      toast(errText(e), 'error')
    }
  }

  const handleComment = async (momentId: string, text: string, replyToId?: string): Promise<boolean> => {
    try {
      const updated = await api.commentMoment(momentId, text, replyToId)
      if (!mounted.current) return false
      setPosts(prev => prev?.map(p => p.id === momentId ? updated : p) ?? null)
      scheduleQuietRefresh([2500, 6000])
      return true
    } catch (e) {
      toast(errText(e), 'error')
      return false
    }
  }

  const handleDelete = async (moment: MomentPost) => {
    setDeleting(null)
    try {
      await api.deleteMoment(moment.id)
      if (!mounted.current) return
      setPosts(prev => prev?.filter(p => p.id !== moment.id) ?? null)
      toast(t('已删除'))
    } catch (e) {
      toast(errText(e), 'error')
    }
  }

  return (
    <div className="feed-section">
      <div className="feed-action-bar">
        <p className="feed-subtitle">{t('她们平时的小日常，点个赞或留句话她们会回你')}</p>
        <div className="feed-action-controls">
          {onboardedPets.length > 1 && (
            <select
              className="feed-pet-select"
              aria-label={t('选择角色')}
              value={selectedPetId}
              onChange={e => setSelectedPetId(e.target.value)}
              disabled={posting}
            >
              <option value="">{t('随机角色')}</option>
              {onboardedPets.map(p => (
                <option key={p.id} value={p.id}>{petName(p.profile)}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="btn primary feed-cta"
            disabled={posting}
            onClick={() => void handleCreate()}
          >
            {posting
              ? <><span className="spinner feed-btn-spinner" /><span>{t('正在写动态…')}</span></>
              : <><Icon name="spark" size={16} /><span>{t('让她们发一条')}</span></>}
          </button>
          <button
            type="button"
            className={'icon-btn feed-refresh-btn' + (refreshing ? ' spinning' : '')}
            aria-label={t('刷新')}
            disabled={refreshing}
            onClick={() => void load(false)}
          >
            <Icon name="retry" size={16} />
          </button>
        </div>
      </div>

      {err && (
        <div className="state error" role="alert">
          <p>{err}</p>
          <button type="button" className="btn" onClick={() => void load(false)}>{t('再试一次')}</button>
        </div>
      )}

      {!err && posts === null && (
        <div className="state" role="status">
          <span className="spinner" />
          <span>{t('正在翻朋友圈…')}</span>
        </div>
      )}

      {!err && posts && posts.length === 0 && (
        <div className="feed-empty moments">
          <div className="feed-empty-ic" aria-hidden="true">
            <Icon name="heart" size={30} />
          </div>
          <p>{t('朋友圈还是空的，催她们发第一条动态吧')}</p>
          <button
            type="button"
            className="btn primary"
            disabled={posting}
            onClick={() => void handleCreate()}
          >
            {posting
              ? <><span className="spinner feed-btn-spinner" /><span>{t('正在写动态…')}</span></>
              : <><Icon name="spark" size={16} /><span>{t('发第一条朋友圈')}</span></>}
          </button>
        </div>
      )}

      {posts && posts.length > 0 && (
        <div className="moment-list">
          {posts.map(m => (
            <MomentCard
              key={m.id}
              moment={m}
              pets={pets}
              onLike={() => void handleLike(m)}
              onComment={(text, replyToId) => handleComment(m.id, text, replyToId)}
              onDelete={() => setDeleting(m)}
              onOpenImage={url => setViewerUrl(url)}
            />
          ))}
        </div>
      )}

      {deleting && (
        <Dialog
          title={t('删除这条朋友圈？')}
          onClose={() => setDeleting(null)}
          actions={<>
            <button type="button" className="btn danger" onClick={() => void handleDelete(deleting)}>
              <Icon name="trash" size={18} />
              <span>{t('删除')}</span>
            </button>
            <button type="button" className="btn" data-autofocus onClick={() => setDeleting(null)}>
              {t('算了')}
            </button>
          </>}
        >
          <p>{t('删掉后这条动态和评论都不会再显示。')}</p>
        </Dialog>
      )}

      {viewerUrl && (
        <Viewer
          images={[{ id: viewerUrl, url: viewerUrl }]}
          start={0}
          onClose={() => setViewerUrl(null)}
        />
      )}
    </div>
  )
}

function MomentCard({
  moment,
  pets,
  onLike,
  onComment,
  onDelete,
  onOpenImage,
}: {
  moment: MomentPost
  pets: PetSummary[]
  onLike: () => void
  onComment: (text: string, replyToId?: string) => Promise<boolean>
  onDelete: () => void
  onOpenImage: (url: string) => void
}) {
  const [composerOpen, setComposerOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [replyTarget, setReplyTarget] = useState<{ id: string; name: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const petProfile = resolvePetProfile(moment.petId, pets, moment.petName, moment.petAvatar)
  const authorName = resolveAuthorName(moment.petId, pets, moment.petName)
  const liked = moment.likes.includes('user')
  const imgUrl = moment.imageUrl ? resolveAssetUrl(moment.imageUrl) : ''
  const hasSocial = moment.likes.length > 0 || moment.comments.length > 0 || composerOpen

  const focusInput = () => {
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
  }

  const toggleComposer = () => {
    if (composerOpen) {
      setComposerOpen(false)
      setReplyTarget(null)
    } else {
      setComposerOpen(true)
      focusInput()
    }
  }

  const pickReply = (c: MomentComment) => {
    const name = resolveAuthorName(c.authorId, pets, c.authorName)
    setReplyTarget({ id: c.id, name })
    setComposerOpen(true)
    focusInput()
  }

  const submitComment = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = draft.trim()
    if (!trimmed || sending) return
    setSending(true)
    const ok = await onComment(trimmed, replyTarget?.id)
    setSending(false)
    if (ok) {
      setDraft('')
      setReplyTarget(null)
    }
  }

  const findReplyTargetName = (replyToId: string): string | null => {
    const target = moment.comments.find(x => x.id === replyToId)
    if (!target) return null
    return resolveAuthorName(target.authorId, pets, target.authorName)
  }

  const isCjk = uiLang().startsWith('zh') || uiLang() === 'ja'
  const likeNames = moment.likes.map(id => resolveAuthorName(id, pets)).join(isCjk ? '、' : ', ') // i18n-ok
  const colon = isCjk ? '：' : ': ' // i18n-ok

  return (
    <article className="moment-card">
      <header className="moment-head">
        <div className="moment-author-wrap">
          <Avatar profile={petProfile} size={42} className="avatar moment-avatar" alt />
          <div className="moment-author-meta">
            <strong className="moment-author">{authorName}</strong>
            <time className="moment-time" dateTime={new Date(moment.createdAt).toISOString()}>
              {ago(moment.createdAt)}
            </time>
          </div>
        </div>
        <div className="moment-head-right">
          {(moment.mood || moment.moodEmoji || moment.weather || moment.outfit) && (
            <div className="moment-pills">
              {(moment.mood || moment.moodEmoji) && (
                <span className="feed-pill mood">
                  {[moment.moodEmoji, moment.mood].filter(Boolean).join(' ')}
                </span>
              )}
              {moment.weather && <span className="feed-pill weather">{moment.weather}</span>}
              {moment.outfit && <span className="feed-pill outfit">{moment.outfit}</span>}
            </div>
          )}
          <button
            type="button"
            className="icon-btn feed-del-btn"
            aria-label={t('删除这条动态')}
            onClick={onDelete}
          >
            <Icon name="trash" size={16} />
          </button>
        </div>
      </header>

      <div className="moment-body">
        <p className="moment-text">{moment.text}</p>
        {imgUrl && (
          <button
            type="button"
            className="moment-photo-btn"
            aria-label={t('查看图片')}
            onClick={() => onOpenImage(imgUrl)}
          >
            <img className="moment-photo" src={imgUrl} alt="" loading="lazy" />
          </button>
        )}
      </div>

      <div className="moment-actions">
        <button
          type="button"
          className={'moment-act-btn like' + (liked ? ' liked' : '')}
          aria-pressed={liked}
          aria-label={liked ? t('取消赞') : t('点赞')}
          onClick={onLike}
        >
          <Icon name="heart" size={17} />
          {moment.likes.length > 0 ? <span className="num">{moment.likes.length}</span> : <span>{t('赞')}</span>}
        </button>
        <button
          type="button"
          className={'moment-act-btn comment' + (composerOpen ? ' open' : '')}
          aria-expanded={composerOpen}
          onClick={toggleComposer}
        >
          <Icon name="chat" size={17} />
          {moment.comments.length > 0 ? <span className="num">{moment.comments.length}</span> : <span>{t('评论')}</span>}
        </button>
      </div>

      {hasSocial && (
        <div className="moment-social">
          {moment.likes.length > 0 && (
            <div className="moment-likes">
              <span className="moment-likes-heart" aria-hidden="true">
                <Icon name="heart" size={14} />
              </span>
              <span className="moment-likes-names">{likeNames}</span>
            </div>
          )}

          {moment.comments.length > 0 && (
            <ul className="moment-comments">
              {moment.comments.map(c => {
                const cAuthor = resolveAuthorName(c.authorId, pets, c.authorName)
                const replyName = c.replyToId ? findReplyTargetName(c.replyToId) : null
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      className="moment-comment-item"
                      onClick={() => pickReply(c)}
                    >
                      <span className="moment-comment-main">
                        <strong className="moment-c-author">{cAuthor}</strong>
                        {replyName && (
                          <>
                            <span className="moment-c-reply-label">{t('回复')}</span>
                            <strong className="moment-c-author">{replyName}</strong>
                          </>
                        )}
                        <span className="moment-c-sep">{colon}</span>
                        <span className="moment-c-text">{c.text}</span>
                      </span>
                      <time className="moment-c-time" dateTime={new Date(c.createdAt).toISOString()}>
                        {ago(c.createdAt)}
                      </time>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          {composerOpen && (
            <form className="moment-composer" onSubmit={e => void submitComment(e)}>
              {replyTarget && (
                <div className="moment-reply-bar">
                  <span>{t('回复 {name}', { name: replyTarget.name })}</span>
                  <button
                    type="button"
                    className="moment-reply-clear"
                    aria-label={t('取消回复')}
                    onClick={() => setReplyTarget(null)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              )}
              <div className="moment-composer-row">
                <input
                  ref={inputRef}
                  type="text"
                  className="moment-composer-input"
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  placeholder={replyTarget ? t('回复 {name}…', { name: replyTarget.name }) : t('写句评论，她看到会回你…')}
                  disabled={sending}
                />
                <button
                  type="submit"
                  className="moment-send-btn"
                  disabled={sending || !draft.trim()}
                  aria-label={t('发送评论')}
                >
                  {sending ? <span className="spinner feed-btn-spinner" /> : <Icon name="send" size={16} />}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </article>
  )
}

function DiaryView() {
  const pets = useStore(s => s.pets)
  const activePetId = useStore(s => s.petId)
  const onboardedPets = useMemo(() => pets.filter(p => p.onboarded), [pets])

  const [diaryPetId, setDiaryPetId] = useState(() => {
    if (onboardedPets.some(p => p.id === activePetId)) return activePetId
    return onboardedPets[0]?.id || activePetId || 'main'
  })
  const [entries, setEntries] = useState<DiaryEntry[] | null>(null)
  const [err, setErr] = useState('')
  const [generating, setGenerating] = useState(false)
  const [deleting, setDeleting] = useState<DiaryEntry | null>(null)

  const seq = useRef(0)
  const mounted = useRef(true)
  const diaryPetRef = useRef(diaryPetId)
  diaryPetRef.current = diaryPetId

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (onboardedPets.length > 0 && !onboardedPets.some(p => p.id === diaryPetId)) {
      setDiaryPetId(onboardedPets[0].id)
    }
  }, [onboardedPets, diaryPetId])

  const load = useCallback(async (petId: string) => {
    const n = ++seq.current
    setEntries(null)
    setErr('')
    try {
      const list = await api.diaryList(petId, 30)
      if (!mounted.current || n !== seq.current) return
      setEntries([...list].sort((a, b) => b.day.localeCompare(a.day)))
    } catch (e) {
      if (!mounted.current || n !== seq.current) return
      setErr(errText(e))
    }
  }, [])

  useEffect(() => { void load(diaryPetId) }, [diaryPetId, load])

  const todayStr = localTodayStr()
  const hasToday = !!entries?.some(e => e.day === todayStr)
  const selectedProfile = resolvePetProfile(diaryPetId, pets)
  const selectedName = petName(selectedProfile)

  const handleGenerate = async () => {
    if (generating) return
    setGenerating(true)
    const targetPet = diaryPetId
    try {
      const created = await api.generateDiary({ day: todayStr, force: hasToday }, targetPet)
      if (!mounted.current || targetPet !== diaryPetRef.current) return
      setEntries(prev => mergeDiary(prev ?? [], created))
      setErr('')
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      if (mounted.current) setGenerating(false)
    }
  }

  const handleDelete = async (entry: DiaryEntry) => {
    setDeleting(null)
    const targetPet = diaryPetId
    try {
      await api.deleteDiary(entry.day, targetPet)
      if (!mounted.current || targetPet !== diaryPetRef.current) return
      setEntries(prev => prev?.filter(e => e.day !== entry.day) ?? null)
      toast(t('已删除'))
    } catch (e) {
      toast(errText(e), 'error')
    }
  }

  return (
    <div className="feed-section">
      {onboardedPets.length > 1 && (
        <div className="diary-pet-strip" role="group" aria-label={t('选择谁的日记')}>
          {onboardedPets.map(p => (
            <button
              key={p.id}
              type="button"
              className={'diary-pet-pill' + (p.id === diaryPetId ? ' on' : '')}
              aria-pressed={p.id === diaryPetId}
              onClick={() => setDiaryPetId(p.id)}
            >
              <Avatar profile={p.profile} size={26} className="avatar diary-pet-avatar" />
              <span className="diary-pet-name">{petName(p.profile)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="feed-action-bar">
        <p className="feed-subtitle">{t('每天睡前她会偷偷把今天的小心思写进本子里')}</p>
        <div className="feed-action-controls">
          <button
            type="button"
            className="btn primary feed-cta"
            disabled={generating}
            onClick={() => void handleGenerate()}
          >
            {generating
              ? <><span className="spinner feed-btn-spinner" /><span>{t('正在写日记…')}</span></>
              : <><Icon name="edit" size={16} /><span>{hasToday ? t('重写今天的日记') : t('写今天的日记')}</span></>}
          </button>
        </div>
      </div>

      {err && (
        <div className="state error" role="alert">
          <p>{err}</p>
          <button type="button" className="btn" onClick={() => void load(diaryPetId)}>{t('再试一次')}</button>
        </div>
      )}

      {!err && entries === null && (
        <div className="state" role="status">
          <span className="spinner" />
          <span>{t('正在翻她的日记本…')}</span>
        </div>
      )}

      {!err && entries && entries.length === 0 && (
        <div className="feed-empty diary">
          <div className="feed-empty-ic" aria-hidden="true">
            <Icon name="book" size={30} />
          </div>
          <p>{t('{name} 还没写过日记，点下面让她记下今天吧', { name: selectedName })}</p>
          <button
            type="button"
            className="btn primary"
            disabled={generating}
            onClick={() => void handleGenerate()}
          >
            {generating
              ? <><span className="spinner feed-btn-spinner" /><span>{t('正在写日记…')}</span></>
              : <><Icon name="edit" size={16} /><span>{t('写下第一篇日记')}</span></>}
          </button>
        </div>
      )}

      {entries && entries.length > 0 && (
        <div className="diary-list">
          {entries.map(entry => {
            const { date, weekday } = formatDiaryDate(entry.day)
            const isToday = entry.day === todayStr
            return (
              <article key={entry.day} className="diary-card">
                <header className="diary-meta">
                  <div className="diary-meta-left">
                    <time className="diary-date" dateTime={entry.day}>
                      <span>{date}</span>
                      {weekday && <span className="diary-weekday">{weekday}</span>}
                    </time>
                    {isToday && <span className="diary-today-badge">{t('今天')}</span>}
                    {(entry.mood || entry.moodEmoji) && (
                      <span className="feed-pill mood">
                        {[entry.moodEmoji, entry.mood].filter(Boolean).join(' ')}
                      </span>
                    )}
                    {entry.weather && <span className="feed-pill weather">{entry.weather}</span>}
                  </div>
                  <button
                    type="button"
                    className="icon-btn feed-del-btn"
                    aria-label={t('删除这篇日记')}
                    onClick={() => setDeleting(entry)}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </header>

                <h3 className="diary-title">{entry.title}</h3>
                <div className="diary-body">{entry.body}</div>

                {entry.highlights && entry.highlights.length > 0 && (
                  <div className="diary-highlights">
                    {entry.highlights.map((h, i) => (
                      <span key={i} className="diary-highlight">✨ {h}</span>
                    ))}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}

      {deleting && (
        <Dialog
          title={t('删除这篇日记？')}
          onClose={() => setDeleting(null)}
          actions={<>
            <button type="button" className="btn danger" onClick={() => void handleDelete(deleting)}>
              <Icon name="trash" size={18} />
              <span>{t('删除')}</span>
            </button>
            <button type="button" className="btn" data-autofocus onClick={() => setDeleting(null)}>
              {t('算了')}
            </button>
          </>}
        >
          <p>{t('删掉后这篇日记就找不回来了。')}</p>
        </Dialog>
      )}
    </div>
  )
}
