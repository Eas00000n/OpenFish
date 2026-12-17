import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBaseApp } from '../../src/core/app.ts'
import { createTools } from '../../src/tools/index.ts'
import type { App, ToolResult } from '../../src/types.ts'

export function makeApp(opts: { approval?: 'ask' | 'auto' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openfish-tools-')))
  const home = path.join(root, 'home')
  const ws = path.join(root, 'ws')
  const app = createBaseApp(home, { quiet: true })
  app.config.patch({ tools: { workspace: ws, approval: opts.approval ?? 'ask' }, ui: { language: 'zh-CN' } })
  const proactive: string[] = []
  ;(app as any).agent = { proactive: async (s: string) => (proactive.push(s), []) }
  const tools = createTools(app)
  ;(app as any).tools = tools
  const run = (name: string, args: unknown, signal = new AbortController().signal): Promise<ToolResult> =>
    tools.get(name)!.run(args, { app, turnId: 't1', signal })
  const ask = (name: string, args: unknown) => tools.get(name)!.approval?.(args, app) ?? null
  const cleanup = () => {
    tools.stop()
    app.db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
  return { app: app as App, tools, run, ask, root, home, ws, proactive, cleanup }
}
