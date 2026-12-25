// i18n-prompts: Multimodal audio and video perception prompts read by the model.
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { headersFor, resolveActiveProvider, type ActiveProviderTarget } from '../core/llm.ts'
import { flavorOf } from '../core/providers.ts'
import type { App } from '../types.ts'

export const MAX_MEDIA_CLIP_SECONDS = 240
const DEFAULT_GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta'
const DEFAULT_ANALYSIS_TIMEOUT_MS = 60_000
const MIN_MP3_BYTES = 1024
const MAX_MP3_BYTES = 4 * 1024 * 1024

function geminiGenerationConfig(modelId: string, maxOutputTokens = 4096): Record<string, unknown> {
  const cfg: Record<string, unknown> = { temperature: 0.2, maxOutputTokens }
  // Gemini 3/4 default to heavy thinking; cap at LOW to avoid timeouts and wasted tokens on perception notes.
  if (/gemini-[34]/i.test(modelId)) cfg.thinkingConfig = { thinkingLevel: 'LOW' }
  return cfg
}

export interface MediaAnalysisOpts {
  signal?: AbortSignal
  startSeconds?: number
  durationSeconds?: number
  contextHint?: string
  geminiBaseUrl?: string
  openAiBaseUrl?: string
  timeoutMs?: number
}

export interface MediaPerceptionResult {
  text: string
  startSeconds: number
  endSeconds?: number
  clipped: boolean
}

export function parseTimeSeconds(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined
  const s = raw.trim().toLowerCase()
  if (!s) return undefined
  if (/^\d+(?:\.\d+)?s?$/.test(s)) {
    const n = Math.floor(Number(s.replace(/s$/, '')))
    return Number.isFinite(n) && n > 0 ? n : undefined
  }
  const re = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/
  const m = re.exec(s)
  if (!m || (!m[1] && !m[2] && !m[3])) return undefined
  const total = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0)
  return Number.isFinite(total) && total > 0 ? total : undefined
}

export function formatClipTime(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  return `${m}:${String(sec).padStart(2, '0')}`
}

function isOfficialGeminiTarget(target: ActiveProviderTarget, geminiBaseUrl?: string): boolean {
  if (!target.apiKey) return false
  if (geminiBaseUrl) return target.providerId === 'gemini'
  try {
    return new URL(target.baseUrl).hostname.toLowerCase() === 'generativelanguage.googleapis.com'
  } catch {
    return false
  }
}

function supportsOpenAiAudioTarget(target: ActiveProviderTarget, openAiBaseUrl?: string): boolean {
  if (!target.apiKey) return false
  if (!openAiBaseUrl && !target.baseUrl) return false
  if (target.providerId === 'gemini') return true
  if (target.providerId === 'openai' && /audio|gpt-4o|gpt-5|gpt-6/i.test(target.model)) return true
  const flavor = flavorOf(target.providerId)
  return flavor.api !== 'anthropic' && /audio/i.test(target.model)
}

export function canAnalyzeYouTubeWithGemini(app: App, opts?: Pick<MediaAnalysisOpts, 'geminiBaseUrl'>): boolean {
  const target = resolveActiveProvider(app.config.get().provider)
  return isOfficialGeminiTarget(target, opts?.geminiBaseUrl) && !!target.model.replace(/^models\//, '').trim()
}

export function canAnalyzeAudio(app: App, opts?: Pick<MediaAnalysisOpts, 'geminiBaseUrl' | 'openAiBaseUrl'>): boolean {
  const target = resolveActiveProvider(app.config.get().provider)
  return isOfficialGeminiTarget(target, opts?.geminiBaseUrl) || supportsOpenAiAudioTarget(target, opts?.openAiBaseUrl)
}

function computeWindow(startSeconds?: number, durationSeconds?: number): { start: number; end: number; clipped: boolean } {
  const rawStart = startSeconds && startSeconds > 0 ? Math.floor(startSeconds) : 0
  if (durationSeconds && durationSeconds > 0) {
    const dur = Math.ceil(durationSeconds)
    const start = rawStart >= dur ? 0 : rawStart
    const end = Math.max(start + 1, Math.min(dur, start + MAX_MEDIA_CLIP_SECONDS))
    const clipped = start > 0 || dur > end
    return { start, end, clipped }
  }
  const start = rawStart
  const end = start + MAX_MEDIA_CLIP_SECONDS
  return { start, end, clipped: true }
}

function extractGeminiText(data: any): string {
  const parts = data?.candidates?.[0]?.content?.parts
  if (!Array.isArray(parts)) return ''
  return parts
    .filter((p: any) => p && !p.thought && typeof p.text === 'string')
    .map((p: any) => p.text)
    .join('')
    .trim()
}

function extractOpenAiText(data: any): string {
  const content = data?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .filter((p: any) => p && typeof p.text === 'string')
      .map((p: any) => p.text)
      .join('')
      .trim()
  }
  return ''
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])])
}

