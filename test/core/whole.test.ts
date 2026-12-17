// The whole program over HTTP, as the app uses it: three pets, a group chat, events, unread, mute, search,
// one pet sent off, restart. Real modules (life, memory, tools, skills, rooms), the mock model.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startOpenFish } from '../../src/main.ts'
import { startMock } from '../mock-llm.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn: () => Promise<boolean>, ms = 20_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error('timed out')
}
const client = (base: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: await r.json().catch(() => null) }
}

test('three pets and a group chat over HTTP: hatch, chat, group, search, unread, mute, send one off, restart, back from the trash', async () => {
  const mock = await startMock({ quiet: true })
  const home = mkdtempSync(join(tmpdir(), 'of-whole-'))
  let s = await startOpenFish({ home, port: 0, quiet: true })
  let api = client(s.url)
  const events: any[] = []
  const ac = new AbortController()
  void (async () => {
    try {
      const r = await fetch(s.url + '/api/events', { signal: ac.signal })
      const dec = new TextDecoder()
      for await (const chunk of r.body as any) for (const line of dec.decode(chunk).split('\n')) if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
    } catch {}
  })()
  try {
    assert.equal((await api('PATCH', '/api/settings', {
      provider: { baseUrl: mock.url, apiKey: 'test' }, ui: { language: 'zh-CN' },
      human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 },
    })).status, 200)

    // three pets, each hatched with her own name; each answers as herself
    const names = ['小蓝', '阿紫', '橙子']
    const ids = ['main', (await api('POST', '/api/pets')).json.id, (await api('POST', '/api/pets')).json.id]
    assert.equal((await api('GET', '/api/pets')).json.length, 3)
    for (const [i, id] of ids.entries()) {
      const r = await api('POST', `/api/onboarding?pet=${id}`, { answers: { name: names[i], userName: '阿明' } })
      assert.equal(r.status, 200, JSON.stringify(r.json))
    }
    for (const [i, id] of ids.entries()) {
      await api('POST', `/api/messages?pet=${id}`, { text: '你是谁' })
      await waitFor(async () => (await api('GET', `/api/messages?pet=${id}`)).json.some((m: any) => m.role === 'pet' && m.text.includes(names[i])))
    }
    // each chat stays her own
    for (const id of ids) assert.equal((await api('GET', `/api/messages?pet=${id}`)).json.filter((m: any) => m.role === 'user').length, 1)
    assert.ok(ids.every((id) => events.some((e) => e.type === 'message' && e.petId === id && e.message.role === 'pet')))

    // unread: the owner has not opened the chats; reading one clears it
    const unread = async (id: string) => (await api('GET', '/api/pets')).json.find((p: any) => p.id === id).unread
    assert.ok((await unread(ids[1])) > 0)
    assert.equal((await api('POST', `/api/pets/${ids[1]}/read`)).json.unread, 0)
    assert.equal(await unread(ids[1]), 0)
    assert.equal((await api('PATCH', `/api/pets/${ids[2]}`, { muted: true })).json.muted, true)

    // rename: the list, the persona from the next segment on (user edits kept), her old name as a memory
    const persona0 = (await api('GET', `/api/persona?pet=${ids[1]}`)).json.text as string
    assert.equal((await api('PUT', `/api/persona?pet=${ids[1]}`, { text: persona0 + '\n她最怕打雷。' })).status, 200)
    const renamed = await api('PATCH', `/api/pets/${ids[1]}`, { name: '紫薯' })
    assert.equal(renamed.status, 200, JSON.stringify(renamed.json))
    assert.equal(renamed.json.profile.name, '紫薯')
    assert.equal((await api('PATCH', `/api/pets/${ids[1]}`, { name: '' })).status, 400)
    const persona1 = (await api('GET', `/api/persona?pet=${ids[1]}`)).json.text as string
    assert.ok(persona1.includes('「紫薯」') && !persona1.includes('阿紫') && persona1.includes('她最怕打雷。'))
    assert.ok((await api('GET', `/api/memory?pet=${ids[1]}`)).json.some((m: any) => m.text.includes('阿紫') && m.text.includes('紫薯')))
    await api('POST', `/api/messages?pet=${ids[1]}`, { text: '你是谁' })
    await waitFor(async () => (await api('GET', `/api/messages?pet=${ids[1]}`)).json.some((m: any) => m.role === 'pet' && m.text.includes('紫薯')))
    names[1] = '紫薯'
    // stickers: by id, or as the page sends them (「[表情：抱抱]」)
    const st1 = (await api('POST', `/api/messages?pet=${ids[0]}`, { text: '', sticker: 'hug' })).json
    assert.equal(st1.sticker, 'hug')
    assert.match(st1.text, /抱抱/)
    assert.equal((await api('POST', `/api/messages?pet=${ids[0]}`, { text: '[表情：笑死]' })).json.sticker, 'haha')
    assert.equal((await api('POST', `/api/messages?pet=${ids[0]}`, { text: '[表情：没有这个]' })).json.sticker, undefined)

    // a group with all three
    const room = (await api('POST', '/api/rooms', { name: '鱼塘', members: ids })).json
    assert.deepEqual([...room.members].sort(), [...ids].sort())
    assert.equal((await api('POST', `/api/rooms/${room.id}/messages`, { text: '', sticker: 'hi' })).json.sticker, 'hi')
    const sent = await api('POST', `/api/rooms/${room.id}/messages`, { text: '大家好，今天吃什么' })
    assert.equal(sent.status, 200, JSON.stringify(sent.json))
    await waitFor(async () => (await api('GET', `/api/rooms/${room.id}/messages`)).json.some((m: any) => ids.includes(m.from)), 30_000)
    assert.ok(events.some((e) => e.type === 'room_message' && e.message.roomId === room.id))
    const found = (await api('GET', `/api/rooms/${room.id}/search?q=${encodeURIComponent('吃什么')}`)).json
    assert.ok(Array.isArray(found) && found.some((m: any) => m.text.includes('吃什么')))
    assert.deepEqual((await api('GET', `/api/rooms/${room.id}/search?q=`)).json, [])

    // send one off: out of the group, her folder in the trash, the others untouched
    await sleep(500)
    assert.equal((await api('DELETE', `/api/pets/${ids[2]}`)).status, 200)
    assert.equal((await api('GET', '/api/pets')).json.length, 2)
    assert.ok(!(await api('GET', '/api/rooms')).json.find((r: any) => r.id === room.id).members.includes(ids[2]))
    assert.ok(readdirSync(join(home, 'trash')).some((d) => d.startsWith(ids[2])))
    assert.ok(!existsSync(join(home, 'pets', ids[2])))

    // restart: pets, names, chats, the group and its messages are all back
    ac.abort()
    await s.stop()
    s = await startOpenFish({ home, port: 0, quiet: true })
    api = client(s.url)
    const pets = (await api('GET', '/api/pets')).json
    assert.deepEqual(pets.map((p: any) => p.id), ids.slice(0, 2))
    assert.deepEqual(pets.map((p: any) => p.profile?.name), names.slice(0, 2))
    assert.equal((await api('GET', `/api/messages?pet=${ids[1]}`)).json.filter((m: any) => m.role === 'user').length, 2)
    const rooms = (await api('GET', '/api/rooms')).json
    assert.equal(rooms.length, 1)
    assert.ok((await api('GET', `/api/rooms/${room.id}/messages`)).json.length >= 2)

    // back from the trash: her folder moved into pets/ by hand comes back with her old id, name and chat
    const gone = readdirSync(join(home, 'trash')).find((d) => d.startsWith(ids[2]))!
    renameSync(join(home, 'trash', gone), join(home, 'pets', gone))
    await s.stop()
    s = await startOpenFish({ home, port: 0, quiet: true })
    api = client(s.url)
    const back = (await api('GET', '/api/pets')).json
    assert.deepEqual(back.map((p: any) => p.id), ids)
    assert.equal(back[2].profile?.name, '橙子')
    assert.equal(back[2].onboarded, true)
    assert.equal((await api('GET', `/api/messages?pet=${ids[2]}`)).json.filter((m: any) => m.role === 'user').length, 1)
  } finally {
    ac.abort()
    await s.stop()
    await mock.close()
  }
})
