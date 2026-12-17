import { useState } from 'react'
import type { Lang } from '../api.ts'
import { focusPet, newPet, newRoom, patchPet, profileOf, removePet, set, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { Avatar } from './Avatar.tsx'
import { Dialog } from './Viewer.tsx'
import { petName } from '../util.ts'
import { LANG_NAMES, LANGS, t } from '../i18n.ts'

/** Whatever sheet is open: a pet, a new group, or the "new" menu. Group settings live in Room.tsx. */
export function Sheets() {
  const sheet = useStore(s => s.sheet)
  if (!sheet) return null
  if (sheet.kind === 'pet' && sheet.id) return <PetSheet id={sheet.id} />
  if (sheet.kind === 'newGroup') return <NewGroup />
  if (sheet.kind === 'new') return <NewMenu />
  return null
}
const close = () => set({ sheet: null })

function PetSheet({ id }: { id: string }) {
  const sum = useStore(s => s.pets.find(p => p.id === id))
  const profile = useStore(() => profileOf(id))
  const count = useStore(s => s.pets.length)
  const lang = useStore(s => s.pets.find(p => p.id === id)?.lang ?? s.per[id]?.config?.lang)
  const [name, setName] = useState(profile?.name ?? '')
  const [deleting, setDeleting] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  if (!sum) return null
  const shown = petName(profile)

  if (deleting) {
    const ok = typed.trim() === shown
    return (
      <Dialog title={t('送走{name}？', { name: shown })} onClose={() => setDeleting(false)} actions={<>
        <button type="button" className="btn danger" disabled={!ok || busy} onClick={async () => { setBusy(true); if (await removePet(id)) close(); setBusy(false) }}>{t('送走她')}</button>
        <button type="button" className="btn" onClick={() => setDeleting(false)}>{t('算了')}</button>
      </>}>
        <p>{t('她会从列表和所有群里消失，不再说话，也不会再花钱调用模型。')}</p>
        <p>{t('她的一切（聊天、记忆、日记）会整个移到 OpenFish 数据文件夹里的 trash 文件夹，不会自动删掉，一直留着，想找回她可以从那里拿。真想彻底删掉，就自己去 trash 里删。')}</p>
        <label className="field">
          <span className="field-label">{t('输入她的名字「{name}」确认', { name: shown })}</span>
          <input value={typed} onChange={e => setTyped(e.target.value)} autoFocus autoComplete="off" spellCheck={false} aria-describedby="del-hint" />
        </label>
        {!ok && typed && <p id="del-hint" className="hint">{t('名字还对不上')}</p>}
      </Dialog>
    )
  }

  const rename = async () => {
    const n = name.trim()
    if (!n || n === profile?.name) return
    setBusy(true)
    if (await patchPet(id, { name: n })) {
      // a server without renaming answers without the new name
      if (profileOf(id)?.name !== n) toast(t('这个版本的服务还不能改名，更新 OpenFish 以后再试'), 'error')
      else toast(t('改好了'))
    }
    setBusy(false)
  }

  return (
    <Dialog wide title={t('{name}的设置', { name: shown })} onClose={close} actions={<button type="button" className="btn" onClick={close}>{t('关掉')}</button>}>
      <div className="pet-sheet">
        <div className="avatar-row">
          <Avatar profile={profile} size={64} />
          <div className="grow">
            <p className="muted">{sum.onboarded ? (sum.status?.asleep ? t('睡着了') : sum.status?.text || t('在屋里')) : t('还在蛋里')}</p>
            <button type="button" className="btn small" onClick={() => { focusPet(id); set({ sheet: null, avatarPicker: true }) }}>{t('换头像')}</button>
          </div>
        </div>

        <form className="field" onSubmit={e => { e.preventDefault(); void rename() }}>
          <label className="field-label" htmlFor="pet-name">{t('名字')}</label>
          <div className="inline-input">
            <input id="pet-name" value={name} maxLength={24} onChange={e => setName(e.target.value)} />
            <button type="submit" className="btn" disabled={busy || !name.trim() || name.trim() === profile?.name}>{t('改名')}</button>
          </div>
        </form>

        <fieldset className="field">
          <legend className="field-label">{t('她说什么语言')}</legend>
          <div className="seg lang-seg" role="radiogroup" aria-label={t('她说什么语言')}>
            {LANGS.map(l => (
              <button key={l} type="button" role="radio" aria-checked={lang === l} aria-selected={lang === l} lang={l}
                onClick={() => void patchPet(id, { lang: l as Lang })}>{LANG_NAMES[l]}</button>
            ))}
          </div>
          <p className="hint">{t('平时她用这种语言。你用别的语言跟她说话，她就跟着你说。')}</p>
        </fieldset>

        <label className="toggle-row">
          <span className="toggle-text">{t('免打扰')}<small>{t('她的消息不响、不弹提示，只在列表里记个数')}</small></span>
          <input type="checkbox" checked={sum.muted} onChange={e => void patchPet(id, { muted: e.target.checked })} />
          <span className="switch" aria-hidden="true" />
        </label>

        <div className="row-actions">
          <button type="button" className="btn small" onClick={() => { focusPet(id); set({ sheet: null, tab: 'memory' }) }}><Icon name="shell" size={16} />{t('她的记忆')}</button>
          <button type="button" className="btn small" onClick={() => { focusPet(id); set({ sheet: null, tab: 'settings' }) }}><Icon name="gear" size={16} />{t('更多设置')}</button>
        </div>

        <div className="danger-zone">
          <button type="button" className="btn danger" disabled={count < 2} onClick={() => setDeleting(true)}><Icon name="trash" size={16} />{t('送走她')}</button>
          {count < 2 && <p className="hint">{t('这是唯一的一条，至少要留一条。')}</p>}
        </div>
      </div>
    </Dialog>
  )
}

function NewGroup() {
  const pets = useStore(s => s.pets).filter(p => p.onboarded)
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>(() => pets.slice(0, 3).map(p => p.id))
  const [busy, setBusy] = useState(false)
  const flip = (id: string) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])
  return (
    <Dialog wide title={t('建一个群聊')} onClose={close} actions={<>
      <button type="button" className="btn primary" disabled={!picked.length || busy} onClick={async () => { setBusy(true); await newRoom(name, picked); setBusy(false) }}>{t('建好了')}</button>
      <button type="button" className="btn" onClick={close}>{t('算了')}</button>
    </>}>
      <p>{t('你和几条鱼在一个群里聊。她们会看彼此说的话，有时接话，有时不吭声。')}</p>
      <fieldset className="field">
        <legend className="field-label">{t('拉谁进来')}</legend>
        <div className="pick-pets">
          {pets.map(p => (
            <label key={p.id} className={'pick-pet' + (picked.includes(p.id) ? ' on' : '')}>
              <input type="checkbox" checked={picked.includes(p.id)} onChange={() => flip(p.id)} />
              <Avatar profile={p.profile} size={36} />
              <span>{petName(p.profile)}</span>
              {picked.includes(p.id) && <Icon name="check" size={18} />}
            </label>
          ))}
        </div>
        {pets.length < 2 && <p className="hint">{t('现在只有一条鱼。群里有两条以上才热闹，可以先再养一条。')}</p>}
      </fieldset>
      <label className="field">
        <span className="field-label">{t('群名')}<small>{t('可以不填')}</small></span>
        <input value={name} maxLength={40} onChange={e => setName(e.target.value)} placeholder={t('不填就用成员的名字')} />
      </label>
    </Dialog>
  )
}

