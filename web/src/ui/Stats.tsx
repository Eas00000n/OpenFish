// 统计: how many tokens each pet used, per day, split into cache hit / cache miss / output (SPEC4 §9).
// No chart library: the bars are SVG and CSS in the app's own look. Hover or tap a day for its numbers; the exact
// numbers are also in a table. Colours always come with a name (legend, tooltip, table) and the "provider didn't say"
// part is hatched, so nothing relies on colour alone.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { TokenCounts, TokenDay, TokenKind, TokenPetStats, TokenStats } from '../../../src/types.ts'
import { ApiError } from '../api.ts'
import { fmtCompact, fmtNumber, t, tk, uiLang } from '../i18n.ts'
import { errText } from '../store.ts'
import { isUrl, petName } from '../util.ts'
import './stats.css'

type Range = 1 | 7 | 30 | 0
type Part = 'hit' | 'miss' | 'unknown' | 'output'
const PARTS: Part[] = ['hit', 'miss', 'unknown', 'output']
const PART_NAME: Record<Part, string> = { hit: tk('命中缓存'), miss: tk('没命中'), unknown: tk('没说命中没'), output: tk('输出') }
const partName = (p: Part) => t(PART_NAME[p])
const KIND_NAME: Record<TokenKind, string> = { chat: tk('聊天'), group: tk('群聊'), memory: tk('记东西'), tidy: tk('整理旧对话'), activity: tk('刷抖音、用电脑'), other: tk('其他') }

const sum = (c: TokenCounts) => c.hit + c.miss + c.unknown + c.output
const zero = (): TokenCounts => ({ calls: 0, hit: 0, miss: 0, unknown: 0, output: 0, reasoning: 0 })
const big = (n: number) => fmtCompact(n)
/** The headline: one more digit than the rest (1.03亿, 12.35M). */
const hero = (n: number) => n < 10_000 ? fmtNumber(n) : new Intl.NumberFormat(loc(), { notation: 'compact', maximumFractionDigits: 2 }).format(n)
const full = (n: number) => fmtNumber(n)
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0)
const pctText = (a: number, b: number) => {
  if (!b || !a) return '0%'
  const p = (a / b) * 100
  return p < 1 ? '<1%' : `${Math.round(p)}%`
}
const loc = () => (uiLang() === 'en' ? 'en-US' : uiLang())
const dateOf = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd, 12) }
const fmtDay = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(loc(), o).format(dateOf(d))
const longDay = (d: string, today: string) => (d === today ? t('今天') : fmtDay(d, { month: 'long', day: 'numeric', weekday: 'short' }))

