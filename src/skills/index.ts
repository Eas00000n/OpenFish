// Skills: folders of text she reads when she needs them. Built in (./builtin/<name>/) or the owner's (<home>/skills/<name>/).
// Nothing in a skill is ever executed; only text files are read, with size limits, and never outside the skill's folder.
// A folder may hold translations in <lang>/ (en/, zh-TW/): a file there replaces the one next to SKILL.md for that language.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kvGet, kvSet } from '../core/db.ts'
import { tFor, type Lang } from '../i18n/index.ts'
import type { App, SkillInfo, SkillsApi } from '../types.ts'
import { petLang } from '../tools/util.ts'

export const BUILTIN_DIR = fileURLToPath(new URL('./builtin/', import.meta.url))
export const MAX_FILE = 64 * 1024
const MAX_SKILLS = 40
const MAX_FILES = 60
const MAX_DESC = 160
const NAME = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,47}$/u
const TEXT_EXT = /\.(md|txt|markdown|json|csv|ya?ml)$/i
const LANG_DIRS = new Set(['en', 'zh-TW', 'zh-CN', 'ja'])
const KV_OFF = 'skills.disabled'

interface Skill { info: SkillInfo; dir: string; files: string[] }

/** `---\nname: x\ndescription: y\n---\nbody` -> fields + body. Only flat `key: value` lines; quotes are stripped. */
export function frontMatter(src: string): { fields: Record<string, string>; body: string } | null {
  const m = src.replace(/^﻿/, '').match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
  if (!m) return null
  const fields: Record<string, string> = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+)\s*:\s*(.*)$/)
    if (kv) fields[kv[1].toLowerCase()] = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2')
  }
  return { fields, body: src.replace(/^﻿/, '').slice(m[0].length) }
}

/** UTF-8 text without NUL bytes, or null. */
function readText(file: string): string | null {
  let buf: Buffer
  try {
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.size > MAX_FILE) return null
    buf = fs.readFileSync(file)
  } catch {
    return null
  }
  if (buf.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    return null
  }
}

/** Text files of a skill, relative with '/', sorted; symlinks and language folders' own copies are left out. */
function listFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (rel: string, depth: number) => {
    let names: fs.Dirent[] = []
    try {
      names = fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
    } catch {
      return
    }
    for (const d of names) {
      if (d.name.startsWith('.') || out.length >= MAX_FILES) continue
      const r = rel ? `${rel}/${d.name}` : d.name
      if (d.isDirectory() && depth < 2 && !(depth === 0 && LANG_DIRS.has(d.name))) walk(r, depth + 1)
      else if (d.isFile() && TEXT_EXT.test(d.name)) out.push(r)
    }
  }
  walk('', 0)
  return out.sort()
}

