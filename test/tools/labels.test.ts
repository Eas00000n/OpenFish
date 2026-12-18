// The tool rows in the chat name things the way the page does, in the page's language — never an internal id
// (「换衣服：scarf」, 「想改设置：context_length」, 「查说明：pets.md」, 「🍽️ rice」 used to show).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startOpenFish } from '../../src/main.ts'
import { getLang, setLang, tFor } from '../../src/i18n/index.ts'

test('tool labels with ids: outfits, settings, help topics, foods — human names in all three languages', async () => {
  const home = mkdtempSync(join(tmpdir(), 'of-labels-'))
  const s = await startOpenFish({ home, port: 0, quiet: true })
  const before = getLang()
  try {
    await fetch(s.url + '/api/onboarding?pet=main', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answers: { name: '小蓝' } }) })
    const label = (name: string, args: unknown) => {
      const tool = s.app.tools.get(name)
      assert.ok(tool, name)
      return tool!.label(args)
    }
    const want: Record<string, [string, unknown, string, string[]][]> = {}
    for (const lang of ['zh-CN', 'zh-TW', 'en'] as const) {
      setLang(lang)
      const T = (zh: string, v?: Record<string, string>) => tFor(lang, zh, v)
      want[lang] = [
        ['change_outfit', { outfit: 'scarf' }, T('换衣服：{outfit}', { outfit: T('白大衣和红围巾') }), []],
        ['change_outfit', { outfit: 'weather' }, T('换衣服：{outfit}', { outfit: T('跟着天气穿') }), []],
        ['change_setting', { setting: 'context_length', value: '512k' }, T('想改设置：{name}', { name: T('脑容量') }), ['context_length']],
        ['change_setting', { setting: 'typing_speed', value: 'faster' }, T('想改设置：{name}', { name: T('打字速度') }), ['typing_speed']],
        ['use_skill', { name: 'openfish-help', file: 'pets.md' }, '', ['pets.md', 'openfish-help']],
        ['use_skill', { name: 'openfish-help' }, T('查说明书'), ['openfish-help']],
        ['eat_or_drink', { what: 'rice', kind: 'food', fullness: 25, energy: 0 }, '🍽️ ' + { 'zh-CN': '大白饭', 'zh-TW': '大白飯', en: 'white rice' }[lang], []],
        ['eat_or_drink', { what: 'monster', kind: 'drink', fullness: 2, energy: 40 }, '🥤 ' + { 'zh-CN': '魔爪', 'zh-TW': '魔爪', en: 'Monster Energy' }[lang], []],
      ]
      for (const [name, args, exact, never] of want[lang]) {
        const got = label(name, args)
        if (exact) assert.equal(got, exact, `${lang} ${name}`)
        for (const id of never) assert.ok(!got.includes(id), `${lang} ${name}: 「${got}」 shows ${id}`)
      }
      const topic = label('use_skill', { name: 'openfish-help', file: 'pets.md' })
      assert.match(topic, lang === 'en' ? /Several pets/ : lang === 'zh-TW' ? /好幾條魚|群組|群聊/ : /好几条鱼、群聊/, topic)
    }
  } finally {
    setLang(before)
    await s.stop()
    rmSync(home, { recursive: true, force: true })
  }
})
