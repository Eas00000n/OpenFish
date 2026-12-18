// The whole pet (createApp) with the mock model: she changes clothes when asked in chat, the tool is in her list,
// her note tells her what she wears; a data folder from before this round (no weather.json, no wardrobe) just works.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { AppEvent } from '../../src/types.ts'
import { createApp } from '../../src/main.ts'
import { startMock } from '../mock-llm.ts'
import { setLang } from '../../src/i18n/index.ts'
import { tmpHome } from './helpers.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(fn: () => boolean, ms = 15_000) {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out')
    await sleep(50)
  }
}

test('「换上鲸鱼斗篷吧」: she calls change_outfit, the wardrobe and her status follow, the next note says so', { timeout: 60_000 }, async () => {
  setLang('zh-CN')
  const mock = await startMock({ quiet: true })
  const home = tmpHome()
  const { app, agent } = createApp(home, { quiet: true })
  const events: AppEvent[] = []
  app.bus.on((e) => void events.push(e))
  try {
    app.config.patch({ provider: { baseUrl: mock.url, apiKey: 'test' }, human: { debounceMs: 30, typingSpeed: 100, proactive: 'off', respectSleep: false }, ui: { language: 'zh-CN' } })
    await app.life.hatch({ userName: '阿明' })
    agent.start()
    // an install without a place: dressed by the season, nothing fetched, no weather file written
    assert.ok(app.weather && app.wardrobe)
    assert.equal(app.weather.info().place, null)
    assert.equal(app.wardrobe.current().by, 'season')
    assert.ok(app.tools.defs().some((d) => d.function.name === 'change_outfit'))

    app.agent.send({ text: '换上鲸鱼斗篷吧 [mock:tool:change_outfit][mock:args:{"outfit":"鲸鱼斗篷","scope":"today"}]', images: [] })
    await until(() => events.some((e) => e.type === 'tool' && e.run.name === 'change_outfit' && e.run.state === 'ok'))
    await until(() => events.some((e) => e.type === 'message' && e.message.role === 'pet'))
    const cur = app.wardrobe.current()
    assert.deepEqual([cur.id, cur.by, cur.art], ['snowcape', 'chat', 'snowcape'])
    await until(() => events.some((e) => e.type === 'wardrobe' && e.wardrobe.current.id === 'snowcape'))
    assert.equal(app.life.status().outfit?.id, 'snowcape')
    assert.equal(app.life.profile()?.avatar, '/art/avatars/shy.webp') // her avatar follows (大肥鱼)
    // the tool result went back to the model in her words
    await until(() => mock.requests.some((r) => r.raw.includes('换上了鲸鱼斗篷❄️，今天穿这件。')))
    const sent = mock.requests.map((r) => r.raw).join('\n')
    // the first note of the day carried the season line (she knew what she wore before changing)
    assert.ok(sent.includes('按季节穿了'), 'her note mentions her clothes')
    assert.equal(existsSync(join(home, 'weather.json')), false)
  } finally {
    await agent.shutdown()
    app.life.stop()
    app.weather?.stop()
    app.db.close()
    await mock.close()
  }
})
