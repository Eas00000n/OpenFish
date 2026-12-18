import { t } from '../i18n/index.ts'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import type { App, Tool } from '../types.ts'
import { clip, decodeText, fail, short, str, workspaceDir } from './util.ts'

const MAX_OUT = 20_000
const KEEP_ENV = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|HOMEDRIVE|HOMEPATH|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS)$/i

/** Only harmless variables reach the command: no API keys, tokens or proxies with passwords. */
export function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (KEEP_ENV.test(k) || (/^(https?|all|no)_proxy$/i.test(k) && !v.includes('@'))) env[k] = v // proxies only without passwords
  }
  return { ...env, TERM: 'dumb', NO_COLOR: '1', PAGER: 'cat', GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' }
}

/** Output of a command line, which on Chinese Windows mixes two encodings: cmd and Windows' own programs write GBK into a
 * pipe, node, git, python and the like write UTF-8 (`echo 中文 & node -v`). Each line is read on its own, as UTF-8 when it
 * is valid UTF-8, else as GB18030; decoding everything as GB18030 turned the UTF-8 lines into nonsense (汉字 -> 姹夊瓧). */
export function decodeOutput(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {}
  const out: string[] = []
  for (let start = 0; start < buf.length; ) {
    const nl = buf.indexOf(0x0a, start)
    const end = nl < 0 ? buf.length : nl + 1
    out.push(decodeText(buf.subarray(start, end)))
    start = end
  }
  return out.join('')
}

function killTree(pid: number): void {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
    else process.kill(-pid, 'SIGTERM')
  } catch {}
  if (process.platform !== 'win32') {
    setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
    }, 2000).unref()
  }
}

export function runCommandTool(app: App): Tool {
  return {
    name: 'run_command',
    description: '在工作区里运行一条终端命令，返回输出和退出码。每次都要主人同意。timeout 秒数默认 60，最多 600。' + (process.platform === 'win32' ? '这台电脑是 Windows，命令在 cmd.exe 里跑，不是 bash：用 dir、type、copy 这类命令，路径用反斜杠。' : ''),
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要运行的命令' },
        timeout: { type: 'integer', description: '最多等几秒，默认 60' },
      },
      required: ['command'],
    },
    label: (a) => t('跑命令：{cmd}', { cmd: short(a?.command, 30) }),
    approval(a, app2) {
      if (app2.config.get().tools.approval === 'auto') return null
      return { title: t('想运行一条命令'), detail: str(a?.command) + '\n\n' + t('在这个文件夹里运行：{dir}', { dir: workspaceDir(app2) }), risk: 'command' }
    },
    run(a, c) {
      const command = str(a.command).trim()
      if (!command) return Promise.resolve(fail(t('命令是空的。')))
      const timeout = Math.min(600, Math.max(1, Math.floor(Number(a.timeout) || 60)))
      const cwd = workspaceDir(app)
      const win = process.platform === 'win32'
      const shell = win ? process.env.ComSpec || 'cmd.exe' : fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'
      const started = Date.now()
      return new Promise((resolve) => {
        // Windows: cmd writes in the system's ANSI code page when its output is a pipe (GBK on Chinese Windows, which
        // decodeOutput reads, line by line next to other programs' UTF-8); there is no console here, so `chcp 65001`
        // cannot change that.
        const child = spawn(shell, win ? ['/d', '/s', '/c', command] : ['-c', command], {
          cwd, env: cleanEnv(), detached: !win, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: win,
        })
        const chunks: Buffer[] = []
        let size = 0, killedBy = ''
        const take = (b: Buffer) => {
          size += b.length
          if (size <= 2 * 1024 * 1024) chunks.push(b)
        }
        child.stdout.on('data', take)
        child.stderr.on('data', take)
        const stop = (why: string) => {
          if (killedBy || child.exitCode !== null) return
          killedBy = why
          if (child.pid) killTree(child.pid)
        }
        const timer = setTimeout(() => stop(t('超过 {n} 秒，停掉了', { n: timeout })), timeout * 1000)
        const onAbort = () => stop(t('被叫停了'))
        c.signal.addEventListener('abort', onAbort, { once: true })
        let finished = false
        const done = (code: number | null, err?: Error) => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          c.signal.removeEventListener('abort', onAbort)
          if (child.pid && !win) killTree(child.pid) // leftovers in the group (background jobs) go too
          const out = clip(decodeOutput(Buffer.concat(chunks)).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim(), MAX_OUT)
          const secs = ((Date.now() - started) / 1000).toFixed(1)
          const status = err ? t('没跑起来：{msg}', { msg: err.message }) : killedBy || t('退出码 {code}', { code: String(code) })
          resolve({
            text: `$ ${command}\n` + t('（{status}，用时 {secs} 秒）', { status, secs }) + '\n' + (out || t('（没有输出）')),
            isError: !!err || !!killedBy || code !== 0,
            summary: killedBy || (code === 0 ? t('跑完了') : t('退出码 {code}', { code: String(code) })),
          })
        }
        child.on('error', (e) => done(null, e))
        child.on('close', (code) => done(code))
      })
    },
  }
}