export async function analyzeYouTubeMedia(
  app: App,
  canonicalUrl: string,
  opts: MediaAnalysisOpts = {},
): Promise<MediaPerceptionResult | null> {
  if (opts.signal?.aborted) return null
  const target = resolveActiveProvider(app.config.get().provider)
  if (!isOfficialGeminiTarget(target, opts.geminiBaseUrl)) return null
  const modelId = target.model.replace(/^models\//, '').trim()
  if (!modelId) return null

  const win = computeWindow(opts.startSeconds, opts.durationSeconds)
  const base = (opts.geminiBaseUrl || DEFAULT_GEMINI_API_BASE).replace(/\/+$/, '')
  const url = `${base}/models/${encodeURIComponent(modelId)}:generateContent`
  const hint = opts.contextHint ? `\n参考标题：${opts.contextHint}` : ''
  const prompt = [
    '请用简体中文在 180～320 字内客观描述这段视频片段的音画内容：',
    '1. 音乐/声音：说明曲风、主要乐器与音色、旋律与节奏速度、整体情绪氛围；若有人声/旁白/歌词，说明声线、语言与听清的主要内容或歌词片段；若无音乐则说明说话/环境声。',
    '2. 视频画面：简要说明是静态封面还是动态 MV/实拍/动画，以及主要画面元素或变化。',
    '只描述你实际听到和看到的内容，不要猜测或编造未出现、未听清的细节。' + hint,
  ].join('\n')

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': target.apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                file_data: { file_uri: canonicalUrl },
                video_metadata: { start_offset: `${win.start}s`, end_offset: `${win.end}s`, fps: 0.5 },
              },
              { text: prompt },
            ],
          },
        ],
        generationConfig: geminiGenerationConfig(modelId, 4096),
      }),
      redirect: 'error',
      signal: combineSignal(opts.signal, opts.timeoutMs ?? DEFAULT_ANALYSIS_TIMEOUT_MS),
    })
    if (!res.ok) {
      app.log('media', `YouTube 音画感知失败（HTTP ${res.status}）`)
      return null
    }
    const json = await res.json()
    const text = extractGeminiText(json)
    if (!text) {
      app.log('media', `YouTube 音画感知返回空文本（finishReason=${String(json?.candidates?.[0]?.finishReason ?? 'unknown')}）`)
      return null
    }
    return { text, startSeconds: win.start, endSeconds: win.end, clipped: win.clipped }
  } catch (e) {
    if (!opts.signal?.aborted) {
      app.log('media', 'YouTube 音画感知异常', (e as Error)?.name || String(e))
    }
    return null
  }
}

export async function transcodeAudioClipToMp3(
  rawBytes: Buffer,
  opts: { startSeconds?: number; maxDurationSeconds?: number; ext?: string; signal?: AbortSignal } = {},
): Promise<Buffer | null> {
  if (!rawBytes.length || opts.signal?.aborted) return null
  const dir = mkdtempSync(join(tmpdir(), 'openfish-audio-'))
  const rawExt = String(opts.ext ?? '.m4s').trim()
  const ext = /^\.[a-z0-9]{1,8}$/i.test(rawExt) ? rawExt.toLowerCase() : '.m4s'
  const inPath = join(dir, `in${ext}`)
  const outPath = join(dir, 'clip.mp3')
  const start = opts.startSeconds && opts.startSeconds > 0 ? Math.floor(opts.startSeconds) : 0
  const maxDur = Math.min(MAX_MEDIA_CLIP_SECONDS, Math.max(1, Math.floor(opts.maxDurationSeconds ?? MAX_MEDIA_CLIP_SECONDS)))
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    ...(start > 0 ? ['-ss', String(start)] : []),
    '-i',
    inPath,
    '-vn',
    '-t',
    String(maxDur),
    '-ac',
    '1',
    '-ar',
    '16000',
    '-b:a',
    '32k',
    outPath,
  ]
  try {
    writeFileSync(inPath, rawBytes)
    const ok = await new Promise<boolean>((resolve) => {
      try {
        execFile('ffmpeg', args, { timeout: 25_000, signal: opts.signal, windowsHide: true }, (err) => resolve(!err))
      } catch {
        resolve(false)
      }
    })
    if (!ok || !existsSync(outPath)) return null
    const size = statSync(outPath).size
    if (size < MIN_MP3_BYTES || size > MAX_MP3_BYTES) return null
    return readFileSync(outPath)
  } catch {
    return null
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}

