// The browser's unread badge must follow what the owner can actually see:
// messages in the open chat never leave an unread dot, and coming back to the page or the chat tab clears it.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Listener = (e?: any) => void
const docListeners = new Map<string, Set<Listener>>()
const winListeners = new Map<string, Set<Listener>>()
const fakeDocument = {
  hidden: false,
  documentElement: { dataset: {} as Record<string, string>, lang: '', style: { setProperty() {}, getPropertyValue: () => '1' } },
  getElementById: () => null,
  querySelector: () => null,
  addEventListener(type: string, fn: Listener) { (docListeners.get(type) ?? docListeners.set(type, new Set()).get(type)!).add(fn) },
  removeEventListener(type: string, fn: Listener) { docListeners.get(type)?.delete(fn) },
}
const fakeWindow = {
  addEventListener(type: string, fn: Listener) { (winListeners.get(type) ?? winListeners.set(type, new Set()).get(type)!).add(fn) },
  removeEventListener(type: string, fn: Listener) { winListeners.get(type)?.delete(fn) },
  dispatchEvent: () => true,
}
const fire = (map: Map<string, Set<Listener>>, type: string) => { for (const f of [...(map.get(type) ?? [])]) f({ type }) }

const storage = new Map<string, string>()
const calls: { method: string; url: string }[] = []
class FakeEventSource {
  static last: FakeEventSource | null = null
  onopen: ((ev?: any) => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onerror: ((ev?: any) => void) | null = null
  url: string
  constructor(url: string) { this.url = url; FakeEventSource.last = this }
  close() {}
}

Object.assign(globalThis, {
  document: fakeDocument,
  window: fakeWindow,
  location: { search: '', origin: 'http://127.0.0.1' },
  history: { state: null, pushState() {}, go() {} },
  EventSource: FakeEventSource,
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } },
  fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ method: init?.method ?? 'GET', url })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  },
})

const store = await import('../../web/src/store.ts')

const pet = (id: string, unread = 0) => ({
  id, profile: { name: id, species: 'dafeifish', avatar: '', tagline: '', userName: '你', bornAt: 0 },
  status: null, onboarded: true, createdAt: 0, order: 0, muted: false, unread, awake: true,
})
const live = () => FakeEventSource.last!
const emit = (e: unknown) => live().onmessage?.({ data: JSON.stringify(e) })
const unread = (id: string) => store.get().pets.find((p: any) => p.id === id)?.unread
const message = (id: string, text = 'hi') => ({ type: 'message', petId: id, message: { id: 'm-' + Math.random(), role: 'pet', text, images: [], ts: Date.now(), turnId: 't' } })

store.set({
  phase: 'ready', conn: 'ok', pets: [pet('main'), pet('p2', 2)], rooms: [], petId: 'main', view: { kind: 'pet', id: 'main' }, tab: 'chat',
  per: { main: { ...store.petState('main'), loaded: true }, p2: { ...store.petState('p2'), loaded: true } },
})
store.connect()

test('an incoming message in the open, visible chat clears the badge and marks it read on the server', async () => {
  calls.length = 0
  fakeDocument.hidden = false
  store.set({ pets: [pet('main'), pet('p2', 2)], view: { kind: 'pet', id: 'main' }, tab: 'chat' })

  emit(message('main', '你好'))
  assert.equal(unread('main'), 0, 'the active chat never shows unread')
  assert.equal(unread('p2'), 2, 'other chats keep their unread')

  // a throttled pets event from the server still says unread: 1 — the on-screen chat must stay cleared
  emit({ type: 'pets', pets: [pet('main', 1), pet('p2', 2)] })
  assert.equal(unread('main'), 0)

  await sleep(500)
  assert.ok(calls.some(c => c.method === 'POST' && c.url === '/api/pets/main/read'), 'the server is told the chat was read')
})

test('a message that arrived while the page was hidden is cleared as soon as the page is visible again', async () => {
  calls.length = 0
  fakeDocument.hidden = true
  store.set({ pets: [pet('main'), pet('p2', 2)], view: { kind: 'pet', id: 'main' }, tab: 'chat' })
  emit(message('main', '在吗'))
  assert.equal(unread('main'), 1, 'hidden chat counts as unread while nobody can see it')

  fakeDocument.hidden = false
  fire(docListeners, 'visibilitychange')
  assert.equal(unread('main'), 0, 'showing the page reads the open chat at once')
  await sleep(500)
  assert.ok(calls.some(c => c.method === 'POST' && c.url === '/api/pets/main/read'))
})

test('switching back to the chat tab reads the open conversation', async () => {
  calls.length = 0
  fakeDocument.hidden = false
  store.set({ pets: [pet('main'), pet('p2', 2)], view: { kind: 'pet', id: 'main' }, tab: 'settings' })
  emit(message('main', '看这里'))
  assert.equal(unread('main'), 1, 'not on the chat tab: counted as unread')

  store.set({ tab: 'chat' })
  assert.equal(unread('main'), 0, 'returning to chat clears the open conversation')
  assert.equal(unread('p2'), 2, 'a message in another chat is untouched')

  await sleep(500)
  assert.ok(calls.some(c => c.method === 'POST' && c.url === '/api/pets/main/read'))
})

test('sending a message in a chat that still has an unread badge clears it and marks it read on the server', async () => {
  calls.length = 0
  fakeDocument.hidden = false
  store.set({ pets: [pet('main', 2), pet('p2', 3)], view: { kind: 'pet', id: 'main' }, tab: 'chat' })

  store.sendMessage('刚看到', [])
  assert.equal(unread('main'), 0, 'sending in the active chat clears its unread badge')
  assert.equal(unread('p2'), 3, 'other chats keep their unread')

  await sleep(500)
  assert.ok(calls.some(c => c.method === 'POST' && c.url === '/api/pets/main/read'), 'the server is told the chat was read')
})