function NewMenu() {
  const pets = useStore(s => s.pets.filter(p => p.onboarded).length)
  return (
    <Dialog title={t('新建')} onClose={close} actions={<button type="button" className="btn" onClick={close}>{t('算了')}</button>}>
      <div className="new-menu">
        <button type="button" className="go-item" onClick={() => void newPet()}>
          <span className="go-ic"><Icon name="egg" size={20} /></span>
          <span><b>{t('再养一条')}</b><small>{t('回答几个问题，孵出一条新的。她有自己的性格、记忆和生活。')}</small></span>
        </button>
        <button type="button" className="go-item" onClick={() => set({ sheet: { kind: 'newGroup' } })}>
          <span className="go-ic"><Icon name="people" size={20} /></span>
          <span><b>{t('建一个群聊')}</b><small>{pets < 2 ? t('群里有两条以上才热闹') : t('你和几条鱼一起聊')}</small></span>
        </button>
      </div>
    </Dialog>
  )
}

/** Above memory and settings when there are several pets: whose they are, and a quick switch. */
export function PetStrip({ what }: { what: 'memory' | 'settings' | 'live' }) {
  const pets = useStore(s => s.pets).filter(p => p.onboarded)
  const petId = useStore(s => s.petId)
  const profile = useStore(s => s.profile)
  if (pets.length < 2) return null
  const name = petName(profile)
  const label = what === 'memory' ? t('{name}的记忆', { name }) : what === 'live' ? t('{name}的房间', { name }) : t('{name}的设置（外观、模型、key 这些是大家共用的）', { name })
  return (
    <div className="pet-strip">
      <span className="pet-strip-label">{label}</span>
      <div className="pet-strip-faces" role="radiogroup" aria-label={t('看哪一条的')}>
        {pets.map(p => (
          <button key={p.id} type="button" role="radio" aria-checked={p.id === petId} className={'face-btn' + (p.id === petId ? ' on' : '')}
            title={petName(p.profile)} aria-label={petName(p.profile)} onClick={() => focusPet(p.id)}>
            <Avatar profile={p.profile} size={30} />
          </button>
        ))}
      </div>
    </div>
  )
}