export function createSkills(app: App): SkillsApi {
  const userRoot = () => path.join(app.hub?.home ?? app.home, 'skills')
  const off = (): Set<string> => {
    try {
      return new Set(JSON.parse(kvGet(app.db, KV_OFF) ?? '[]'))
    } catch {
      return new Set()
    }
  }

  function loadOne(dir: string, folder: string, source: SkillInfo['source'], lang: Lang): Skill {
    const bad = (error: string): Skill => ({ info: { name: folder, description: '', source, enabled: false, error }, dir, files: [] })
    try {
      if (fs.lstatSync(dir).isSymbolicLink()) return bad(tFor(lang, '这个文件夹是个快捷方式（链接），为了安全不读它，请放一个真正的文件夹进来'))
    } catch {}
    const main = localized(dir, 'SKILL.md', lang)
    const src = main && readText(main)
    if (!main) return bad(tFor(lang, '文件夹里没有 SKILL.md'))
    if (src == null) return bad(tFor(lang, 'SKILL.md 读不出来：要是 UTF-8 文字，不超过 {kb}KB', { kb: MAX_FILE / 1024 }))
    const fm = frontMatter(src)
    if (!fm) return bad(tFor(lang, 'SKILL.md 开头要有 --- 包起来的 name 和 description'))
    const name = (fm.fields.name || folder).trim()
    if (!NAME.test(name)) return bad(tFor(lang, '名字「{name}」不行：只能用字母、数字、- 和 _，最多 48 个字', { name: name.slice(0, 60) }))
    const description = (fm.fields.description ?? '').replace(/\s+/g, ' ').trim()
    if (!description) return bad(tFor(lang, 'SKILL.md 里缺一行 description，写一句话说明这个技能是干什么的'))
    const info: SkillInfo = { name, description: description.length > MAX_DESC ? description.slice(0, MAX_DESC - 1) + '…' : description, source, enabled: true }
    return { info, dir, files: listFiles(dir) }
  }

  function all(lang = petLang(app)): Skill[] {
    const out: Skill[] = []
    const seen = new Set<string>()
    const scanRoot = (root: string, source: SkillInfo['source']) => {
      let names: fs.Dirent[] = []
      try {
        names = fs.readdirSync(root, { withFileTypes: true })
      } catch {
        return
      }
      for (const d of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (d.name.startsWith('.') || !(d.isDirectory() || d.isSymbolicLink())) continue
        if (out.length >= MAX_SKILLS) break
        const s = loadOne(path.join(root, d.name), d.name, source, lang)
        if (seen.has(s.info.name)) {
          s.info = { ...s.info, enabled: false, error: tFor(lang, '和别的技能重名了，改一下 SKILL.md 里的 name') }
          s.info.name = `${s.info.name} (${d.name})`
        }
        seen.add(s.info.name)
        out.push(s)
      }
    }
    scanRoot(BUILTIN_DIR, 'builtin')
    scanRoot(userRoot(), 'user')
    const disabled = off()
    for (const s of out) if (disabled.has(s.info.name)) s.info.enabled = false
    return out
  }

  function find(name: string): Skill | undefined {
    const n = String(name ?? '').trim().toLowerCase()
    return all().find((s) => s.info.name.toLowerCase() === n)
  }

  /** The file for this language if a translation exists, else the original; null if neither is a regular file. */
  function localized(dir: string, rel: string, lang: Lang): string | null {
    for (const p of [path.join(dir, lang, rel), path.join(dir, rel)]) {
      try {
        if (fs.lstatSync(p).isFile()) return p
      } catch {}
    }
    return null
  }

  /** Safe relative path inside the skill, or null. */
  function cleanRel(file: string): string | null {
    const f = file.trim().replace(/\\/g, '/').replace(/^\.\//, '')
    if (!f || f.includes('\0') || f.startsWith('/') || /^[a-z]:/i.test(f) || f.split('/').some((p) => p === '..' || p === '')) return null
    return f
  }

  /** Latin keywords match whole words (plus plural/-ing/-ed), so 'ai' doesn't hit "raise" and 'feed' doesn't hit "feedback"; Chinese ones match anywhere. */
  function hasWord(q: string, k: string): boolean {
    if (!/^[a-z0-9][a-z0-9 '’.-]*$/.test(k)) return q.includes(k)
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^a-z0-9])${esc}(s|es|ed|ing)?(?=$|[^a-z0-9])`).test(q)
  }

  /** A file name that isn't one: match it against the files' names and their `keywords:` lines (also works for a question). */
  function guess(s: Skill, query: string, lang: Lang): string | null {
    const q = query.toLowerCase()
    let best: string | null = null, bestScore = 0
    for (const f of s.files) {
      if (f === 'SKILL.md') continue
      const base = f.replace(/\.[^.]+$/, '').toLowerCase()
      let score = q.includes(base) || base.includes(q) ? 5 : 0
      const p = localized(s.dir, f, lang)
      const fm = p ? frontMatter(readText(p) ?? '') : null
      for (const k of (fm?.fields.keywords ?? '').split(/[,，、]/).map((x) => x.trim().toLowerCase()).filter(Boolean)) if (hasWord(q, k)) score += k.length >= 3 ? 2 : 1
      if (score > bestScore) (bestScore = score), (best = f)
    }
    return best
  }

  function render(s: Skill, rel: string, lang: Lang): string {
    const p = localized(s.dir, rel, lang)
    const real = p && fs.realpathSync.native(p)
    const root = fs.realpathSync.native(s.dir)
    if (!real || !(real === root || real.startsWith(root + path.sep))) throw new Error(tFor(lang, '这个文件不在技能文件夹里'))
    const src = readText(real)
    if (src == null) throw new Error(tFor(lang, '{file} 读不出来：只读 UTF-8 文字，不超过 {kb}KB', { file: rel, kb: MAX_FILE / 1024 }))
    const body = (frontMatter(src)?.body ?? src).trim()
    // {{ui:设置}} -> the label as the interface shows it in this language
    return body.replace(/\{\{ui:([^}]+)\}\}/g, (_, k: string) => tFor(lang, k.trim()))
  }

  const api: SkillsApi = {
    list: (lang?: Lang) => all(lang).map((s) => s.info),
    read(name, file) {
      const lang = petLang(app)
      const s = find(name)
      if (!s) {
        const names = all().filter((x) => x.info.enabled).map((x) => x.info.name)
        throw new Error(tFor(lang, '没有叫「{name}」的技能。有的是：{names}', { name: String(name ?? ''), names: names.join(', ') || '-' }))
      }
      if (s.info.error) throw new Error(tFor(lang, '技能「{name}」坏了：{error}', { name: s.info.name, error: s.info.error }))
      if (!s.info.enabled) throw new Error(tFor(lang, '技能「{name}」被主人在设置里关掉了', { name: s.info.name }))
      const others = s.files.filter((f) => f !== 'SKILL.md')
      const listing = others.length ? '\n\n' + tFor(lang, '这个技能里还有这些文件（用 use_skill 加 file 打开）：') + '\n' + others.map((f) => `- ${f}`).join('\n') : ''
      if (file == null || String(file).trim() === '' || String(file).trim() === 'SKILL.md') return render(s, 'SKILL.md', lang) + listing
      const rel = cleanRel(String(file))
      const hit = rel && s.files.includes(rel) ? rel : guess(s, String(file), lang)
      if (!hit) return tFor(lang, '没有「{file}」这个文件，先看看目录：', { file: String(file).slice(0, 80) }) + '\n\n' + render(s, 'SKILL.md', lang) + listing
      return `[${s.info.name}/${hit}]\n${render(s, hit, lang)}`
    },
    setEnabled(name, on) {
      const lang = petLang(app)
      const s = find(name)
      if (!s) throw new Error(tFor(lang, '没有叫「{name}」的技能', { name: String(name ?? '') }))
      const set = off()
      if (on) set.delete(s.info.name)
      else set.add(s.info.name)
      kvSet(app.db, KV_OFF, JSON.stringify([...set].sort()))
    },
    // Goes into the frozen part of the prompt: built only from the folders' text, sorted, so the same folders give the same bytes.
    index() {
      const lang = petLang(app)
      const on = all(lang).filter((s) => s.info.enabled && !s.info.error)
      if (!on.length) return ''
      // her persona already says this (new pets, unedited old ones); only an edited persona without it gets it here
      let persona = ''
      try { persona = app.life?.persona() ?? '' } catch {}
      const trigger = persona.includes('openfish-help') ? [] : [SKILL_TRIGGER(lang)]
      return [tFor(lang, '# 你的技能（说明书，平时不用看，要用时用 use_skill 打开）'), ...on.map((s) => `- ${s.info.name}: ${s.info.description}`), ...trigger].join('\n')
    },
  }
  return api
}

/** The line that makes her look things up about herself instead of guessing or sending people away. Also given to the persona owner. */
export function SKILL_TRIGGER(lang: Lang): string {
  return tFor(lang, '别人问起你自己的事（你是什么、怎么改设置、脑容量也就是上下文长度、记忆、头像、模型和 key、语言、手机怎么连、刷抖音、养几条鱼和群聊、出问题了怎么办），先用 use_skill 打开 openfish-help 查准了再用自己的话说，别瞎猜，也别叫人去问主人。能帮着改的设置用 change_setting，改之前对方会看到确认卡片。')
}
