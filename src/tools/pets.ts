import { t, tFor } from '../i18n/index.ts'
import type { App, PetSummary, Tool } from '../types.ts'
import { fail, petLang, short, str } from './util.ts'

const COOLDOWN_MS = 15_000 // min gap between consecutive sends from the same pet to the same target
const CHAIN_WINDOW_MS = 90_000 // replies within this window count toward the cross-pet ping-pong chain
const MAX_CHAIN_DEPTH = 2 // A -> B (1), B -> A (2), then stop so two pets cannot ping-pong forever
const BURST_WINDOW_MS = 3 * 60_000
const MAX_BURST = 5 // max cross-pet messages per sender in BURST_WINDOW_MS

const lastSent = new Map<string, { at: number; depth: number }>()
const burstLog = new Map<string, number[]>()

/** Clears cross-pet anti-loop guards (used by unit tests). */
export function resetPetMessageGuards(): void {
  lastSent.clear()
  burstLog.clear()
}

function findOtherPet(others: PetSummary[], rawTarget: string): PetSummary | null {
  const q = rawTarget.trim()
  if (!q) return null
  const low = q.toLowerCase()
  const byId = others.find((p) => p.id === q || p.id.toLowerCase() === low)
  if (byId) return byId
  const exactName = others.find((p) => p.profile?.name?.trim().toLowerCase() === low)
  if (exactName) return exactName
  const partial = others.filter((p) => p.profile?.name?.toLowerCase().includes(low))
  return partial.length === 1 ? partial[0] : null
}

function formatPetLine(app: App, p: PetSummary): string {
  let st = p.status
  if (p.awake && app.hub) {
    try {
      st = app.hub.pets.get(p.id)?.life.status() ?? st
    } catch {}
  }
  const name = p.profile?.name || p.id
  const species = p.profile?.species ? `，${p.profile.species}` : ''
  const state = st ? (st.asleep ? t('睡着了') : t('醒着')) : p.awake ? t('醒着') : t('休息中')
  const doing = st?.text ? `，${st.text}` : ''
  const mood = st?.mood ? `（${t('心情：')}${st.mood.replace(/^心情/, '')}）` : ''
  return `- ${name}（id: ${p.id}${species}）：${state}${doing}${mood}`
}

export function petTools(app: App): Tool[] {
  const listPets: Tool = {
    name: 'list_pets',
    description: '看看家里还住着哪些其他小伙伴（id、名字、物种、现在在干嘛、醒着还是睡着）。',
    parameters: { type: 'object', properties: {} },
    label: () => t('看看家里还有谁'),
    async run() {
      const hub = app.hub
      if (!hub?.pets) return { text: t('家里目前只有你自己。'), summary: t('只有自己') }
      const myId = app.petId ?? 'main'
      const others = hub.pets.list().filter((p) => p.id !== myId && p.onboarded)
      if (!others.length) return { text: t('家里目前没有其他已经孵出来的小伙伴。'), summary: t('没有其他小伙伴') }
      const lines = others.map((p) => formatPetLine(app, p))
      return { text: lines.join('\n'), summary: t('找到 {n} 位小伙伴', { n: others.length }) }
    },
  }

  const messagePet: Tool = {
    name: 'message_pet',
    description: '去找家里的另一位小伙伴说句话（也可以顺便戳一下她）。对方真的会在她的聊天里收到这条消息并看到。',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '对方的 pet id 或名字' },
        message: { type: 'string', description: '要对她说的话' },
        poke: { type: 'boolean', description: '可选，是否顺便戳她一下' },
      },
      required: ['target', 'message'],
    },
    label: (a) => t('找 {target} 说话', { target: short(a.target, 16) || t('小伙伴') }),
    async run(a) {
      const target = str(a.target).trim()
      const message = str(a.message).trim().slice(0, 2000)
      const poke = Boolean(a.poke)
      if (!target) return fail(t('要告诉我你要找哪位小伙伴（id 或名字）。'))
      if (!message) return fail(t('要说的话不能是空的。'))

      const hub = app.hub
      if (!hub?.pets) return fail(t('当前没有其他小伙伴可以联系。'))

      const myId = app.petId ?? 'main'
      const all = hub.pets.list()
      const me = all.find((p) => p.id === myId)
      const selfName = (app.life.profile()?.name || me?.profile?.name || '').trim().toLowerCase()
      if (target === myId || (selfName && target.toLowerCase() === selfName)) {
        return fail(t('不能给自己发消息呀。'))
      }

      const others = all.filter((p) => p.id !== myId)
      const found = findOtherPet(others, target)
      if (!found) {
        const names = others.filter((p) => p.onboarded).map((p) => `${p.profile?.name || p.id}(${p.id})`).join('、')
        return fail(names ? t('找不到「{target}」，家里的小伙伴有：{names}。', { target, names }) : t('家里目前没有其他小伙伴。'))
      }

      const targetName = found.profile?.name || found.id
      if (!found.onboarded) return fail(t('{name} 还没孵出来，暂时收不到消息。', { name: targetName }))

      const now = Date.now()
      const pairKey = `${myId}->${found.id}`
      const reverseKey = `${found.id}->${myId}`
      const incoming = lastSent.get(reverseKey)
      const depth = incoming && now - incoming.at <= CHAIN_WINDOW_MS ? incoming.depth + 1 : 1
      if (depth > MAX_CHAIN_DEPTH) {
        return fail(t('你们刚才已经一来一回聊过啦，先歇一会儿别来回刷屏，过一阵再找她吧。'))
      }

      const prevSame = lastSent.get(pairKey)
      if (prevSame && now - prevSame.at < COOLDOWN_MS) {
        return fail(t('刚才已经给 {targetName} 带过话了，稍微等几秒再找她吧。', { targetName }))
      }

      const recentSends = (burstLog.get(myId) ?? []).filter((ts) => now - ts < BURST_WINDOW_MS)
      if (recentSends.length >= MAX_BURST) {
        return fail(t('这会儿找小伙伴找得太勤啦，先休息一下再发吧。'))
      }

      let targetApp: App | null = null
      try {
        targetApp = hub.pets.get(found.id)
      } catch (e) {
        app.log('tools', `message_pet 叫醒 ${found.id} 失败`, e)
      }
      if (!targetApp) return fail(t('暂时联系不上 {targetName}，消息没发出去。', { targetName }))

      const targetLang = petLang(targetApp)
      const myName = app.life.profile()?.name || me?.profile?.name || tFor(targetLang, '大肥鱼')
      const delivered = tFor(targetLang, '（{from}过来找你）{msg}', { from: myName, msg: message })
      targetApp.agent.send({ text: delivered, images: [] })
      if (poke) {
        try {
          targetApp.life.poke?.({ pokes: [{ part: 'body', ts: now }] })
        } catch {}
      }

      lastSent.set(pairKey, { at: now, depth })
      recentSends.push(now)
      burstLog.set(myId, recentSends)

      return {
        text: poke
          ? t('已经戳了戳 {targetName} 并把话带给她了，她马上会看到并回复。', { targetName })
          : t('已经把话带给 {targetName} 了，她马上会看到并回复。', { targetName }),
        summary: t('已带话给 {targetName}', { targetName }),
      }
    },
  }

  return [listPets, messagePet]
}
