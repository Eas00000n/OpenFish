// Dev only. zh-TW drafts with Taiwan phrases (opencc-js), to be read through by hand afterwards.
//   node src/i18n/tools/tw.ts               -> prints missing zh-TW entries for every key used in the code, grouped by area guess
//   node src/i18n/tools/tw.ts life          -> only keys from files that belong to that area
//   echo 文本 | node src/i18n/tools/tw.ts -  -> converts stdin
import * as OpenCC from 'opencc-js'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scan } from './scan.ts'
import { has } from '../index.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const conv = OpenCC.Converter({ from: 'cn', to: 'twp' })
// opencc misses or overdoes a few that matter in an app
const FIX: [RegExp, string][] = [[/保存/g, '儲存'], [/設置/g, '設定'], [/默認/g, '預設'], [/視訊/g, '影片'], [/菜單/g, '選單']]
export function toTW(s: string): string { let o = conv(s); for (const [a, b] of FIX) o = o.replace(a, b); return o }

export function areaOf(file: string): string {
  const m = file.match(/^src\/(life|activity|computer|rooms|skills|tools|memory)\//)
  if (m) return m[1]
  if (file.startsWith('src/core/') || file === 'src/main.ts') return 'core'
  if (file.startsWith('desktop/')) return 'desktop'
  if (/^web\/src\/(App|store)\.tsx?$|^web\/src\/ui\/(Chat|Composer|Live|Activity|Pet|Room|Group)/.test(file)) return 'web-new'
  if (file.startsWith('web/')) return 'web'
  return 'common'
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const arg = process.argv[2]
  if (arg === '-') process.stdout.write(toTW(readFileSync(0, 'utf8')))
  else {
    const seen = new Set<string>()
    const by = new Map<string, string[]>()
    for (const k of scan(root).keys) {
      const area = areaOf(k.file)
      if ((arg && area !== arg) || seen.has(k.key) || has('zh-TW', k.key)) continue
      seen.add(k.key)
      by.set(area, [...(by.get(area) ?? []), `    ${JSON.stringify(k.key)}: ${JSON.stringify(toTW(k.key))},`])
    }
    for (const [a, l] of by) console.log(`// ${a}: paste into areas/${a}.ts under 'zh-TW', then read through\n${l.join('\n')}`)
  }
}
