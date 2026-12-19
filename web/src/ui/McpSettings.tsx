import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, mobileFetch, type McpServerConfig } from '../api.ts'
import { errText, setPet, toast, useStore } from '../store.ts'
import { Icon } from '../icons.tsx'
import { t } from '../i18n.ts'
import { Dialog } from './Viewer.tsx'
import { HeadersEditor, kvRowsToRecord, recordToKvRows, type KvRow } from './ModelSetup.tsx'
import './model.css'

const ENV_SECRET_RE = /auth|token|key|secret|cookie|password|passwd|pwd/i

export interface McpToolItem {
  name: string
  regName: string
  description: string
}

export interface McpServerItem {
  id: string
  name: string
  transport: 'stdio' | 'http'
  enabled: boolean
  state: 'off' | 'connecting' | 'ok' | 'error'
  error?: string
  tools: McpToolItem[]
  config: McpServerConfig
}

export interface McpTestResponse {
  ok: boolean
  message: string
  tools: McpToolItem[]
}

async function mcpReq<T>(method: string, sub = '', body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await mobileFetch('/api/mcp' + (sub ? '/' + sub : ''), {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new Error(t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了'))
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(data?.error || t('出错了（{status}）', { status: res.status }))
  return data as T
}

function Section({ id, title, desc, children }: { id: string; title: string; desc?: string; children: ReactNode }) {
  return (
    <section className="set-section" id={id} aria-labelledby={id + '-h'}>
      <h2 id={id + '-h'} tabIndex={-1}>{title}</h2>
      {desc && <p className="set-desc">{desc}</p>}
      {children}
    </section>
  )
}

/** Standalone Settings section (`id="s-mcp"`), ready to place in `Settings.tsx`. */
export function McpSection() {
  return (
    <Section
      id="s-mcp"
      title={t('MCP 工具服务')}
      desc={t('连接外部 MCP（Model Context Protocol）服务，让她能用更多现成工具。支持本地命令行（stdio）和远程 Streamable HTTP 两种方式。')}
    >
      <McpSettings />
    </Section>
  )
}

/** Inner MCP management UI (add, edit, toggle, test, delete stdio & HTTP MCP servers). */
export function McpSettings() {
  const petId = useStore(s => s.petId)
  const configServers = useStore(s => s.config?.tools.mcpServers)
  const [servers, setServers] = useState<McpServerItem[] | null>(null)
  const [err, setErr] = useState('')
  const [editing, setEditing] = useState<McpServerConfig | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [confirmDel, setConfirmDel] = useState<McpServerItem | null>(null)
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({})
  const [cardTest, setCardTest] = useState<Record<string, McpTestResponse>>({})

  const load = async () => {
    try {
      const r = await mcpReq<{ servers: McpServerItem[] }>('GET')
      setServers(r.servers ?? [])
      setErr('')
    } catch (e) {
      setErr(errText(e))
    }
  }

  const syncStoreConfig = async () => {
    try {
      const c = await api.settings(petId)
      setPet(petId, { config: c })
    } catch { /* next boot refreshes */ }
  }

  useEffect(() => { void load() }, [configServers?.length])

  const toggleEnabled = async (s: McpServerItem, enabled: boolean) => {
    setBusyId(s.id)
    try {
      const r = await mcpReq<{ servers: McpServerItem[] }>('PATCH', encodeURIComponent(s.id), { enabled })
      setServers(r.servers)
      void syncStoreConfig()
    } catch (e) {
      toast(errText(e), 'error')
    }
    setBusyId('')
  }

  const testExisting = async (s: McpServerItem) => {
    setBusyId('test:' + s.id)
    try {
      const r = await mcpReq<McpTestResponse>('POST', 'test', s.config)
      setCardTest(prev => ({ ...prev, [s.id]: r }))
    } catch (e) {
      setCardTest(prev => ({ ...prev, [s.id]: { ok: false, message: errText(e), tools: [] } }))
    }
    setBusyId('')
  }

  const reloadAll = async () => {
    setBusyId('reload')
    try {
      const r = await mcpReq<{ servers: McpServerItem[] }>('POST', 'reload', {})
      setServers(r.servers)
      toast(t('已重新连接 MCP 服务'))
    } catch (e) {
      toast(errText(e), 'error')
    }
    setBusyId('')
  }

  const removeServer = async (s: McpServerItem) => {
    setConfirmDel(null)
    setBusyId(s.id)
    try {
      const r = await mcpReq<{ servers: McpServerItem[] }>('DELETE', encodeURIComponent(s.id))
      setServers(r.servers)
      void syncStoreConfig()
      toast(t('删掉了'))
    } catch (e) {
      toast(errText(e), 'error')
    }
    setBusyId('')
  }

  const startAdd = () => {
    setIsNew(true)
    setEditing({ id: '', name: '', transport: 'stdio', command: '', args: [], enabled: true })
  }

  const statusText = (s: McpServerItem) => {
    if (!s.enabled || s.state === 'off') return t('已关闭')
    if (s.state === 'connecting') return t('正在连接…')
    if (s.state === 'ok') return t('已连接 · {n} 个工具', { n: s.tools.length })
    return t('连接失败：{why}', { why: s.error || t('请检查配置') })
  }

  const dotClass = (s: McpServerItem) =>
    !s.enabled || s.state === 'off' ? 'off' : s.state === 'ok' ? 'ok' : s.state === 'connecting' ? 'busy' : 'bad'

  return (
    <div className="fields">
      {err && <p className="state error" role="alert">{err}</p>}
      {!servers && !err && <div className="state" role="status"><span className="spinner" />{t('读取中…')}</div>}

      {servers && servers.length === 0 && !editing && (
        <p className="hint">{t('还没有添加任何 MCP 服务。点下面的按钮可以加一个本地或远程工具服务。')}</p>
      )}

      {servers && servers.length > 0 && (
        <div className="mcp-list">
          {servers.map(s => {
            const summary = s.transport === 'stdio'
              ? [s.config.command, ...(s.config.args ?? [])].filter(Boolean).join(' ')
              : (s.config.url ?? '')
            const tRes = cardTest[s.id]
            const openTools = !!expandedTools[s.id]
            return (
              <div key={s.id} className="mcp-card">
                <div className="mcp-head">
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="mcp-title">
                      <b>{s.name}</b>
                      <span className="tag">{s.transport === 'stdio' ? 'stdio' : 'HTTP'}</span>
                      <span className="mcp-status" role="status">
                        <i className={'mcp-dot ' + dotClass(s)} aria-hidden="true" />
                        <span>{statusText(s)}</span>
                      </span>
                    </div>
                    <p className="mcp-sub">{summary}</p>
                  </div>
                  <label className="toggle-row" style={{ padding: 0, margin: 0 }}>
                    <span className="sr-only">{t('启用 {name}', { name: s.name })}</span>
                    <input type="checkbox" role="switch" checked={s.enabled} disabled={busyId === s.id}
                      onChange={e => void toggleEnabled(s, e.target.checked)} />
                    <span className="switch" aria-hidden="true" />
                  </label>
                </div>

                {tRes && (
                  <div className={'test-result ' + (tRes.ok ? 'ok' : 'bad')} role="status">
                    <Icon name={tRes.ok ? 'check' : 'alert'} size={18} />
                    <span><b>{tRes.ok ? t('能用') : t('没连上')}</b>{tRes.message}</span>
                  </div>
                )}

                {s.tools.length > 0 && openTools && (
                  <ul className="mcp-tools">
                    {s.tools.map(tool => (
                      <li key={tool.regName}>
                        <code>{tool.name}</code>
                        {tool.description && <span className="hint">{tool.description}</span>}
                      </li>
                    ))}
                  </ul>
                )}

                <div className="row-actions">
                  {s.tools.length > 0 && (
                    <button type="button" className="link-btn" onClick={() => setExpandedTools(p => ({ ...p, [s.id]: !openTools }))}>
                      {openTools ? t('收起工具列表') : t('查看 {n} 个工具', { n: s.tools.length })}
                    </button>
                  )}
                  <span className="grow" />
                  <button type="button" className="btn small" disabled={!!busyId} onClick={() => void testExisting(s)}>
                    {busyId === 'test:' + s.id ? t('正在试…') : t('测试')}
                  </button>
                  <button type="button" className="btn small" disabled={!!busyId} onClick={() => { setIsNew(false); setEditing(s.config) }}>
                    {t('编辑')}
                  </button>
                  <button type="button" className="btn small ghost" disabled={!!busyId} onClick={() => setConfirmDel(s)} aria-label={t('删除 MCP 服务')}>
                    <Icon name="trash" size={15} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {!editing && (
        <div className="row-actions">
          <button type="button" className="btn" onClick={startAdd}><Icon name="plus" size={16} />{t('添加 MCP 服务')}</button>
          {servers && servers.length > 0 && (
            <button type="button" className="btn ghost" disabled={busyId === 'reload'} onClick={() => void reloadAll()}>
              <Icon name="retry" size={16} />{busyId === 'reload' ? t('重连中…') : t('重新连接')}
            </button>
          )}
        </div>
      )}

      {editing && (
        <McpServerForm
          initial={editing}
          isNew={isNew}
          onCancel={() => setEditing(null)}
          onSaved={nextList => {
            setServers(nextList)
            setEditing(null)
            void syncStoreConfig()
          }}
        />
      )}

      <small className="hint">{t('安全提示：调用 MCP 工具前，会像运行外部命令一样先弹确认卡片让你点允许（如果「动你电脑上的东西之前」选了「不用问」，则会直接调用）。')}</small>

      {confirmDel && (
        <Dialog title={t('删除 MCP 服务「{name}」？', { name: confirmDel.name })} onClose={() => setConfirmDel(null)} actions={<>
          <button type="button" className="btn danger" onClick={() => void removeServer(confirmDel)}>{t('删掉')}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setConfirmDel(null)}>{t('先不了')}</button>
        </>}>
          <p>{t('删掉以后，她就不能再用这个服务提供的工具了。')}</p>
        </Dialog>
      )}
    </div>
  )
}

function McpServerForm({
  initial, isNew, onCancel, onSaved,
}: {
  initial: McpServerConfig
  isNew: boolean
  onCancel: () => void
  onSaved: (servers: McpServerItem[]) => void
}) {
  const [name, setName] = useState(initial.name)
  const [transport, setTransport] = useState<'stdio' | 'http'>(initial.transport)
  const [command, setCommand] = useState(initial.command ?? '')
  const [argsText, setArgsText] = useState((initial.args ?? []).join('\n'))
  const [cwd, setCwd] = useState(initial.cwd ?? '')
  const [envRows, setEnvRows] = useState<KvRow[]>(() => recordToKvRows(initial.env))
  const [url, setUrl] = useState(initial.url ?? '')
  const [headerRows, setHeaderRows] = useState<KvRow[]>(() => recordToKvRows(initial.headers))
  const [testRes, setTestRes] = useState<McpTestResponse | null>(null)
  const [busy, setBusy] = useState<'' | 'test' | 'save'>('')
  const initStdioAdv = useRef(!!initial.cwd || Object.keys(initial.env ?? {}).length > 0).current
  const initHttpAdv = useRef(Object.keys(initial.headers ?? {}).length > 0).current

  const envRec = useMemo(() => kvRowsToRecord(envRows), [envRows])
  const headerRec = useMemo(() => kvRowsToRecord(headerRows), [headerRows])

  const buildPayload = (): McpServerConfig => {
    const args = argsText.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    return transport === 'stdio'
      ? {
          id: initial.id,
          name: name.trim(),
          transport: 'stdio',
          enabled: initial.enabled ?? true,
          command: command.trim(),
          ...(args.length ? { args } : { args: [] }),
          ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
          ...(Object.keys(envRec).length ? { env: envRec } : {}),
        }
      : {
          id: initial.id,
          name: name.trim(),
          transport: 'http',
          enabled: initial.enabled ?? true,
          url: url.trim(),
          ...(Object.keys(headerRec).length ? { headers: headerRec } : {}),
        }
  }

  const canSubmit = !!name.trim() && (transport === 'stdio' ? !!command.trim() : !!url.trim())

  const doTest = async () => {
    setBusy('test'); setTestRes(null)
    try {
      setTestRes(await mcpReq<McpTestResponse>('POST', 'test', buildPayload()))
    } catch (e) {
      setTestRes({ ok: false, message: errText(e), tools: [] })
    }
    setBusy('')
  }

  const doSave = async () => {
    setBusy('save')
    try {
      const payload = buildPayload()
      const r = isNew
        ? await mcpReq<{ servers: McpServerItem[] }>('POST', '', payload)
        : await mcpReq<{ servers: McpServerItem[] }>('PUT', encodeURIComponent(initial.id), payload)
      toast(t('保存好了'))
      onSaved(r.servers)
    } catch (e) {
      toast(errText(e), 'error')
    }
    setBusy('')
  }

  return (
    <div className="mcp-form">
      <label className="field">
        <span className="field-label">{t('MCP 服务名称')}</span>
        <input value={name} onChange={e => setName(e.target.value)} placeholder={t('比如 Filesystem、GitHub、Fetch')} />
      </label>

      <fieldset className="field">
        <legend className="field-label">{t('连接方式')}</legend>
        <div className="choice-grid two">
          <label className={'choice' + (transport === 'stdio' ? ' on' : '')}>
            <input type="radio" name="mcp-transport" checked={transport === 'stdio'} onChange={() => { setTransport('stdio'); setTestRes(null) }} />
            <span className="choice-title">{t('本地命令 (stdio)')}</span>
            <span className="choice-desc">{t('在本机启动进程，比如 npx、uvx、node')}</span>
          </label>
          <label className={'choice' + (transport === 'http' ? ' on' : '')}>
            <input type="radio" name="mcp-transport" checked={transport === 'http'} onChange={() => { setTransport('http'); setTestRes(null) }} />
            <span className="choice-title">{t('远程接口 (HTTP)')}</span>
            <span className="choice-desc">{t('连接 Streamable HTTP 地址')}</span>
          </label>
        </div>
      </fieldset>

      {transport === 'stdio' ? (
        <>
          <label className="field">
            <span className="field-label">{t('启动命令')}</span>
            <input value={command} onChange={e => { setCommand(e.target.value); setTestRes(null) }} spellCheck={false} placeholder={t('比如 npx 或 uvx 或 node')} />
          </label>
          <label className="field">
            <span className="field-label">{t('命令参数')}<small>{t('每行一个参数，没有可留空')}</small></span>
            <textarea rows={3} value={argsText} onChange={e => { setArgsText(e.target.value); setTestRes(null) }} spellCheck={false}
              placeholder={'-y\n@modelcontextprotocol/server-memory'} />
          </label>
          <details className="adv" open={initStdioAdv || undefined}>
            <summary>{t('工作目录与环境变量（可选）')}</summary>
            <label className="field">
              <span className="field-label">{t('工作目录')}</span>
              <input value={cwd} onChange={e => setCwd(e.target.value)} spellCheck={false} placeholder={t('留空默认用她的工作文件夹')} />
            </label>
            <div className="field" style={{ marginTop: 8 }}>
              <span className="field-label">{t('环境变量')}</span>
              <HeadersEditor
                rows={envRows}
                onChange={r => { setEnvRows(r); setTestRes(null) }}
                addLabel={t('添加环境变量')}
                keyPlaceholder="API_TOKEN"
                valuePlaceholder={t('填环境变量的值')}
                hint={t('只会传给这一个 MCP 进程；名字含 TOKEN / KEY / SECRET 的值会自动打码保存。')}
                secretPattern={ENV_SECRET_RE}
              />
            </div>
          </details>
        </>
      ) : (
        <>
          <label className="field">
            <span className="field-label">{t('服务地址')}</span>
            <input value={url} onChange={e => { setUrl(e.target.value); setTestRes(null) }} spellCheck={false} placeholder="https://example.com/mcp" />
          </label>
          <details className="adv" open={initHttpAdv || undefined}>
            <summary>{t('自定义请求头（可选）')}</summary>
            <HeadersEditor rows={headerRows} onChange={r => { setHeaderRows(r); setTestRes(null) }} />
          </details>
        </>
      )}

      {testRes && (
        <div className={'test-result ' + (testRes.ok ? 'ok' : 'bad')} role="status">
          <Icon name={testRes.ok ? 'check' : 'alert'} size={18} />
          <span><b>{testRes.ok ? t('能用') : t('没连上')}</b>{testRes.message}</span>
        </div>
      )}

      <div className="row-actions">
        <button type="button" className="btn ghost small" disabled={!!busy} onClick={onCancel}>{t('取消')}</button>
        <span className="grow" />
        <button type="button" className="btn small" disabled={!!busy || !canSubmit} onClick={() => void doTest()}>
          {busy === 'test' ? t('正在试…') : t('测试连接')}
        </button>
        <button type="button" className="btn primary small" disabled={!!busy || !canSubmit} onClick={() => void doSave()}>
          {busy === 'save' ? t('保存中…') : t('保存')}
        </button>
      </div>
    </div>
  )
}
