import protocol from '../../research/etf-minute-forward.json'
import type { SymbolName } from './forwardLedger'
import { funds } from './sessionHealthData'

export type Source = 'y' | 't'
export const presets = [
  'y',
  't',
  'yp95-',
  'yp95+',
  'ymax-',
  'ymax+',
  'tp95-',
  'tp95+',
  'tmax-',
  'tmax+',
] as const
export type Shock = (typeof presets)[number] | number
export type Run = [number, number]
export type Tape = {
  closest: [number, number]
  close: number
  closeGrid: number[]
  closeTests: Partial<Record<(typeof presets)[number], number>>
  held: boolean
  missing: number[]
  lows: Run[]
  flips: Record<(typeof presets)[number], number[]>
  grid: [number, number, number][]
}
type Both<T> = Record<SymbolName, T>
export type Pair = Both<Tape> & { bell: number }
export type Report = {
  version: string
  modelHash: string
  day: string
  start: string
  end: string
  screened: number
  first: number
  limit: number
  near: number[]
  gaps: Both<Record<Source, { p95: number; max: number; count: number }>>
  days: Record<string, Pair>
}

export const first = 21
export const wait = protocol.waitMinutes[1]
export const timeET = (m: number) => {
  const minutes = 570 + m
  return (
    String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
  )
}
export const measured = (k: Shock) => k === 'y' || k === 't'
export function validReport(r: Report) {
  try {
    if (
      r.version !== 'etf-price-stress-1' ||
      r.modelHash !== protocol.modelHash ||
      r.first !== first ||
      r.day !== '2026-12-15' ||
      r.limit !== 20 ||
      r.near.join() !== '0.495,0.505' ||
      r.screened !== 1221 ||
      Object.keys(r.days).length !== 111
    )
      return false
    return funds.every(
      (s) =>
        Object.values(r.gaps[s]).length === 2 &&
        (['y', 't'] as const).every((k) => {
          const g = r.gaps[s][k]
          return g.count === 390 - first && g.p95 > 0 && g.max >= g.p95 && Number.isFinite(g.max)
        }) &&
        Object.entries(r.days).every(([d, p]) => {
          const f = p[s]
          const minute = (m: number) => Number.isInteger(m) && m >= first && m < p.bell
          const present = (m: number) => minute(m) && !f.missing.includes(m)
          const score = (x: number) => Number.isFinite(x) && x >= 0 && x <= 1
          return (
            d >= r.start &&
            d <= r.end &&
            [210, 390].includes(p.bell) &&
            score(f.close) &&
            f.closeGrid.length === 401 &&
            f.closeGrid.every(
              (x, i) =>
                Number.isInteger(x) &&
                score(x / 1e8) &&
                (x < 5e7 !== f.close < 0.5) ===
                  f.grid.some(([m, a, b]) => m === p.bell && a <= i - 200 && i - 200 <= b),
            ) &&
            presets.every((k) =>
              measured(k)
                ? f.closeTests[k] === undefined
                : score(f.closeTests[k]!) &&
                  (f.closeTests[k]! < 0.5 !== f.close < 0.5) === f.flips[k].includes(p.bell),
            ) &&
            typeof f.held === 'boolean' &&
            f.missing.every(minute) &&
            present(f.closest[0]) &&
            score(f.closest[1]) &&
            f.lows.every(
              ([a, b], i) =>
                present(a) &&
                present(b) &&
                a <= b &&
                (!i || a > f.lows[i - 1][1] + 1) &&
                !f.missing.some((m) => a <= m && m <= b),
            ) &&
            presets.every((k) =>
              f.flips[k].every(
                (m, i) =>
                  (!i || m > f.flips[k][i - 1]) && (present(m) || (!measured(k) && m === p.bell)),
              ),
            ) &&
            f.grid.every(
              ([m, a, b], i) =>
                (!i || m > f.grid[i - 1][0] || (m === f.grid[i - 1][0] && a > f.grid[i - 1][2])) &&
                (present(m) || m === p.bell) &&
                Number.isInteger(a) &&
                Number.isInteger(b) &&
                a >= -200 &&
                a <= b &&
                b <= 200 &&
                a * b > 0,
            )
          )
        }),
    )
  } catch {
    return false
  }
}

