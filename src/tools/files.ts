import { t, tk } from '../i18n/index.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { saveFile } from '../core/files.ts'
import type { App, Tool } from '../types.ts'
import type { Guard, Resolved } from './guard.ts'
import { decodeEntities, decodeText, fail, isInside, looksBinary, short, str, workspaceDir } from './util.ts'
import { buildVideoStoryboardFromPath, formatVideoDuration, VIDEO_EXTS } from './x.ts'

const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const PAGE_LINES = 400
const PAGE_CHARS = 40_000
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '__pycache__', '.venv', '.cache', '.Trash'])

const base = (p: unknown) => short(path.basename(str(p)) || str(p) || t('工作区'), 30)

export function fileTools(app: App, guard: Guard): Tool[] {
  const check = (r: Resolved) => guard.blocked(r.real)

  const readFile: Tool = {
    name: 'read_file',
    description: '读一个文件。文本按行分页返回（offset 从第几行开始，limit 读几行）；图片会直接给你看；视频会抽成分镜图给你看；也能读 .docx。相对路径在工作区里。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径' },
        offset: { type: 'integer', description: '从第几行开始，默认 1' },
        limit: { type: 'integer', description: '最多读几行，默认 400' },
      },
      required: ['path'],
    },
    label: (a) => t('读文件：{name}', { name: base(a?.path) }),
    approval: (a) => guard.approval('read', a?.path),
    async run(a, c) {
      const r = guard.resolve(a.path)
      const no = check(r)
      if (no) return fail(no)
      if (!r.exists) return fail(t('没有这个文件：{path}', { path: r.real }))
      if (r.isDir) return fail(t('{path} 是文件夹，用 list_dir 看里面有什么。', { path: r.real }))
      guard.granted(r)
      const ext = path.extname(r.real).toLowerCase()
      const size = fs.statSync(r.real).size
      if (IMAGE_MIME[ext]) {
        if (size > 10 * 1024 * 1024) return fail(t('图片太大了（超过 10MB）。'))
        const ref = saveFile(app, new Uint8Array(fs.readFileSync(r.real)), IMAGE_MIME[ext])
        return { text: t('图片 {name}（{size}），图片 id：{id}', { name: path.basename(r.real), size: kb(size), id: ref.id }), images: [ref.id], summary: t('看了图片') }
      }
      if (VIDEO_EXTS.has(ext)) {
        const sb = await buildVideoStoryboardFromPath(r.real, undefined, c.signal)
        if (!sb) return fail(t('无法解析这个视频（{name}），请确认本机已安装 ffmpeg。', { name: path.basename(r.real) }))
        const ref = saveFile(app, new Uint8Array(sb.data), 'image/jpeg')
        const dur = sb.duration ? `（${formatVideoDuration(sb.duration)}）` : '' // i18n-ok: formatted duration
        const note = sb.frames > 1
          ? t('视频 {name}{dur}（{size}），已按时间顺序抽取 {n} 帧拼成 {cols}×{rows} 分镜图（图片 id：{id}）；只能看到画面，听不到声音。', { name: path.basename(r.real), dur, size: kb(size), n: sb.frames, cols: sb.cols, rows: sb.rows, id: ref.id })
          : t('视频 {name}{dur}（{size}），已截取单帧画面（图片 id：{id}）；只能看到画面，听不到声音。', { name: path.basename(r.real), dur, size: kb(size), id: ref.id })
        return { text: note, images: [ref.id], summary: t('看了视频分镜') }
      }
      if (size > 50 * 1024 * 1024) return fail(t('文件太大（{size}），用 search_files 找里面的内容吧。', { size: kb(size) }))
      let text: string
      if (ext === '.docx') {
        const xml = unzipEntry(fs.readFileSync(r.real), 'word/document.xml')
        if (!xml) return fail(t('这个 .docx 打不开，可能坏了。'))
        text = docxText(xml.toString('utf8'))
      } else if (ext === '.pdf') {
        return fail(t('暂时读不了 PDF。'))
      } else {
        const buf = fs.readFileSync(r.real)
        if (looksBinary(buf)) return fail(t('这是二进制文件（{ext}，{size}），读不了。', { ext: ext || t('无扩展名'), size: kb(size) }))
        text = decodeText(buf)
      }
      const lines = text.split(/\r?\n/)
      const from = Math.max(1, Math.floor(Number(a.offset) || 1))
      const limit = Math.min(2000, Math.max(1, Math.floor(Number(a.limit) || PAGE_LINES)))
      let out = '', to = from - 1
      for (let i = from - 1; i < lines.length && i < from - 1 + limit; i++) {
        if (out.length + lines[i].length > PAGE_CHARS && to >= from) break
        out += (i > from - 1 ? '\n' : '') + lines[i].slice(0, PAGE_CHARS)
        to = i + 1
      }
      if (from > lines.length) return fail(t('文件只有 {n} 行。', { n: lines.length }))
      const more = to < lines.length ? t('，后面还有，继续读用 offset={next}', { next: to + 1 }) : ''
      return { text: r.real + t('（第 {from}-{to} 行，共 {n} 行{more}）', { from, to, n: lines.length, more }) + '\n' + out, summary: t('读了 {n} 行', { n: to - from + 1 }) }
    },
  }

  const writeFile: Tool = {
    name: 'write_file',
    description: '写文件：新建或整个覆盖，append=true 时接在末尾。上级文件夹会自动建好。相对路径在工作区里。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径' },
        content: { type: 'string', description: '要写的全部内容' },
        append: { type: 'boolean', description: '接在文件末尾，默认 false' },
      },
      required: ['path', 'content'],
    },
    label: (a) => t('写文件：{name}', { name: base(a?.path) }),
    approval: (a) => guard.approval(a?.append ? 'edit' : 'write', a?.path, str(a?.content)),
    async run(a) {
      const r = guard.resolve(a.path)
      const no = check(r)
      if (no) return fail(no)
      if (r.isDir) return fail(t('{path} 是文件夹。', { path: r.real }))
      const content = str(a.content)
      fs.mkdirSync(path.dirname(r.real), { recursive: true })
      if (a.append) fs.appendFileSync(r.real, content)
      else fs.writeFileSync(r.real, content)
      return { text: t(a.append ? tk('接着写好了：{path}（{n} 字）') : r.exists ? tk('覆盖好了：{path}（{n} 字）') : tk('写好了：{path}（{n} 字）'), { path: r.real, n: content.length }), summary: t('写好了') }
    },
  }

  const editFile: Tool = {
    name: 'edit_file',
    description: '改文件里的一段：把 old 原样替换成 new。old 必须和文件里一字不差且只出现一次（all=true 时全部替换）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径' },
        old: { type: 'string', description: '要被替换的原文，一字不差' },
        new: { type: 'string', description: '替换成的新内容' },
        all: { type: 'boolean', description: '替换所有出现的地方，默认 false' },
      },
      required: ['path', 'old', 'new'],
    },
    label: (a) => t('改文件：{name}', { name: base(a?.path) }),
    approval: (a) => guard.approval('edit', a?.path, str(a?.new)),
    async run(a) {
      const r = guard.resolve(a.path)
      const no = check(r)
      if (no) return fail(no)
      if (!r.exists || r.isDir) return fail(t('没有这个文件：{path}', { path: r.real }))
      const oldText = str(a.old), newText = str(a.new)
      if (!oldText) return fail(t('old 不能是空的。'))
      const buf = fs.readFileSync(r.real)
      if (looksBinary(buf)) return fail(t('这是二进制文件，改不了。'))
      const text = decodeText(buf)
      const count = text.split(oldText).length - 1
      if (count === 0) return fail(t('文件里找不到 old 这段原文（空格、换行也要一模一样）。先用 read_file 再看一眼。'))
      if (count > 1 && !a.all) return fail(t('old 在文件里出现了 {n} 次，多带一点上下文让它唯一，或者用 all=true。', { n: count }))
      fs.writeFileSync(r.real, text.split(oldText).join(newText))
      return { text: t('改好了：{path}（替换了 {n} 处）', { path: r.real, n: count }), summary: t('改了 {n} 处', { n: count }) }
    },
  }

  const listDir: Tool = {
    name: 'list_dir',
    description: '看文件夹里有什么（文件夹名后面带 /）。不填 path 就是工作区。depth 最多 3 层。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件夹路径，默认工作区' },
        depth: { type: 'integer', description: '往下看几层，1-3，默认 1' },
      },
    },
    label: (a) => t('看文件夹：{name}', { name: base(a?.path) }),
    approval: (a) => guard.approval('read', a?.path),
    async run(a) {
      const r = guard.resolve(a.path)
      const no = check(r)
      if (no) return fail(no)
      if (!r.exists) return fail(t('没有这个文件夹：{path}', { path: r.real }))
      if (!r.isDir) return fail(t('{path} 是文件，不是文件夹。', { path: r.real }))
      guard.granted(r)
      const depth = Math.min(3, Math.max(1, Math.floor(Number(a.depth) || 1)))
      const out: string[] = []
      const walk = (dir: string, d: number, indent: string) => {
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name))
        } catch {
          out.push(indent + t('（打不开）'))
          return
        }
        for (const e of entries) {
          if (out.length >= 300) return
          const full = path.join(dir, e.name)
          if (e.isDirectory()) {
            out.push(`${indent}${e.name}/`)
            if (d < depth && !SKIP_DIRS.has(e.name) && !guard.skip(full)) walk(full, d + 1, indent + '  ')
          } else {
            let size = ''
            try {
              size = kb(fs.statSync(full).size)
            } catch {}
            out.push(`${indent}${e.name}${size ? `  ${size}` : ''}`)
          }
        }
      }
      walk(r.real, 1, '')
      const more = out.length >= 300 ? '\n' + t('（太多了，只列前 300 个）') : ''
      return { text: r.real + '\n' + (out.join('\n') || t('（空的）')) + more, summary: t('{n} 项', { n: out.length }) }
    },
  }

  const searchFiles: Tool = {
    name: 'search_files',
    description: '在文件夹里找文件：name 按文件名找（支持 * 通配），content 按内容找（普通文字，regex=true 时当正则）。两个都给就都要满足。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '在哪个文件夹里找，默认工作区' },
        name: { type: 'string', description: '文件名或通配，如 *.md' },
        content: { type: 'string', description: '文件里包含的文字' },
        regex: { type: 'boolean', description: 'content 当正则表达式，默认 false' },
      },
    },
    label: (a) => t('找文件：{q}', { q: short(a?.content || a?.name || '', 20) }),
    approval: (a) => guard.approval('read', a?.path),
    async run(a, c) {
      const r = guard.resolve(a.path)
      const no = check(r)
      if (no) return fail(no)
      if (!r.isDir) return fail(t('没有这个文件夹：{path}', { path: r.real }))
      const name = str(a.name).trim(), content = str(a.content)
      if (!name && !content) return fail(t('name 和 content 至少给一个。'))
      guard.granted(r)
      const nameRe = name ? globRe(name) : null
      let contentRe: RegExp | null = null
      if (content) {
        try {
          contentRe = new RegExp(a.regex ? content : content.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
        } catch (e) {
          return fail(t('正则写错了：{msg}', { msg: (e as Error).message }))
        }
      }
      const hits: string[] = []
      let scanned = 0
      const stack = [r.real]
      while (stack.length && hits.length < 100 && scanned < 20_000 && !c.signal.aborted) {
        const dir = stack.pop()!
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
          continue
        }
        for (const e of entries) {
          const full = path.join(dir, e.name)
          if (guard.skip(full)) continue
          if (e.isDirectory()) {
            if (!SKIP_DIRS.has(e.name)) stack.push(full)
            continue
          }
          if (!e.isFile()) continue
          scanned++
          if (nameRe && !nameRe.test(e.name)) continue
          const rel = path.relative(r.real, full).split(path.sep).join('/') // the same on Windows (it takes / too)
          if (!contentRe) {
            hits.push(rel)
          } else {
            let buf: Buffer
            try {
              if (fs.statSync(full).size > 2 * 1024 * 1024) continue
              buf = fs.readFileSync(full)
            } catch {
              continue
            }
            if (looksBinary(buf)) continue
            const lines = decodeText(buf).split(/\r?\n/)
            for (let i = 0; i < lines.length && hits.length < 100; i++) {
              if (contentRe.test(lines[i])) hits.push(`${rel}:${i + 1}: ${short(lines[i], 160)}`)
            }
          }
          if (hits.length >= 100) break
        }
      }
      if (!hits.length) return { text: t('在 {path} 里没找到。', { path: r.real }), summary: t('没找到') }
      const more = hits.length >= 100 ? '\n' + t('（只列前 100 条）') : ''
      return { text: t('在 {path} 里找到：', { path: r.real }) + `\n${hits.join('\n')}${more}`, summary: t('找到 {n} 条', { n: hits.length }) }
    },
  }

  const deleteFile: Tool = {
    name: 'delete_file',
    description: '删除文件或文件夹：放进废纸篓，主人还能找回来。',
    parameters: { type: 'object', properties: { path: { type: 'string', description: '要删的路径' } }, required: ['path'] },
    label: (a) => t('把 {name} 扔进废纸篓', { name: base(a?.path) }),
    approval: (a) => guard.approval('delete', a?.path),
    async run(a) {
      const r = guard.resolve(a.path)
      const no = check(r)
      if (no) return fail(no)
      if (!r.exists) return fail(t('没有这个文件：{path}', { path: r.real }))
      if (isInside(workspaceDir(app), r.real)) return fail(t('不能把整个工作区删掉。'))
      const where = moveToTrash(r.real, workspaceDir(app))
      return { text: t('已经放进废纸篓：{path}（现在在 {where}）', { path: r.real, where }), summary: t('扔进废纸篓了') }
    },
  }

  return [readFile, writeFile, editFile, listDir, searchFiles, deleteFile]
}

