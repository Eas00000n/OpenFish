import type { AppEvent, Bus } from '../types.ts'

export function createBus(onError?: (e: unknown) => void): Bus {
  const fns = new Set<(e: AppEvent) => void>()
  return {
    emit(e) {
      for (const fn of [...fns]) {
        try {
          fn(e)
        } catch (err) {
          onError?.(err)
        }
      }
    },
    on(fn) {
      fns.add(fn)
      return () => fns.delete(fn)
    },
  }
}
