// The help pages can't go stale: every setting of the settings code and every item of the settings page is
// covered, and every menu name the pages quote ({{ui:…}}) still exists in the interface and has translations.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { has } from '../../src/i18n/index.ts'
import { scan } from '../../src/i18n/tools/scan.ts'
import { BUILTIN_DIR } from '../../src/skills/index.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const HELP = path.join(BUILTIN_DIR, 'openfish-help')
const langs = { 'zh-CN': HELP, 'zh-TW': path.join(HELP, 'zh-TW'), en: path.join(HELP, 'en') } as const
const files = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()
const text = (dir: string) => files(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n')
const zh = text(HELP)
const zhPlain = zh.replace(/\{\{ui:([^}]+)\}\}/g, '$1')

/** Every Chinese string of the interface code (web pages and the desktop menus), through the i18n scanner. */
let uiCache: Set<string> | null = null
function uiStrings(): Set<string> {
  if (uiCache) return uiCache
  const r = scan(root, { skipFiles: (f) => !/^(web|desktop)\//.test(f) })
  return (uiCache = new Set([...r.keys.map((k) => k.key), ...r.naked.map((n) => n.text)]))
}

// Settings that have no control in the interface (so the help need not name them). If one gets a control, this test asks for help text.
const NO_UI: Record<string, string> = {
  后台用的模型: 'follows the chat model', 等你打完字的时间: 'fixed', 关掉的工具: 'no switch', 搜索服务: 'chosen by itself', 端口: 'desktop app picks it',
}
// Labels of src/core/settings.ts that the page words differently.
const SAME_AS: Record<string, string> = { 服务商: '用哪家的模型', 'API key': '把 key 贴到这里', 思考强度: '回复前想多久', 语言: '语言' }

test('every setting of the settings code is explained (or has no control at all)', () => {
  const src = read('src/core/settings.ts')
  const rules = src.slice(src.indexOf('const RULES'), src.indexOf('export function cleanSettings'))
  const labels = [...rules.matchAll(/(\w+): \[(?:tk\()?'([^']+)'\)?, /g)].map((m) => m[2])
  assert.ok(labels.length > 25, 'found the settings list')
  const ui = uiStrings()
  const missing = labels.filter((l) => !(l in NO_UI) && !zhPlain.includes(SAME_AS[l] ?? l))
  assert.deepEqual(missing, [], 'settings the help does not mention')
  for (const l of Object.keys(NO_UI)) assert.ok(!ui.has(l), `「${l}」 is in the interface now: explain it in the help and drop it from NO_UI`)
})

test('every section and switch of the settings page is explained', () => {
  const page = read('web/src/ui/Settings.tsx') + read('web/src/ui/Look.tsx')
  const items = new Set<string>()
  const grab = (re: RegExp) => { for (const m of page.matchAll(re)) items.add(m[1]) }
  grab(/\['s-[\w-]+', t\('([^']+)'\)\]/g) // table of contents
  grab(/<Section id="[^"]+" title=\{t\('([^']+)'\)/g)
  grab(/<Toggle label=\{t\('([^']+)'\)/g)
  grab(/className="field-label"[^>]*>\{t\('([^']+)'\)/g)
  grab(/<button[^>]*>\{t\('([^'{}]+)'\)\}<\/button>/g)
  assert.ok(items.size > 25, `found the page items (${items.size})`)
  const skip = new Set(['保存', '撤销修改', '再想想', '先不了', '删掉', '我知道了，打开', '允许', '或者在手机浏览器里输入', '你自己加的', '服务商', '桌面应用', '开机自动打开', '现在用了多少'])
  const missing = [...items].filter((i) => !skip.has(i) && !zhPlain.includes(i))
  assert.deepEqual(missing, [], 'items of the settings page that the help does not mention')
})

test('the context presets of the page are the ones the help names', () => {
  const page = read('web/src/ui/Settings.tsx')
  const presets = [...(page.match(/CTX_PRESETS[^\n]*/)?.[0].matchAll(/\[(\d+)_000/g) ?? [])].map((m) => `${m[1]}k`)
  assert.deepEqual(presets, ['128k', '256k', '512k'])
  const ctx = fs.readFileSync(path.join(HELP, 'context.md'), 'utf8')
  for (const p of [...presets, '最大']) assert.ok(ctx.includes(p), p)
})

test('every quoted menu name exists in the interface and is translated', () => {
  const ui = uiStrings()
  const bad: string[] = []
  for (const [lang, dir] of Object.entries(langs)) {
    for (const f of files(dir)) {
      for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/\{\{ui:([^}]+)\}\}/g)) {
        const k = m[1]
        if (!ui.has(k)) bad.push(`${lang}/${f}: 「${k}」 is not in the interface any more`)
        else if (lang !== 'zh-CN' && !has(lang as 'en' | 'zh-TW', k)) bad.push(`${lang}/${f}: 「${k}」 has no ${lang} translation yet`)
      }
    }
  }
  assert.deepEqual([...new Set(bad)], [])
})

test('the three languages have the same pages, front matter and menu names', () => {
  const ref = files(HELP)
  for (const [lang, dir] of Object.entries(langs)) {
    assert.deepEqual(files(dir), ref, lang)
    for (const f of ref) {
      const a = fs.readFileSync(path.join(HELP, f), 'utf8'), b = fs.readFileSync(path.join(dir, f), 'utf8')
      const marks = (s: string) => [...new Set(s.match(/\{\{ui:[^}]+\}\}/g) ?? [])].sort()
      assert.deepEqual(marks(b), marks(a), `${lang}/${f}: same menu names as zh-CN`)
      assert.match(b, f === 'SKILL.md' ? /^---\nname: openfish-help\ndescription: .+\n---\n/ : /^---\nkeywords: .+\n---\n/, `${lang}/${f} front matter`)
    }
  }
  assert.ok(!/[一-鿿]/.test(text(langs.en).replace(/\{\{ui:[^}]+\}\}/g, '')), 'English pages have no Chinese outside menu names')
})

test('what change_setting can do is what the help says she can do', () => {
  const tool = read('src/tools/settings.ts')
  const list = JSON.parse(tool.match(/const SETTINGS = (\[[^\]]+\])/)![1].replace(/'/g, '"')) as string[]
  assert.deepEqual(list, ['context_length', 'font_size', 'theme', 'language', 'typing_speed', 'proactive', 'sleep', 'thinking', 'model', 'avatar'])
  const skill = fs.readFileSync(path.join(HELP, 'SKILL.md'), 'utf8')
  for (const w of ['脑容量', '字的大小', '颜色', '界面语言', '打字速度', '主动找人', '到点睡觉', '思考强度', '换模型', '头像']) assert.ok(skill.includes(w), w)
  for (const w of ['API key', '接口地址', '工作文件夹', '手机连接', '电脑操作的开关']) assert.ok(skill.includes(w), w)
})
