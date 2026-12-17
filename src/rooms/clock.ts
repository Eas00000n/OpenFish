// Time for the rooms: the real one, or a fake one in tests (a simulated week must not take a week).
export interface Clock {
  now(): number
  /** Resolves after ms, or at once when the signal aborts (never rejects). */
  sleep(ms: number, signal?: AbortSignal): Promise<void>
  /** Calls fn every ms until the returned function is called. */
  every(ms: number, fn: () => void): () => void
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((res) => {
      if (signal?.aborted || ms <= 0) return res()
      const done = () => {
        clearTimeout(t)
        signal?.removeEventListener('abort', done)
        res()
      }
      const t = setTimeout(done, ms)
      signal?.addEventListener('abort', done, { once: true })
    }),
  every(ms, fn) {
    const t = setInterval(fn, ms)
    t.unref?.()
    return () => clearInterval(t)
  },
}
