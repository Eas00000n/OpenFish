// She can quote today's numbers: openfish_settings has one line with hers and everyone's, in her language;
// her help has a page about the 统计 page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeAllStats, openStats } from '../../src/stats/index.ts'
import { makeApp } from '../skills/helpers.ts'

test('openfish_settings quotes today\'s tokens (hers and everyone\'s), in her language', async () => {
  const t = makeApp()
  try {
    const s = openStats(t.home)
    s.record('main', 'chat', { prompt: 120_000, completion: 3_000, cacheHit: 108_000, cacheMiss: 12_000 })
    s.record('p1', 'chat', { prompt: 50_000, completion: 1_000, cacheHit: 0, cacheMiss: 50_000 })
    let r = await t.run('openfish_settings', {})
    assert.match(r.text, /今天用的 token：你 12\.3万（输出 3000）.*读进去的 90% 命中了缓存；所有鱼一共 17\.4万。每天的在「统计」页/)
    t.state.lang = 'en'
    r = await t.run('openfish_settings', {})
    assert.match(r.text, /Tokens today: you 123K \(output 3K\), 90% of the input hit the cache; all pets together 174K\. Every day is on the "Stats" page/)
    s.record('main', 'chat', { prompt: 1000, completion: 10, cacheHit: 0, cacheMiss: 1000, cacheKnown: false })
    assert.ok((await t.run('openfish_settings', {})).text.includes('90%'), 'only what was reported counts for the hit rate')
  } finally {
    t.cleanup()
    closeAllStats()
  }
})
