// Regression guards for:
// - Issue #53: React Error #300 in Onboarding Setup when switching to "Import from another app"
//   (a hook was placed after conditional early returns).
// - Issue #54: macOS 26 + Electron whole-window drag region swallowing mouse clicks
//   (loading.html had -webkit-app-region: drag on html, body and Onboarding lacked .shell-drag).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * Extracts each top-level function body from a TSX file and checks that no top-level
 * React hook call (`useXxx(`) occurs after a top-level `return` statement inside that function.
 * Nested arrow/function callbacks (depth > 0 inside the component body) are ignored when
 * tracking top-level `return` statements.
 */
function findHooksAfterReturn(source: string): string[] {
  // Strip block comments and line comments (preserving newlines) so comment text never confuses brace/token scanning.
  const clean = source
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '')

  const violations: string[] = []
  const fnRe = /^(?:export\s+)?function\s+([A-Z]\w*)\s*\([^)]*\)[^{]*\{/gm
  let match: RegExpExecArray | null

  while ((match = fnRe.exec(clean))) {
    const name = match[1]
    let pos = match.index + match[0].length
    let depth = 1
    const start = pos
    while (pos < clean.length && depth > 0) {
      const ch = clean[pos]
      if (ch === '{') depth++
      else if (ch === '}') depth--
      pos++
    }
    const body = clean.slice(start, pos - 1)

    // Walk character-by-character tracking brace depth within the component body.
    // A `return` at depth 0 (or directly inside a top-level `if (...) return ...` block,
    // which is depth 0 or 1 when preceded by `if`) marks the point after which no hook may appear.
    let brace = 0
    let seenEarlyReturn = false
    let i = 0
    while (i < body.length) {
      const ch = body[i]
      if (ch === '{') { brace++; i++; continue }
      if (ch === '}') { brace = Math.max(0, brace - 1); i++; continue }

      if (brace === 0) {
        // Check for `return` keyword at component top level (including `if (...) return ...`)
        const rest = body.slice(i)
        const ret = /^return\b/.exec(rest)
        if (ret && (i === 0 || !/\w/.test(body[i - 1]))) {
          seenEarlyReturn = true
          i += ret[0].length
          continue
        }
        const hook = /^(use[A-Z]\w*)\s*\(/.exec(rest)
        if (hook && (i === 0 || !/[\w.]/.test(body[i - 1]))) {
          if (seenEarlyReturn) violations.push(`${name}: ${hook[1]}() called after a return statement`)
          i += hook[0].length
          continue
        }
      }
      i++
    }
  }
  return violations
}

test('Onboarding.tsx calls all React hooks unconditionally before any early return (Issue #53)', () => {
  const src = read('web/src/ui/Onboarding.tsx')
  const violations = findHooksAfterReturn(src)
  assert.deepEqual(violations, [], `Hooks after return found: ${violations.join('; ')}`)

  // Also check Setup specifically: all useEffect/useState/useStore/useLang calls precede `if (hatching)` and `if (mode === 'import')`
  const setupStart = src.indexOf('export function Setup()')
  const hatchingStart = src.indexOf('export function Hatching(')
  assert.ok(setupStart >= 0 && hatchingStart > setupStart, 'Setup component should exist')
  const setupBody = src.slice(setupStart, hatchingStart)
  const firstEarlyReturn = Math.min(
    setupBody.indexOf('if (hatching) return'),
    setupBody.indexOf("if (mode === 'import')"),
  )
  assert.ok(firstEarlyReturn > 0, 'Setup should have conditional early returns for hatching/import')
  const afterFirstReturn = setupBody.slice(firstEarlyReturn)
  assert.equal(/\buse(?:State|Effect|Memo|Ref|Callback|Store|Lang)\s*\(/.test(afterFirstReturn), false, 'No hook may appear after conditional returns in Setup()')
})

test('desktop/src/loading.html never makes html/body draggable and uses a bounded 32px drag strip (Issue #54)', () => {
  const html = read('desktop/src/loading.html')
  const htmlBodyRule = html.match(/html,\s*body\s*\{[^}]*\}/)?.[0] ?? ''
  assert.ok(htmlBodyRule, 'loading.html should have an html, body CSS rule')
  assert.equal(/(?:^|[;\s])(?:-webkit-)?app-region\s*:\s*drag\b/.test(htmlBodyRule), false, 'html, body must NOT set app-region: drag')
  assert.match(htmlBodyRule, /-webkit-app-region\s*:\s*no-drag\b/, 'html, body must explicitly set -webkit-app-region: no-drag')
  assert.match(htmlBodyRule, /\bapp-region\s*:\s*no-drag\b/, 'html, body must explicitly set app-region: no-drag')

  const stripRule = html.match(/\.drag-strip\s*\{[^}]*\}/)?.[0] ?? ''
  assert.ok(stripRule, 'loading.html should define .drag-strip')
  assert.match(stripRule, /position\s*:\s*fixed\b/)
  assert.match(stripRule, /height\s*:\s*32px\b/)
  assert.match(stripRule, /-webkit-app-region\s*:\s*drag\b/)
  assert.match(html, /<div class="drag-strip"[^>]*><\/div>/, 'loading.html body should render .drag-strip')
})

test('web/src/styles.css explicitly sets no-drag on desktop root/body/#root and interactive header controls (Issue #54)', () => {
  const css = read('web/src/styles.css')
  assert.match(
    css,
    /html\[data-shell="desktop"\],\s*html\[data-shell="desktop"\]\s+body,\s*html\[data-shell="desktop"\]\s+#root\s*\{[^}]*-webkit-app-region\s*:\s*no-drag[^}]*app-region\s*:\s*no-drag[^}]*\}/,
    'styles.css must explicitly declare no-drag on desktop html, body, and #root',
  )
  for (const selector of ['button', 'a', 'input', 'select', 'textarea', 'label', 'summary', '\\[role="button"\\]', '\\[role="tab"\\]']) {
    assert.match(css, new RegExp(`\\.app-drag[^\\n]*${selector}[^\\n]*no-drag`), `.app-drag must exempt ${selector} from dragging`)
  }
  assert.match(css, /\[data-shell="desktop"\][^\n]*\.convos-head[^\n]*drag/, 'desktop headers including .convos-head should remain draggable')
})

test('web/src/App.tsx renders a single root .shell-drag across all phases including Onboarding (Issue #54)', () => {
  const app = read('web/src/App.tsx')
  const matches = app.match(/className="shell-drag app-drag"/g) ?? []
  assert.equal(matches.length, 1, 'shell-drag should be rendered exactly once at the App root, not duplicated in Shell')
  const appFn = app.slice(app.indexOf('export function App()'))
  assert.match(appFn, /className="shell-drag app-drag"/, 'App() should render the root shell-drag strip')
})
