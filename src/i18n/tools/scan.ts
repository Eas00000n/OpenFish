// Dev only (test/i18n and tools/tw.ts): finds t()/tFor()/tk() keys and Chinese string literals that are not translated.
import ts from 'typescript'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export const ROOTS = ['src', 'web/src', 'desktop/src']
const CJK = /[㐀-鿿！-～、-】]/
const T_FUNCS = new Set(['t', 'tk', 'tl']) // key = first argument; tl: a module's own shorthand for tFor(herLanguage, …)
const TFOR = 'tFor' // key = second argument
const LOG = /(^|\.)(log|warn|debug|info|error|trace)$|^console\./ // app.log(...), console.warn(...)
/** Literals under these properties are model-facing (tool schemas). */
const MODEL_PROPS = new Set(['description', 'parameters'])
/** Language tables: { 'zh-CN': …, 'zh-TW': …, en: …, ja: … } */
const LANG_PROPS = new Set(['zh-CN', 'zh-TW', 'en', 'ja'])

export interface Key { file: string; line: number; key: string; fn: string }
export interface Naked { file: string; line: number; text: string }
export interface ScanResult { keys: Key[]; naked: Naked[]; promptFiles: string[] }

export function listFiles(root: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    let names: string[] = []
    try { names = readdirSync(d) } catch { return }
    for (const n of names) {
      if (n === 'node_modules' || n === 'dist' || n.startsWith('.')) continue
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(ts|tsx)$/.test(n) && !n.endsWith('.d.ts')) out.push(p)
    }
  }
  for (const r of ROOTS) walk(join(root, r))
  return out
}

function calleeName(e: ts.Expression): string {
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return calleeName(e.expression) + '.' + e.name.text
  return ''
}
function propName(n: ts.PropertyName): string {
  return ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : ''
}

/** skipFiles(file) -> skip file entirely; skipNaked(file) -> still check t()/tk() keys, skip naked CJK literals. */
export function scan(root: string, opts: { skipFiles?: (rel: string) => boolean; skipNaked?: (rel: string) => boolean } = {}): ScanResult {
  const keys: Key[] = [], naked: Naked[] = [], promptFiles: string[] = []
  for (const abs of listFiles(root)) {
    const file = relative(root, abs).split('\\').join('/') // the same keys on Windows
    if (file.startsWith('src/i18n/') || opts.skipFiles?.(file)) continue
    const noNaked = opts.skipNaked?.(file) ?? false
    const src = readFileSync(abs, 'utf8')
    if (/^\/\/ i18n-prompts:/m.test(src.slice(0, 2000))) { promptFiles.push(file); continue }
    const lines = src.split('\n')
    const sf = ts.createSourceFile(abs, src, ts.ScriptTarget.Latest, true, abs.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line
    const marked = (l: number) => /i18n-ok/.test(lines[l] ?? '') || /i18n-ok/.test(lines[l - 1] ?? '')
    const literal = (n: ts.Node): string | null =>
      ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : null

    const visit = (n: ts.Node, safe: boolean) => {
      if (ts.isCallExpression(n)) {
        const name = calleeName(n.expression)
        const base = name.split('.').pop()!
        const argIdx = T_FUNCS.has(base) ? 0 : base === TFOR ? 1 : -1
        if (argIdx >= 0) {
          const a = n.arguments[argIdx]
          const k = a && literal(a)
          if (k != null) keys.push({ file, line: lineOf(a) + 1, key: k, fn: base })
          n.arguments.forEach((x, i) => visit(x, safe || i === argIdx))
          return
        }
        if (LOG.test(name) || base === 'byLang') { ts.forEachChild(n, c => visit(c, true)); return }
      }
      if (ts.isPropertyAssignment(n)) {
        const p = propName(n.name)
        if (MODEL_PROPS.has(p) || LANG_PROPS.has(p)) { visit(n.initializer, true); return }
      }
      if (ts.isLiteralTypeNode(n) || ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return
      const text = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text
        : ts.isTemplateExpression(n) ? [n.head.text, ...n.templateSpans.map(x => x.literal.text)].join('…')
        : ts.isJsxText(n) ? n.text : null
      if (text != null) {
        if (!safe && !noNaked && CJK.test(text) && !marked(lineOf(n))) naked.push({ file, line: lineOf(n) + 1, text: text.trim().slice(0, 60) })
        if (!ts.isTemplateExpression(n)) return
      }
      ts.forEachChild(n, c => visit(c, safe))
    }
    visit(sf, false)
  }
  return { keys, naked, promptFiles }
}

export function placeholders(s: string): string[] {
  return [...new Set([...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort()
}