function kb(n: number): string {
  return n < 1024 ? `${n}B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`
}

function globRe(g: string): RegExp {
  if (!/[*?]/.test(g)) return new RegExp(g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  return new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i')
}

export function formatLocalTrashDate(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function encodeTrashPath(p: string): string {
  return p.split('/').map((seg) => encodeURIComponent(seg)).join('/')
}

/** Moves a file or folder into a FreeDesktop.org Trash directory with atomic `.trashinfo` creation and rollback. */
export function moveToLinuxTrash(
  p: string,
  xdgDataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'),
  opts: { now?: Date; move?: (src: string, dest: string) => void } = {},
): { dest: string; info: string } {
  const trashRoot = path.join(xdgDataHome, 'Trash')
  const filesDir = path.join(trashRoot, 'files')
  const infoDir = path.join(trashRoot, 'info')
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(infoDir, { recursive: true, mode: 0o700 })
  for (const dir of [trashRoot, filesDir, infoDir]) {
    try {
      fs.chmodSync(dir, 0o700)
    } catch {}
  }

  const ext = path.extname(p)
  const stem = path.basename(p, ext)
  const baseName = path.basename(p)
  const infoContent = `[Trash Info]\nPath=${encodeTrashPath(p)}\nDeletionDate=${formatLocalTrashDate(opts.now)}\n`

  let dest = ''
  let info = ''
  for (let i = 1; ; i++) {
    const name = i === 1 ? baseName : `${stem} ${i}${ext}`
    const candidateDest = path.join(filesDir, name)
    const candidateInfo = path.join(infoDir, name + '.trashinfo')
    if (fs.existsSync(candidateDest)) continue
    try {
      fs.writeFileSync(candidateInfo, infoContent, { flag: 'wx', mode: 0o600 })
      dest = candidateDest
      info = candidateInfo
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw e
    }
  }

  const doMove = opts.move ?? ((src: string, dst: string) => {
    try {
      fs.renameSync(src, dst)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
      fs.cpSync(src, dst, { recursive: true })
      fs.rmSync(src, { recursive: true, force: true })
    }
  })

  try {
    doMove(p, dest)
  } catch (e) {
    try {
      fs.unlinkSync(info)
    } catch {}
    try {
      fs.rmSync(dest, { recursive: true, force: true })
    } catch {}
    throw e
  }
  return { dest, info }
}

function moveToTrash(p: string, workspace: string): string {
  if (process.platform === 'linux') return moveToLinuxTrash(p).dest
  const home = os.homedir()
  const dir = process.platform === 'darwin' ? path.join(home, '.Trash') : path.join(workspace, '.回收站') // i18n-ok: a folder name that must stay the same
  fs.mkdirSync(dir, { recursive: true })
  const ext = path.extname(p)
  let dest = path.join(dir, path.basename(p))
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(dir, `${path.basename(p, ext)} ${i}${ext}`)
  try {
    fs.renameSync(p, dest)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    fs.cpSync(p, dest, { recursive: true })
    fs.rmSync(p, { recursive: true, force: true })
  }
  return dest
}

/** Minimal zip reader: one entry by name (stored or deflated). Enough for .docx. */
export function unzipEntry(zip: Buffer, name: string): Buffer | null {
  let eocd = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return null
  const count = zip.readUInt16LE(eocd + 10)
  let p = zip.readUInt32LE(eocd + 16)
  for (let n = 0; n < count && p + 46 <= zip.length; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) return null
    const method = zip.readUInt16LE(p + 10)
    const csize = zip.readUInt32LE(p + 20)
    const nameLen = zip.readUInt16LE(p + 28), extraLen = zip.readUInt16LE(p + 30), commentLen = zip.readUInt16LE(p + 32)
    const local = zip.readUInt32LE(p + 42)
    const entry = zip.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    p += 46 + nameLen + extraLen + commentLen
    if (entry !== name) continue
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const data = zip.subarray(start, start + csize)
    if (method === 0) return Buffer.from(data)
    if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: 100 * 1024 * 1024 })
    return null
  }
  return null
}

function docxText(xml: string): string {
  return decodeEntities(
    xml
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  ).replace(/\n{3,}/g, '\n\n').trim()
}
