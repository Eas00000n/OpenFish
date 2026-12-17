// Turns key names like 'ArrowDown', 'space', 'cmd+l' into Electron input events.
import { t } from '../../src/i18n/index.ts'
import type { KeyboardInputEvent } from 'electron'

type Mod = NonNullable<KeyboardInputEvent['modifiers']>[number]

const NAMES: Record<string, string> = {
  arrowdown: 'Down', arrowup: 'Up', arrowleft: 'Left', arrowright: 'Right',
  down: 'Down', up: 'Up', left: 'Left', right: 'Right',
  escape: 'Escape', esc: 'Escape', space: 'Space', ' ': 'Space', spacebar: 'Space',
  enter: 'Enter', return: 'Enter', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', del: 'Delete',
  home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', insert: 'Insert',
}
const MODS: Record<string, Mod> = {
  cmd: 'meta', command: 'meta', meta: 'meta', super: 'meta', win: 'meta',
  ctrl: 'control', control: 'control', alt: 'alt', option: 'alt', opt: 'alt', shift: 'shift',
}

export interface Chord { key: string; modifiers: Mod[]; char?: string }

/** 'cmd+shift+a' -> { key: 'A', modifiers: ['meta','shift'] }. On Windows/Linux cmd means ctrl. */
export function parseChord(keys: string, platform = process.platform): Chord {
  const parts = keys.trim().split('+').map((p) => p.trim())
  // 'cmd++' or a bare '+'
  if (keys.trim().endsWith('++') || keys.trim() === '+') parts.splice(parts.length - 2, 2, '+')
  const modifiers: Mod[] = []
  let key = ''
  for (const p of parts) {
    const m = MODS[p.toLowerCase()]
    if (m && p !== parts[parts.length - 1]) {
      const mod = m === 'meta' && platform !== 'darwin' ? 'control' : m
      if (!modifiers.includes(mod)) modifiers.push(mod)
    } else key = p
  }
  if (!key) throw new Error(t('看不懂这个按键：{keys}', { keys }))
  const named = NAMES[key.toLowerCase()]
  if (named) return { key: named, modifiers, char: named === 'Space' ? ' ' : named === 'Enter' ? '\r' : undefined }
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(key)) return { key: key.toUpperCase(), modifiers }
  if ([...key].length === 1) {
    const ch = key
    return { key: ch.length === 1 && /[a-z]/i.test(ch) ? ch.toUpperCase() : ch, modifiers, char: modifiers.some((m) => m !== 'shift') ? undefined : ch }
  }
  throw new Error(t('看不懂这个按键：{keys}', { keys }))
}

export function keyEvents(c: Chord): KeyboardInputEvent[] {
  const ev: KeyboardInputEvent[] = [{ type: 'keyDown', keyCode: c.key, modifiers: c.modifiers }]
  if (c.char !== undefined) ev.push({ type: 'char', keyCode: c.char, modifiers: c.modifiers })
  ev.push({ type: 'keyUp', keyCode: c.key, modifiers: c.modifiers })
  return ev
}
