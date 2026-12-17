// Dev only: writes ../t2s.ts, the Traditional -> Simplified character table memory search uses.
//   node src/memory/gen/t2s.ts
// Only characters outside GB2312 are mapped, so text already in Simplified Chinese is never changed; EXTRA are the few
// GB2312 characters that Simplified text practically never uses but Traditional text uses all the time.
import * as OpenCC from 'opencc-js'
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const t2s = OpenCC.Converter({ from: 'tw', to: 'cn' })
const gbk = new TextDecoder('gbk')
const gb2312 = new Set<string>()
for (let a = 0xb0; a <= 0xf7; a++) for (let b = 0xa1; b <= 0xfe; b++) gb2312.add(gbk.decode(new Uint8Array([a, b])))
const EXTRA = ['後后', '於于', '夥伙', '菸烟', '徵征', '摺折'] // i18n-ok: character pairs
const from: string[] = EXTRA.map(p => p[0]), to: string[] = EXTRA.map(p => p[1])
for (let c = 0x4e00; c <= 0x9fff; c++) {
  const ch = String.fromCodePoint(c)
  if (gb2312.has(ch)) continue
  const s = t2s(ch)
  if (s !== ch && [...s].length === 1 && gb2312.has(s)) { from.push(ch); to.push(s) }
}
const out = `// i18n-prompts: generated data (Traditional -> Simplified characters), made by gen/t2s.ts; not user-visible text.
export const T_CHARS = ${JSON.stringify(from.join(''))}
export const S_CHARS = ${JSON.stringify(to.join(''))}
`
writeFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../t2s.ts'), out)
console.log(from.length, 'characters')
