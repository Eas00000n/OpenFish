import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBaseApp } from '../../src/core/app.ts'
import { createTools } from '../../src/tools/index.ts'
import type { App, Approval, Lang, ToolResult } from '../../src/types.ts'

/** An app with tools and a stub agent whose approval answer the test decides. */
export function makeApp(o: { lang?: Lang; answer?: 'allow' | 'deny' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openfish-skills-')))
  const home = path.join(root, 'home')
  const app = createBaseApp(home, { quiet: true }) as App
  app.config.patch({ tools: { workspace: path.join(root, 'ws') } })
  const get = app.config.get.bind(app.config)
  const state = { lang: o.lang ?? ('zh-CN' as Lang), answer: o.answer ?? ('allow' as 'allow' | 'deny') }
  app.config.get = () => ({ ...get(), lang: state.lang }) as ReturnType<typeof get>
  const asked: Omit<Approval, 'id' | 'turnId'>[] = []
  const events: unknown[] = []
  app.bus.on((e) => events.push(e))
  let avatar = '/art/avatars/classic.webp'
  ;(app as any).agent = {
    proactive: async () => [],
    requestApproval: async (a: Omit<Approval, 'id' | 'turnId'>) => (asked.push(a), state.answer),
    context: () => ({ max: app.config.get().context.maxTokens, used: 1000, segment: 1, parts: {}, cacheHitRate: 0, tokensTotal: 0, compactions: 0 }),
    settingsChanged: () => events.push('settingsChanged'),
  }
  ;(app as any).life = {
    profile: () => ({ name: '大肥鱼', species: '鲸鱼', avatar, tagline: '', userName: '主人', bornAt: 0 }),
    setAvatar: (u: string) => ((avatar = u), (app as any).life.profile()),
    knowledge: () => 'normal',
  }
  const tools = createTools(app)
  ;(app as any).tools = tools
  const run = (name: string, args: unknown): Promise<ToolResult> => tools.get(name)!.run(args, { app, turnId: 't1', signal: new AbortController().signal })
  const cleanup = () => {
    tools.stop()
    app.db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
  return { app, tools, run, asked, events, state, root, home, cleanup }
}
