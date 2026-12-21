// Every user-visible Chinese string in src/, web/src and desktop/src goes through t() and has en + zh-TW entries.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as OpenCC from 'opencc-js'
import { scan, placeholders } from '../../src/i18n/tools/scan.ts'
import { dict } from '../../src/i18n/index.ts'
import { areas, areaNames } from '../../src/i18n/areas/index.ts'
import en from '../../src/i18n/en.ts'
import zhTW from '../../src/i18n/zh-TW.ts'
import { serverAreas } from '../../src/i18n/index.ts'
import '../../src/life/lang/index.ts' // her own texts, registered with addArea

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
// Files that only hold text for the model (prompts) or for developers. Keep this list short; a file can also start
// with `// i18n-prompts: <reason>`, a single line can carry `// i18n-ok`. Log calls and tool schemas are skipped by themselves.
const ALLOW: Record<string, string> = {
  'src/types.ts': 'comments and examples of the contract',
  'src/life/presets/index.ts': 'her pools, kept as zh-CN keys; en, zh-TW and ja in src/life/lang/ (checked in test/life/lang.test.ts)',
  'src/life/lang/en.ts': 'a dictionary keyed by zh-CN',
  'src/life/lang/zh-TW.ts': 'a dictionary keyed by zh-CN',
  'src/life/lang/ja.ts': 'a dictionary keyed by zh-CN',
  'src/life/lang/activity-en.ts': 'a dictionary keyed by zh-CN',
  'src/life/lang/activity-zh-TW.ts': 'a dictionary keyed by zh-CN',
  'src/life/lang/activity-ja.ts': 'a dictionary keyed by zh-CN',
}
// Files whose t()/tk() keys are still verified, but whose inline 4-language L() tables, LLM prompts, and preset pools are exempt from naked-CJK scanning.
const ALLOW_NAKED: Record<string, string> = {
  'web/src/mobile/standalone.ts': 'standalone browser/Android engine bundling 4-language L() tables, persona prompts, food presets, and diary templates',
}
const r = scan(root, { skipFiles: f => f in ALLOW, skipNaked: f => f in ALLOW_NAKED })
const show = (l: { file: string; line: number }[]) => l.slice(0, 40).map(x => `${x.file}:${x.line} ${JSON.stringify(x)}`).join('\n')

test('no Chinese string outside t() in user-facing code', () => {
  if (r.promptFiles.length) console.log('# prompt-only files:', r.promptFiles.join(', '))
  assert.equal(r.naked.length, 0, `${r.naked.length} untranslated strings (wrap in t(), or mark prompts):\n${show(r.naked)}`)
})

test('every key has en and zh-TW', () => {
  const missing = r.keys.filter(k => dict('en')[k.key] === undefined || dict('zh-TW')[k.key] === undefined)
  const uniq = [...new Map(missing.map(k => [k.key, k])).values()]
  assert.equal(uniq.length, 0, `${uniq.length} keys without translation (node src/i18n/tools/tw.ts prints zh-TW drafts):\n${show(uniq)}`)
})

test('placeholders match in every translation', () => {
  const bad: string[] = []
  for (const lang of ['en', 'zh-TW'] as const) {
    for (const [k, v] of Object.entries(dict(lang))) {
      const want = placeholders(k).join(',')
      for (const s of typeof v === 'string' ? [v] : [v.one, v.other])
        if (placeholders(s).join(',') !== want) bad.push(`${lang} ${JSON.stringify(k)} -> ${JSON.stringify(s)}`)
    }
  }
  assert.deepEqual(bad, [])
})

test('areas do not contradict each other', () => {
  const bad: string[] = []
  for (const lang of ['en', 'zh-TW'] as const) {
    const seen = new Map<string, [string, string]>()
    const all: [string, Record<string, unknown>][] = [['common', lang === 'en' ? en : zhTW], ...areas.map((a, i) => [areaNames[i], a[lang]] as [string, Record<string, unknown>]),
      ...serverAreas.map(([n, a]) => [n, a[lang]] as [string, Record<string, unknown>])]
    for (const [name, d] of all) for (const [k, v] of Object.entries(d)) {
      const s = JSON.stringify(v), prev = seen.get(k)
      if (prev && prev[1] !== s) bad.push(`${lang} ${JSON.stringify(k)}: ${prev[0]}=${prev[1]} vs ${name}=${s}`)
      seen.set(k, [name, s])
    }
  }
  assert.deepEqual(bad, [])
})

// Characters that are the same in both scripts but that opencc still rewrites in some words.
const SHARED = new Set([...'里才只台干后面发系制范松采致占卷借御准凄征症仆冲斗谷伙念'])
test('zh-TW has no Simplified characters left', () => {
  const toT = OpenCC.Converter({ from: 'cn', to: 'tw' }), toS = OpenCC.Converter({ from: 'tw', to: 'cn' })
  const bad: string[] = []
  for (const [k, v] of Object.entries(dict('zh-TW'))) {
    const s = String(v)
    const chars = [...s].filter(c => /[㐀-鿿]/.test(c) && !SHARED.has(c) && toT(c) !== c && toS(c) === c)
    if (chars.length) bad.push(`${JSON.stringify(k)} -> ${s}  [${chars.join('')}]`)
  }
  assert.deepEqual(bad, [])
})
