// Second stage, not registered yet. Planned tools, all behind owner approval and their own rate limits:
// - browser: a real browser window (open, read, click, type) for sites that need scripts or a login.
// - computer_use: screenshots plus mouse/keyboard on the owner's desktop, every session asked first.
// - bilibili: search, watch (subtitles, a few frames), read comments and post a comment with the owner's
//   QR-code login; posting counts as 'public' risk, at most a few comments a day, never the same video twice.
import type { Tool } from '../types.ts'

export type Stage2Name = 'browser' | 'computer_use' | 'bilibili'

export const STAGE2: Record<Stage2Name, Tool | null> = { browser: null, computer_use: null, bilibili: null }
