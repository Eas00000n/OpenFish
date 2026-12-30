import { createHash } from 'node:crypto'
import type { Config } from '../types.ts'
import { headersFor, mergePresetHeaders } from '../core/llm.ts'
import { flavorOf } from '../core/providers.ts'
import { bisect } from './chunks.ts'
import type { EmbeddingProvider } from './search.ts'

/** Retrying subsets will not fix connectivity, authentication or service availability. */
export class EmbeddingServiceError extends Error {}

/** Only a size limit or a rejection tied to the input can improve by splitting a batch. */
async function rejection(res: Response): Promise<'length' | 'input' | 'service'> {
  if (res.status === 413) return 'length'
  if (res.status !== 400 && res.status !== 422) return 'service'
  const body = await res.text()
  let param: string | undefined
  let reason = body
  try {
    const json = JSON.parse(body)
    const error = json?.error ?? (Array.isArray(json?.detail) ? json.detail[0] : json)
    if (error && typeof error === 'object') {
      param = error.param ?? error.loc?.[1]
      reason = [error.code, error.type, error.message, error.msg, error.detail].join(' ')
    }
  } catch { /* Some compatible servers return plain text. */ }
  if (param && !/^input(?:$|\.|\[)/i.test(param)) return 'service'
  if (/context[ _-](?:length|size)|too[ _-](long|many[ _-]tokens)|max(?:imum)?[ _-]?(?:sequence|input|token|length)|exceed.{0,30}(?:limit|token)/i.test(reason)) return 'length'
  if (param || /(?:invalid|bad|empty|malformed)[ _-]?input|\binput\b.{0,25}(?:invalid|empty|must|unsupported)/i.test(reason)) return 'input'
  return 'service'
}

/** Average coordinates before cosine normalization. Do not give shorter recursive branches extra weight. */
export function mean(vectors: Float32Array[]): Float32Array {
  if (vectors.length === 1) return vectors[0]
  const out = new Float64Array(vectors[0].length)
  for (const v of vectors) {
    if (v.length !== out.length) throw new Error('Inconsistent embedding dimensions')
    for (let i = 0; i < out.length; i++) out[i] += v[i]
  }
  return Float32Array.from(out, x => x / vectors.length)
}

export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0
  let dot = 0, aa = 0, bb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    aa += a[i] * a[i]
    bb += b[i] * b[i]
  }
  return aa && bb ? Math.min(1, Math.max(-1, dot / Math.sqrt(aa * bb))) : 0
}

/** Use a saved profile deliberately selected for embeddings, never the current chat key. */
export function configuredEmbedder(p: Config['provider']): EmbeddingProvider | undefined {
  const profile = p.profiles?.find(x => x.id === p.embeddingProfile)
  const model = p.embeddingModel?.trim()
  if (!profile || !model) return
  const { apiKey, providerId } = profile
  const extra = mergePresetHeaders(providerId, profile.headers)
  let url: URL
  try { url = new URL(profile.baseUrl) } catch { return }
  if (!/^https?:$/.test(url.protocol)) return
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|embeddings)$/, '') + '/embeddings'
  // A gateway may route the same model alias differently by tenant or header. Fingerprint
  // stable templates before expanding per-request placeholders. Persist only the digest.
  const route = Object.entries(extra ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()]).sort(([a], [b]) => a.localeCompare(b))
  const query = p.embeddingQueryPrefix ?? ''
  const passage = p.embeddingPassagePrefix ?? ''
  // Only passage inputs are stored. Keep the old fingerprint for unprefixed indexes.
  const identity = [profile.id, providerId, url, model, route, apiKey]
  if (passage) identity.push(passage)
  const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex')

  // Split raw text on overflow so each retried fragment gets exactly one prefix.
  async function request(input: string[], signal: AbortSignal | undefined, prefix: string, beforeRetry?: () => void): Promise<Float32Array[][]> {
    signal?.throwIfAborted()
    const headers = headersFor(flavorOf('openai'), apiKey, extra)
    const bodyText = JSON.stringify({ model, input: prefix ? input.map(text => prefix + text) : input })
    const res = await fetch(url, { method: 'POST', headers, redirect: 'error', signal, body: bodyText })
      .catch(() => { throw new EmbeddingServiceError('Embedding request failed') })
    if (!res.ok) {
      const kind = await rejection(res)
      const retry = (parts: string[]) => {
        signal?.throwIfAborted()
        beforeRetry?.()
        return request(parts, signal, prefix, beforeRetry)
      }
      if (kind === 'length' && input.length > 1) {
        const mid = Math.floor(input.length / 2)
        return [...await retry(input.slice(0, mid)), ...await retry(input.slice(mid))]
      }
      if (kind === 'length' && input[0].length > 8) {
        const parts = bisect(input[0]).map(s => s.trim()).filter(Boolean)
        return [(await retry(parts)).flat()]
      }
      const message = 'Embedding HTTP ' + res.status
      if (kind === 'service') throw new EmbeddingServiceError(message)
      throw new Error(message)
    }
    const body = await res.json() as { data?: { index?: number; embedding?: number[] }[] }
    if (!Array.isArray(body.data) || body.data.length !== input.length) throw new Error('Incomplete embedding response')
    const result: Float32Array[] = []
    for (const [pos, row] of body.data.entries()) {
      const n = row.index ?? pos
      if (!Number.isInteger(n) || n < 0 || n >= input.length || result[n] ||
        !Array.isArray(row.embedding) || !row.embedding.every(Number.isFinite)) throw new Error('Invalid embedding response')
      result[n] = Float32Array.from(row.embedding)
    }
    return result.map(v => [v])
  }

  const etsu = /(?:^|\/)Etsu-Embedding-0\.8B-Memory(?:-GGUF|-Q8_0|-Q4_K_M|-F16)?(?:\.gguf)?$/i.test(model)
  return {
    id,
    // Calibrated with scripts/eval-memory.mjs. Other models have different cosine distributions.
    // Limit the queue on a single-slot server independently of the size of one passage.
    ...(etsu && { minSimilarity: 0.55, minRecallSimilarity: 0.55, maxBatchChars: 510 }),
    embed: async (input, signal, inputType, beforeRetry) =>
      (await request(input, signal, inputType === 'query' ? query : passage, beforeRetry)).map(mean),
  }
}