export async function loadStress(signal: AbortSignal) {
  const res = await fetch('./research/price-stress.json', { signal })
  if (!res.ok) throw Error('Study unavailable')
  const r: Report = await res.json()
  if (!validReport(r)) throw Error('Incompatible study')
  return r
}

export const hits = (runs: Run[]) => runs.filter(([a, b]) => b - a >= wait).map(([a]) => a + wait)
export function compareTimes(a: number | undefined, b: number | undefined): Outcome | 'same' {
  return a === b
    ? 'same'
    : a === undefined
      ? 'added'
      : b === undefined
        ? 'lost'
        : a < b
          ? 'late'
          : 'early'
}
export const complete = (p: Pair) => funds.every((s) => !p[s].missing.length)

export function replay(f: Tape, bell: number, k: Shock) {
  // A grid interval can be disconnected. Never interpolate or assume monotonicity.
  const flips =
    typeof k === 'number'
      ? f.grid.filter(([, a, b]) => a <= k && k <= b).map(([m]) => m)
      : f.flips[k]
  const changes = flips.filter((m) => m < bell)
  let runs = f.lows
  if (changes.length) {
    const low = new Uint8Array(bell)
    for (const [a, b] of f.lows) low.fill(1, a, b + 1)
    for (const m of changes) low[m] ^= 1
    for (const m of f.missing) low[m] = 0
    runs = []
    for (let i = first; i < bell; i++) {
      if (!low[i]) continue
      const a = i
      while (low[i + 1]) i++
      runs.push([a, i])
    }
  }
  const before = hits(f.lows),
    after = hits(runs)
  const closeFlip = measured(k) ? null : flips.includes(bell)
  return {
    changes,
    runs,
    before,
    after,
    closeFlip,
    testClose: typeof k === 'number' ? f.closeGrid[200 + k] / 1e8 : f.closeTests[k],
    kind: compareTimes(before[0], after[0]),
    changed: before.join() !== after.join(),
  }
}
export type Result = ReturnType<typeof replay>
export function evaluate(days: Report['days'], k: Shock) {
  return Object.entries(days).map(([day, p]) => ({
    day,
    p,
    full: complete(p),
    SPY: replay(p.SPY, p.bell, k),
    VTI: replay(p.VTI, p.bell, k),
  }))
}
export type Row = ReturnType<typeof evaluate>[number]
export const outcomes = ['early', 'late', 'lost', 'added'] as const
export type Outcome = (typeof outcomes)[number]
export function totals(rows: Row[], s: SymbolName) {
  const full = rows.filter((r) => r.full)
  const held = rows.filter((r) => r.p[s].held)
  const counts = { early: 0, late: 0, lost: 0, added: 0, same: 0 }
  for (const r of full) counts[r[s].kind]++
  return {
    counts,
    n: full.length,
    any: full.filter((r) => r[s].changed).length,
    flips: full.reduce((sum, r) => sum + r[s].changes.length, 0),
    flipDays: full.filter((r) => r[s].changes.length).length,
    held: held.length,
    exits: held.some((r) => r[s].closeFlip === null)
      ? null
      : held.filter((r) => r[s].closeFlip).length,
  }
}

export const effects = ['exit', 'early', 'late', 'lost', 'added'] as const
export type Effect = (typeof effects)[number]
export function thresholds(days: Report['days'], s: SymbolName) {
  const found: Partial<Record<Effect, { tick: number; day: string }>> = {}
  for (const [day, p] of Object.entries(days)) {
    const f = p[s]
    // Only a boundary of a flip interval can alter a piecewise-constant result.
    const ticks = new Set(f.grid.flatMap(([, a, b]) => [a, b, a - 1, b + 1]))
    for (const tick of ticks) {
      if (!tick || Math.abs(tick) > 200) continue
      const change = replay(f, p.bell, tick)
      const record = (effect: Effect) => {
        if (Math.abs(tick) < Math.abs(found[effect]?.tick ?? Infinity))
          found[effect] = { tick, day }
      }
      if (f.held && change.closeFlip) record('exit')
      if (complete(p) && change.kind !== 'same') record(change.kind)
    }
  }
  return found
}