async function load(days: Range): Promise<TokenStats> {
  let res: Response
  try {
    res = await fetch(`/api/stats/tokens?days=${days}`, { credentials: 'same-origin' })
  } catch {
    throw new ApiError(0, t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了'))
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data?.error || t('出错了（{status}）', { status: res.status }))
  return data as TokenStats
}

/** One bar per day, or per week / month when "all" is long. */
interface Bucket extends TokenCounts { key: string; label: string; long: string; today: boolean }
function buckets(days: TokenDay[], today: string): Bucket[] {
  const per = days.length > 400 ? 'month' : days.length > 62 ? 'week' : 'day'
  const out: Bucket[] = []
  for (const d of days) {
    let key = d.day
    if (per === 'month') key = d.day.slice(0, 7)
    else if (per === 'week') {
      const dt = dateOf(d.day)
      dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7)) // Monday
      key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    }
    let b = out[out.length - 1]
    if (!b || b.key !== key) {
      const label = per === 'month' ? fmtDay(key + '-01', { month: 'short' })
        : days.length <= 7 ? (d.day === today ? t('今天') : fmtDay(d.day, { weekday: 'short' }))
        : fmtDay(key, { month: 'numeric', day: 'numeric' })
      const long = per === 'month' ? fmtDay(key + '-01', { year: 'numeric', month: 'long' })
        : per === 'week' ? t('{date} 那一周', { date: fmtDay(key, { month: 'long', day: 'numeric' }) })
        : longDay(d.day, today)
      out.push((b = { key, label, long, today: false, ...zero() }))
    }
    b.calls += d.calls; b.hit += d.hit; b.miss += d.miss; b.unknown += d.unknown; b.output += d.output; b.reasoning += d.reasoning
    if (d.day === today) b.today = true
  }
  return out
}
/** 0, step, 2·step… covering max with three or four clean steps. */
function ticks(max: number): number[] {
  if (max <= 0) return [0]
  const raw = max / 3, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag
  const out = []
  for (let v = 0; v < max + step * 0.999; v += step) out.push(v)
  return out
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

function Hatch() {
  return (
    <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
      <defs>
        <pattern id="st-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" className="st-fill-unknown" />
          <line x1="0" y1="0" x2="0" y2="6" className="st-hatch-line" strokeWidth="2.2" />
        </pattern>
      </defs>
    </svg>
  )
}
const fillOf = (p: Part) => (p === 'unknown' ? 'url(#st-hatch)' : undefined)

function Swatch({ part }: { part: Part }) {
  return <span className={'st-sw st-sw-' + part} aria-hidden="true" />
}

// ---------- the whole, split into parts ----------
function Split({ c, show }: { c: TokenCounts; show: Part[] }) {
  const total = sum(c)
  return (
    <div className="st-split">
      <div className="st-split-bar" role="img" aria-label={show.map(p => t('{name} {n}（{p}）', { name: partName(p), n: full(c[p]), p: pctText(c[p], total) })).join(t('，'))}>
        {show.filter(p => c[p] > 0).map(p => (
          <span key={p} className={'st-seg st-sw-' + p} style={{ flexGrow: c[p] }}>
            {c[p] / total >= 0.12 && <span className="st-seg-label">{pctText(c[p], total)}</span>}
          </span>
        ))}
      </div>
      <ul className="st-legend">
        {show.map(p => (
          <li key={p}>
            <Swatch part={p} />
            <span className="st-legend-name">{partName(p)}</span>
            <span className="st-legend-num num" title={t('{n} token', { n: full(c[p]) })}>{big(c[p])}</span>
            {p === 'output' && c.reasoning > 0 && <span className="st-legend-sub">{t('其中思考 {n}', { n: big(c.reasoning) })}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

// ---------- one bar per day ----------
function DayChart({ list, today, show, title }: { list: Bucket[]; today: string; show: Part[]; title: string }) {
  const [ref, W] = useWidth<HTMLDivElement>()
  const [at, setAt] = useState<number | null>(null)
  const [pinned, setPinned] = useState(false)
  const phone = W > 0 && W < 520
  const H = phone ? 180 : 220
  const max = Math.max(0, ...list.map(b => show.reduce((a, p) => a + b[p], 0)))
  const ys = ticks(max)
  const top = ys[ys.length - 1] || 1
  const left = Math.max(36, Math.min(64, 12 + Math.max(...ys.map(v => big(v).length)) * 7.2)), right = 6, upper = 10, lower = 24
  const plotW = Math.max(10, W - left - right), plotH = H - upper - lower
  const band = plotW / Math.max(1, list.length)
  const bw = Math.max(2, Math.min(24, band * 0.68))
  const y = (v: number) => upper + plotH - (v / top) * plotH
  const every = Math.max(1, Math.ceil(list.length / (phone ? 5 : 8)))
  const showLabel = (i: number) => list.length <= (phone ? 7 : 14) || i === list.length - 1 || ((list.length - 1 - i) % every === 0 && list.length - 1 - i >= every * 0.6)

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
    const i = Math.floor((e.clientX - r.left - left) / band)
    return i >= 0 && i < list.length ? i : null
  }
  const key = (e: KeyboardEvent) => {
    if (!list.length) return
    const cur = at ?? list.length - 1
    const next = e.key === 'ArrowLeft' ? Math.max(0, cur - 1) : e.key === 'ArrowRight' ? Math.min(list.length - 1, cur + 1) : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : e.key === 'Escape' ? null : cur
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(e.key)) { e.preventDefault(); setAt(next); setPinned(next !== null) }
  }
  const b = at !== null ? list[at] : null
  const tip = b ? [b.long, ...show.map(p => `${partName(p)} ${full(b[p])}`), t('合计 {n}', { n: full(show.reduce((a, p) => a + b[p], 0)) })] : []
  const tipX = at !== null ? left + band * at + band / 2 : 0

  return (
    <div className="st-chart" ref={ref}>
      {W > 0 && (
        <svg width={W} height={H} tabIndex={0} role="group" aria-label={t('{title}：每天一根柱子，左右方向键一天一天看', { title })} className="st-svg"
          onPointerMove={e => { if (!pinned && e.pointerType === 'mouse') setAt(pick(e)) }}
          onPointerLeave={e => { if (!pinned && e.pointerType === 'mouse') setAt(null) }}
          onPointerDown={e => { const i = pick(e); if (i === null || (pinned && i === at)) { setPinned(false); setAt(null) } else { setAt(i); setPinned(true) } }}
          onKeyDown={key} onBlur={() => { if (pinned) { setPinned(false); setAt(null) } }}>
          {ys.map(v => (
            <g key={v}>
              <line x1={left} x2={W - right} y1={y(v)} y2={y(v)} className={v === 0 ? 'st-base' : 'st-grid'} />
              <text x={left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="st-tick num">{big(v)}</text>
            </g>
          ))}
          {list.map((d, i) => {
            const x = left + band * i + (band - bw) / 2
            let base = y(0)
            const segs = show.filter(p => d[p] > 0)
            const last = segs[segs.length - 1]
            return (
              <g key={d.key} className={'st-bar' + (at === i ? ' on' : '') + (at !== null && at !== i ? ' dim' : '')}>
                {segs.map(p => {
                  const h = (d[p] / top) * plotH
                  const gap = p === last ? 0 : Math.min(2, h / 2)
                  const yy = base - h
                  base = yy
                  const hh = Math.max(0.5, h - gap)
                  const r = p === last ? Math.min(4, hh, bw / 2) : 0
                  const path = r > 0
                    ? `M${x},${yy + hh + gap}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + bw - r}Q${x + bw},${yy} ${x + bw},${yy + r}V${yy + hh + gap}Z`
                    : `M${x},${yy + gap}h${bw}v${hh}h${-bw}Z`
                  return <path key={p} d={path} className={'st-fill-' + p} fill={fillOf(p)} />
                })}
                {showLabel(i) && <text x={Math.min(W - right, Math.max(left, x + bw / 2))} y={H - 6} textAnchor={x + bw / 2 + 20 > W - right ? 'end' : x + bw / 2 - 20 < left ? 'start' : 'middle'} className={'st-xlabel' + (d.today ? ' today' : '')}>{d.label}</text>}
              </g>
            )
          })}
        </svg>
      )}
      {b && (
        <div className="st-tip" role="presentation" style={{ left: Math.max(8, Math.min(W - 8, tipX)) }} data-side={tipX > W / 2 ? 'left' : 'right'}>
          <strong>{b.long}</strong>
          {show.map(p => <span key={p} className="st-tip-row"><Swatch part={p} />{partName(p)}<b className="num">{full(b[p])}</b></span>)}
          <span className="st-tip-row st-tip-total">{t('合计')}<b className="num">{full(show.reduce((a, p) => a + b[p], 0))}</b></span>
        </div>
      )}
      <p className="sr-only" aria-live="polite">{tip.join(t('，'))}</p>
    </div>
  )
}

function DayTable({ days, today, show }: { days: TokenDay[]; today: string; show: Part[] }) {
  const rows = days.filter(d => d.calls > 0).slice().reverse()
  return (
    <details className="st-table-wrap">
      <summary>{t('看每天的具体数字')}</summary>
      {rows.length ? (
        <div className="st-table-scroll">
          <table className="st-table">
            <thead><tr><th scope="col">{t('日期')}</th>{show.map(p => <th key={p} scope="col">{partName(p)}</th>)}<th scope="col">{t('合计')}</th><th scope="col">{t('调用')}</th></tr></thead>
            <tbody>
              {rows.map(d => (
                <tr key={d.day}>
                  <th scope="row">{longDay(d.day, today)}</th>
                  {show.map(p => <td key={p} className="num">{full(d[p])}</td>)}
                  <td className="num">{full(show.reduce((a, p) => a + d[p], 0))}</td>
                  <td className="num">{full(d.calls)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="hint">{t('这段时间还没有用量。')}</p>}
    </details>
  )
}

function PetFace({ p, size }: { p: TokenPetStats; size: number }) {
  const a = p.avatar
  if (a && isUrl(a)) return <img className="st-face" src={a} alt="" width={size} height={size} />
  const txt = a || (p.name || '?').slice(0, 1)
  return <span className={'st-face' + (a ? ' emoji' : ' initial')} style={{ width: size, height: size, fontSize: size * (a ? 0.58 : 0.46) }} aria-hidden="true">{txt}</span>
}
const nameOf = (p: TokenPetStats) => p.name || (p.deleted ? t('送走的一条鱼') : petName(null))

function PetList({ pets, total, sel, onSel, show }: { pets: TokenPetStats[]; total: number; sel: string; onSel(id: string): void; show: Part[] }) {
  const max = Math.max(1, ...pets.map(p => sum(p.total)))
  return (
    <ul className="st-pets">
      {pets.map(p => {
        const n = sum(p.total)
        return (
          <li key={p.petId}>
            <button type="button" className={'st-pet' + (sel === p.petId ? ' on' : '')} aria-pressed={sel === p.petId} onClick={() => onSel(sel === p.petId ? '' : p.petId)}>
              <PetFace p={p} size={40} />
              <span className="st-pet-main">
                <span className="st-pet-name">{nameOf(p)}{p.deleted && <span className="tag">{t('已送走')}</span>}</span>
                <span className="st-mini" style={{ width: `${Math.max(n ? 2 : 0, (n / max) * 100)}%` }} aria-hidden="true">
                  {show.filter(x => p.total[x] > 0).map(x => <span key={x} className={'st-mini-seg st-sw-' + x} style={{ flexGrow: p.total[x] }} />)}
                </span>
                <span className="st-pet-sub">{n ? hitLine(p.total) : t('这段时间没用')}</span>
              </span>
              <span className="st-pet-num">
                <b className="num" title={t('{n} token', { n: full(n) })}>{big(n)}</b>
                <span className="hint">{t('占 {p}', { p: pctText(n, total) })}</span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
/** 读进去的 92% 命中了缓存 / 服务商没说哪些命中了缓存 */
function hitLine(c: TokenCounts): string {
  const known = c.hit + c.miss
  if (!known && c.unknown) return t('服务商没说哪些命中了缓存')
  const s = t('读进去的 {p} 命中了缓存', { p: `${pct(c.hit, known)}%` })
  return c.unknown ? s + t('（另有 {n} 服务商没说）', { n: big(c.unknown) }) : s
}

function Kinds({ kinds }: { kinds: { kind: TokenKind; tokens: number }[] }) {
  const total = kinds.reduce((a, k) => a + k.tokens, 0)
  if (!total) return null
  return (
    <ul className="st-kinds">
      {kinds.map(k => (
        <li key={k.kind}>
          <span className="st-kind-name">{t(KIND_NAME[k.kind])}</span>
          <span className="st-kind-track" aria-hidden="true"><span style={{ width: `${Math.max(1, (k.tokens / total) * 100)}%` }} /></span>
          <span className="st-kind-num num">{pctText(k.tokens, total)}</span>
        </li>
      ))}
    </ul>
  )
}

export function Stats() {
  const [range, setRange] = useState<Range>(7)
  const [data, setData] = useState<TokenStats | null>(null)
  const [week, setWeek] = useState<TokenStats | null>(null) // "today" still draws the last 7 days
  const [err, setErr] = useState('')
  const [sel, setSel] = useState('')
  const seq = useRef(0)

  const refresh = async () => {
    const n = ++seq.current
    try {
      const [d, w] = await Promise.all([load(range), range === 1 ? load(7) : Promise.resolve(null)])
      if (n !== seq.current) return
      setData(d); setWeek(w); setErr('')
    } catch (e) { if (n === seq.current) setErr(errText(e)) }
  }
  useEffect(() => { void refresh() }, [range])
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) void refresh() }, 60_000)
    return () => clearInterval(id)
  }, [range])

  const view = useMemo(() => {
    if (!data) return null
    const pets = data.pets.filter(p => sum(p.total) > 0 || (!p.deleted && !!p.name)) // an egg that has used nothing yet is left out
    const one = sel ? pets.find(p => p.petId === sel) : undefined
    const total = one?.total ?? data.total
    const show: Part[] = PARTS.filter(p => p !== 'unknown' || data.total.unknown > 0 || (week?.total.unknown ?? 0) > 0)
    const chartSrc = range === 1 ? week ?? data : data
    const daysOf = (src: TokenStats): TokenDay[] => {
      if (!one) return src.days
      const mine = new Map((src.pets.find(p => p.petId === sel)?.days ?? []).map(d => [d.day, d]))
      return src.days.map(d => mine.get(d.day) ?? { day: d.day, ...zero() })
    }
    const chartDays = daysOf(chartSrc)
    const kindsMap = new Map<TokenKind, number>()
    for (const p of one ? [one] : pets) for (const k of p.kinds) kindsMap.set(k.kind, (kindsMap.get(k.kind) ?? 0) + k.tokens)
    const kinds = [...kindsMap].sort((a, b) => b[1] - a[1]).map(([kind, tokens]) => ({ kind, tokens }))
    return { pets, one, total, show, chartDays, tableDays: daysOf(data), kinds, buckets: buckets(chartDays, data.today) }
  }, [data, week, sel, range])

  const RANGES: [Range, string][] = [[1, t('今天')], [7, t('7 天')], [30, t('30 天')], [0, t('全部')]]
  const head = (
    <header className="page-head">
      <h1 id="stats-title">{t('Token 用量')}</h1>
      <div className="seg" role="tablist" aria-label={t('看多久的')}>
        {RANGES.map(([r, label]) => <button key={r} type="button" role="tab" aria-selected={range === r} onClick={() => setRange(r)}>{label}</button>)}
      </div>
    </header>
  )
  if (!data || !view) {
    return (
      <section className="page stats" aria-labelledby="stats-title">
        {head}
        {err ? <div className="state error" role="alert"><p>{err}</p><button type="button" className="btn small" onClick={() => void refresh()}>{t('再试一次')}</button></div>
          : <div className="state" role="status"><span className="spinner" />{t('正在算…')}</div>}
      </section>
    )
  }
  const { pets, one, total, show, kinds } = view
  const tokens = sum(total)
  const counted = fmtDay(data.countedFrom, { year: 'numeric', month: 'long', day: 'numeric' })
  const filled = data.first && data.first < data.countedFrom
  const since = fmtDay(data.from, { year: 'numeric', month: 'long', day: 'numeric' })
  const periodName = range === 1 ? t('今天') : range === 7 ? t('最近 7 天') : range === 30 ? t('最近 30 天') : t('{date} 以来', { date: since })
  const heroLabel = one
    ? (range === 1 ? t('{name}今天用了', { name: nameOf(one) }) : range === 7 ? t('{name}最近 7 天用了', { name: nameOf(one) }) : range === 30 ? t('{name}最近 30 天用了', { name: nameOf(one) }) : t('{name}从 {date} 到现在用了', { name: nameOf(one), date: since }))
    : (range === 1 ? t('今天一共用了') : range === 7 ? t('最近 7 天一共用了') : range === 30 ? t('最近 30 天一共用了') : t('从 {date} 到现在一共用了', { date: since }))

  if (!data.first) {
    return (
      <section className="page stats" aria-labelledby="stats-title">
        {head}
        <div className="state empty st-empty">
          <p><strong>{t('还没有用量')}</strong></p>
          <p>{t('她每次回话、记东西、整理聊天都要用模型，用了多少 token 会按天记在这里。先去和她聊几句吧。')}</p>
          <p className="hint">{t('从 {date} 开始记。', { date: counted })}</p>
        </div>
      </section>
    )
  }

  return (
    <section className="page stats" aria-labelledby="stats-title">
      <Hatch />
      {head}
      {err && <div className="state error" role="alert"><p>{err}</p></div>}

      {pets.length > 1 && (
        <div className="st-who" role="radiogroup" aria-label={t('看谁的')}>
          <button type="button" role="radio" aria-checked={!sel} className={'st-who-btn' + (!sel ? ' on' : '')} onClick={() => setSel('')}>{t('所有鱼')}</button>
          {pets.map(p => (
            <button key={p.petId} type="button" role="radio" aria-checked={sel === p.petId} className={'st-who-btn' + (sel === p.petId ? ' on' : '')} onClick={() => setSel(p.petId)}>
              <PetFace p={p} size={22} /><span>{nameOf(p)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="st-hero">
        <p className="st-hero-label">{heroLabel}</p>
        <p className="st-hero-num"><span className="num-big" title={t('{n} token', { n: full(tokens) })}>{hero(tokens)}</span> <span className="st-unit">token</span></p>
        <p className="st-hero-sub">{tokens ? [hitLine(total), t('调用模型 {n} 次', { n: full(total.calls) })].join(t('，')) : t('这段时间没用')}</p>
      </div>
      {tokens > 0 && <Split c={total} show={show} />}
      <p className="st-explain">{t('「命中缓存」是她这次读的内容里和上次一样的那部分，服务商按很低的价钱算（常常只要没命中的一成左右），所以命中越多越省。')}</p>

      <section className="st-block" aria-labelledby="st-days-h">
        <h2 id="st-days-h">{range === 1 ? t('最近 7 天，每天用了多少') : t('每天用了多少')}</h2>
        <DayChart list={view.buckets} today={data.today} show={show} title={range === 1 ? t('最近 7 天') : periodName} />
        <ul className="st-legend inline" aria-hidden="true">{show.map(p => <li key={p}><Swatch part={p} /><span className="st-legend-name">{partName(p)}</span></li>)}</ul>
        <DayTable days={view.tableDays} today={data.today} show={show} />
      </section>

      {pets.length > 0 && (
        <section className="st-block" aria-labelledby="st-pets-h">
          <h2 id="st-pets-h">{t('每条鱼用了多少')}</h2>
          <p className="hint">{t('点一条，上面就只看她的。')}</p>
          <PetList pets={pets} total={sum(data.total)} sel={sel} onSel={setSel} show={show} />
        </section>
      )}

      {kinds.length > 0 && (
        <section className="st-block" aria-labelledby="st-kinds-h">
          <h2 id="st-kinds-h">{one ? t('{name}用在哪儿', { name: nameOf(one) }) : t('用在哪儿')}</h2>
          <Kinds kinds={kinds} />
        </section>
      )}

      <p className="hint st-foot">
        {filled ? t('从 {date} 开始按天记；更早的是从她们自己的记录里补上的。', { date: counted }) : t('从 {date} 开始记。', { date: counted })}
        {' '}{t('不显示钱：每家服务商的价格不一样，也会变。')}
      </p>
    </section>
  )
}
