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
