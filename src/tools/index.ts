import { t } from '../i18n/index.ts'
import type { App, LlmToolDef, Tool, ToolRegistry } from '../types.ts'
import { runCommandTool } from './command.ts'
import { webFetchTool } from './fetch.ts'
import { fileTools } from './files.ts'
import { createGuard } from './guard.ts'
import { miscTools } from './misc.ts'
import { createMcpManager, handleMcpApi, mcpToolName, type McpManager, type McpServerStatus, type McpTestResult, type McpToolInfo } from './mcp.ts'
import { createReminderTable, reminderTools, startReminders, stopReminders } from './reminders.ts'
import { petTools } from './pets.ts'
import { webSearchTool } from './search.ts'
import { selfTools } from './settings.ts'
import { stage2Tools } from './stage2.ts'
import { errText } from './util.ts'

export { startReminders, stopReminders, createMcpManager, handleMcpApi, mcpToolName, type McpManager, type McpServerStatus, type McpTestResult, type McpToolInfo }

export interface ToolsApi extends ToolRegistry {
  unregister(name: string): void
  mcp: McpManager
  /** Starts the reminder clock and enabled MCP servers; main calls it once everything (app.agent) is in place. */
  start(): void
  stop(): void
}

/** Tool errors come back to the model as text, never as exceptions. */
function safe(tool: Tool): Tool {
  return {
    ...tool,
    label(args) {
      try {
        return tool.label(args ?? {})
      } catch {
        return tool.name
      }
    },
    approval: tool.approval
      ? (args, app) => {
          try {
            return tool.approval!(args ?? {}, app)
          } catch (e) {
            return { title: t('想用工具 {name}', { name: tool.name }), detail: errText(e), risk: 'outside' }
          }
        }
      : undefined,
    async run(args, c) {
      if (args == null || typeof args !== 'object' || Array.isArray(args)) return { text: t('参数格式不对，要一个 JSON 对象。'), isError: true }
      if (c.signal.aborted) return { text: t('被叫停了，没有执行。'), isError: true }
      try {
        return await tool.run(args, c)
      } catch (e) {
        c.app.log('tools', `${tool.name} 出错`, errText(e))
        return { text: t('出错了：{message}', { message: errText(e) }), isError: true }
      }
    },
  }
}

export function createTools(app: App): ToolsApi {
  createReminderTable(app)
  const tools = new Map<string, Tool>()
  const disabled = () => new Set(app.config.get().tools.disabled ?? [])
  const mcp = createMcpManager(app)
  const registry: ToolsApi = {
    register(t) {
      tools.set(t.name, safe(t))
    },
    unregister(name) {
      tools.delete(name)
    },
    mcp,
    // the result sits in the cached prefix: sorted, built only from constant strings
    defs(): LlmToolDef[] {
      const off = disabled()
      return [...tools.values()]
        .filter((t) => !off.has(t.name))
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
    },
    get(name) {
      return disabled().has(name) ? undefined : tools.get(name)
    },
    start: () => {
      startReminders(app)
      mcp.start()
    },
    stop: () => {
      mcp.stop()
      stopReminders(app)
    },
  }
  const guard = createGuard(app)
  for (const tool of [...fileTools(app, guard), webSearchTool(app), webFetchTool(app), runCommandTool(app), ...miscTools(app), ...reminderTools(app), ...stage2Tools(app), ...selfTools(app), ...petTools(app)]) registry.register(tool)
  return registry
}
