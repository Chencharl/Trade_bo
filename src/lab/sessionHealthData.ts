import plan from '../../research/etf-session-health.json'
import { loadFundSnapshot, time, type SymbolName } from './forwardLedger'

export { plan }
export const funds = ['SPY', 'VTI'] as const
export const dates = [plan.baseline, ...plan.dates]
export type Statistics = {
  timely: number
  median: number | null
  p95: number | null
  gap: { start: string; end: string; minutes: number } | null
  gaps: [number, number][]
  receipt: string | null
  eligible: number
  scored: number
  flags: ('missing' | 'slow' | 'lateOpen' | 'warningGap')[]
}
export type Review = {
  openAt: string
  closeAt: string
  through: string
  expected: number
  final: boolean
  funds: Record<SymbolName, Statistics>
}
export type Health = { version: string; days: Record<string, Review>; complete: boolean }

const count = (x: number, max: number) => Number.isInteger(x) && x >= 0 && x <= max
const minute = 60000
function validStats(f: Statistics, r: Review) {
  if (
    !count(f.timely, r.expected) ||
    !count(f.eligible, r.expected) ||
    !count(f.scored, Math.min(f.timely, f.eligible))
  )
    return false
  if (
    f.timely === 0
      ? f.median !== null || f.p95 !== null
      : !(
          typeof f.median === 'number' &&
          typeof f.p95 === 'number' &&
          f.median >= 0 &&
          f.p95 >= f.median &&
          f.p95 < 60
        )
  )
    return false
  const start = Date.parse(r.openAt)
  const receipt = f.receipt === null ? null : Date.parse(f.receipt)
  if (receipt !== null && !(receipt >= start + 20 * minute)) return false
  const eligible =
    receipt === null
      ? 0
      : Math.max(
          0,
          Math.min(plan.minutes - 1, r.expected) - Math.ceil((receipt - start) / minute) + 1,
        )
  if (eligible !== f.eligible) return false
  let cursor = -1,
    missing = 0,
    longest = 0,
    offset = 0
  for (const [at, n] of f.gaps) {
    if (!count(at, r.expected) || !count(n, r.expected - at) || n === 0 || at <= cursor)
      return false
    if (n > longest) {
      longest = n
      offset = at
    }
    missing += n
    cursor = at + n
  }
  if (missing !== r.expected - f.timely) return false
  if (
    longest === 0
      ? f.gap !== null
      : !f.gap ||
        f.gap.minutes !== longest ||
        Date.parse(f.gap.start) !== start + offset * minute ||
        Date.parse(f.gap.end) !== start + (offset + longest) * minute
  )
    return false
  const expected = []
  if (missing) expected.push('missing')
  if (f.p95 !== null && f.p95 >= plan.slowP95Seconds) expected.push('slow')
  if (
    receipt === null
      ? r.expected >= plan.openGraceMinutes
      : receipt > start + plan.openGraceMinutes * minute
  )
    expected.push('lateOpen')
  if (f.scored < eligible) expected.push('warningGap')
  return JSON.stringify(f.flags) === JSON.stringify(expected)
}
export function validHealth(h: Health) {
  try {
    return (
      h.version === plan.version &&
      h.complete === plan.dates.every((d) => h.days[d]?.final) &&
      Object.entries(h.days).every(
        ([d, r]) =>
          dates.includes(d) &&
          time(r.openAt) === d + ' 09:30:00 ET' &&
          time(r.closeAt) === d + ' 16:00:00 ET' &&
          count(r.expected, plan.minutes) &&
          Date.parse(r.through) - Date.parse(r.openAt) === r.expected * minute &&
          r.final === (r.expected === plan.minutes) &&
          funds.every((s) => validStats(r.funds[s], r)),
      )
    )
  } catch {
    return false
  }
}
export const loadHealth = (signal: AbortSignal) =>
  loadFundSnapshot<Health>('session-health.json', signal, validHealth)
export const rankHealth = (h: Health) =>
  Object.values(h.days).reduce((n, r) => n + 1 + r.expected + Number(r.final), 0)
export const isComplete = (h: Health) => h.complete