export async function analyzeAudioBuffer(
  app: App,
  mp3Bytes: Buffer,
  opts: MediaAnalysisOpts = {},
): Promise<MediaPerceptionResult | null> {
  if (!mp3Bytes.length || opts.signal?.aborted) return null
  const target = resolveActiveProvider(app.config.get().provider)
  const useGemini = isOfficialGeminiTarget(target, opts.geminiBaseUrl)
  const useOpenAi = !useGemini && supportsOpenAiAudioTarget(target, opts.openAiBaseUrl)
  if (!useGemini && !useOpenAi) return null

  const win = computeWindow(opts.startSeconds, opts.durationSeconds)
  const hint = opts.contextHint ? `\n参考标题：${opts.contextHint}` : ''
  const prompt = [
    '请用简体中文在 150～280 字内客观描述你听到的这段音频内容：',
    '说明曲风/类型、主要配器与音色、旋律节奏速度、整体情绪氛围；若有人声、演唱或旁白，请描述声线、语言与听清的歌词或说话要点；若为纯环境声/音效也请如实说明。',
    '只描述实际听到的内容，不要编造画面或未听清的细节。' + hint,
  ].join('\n')
  const b64 = mp3Bytes.toString('base64')
  const timeoutMs = opts.timeoutMs ?? DEFAULT_ANALYSIS_TIMEOUT_MS

  if (useGemini) {
    const modelId = target.model.replace(/^models\//, '').trim()
    if (!modelId) return null
    const base = (opts.geminiBaseUrl || DEFAULT_GEMINI_API_BASE).replace(/\/+$/, '')
    const url = `${base}/models/${encodeURIComponent(modelId)}:generateContent`
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': target.apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { inline_data: { mime_type: 'audio/mp3', data: b64 } },
                { text: prompt },
              ],
            },
          ],
          generationConfig: geminiGenerationConfig(modelId, 4096),
        }),
        redirect: 'error',
        signal: combineSignal(opts.signal, timeoutMs),
      })
      if (!res.ok) {
        app.log('media', `音频感知失败（Gemini HTTP ${res.status}）`)
        return null
      }
      const json = await res.json()
      const text = extractGeminiText(json)
      if (!text) {
        app.log('media', `音频感知返回空文本（Gemini finishReason=${String(json?.candidates?.[0]?.finishReason ?? 'unknown')}）`)
        return null
      }
      return { text, startSeconds: win.start, endSeconds: opts.durationSeconds ? win.end : undefined, clipped: win.clipped }
    } catch (e) {
      if (!opts.signal?.aborted) {
        app.log('media', '音频感知异常（Gemini）', (e as Error)?.name || String(e))
      }
      return null
    }
  }

  const flavor = flavorOf(target.providerId)
  const rawBase = (opts.openAiBaseUrl || target.baseUrl).trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  const url = `${rawBase}/chat/completions`
  const tokenField = flavor.maxTokensField === 'max_completion_tokens' ? { max_completion_tokens: 4096 } : { max_tokens: 4096 }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: headersFor(flavor, target.apiKey, target.headers),
      body: JSON.stringify({
        model: target.model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'input_audio', input_audio: { data: b64, format: 'mp3' } },
            ],
          },
        ],
        temperature: 0.2,
        ...tokenField,
      }),
      redirect: 'error',
      signal: combineSignal(opts.signal, timeoutMs),
    })
    if (!res.ok) {
      app.log('media', `音频感知失败（OpenAI 兼容 HTTP ${res.status}）`)
      return null
    }
    const text = extractOpenAiText(await res.json())
    if (!text) return null
    return { text, startSeconds: win.start, endSeconds: opts.durationSeconds ? win.end : undefined, clipped: win.clipped }
  } catch (e) {
    if (!opts.signal?.aborted) {
      app.log('media', '音频感知异常（OpenAI 兼容）', (e as Error)?.name || String(e))
    }
    return null
  }
}
