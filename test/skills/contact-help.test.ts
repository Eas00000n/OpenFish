// 联系作者 (round 4, package L): she can answer "怎么联系作者 / 去哪里反馈问题" from her manual, in three languages,
// with the same three addresses the page opens.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createSkills } from '../../src/skills/index.ts'
import { makeApp } from './helpers.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const URLS = ['https://x.com/Remake___', 'https://github.com/Eas00000n', 'https://github.com/Eas00000n/OpenFish/issues']

let t: ReturnType<typeof makeApp>
before(() => (t = makeApp()))
after(() => { t.state.lang = 'zh-CN'; t.cleanup() })

test('the page opens exactly the three addresses', () => {
  const page = fs.readFileSync(path.join(root, 'web/src/ui/Contact.tsx'), 'utf8')
  const block = page.slice(page.indexOf('export const CONTACT'), page.indexOf('} as const'))
  assert.deepEqual([...block.matchAll(/'(https:[^']+)'/g)].map((m) => m[1]), URLS)
  assert.ok(!/href=\{`|href=\{[^}]*\+/.test(page), 'no link is built from anything else')
})

const ASK: Record<'zh-CN' | 'zh-TW' | 'en', string[]> = {
  'zh-CN': ['怎么联系作者', '去哪里反馈问题', '我想报个 bug', '有个建议想告诉做这个软件的人', '想要个新功能，跟谁说', 'github 在哪'],
  'zh-TW': ['怎麼聯絡作者', '去哪裡回報問題', '我想報個 bug', '有個建議想告訴做這個軟體的人'],
  en: ['how do I contact the author', 'where can I report a bug', 'I have a suggestion', 'is there a feature request page'],
}
const ADDR: Record<string, RegExp> = { 'zh-CN': /「联系作者」/, 'zh-TW': /「聯絡作者」/, en: /"Contact"/ } // the page's name as the navigation shows it

for (const lang of ['zh-CN', 'zh-TW', 'en'] as const) {
  test(`${lang}: the question finds contact.md, which names the page and the three addresses`, () => {
    t.state.lang = lang
    const s = createSkills(t.app)
    for (const q of ASK[lang]) {
      const got = s.read('openfish-help', q)
      assert.ok(got.startsWith('[openfish-help/contact.md]'), `${q} -> ${got.slice(0, 40)}`)
    }
    const page = s.read('openfish-help', 'contact.md')
    assert.match(page, ADDR[lang])
    for (const u of URLS) assert.ok(page.includes(u.replace('https://', '')), u)
    assert.ok(!page.includes('{{ui:'), 'menu names are filled in')
    assert.match(s.read('openfish-help'), /contact\.md/, 'listed in the table of contents')
    assert.match(s.read('openfish-help', 'trouble.md'), ADDR[lang], 'trouble.md ends with where to report')
  })
}

test('the older questions still find their pages', () => {
  t.state.lang = 'zh-CN'
  const s = createSkills(t.app)
  for (const [q, file] of [['没余额了怎么办', 'trouble.md'], ['你是不是AI', 'about.md'], ['苹果电脑打不开，说无法验证开发者', 'trouble.md'], ['今天用了多少 token', 'stats.md'], ['怎么连 telegram', 'channels.md']])
    assert.ok(s.read('openfish-help', q).startsWith(`[openfish-help/${file}]`), `${q} -> ${file}`)
})
