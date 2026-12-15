import protocol from '../../research/etf-minute-forward.json'
import { funds, plan } from './sessionHealthData'
import { time, type SymbolName } from './forwardLedger'

// Minute number from the open, first price, later price, first and later scores.
export type Pair = [number, number, number | null, number | null, number | null]
export type Reread = {
  rows: Pair[]
  retrieved: string
  digest: string
  original: number[][]
  revised: number[][]
}
export type Revision = {
  day: string
  version: string
  openAt: string
  through: string
  modelHash: string
  afterClose: boolean
  funds: Record<SymbolName, Reread>
}
const minute = 60000
export const flip = (r: Pair) =>
  r[3] !== null && r[4] !== null && r[3] < protocol.threshold !== r[4] < protocol.threshold
export const changed = (r: Pair) => r[2] !== null && r[1] !== r[2]
const validScore = (x: number) => Number.isFinite(x) && x >= 0 && x <= 1
const price = (p: number) => Number.isFinite(p) && p > 0

// Only common, scored minutes contribute to either warning timeline.
export function marks(rows: Pair[], key: 3 | 4) {
  const low: number[] = [],
    confirmed: number[] = []
  let n = 0,
    previous = -1
  for (const r of rows) {
    if (previous + 1 !== r[0]) n = 0
    previous = r[0]
    const value = r[key]
    n = r[3] !== null && r[4] !== null && value !== null && value < protocol.threshold ? n + 1 : 0
    if (n === 1) low.push(r[0])
    if (n === protocol.waitMinutes[1] + 1) confirmed.push(r[0])
  }
  return [low, confirmed]
}
export function validRevision(r: Revision, day: string) {
  try {
    const n = (Date.parse(r.through) - Date.parse(r.openAt)) / minute
    return (
      plan.dates.includes(day) &&
      r.day === day &&
      r.version === 'etf-revisions-1' &&
      r.modelHash === protocol.modelHash &&
      time(r.openAt) === day + ' 09:30:00 ET' &&
      Number.isInteger(n) &&
      n >= 1 &&
      n <= 390 &&
      typeof r.afterClose === 'boolean' &&
      (!r.afterClose || n === 390) &&
      funds.every((s) => {
        const f = r.funds[s]
        return (
          /^[a-f0-9]{64}$/.test(f.digest) &&
          Date.parse(f.retrieved) >= Date.parse(r.through) + (r.afterClose ? 30 : 15) * minute &&
          f.rows.every((row, i) => {
            const [m, a, b, x, y] = row
            return (
              row.length === 5 &&
              Number.isInteger(m) &&
              m > (i ? f.rows[i - 1][0] : 0) &&
              m <= n &&
              price(a) &&
              (b === null || price(b)) &&
              (x === null || (m >= 20 && m < 390 && validScore(x))) &&
              (x === null || b === null
                ? y === null
                : y !== null && validScore(y) && (a !== b || x === y))
            )
          }) &&
          JSON.stringify(marks(f.rows, 3)) === JSON.stringify(f.original) &&
          JSON.stringify(marks(f.rows, 4)) === JSON.stringify(f.revised)
        )
      })
    )
  } catch {
    return false
  }
}
export function revisionStats(f: Reread) {
  const paired = f.rows.filter((r) => r[2] !== null)
  const scored = paired.filter((r) => r[4] !== null)
  const flags = scored.filter(flip)
  return {
    pairs: paired.length,
    changed: paired.filter(changed).length,
    scored: scored.length,
    flags,
    max: scored.length ? Math.max(...scored.map((r) => Math.abs(r[3]! - r[4]!) * 100)) : null,
  }
}

// An independent, delayed observation. Keep the forward and Yahoo reread contracts intact.
export const sipVersion = 'etf-sip-check-1'

export const tencentVersion = 'etf-tencent-check-1'
export function validSip(r: Revision, original: Revision) {
  return r?.version === sipVersion && validReference(r, original)
}
export function validReference(r: Revision, original: Revision) {
  try {
    if (
      ![sipVersion, tencentVersion].includes(r.version) ||
      !validRevision({ ...r, version: 'etf-revisions-1' }, original.day)
    )
      return false
    const cutoff = Math.min(Date.parse(r.through), Date.parse(original.through))
    const limit = (cutoff - Date.parse(original.openAt)) / minute
    return (
      (r.version === tencentVersion ||
        (r.funds.SPY.digest === r.funds.VTI.digest &&
          r.funds.SPY.retrieved === r.funds.VTI.retrieved &&
          Date.parse(r.funds.SPY.retrieved) >= Date.parse(r.through) + 16 * minute)) &&
      funds.every((symbol) => {
        const prefix = (f: Reread) =>
          f.rows.filter(([m]) => m <= limit).map(([m, p, , score]) => [m, p, score])
        return (
          JSON.stringify(prefix(r.funds[symbol])) === JSON.stringify(prefix(original.funds[symbol]))
        )
      })
    )
  } catch {
    return false
  }
}

export type Print = [
  number,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
]

export function comparePrints(primary: Reread, sip?: Reread) {
  const independent = new Map(sip?.rows.map((row) => [row[0], row]))
  const rows: Print[] = primary.rows.map(([m, a, b, x, y]) => {
    const other = independent.get(m)
    return [m, a, b, other?.[2] ?? null, x, y, other?.[4] ?? null]
  })
  const keys = sip ? ([0, 1, 2] as const) : ([0, 1] as const)
  const paired = rows.filter((row) => keys.every((i) => row[i + 1] !== null))
  const common = paired.filter((row) => row[4] !== null)
  // Missing from ANY input breaks ALL three confirmation clocks.
  const paths = keys.map((i) => {
    const aligned: Pair[] = common.map((r) => [r[0], r[1]!, r[i + 1], r[4], r[i + 4]])
    const [low, five] = marks(aligned, 4)
    const changes = aligned.filter(flip).map((r) => r[0])
    return {
      low,
      five,
      changes,
      prices: paired.filter((r) => r[1] !== r[i + 1]).length,
      centGaps: paired.filter((r) => Math.abs(r[1]! - r[i + 1]!) >= 0.01 - 1e-10).length,
      maxScore: common.length
        ? Math.max(...common.map((r) => Math.abs(r[4]! - r[i + 4]!) * 100))
        : null,
      max: paired.length ? Math.max(...paired.map((r) => Math.abs(r[1]! - r[i + 1]!))) : null,
    }
  })
  const flips = new Set(paths.flatMap((p) => p.changes))
  const shifted = new Set(
    paths.flatMap((p) => p.five).filter((m) => paths.some((p) => !p.five.includes(m))),
  )
  const windows = common.filter(
    ([m], i) =>
      i >= protocol.waitMinutes[1] &&
      m - common[i - protocol.waitMinutes[1]][0] === protocol.waitMinutes[1],
  ).length
  const important = [...rows].reverse()
  const focus =
    important.find((r) => shifted.has(r[0])) ??
    important.find((r) => flips.has(r[0])) ??
    common.at(-1) ??
    paired.at(-1) ??
    rows.at(-1)
  return {
    rows,
    paired: paired.length,
    scored: common.length,
    paths,
    flips,
    shifted,
    windows,
    focus,
  }
}
