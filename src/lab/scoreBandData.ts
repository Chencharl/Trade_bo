import protocol from '../../research/etf-minute-forward.json'
import plan from '../../research/etf-session-health.json'
import { loadFundSnapshot, type SymbolName } from './forwardLedger'
import type { Book } from './ForwardWarnings'

export const version = 'etf-score-band-1'
export const start = plan.dates[0]
export const symbols = ['SPY', 'VTI'] as const
export type Pair = [number, number]
export type Profile = { dates: string[]; count: number; matched: number; radius: number }
export type Reading = { at: string; score: number; pair: Pair | null; profile: Profile | null }
type Review = {
  preview: boolean
  profile: Profile | null
  latest: [string, number, number, number] | null
  stress: string[][] | null
  yahoo: string[][] | null
  three: string[][] | null
  sample: { count: number; matched: number } | null
  outside?: { yahoo: Pair | null; third: Pair | null }
  crossings: string[]
  close: {
    action: 'buy' | 'hold' | 'sell' | 'cash' | 'missed'
    score: number | null
    bell?: (boolean | null)[]
    range?: Pair
    recordedAt: string
  } | null
  scored: number
  covered: number
}
type Archive = {
  version: string
  modelHash: string
  days: Record<string, { asOf: string; funds: Record<SymbolName, Review> }>
}
type Local = {
  day: string
  version: string | null
  modelHash: string
  funds: Partial<Record<SymbolName, Reading>>
}
const score = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1
const count = (v: number) => Number.isInteger(v) && v >= 0
const onDay = (at: string, day: string) =>
  Number.isFinite(Date.parse(at)) && at.slice(0, 10) === day
export function validPair(pair: Pair | null | undefined, value: number) {
  return (
    !!pair &&
    pair.length === 2 &&
    score(pair[0]) &&
    score(pair[1]) &&
    pair[0] <= value &&
    value <= pair[1]
  )
}
function validProfile(p: Profile, day: string, preview = false) {
  return (
    Array.isArray(p.dates) &&
    p.dates.length > 0 &&
    p.dates.every(
      (d, i) =>
        plan.dates.includes(d) &&
        (!i || d > p.dates[i - 1]) &&
        (preview ? day === start && d === day : d < day),
    ) &&
    count(p.count) &&
    p.count > 0 &&
    p.count <= 390 * p.dates.length &&
    count(p.matched) &&
    p.matched <= p.count &&
    Number.isFinite(p.radius) &&
    p.radius >= 0 &&
    p.radius <= 2
  )
}
export function validReview(r: Review, day: string) {
  const l = r.latest,
    c = r.close
  const times = (a: string[]) =>
    Array.isArray(a) &&
    a.every((v, i) => onDay(v, day) && (!i || Date.parse(v) > Date.parse(a[i - 1])))
  const paths = (a: string[][] | null, n: number) =>
    a === null || (a.length === n && a.every(times))
  return (
    typeof r.preview === 'boolean' &&
    (!r.preview || (day === start && !r.covered && !r.crossings.length)) &&
    count(r.scored) &&
    r.scored <= 390 &&
    count(r.covered) &&
    r.covered <= r.scored &&
    times(r.crossings) &&
    (!r.outside ||
      [r.outside.yahoo, r.outside.third].every(
        (x) => x === null || (count(x[0]) && count(x[1]) && x[0] <= x[1] && x[1] <= r.scored),
      )) &&
    (r.profile ? validProfile(r.profile, day, r.preview) : !l && !r.stress && !c?.range) &&
    (!l || (onDay(l[0], day) && score(l[1]) && validPair([l[2], l[3]], l[1]))) &&
    (!r.sample ||
      (count(r.sample.count) &&
        count(r.sample.matched) &&
        r.sample.matched <= r.sample.count &&
        r.sample.count <= r.scored)) &&
    (!c ||
      ((!c.bell ||
        (c.bell.length === 3 && c.bell.every((v) => v === null || typeof v === 'boolean'))) &&
        Number.isFinite(Date.parse(c.recordedAt)) &&
        (c.score === null
          ? c.action === 'missed' && !c.range
          : score(c.score) &&
            (c.score < 0.5 ? ['sell', 'cash'] : ['hold', 'buy']).includes(c.action) &&
            (!c.range || validPair(c.range, c.score))))) &&
    paths(r.stress, 3) &&
    paths(r.yahoo, 2) &&
    paths(r.three, 3)
  )
}
export function readArchive(signal: AbortSignal) {
  return loadFundSnapshot<Archive>(
    'signal-bands.json',
    signal,
    (a) =>
      a.version === version &&
      a.modelHash === protocol.modelHash &&
      Object.entries(a.days).every(
        ([day, item]) =>
          /^\d{4}-\d\d-\d\d$/.test(day) &&
          day >= start &&
          Number.isFinite(Date.parse(item.asOf)) &&
          symbols.every((s) => validReview(item.funds[s], day)),
      ),
  )
}
export const rankArchive = (a: Archive) =>
  Math.max(0, ...Object.values(a.days).map((v) => Date.parse(v.asOf)))

export async function localReading(day: string, signal: AbortSignal) {
  const response = await fetch('/api/etf-bands/' + day, { cache: 'no-store', signal })
  if (!response.ok) return null
  const item: Local = await response.json()
  if (item.day !== day || item.modelHash !== protocol.modelHash) return null
  for (const s of symbols) {
    const v = item.funds[s]
    if (
      v &&
      (!onDay(v.at, day) ||
        !score(v.score) ||
        (v.profile && (item.version !== version || !validProfile(v.profile, day))) ||
        (v.pair && (!v.profile || !validPair(v.pair, v.score))))
    )
      return null
  }
  return item.funds
}
export function instrument(
  s: SymbolName,
  day: string,
  book: Book | null,
  review: Review | undefined,
  local?: Reading,
) {
  const f = book?.funds[s],
    p = f?.bars.at(-1)
  const profile = book?.calibration?.funds[s]
  const calibrated =
    book?.calibration?.version === version && profile && validProfile(profile, day) ? profile : null
  let reading: Reading | null = p
    ? {
        at: p.at,
        score: p.score,
        profile: calibrated,
        pair: calibrated ? (f?.ranges?.[p.at] ?? null) : null,
      }
    : null
  const latest = review?.latest
  if (
    latest &&
    (!p ||
      Date.parse(latest[0]) > Date.parse(p.at) ||
      (latest[0] === p.at && latest[1] === p.score))
  ) {
    reading = {
      at: latest[0],
      score: latest[1],
      pair: [latest[2], latest[3]],
      profile: review.profile,
    }
  }
  const direct =
    !!local && !book?.finished && !review && (!p || Date.parse(local.at) > Date.parse(p.at))
  if (direct) reading = local
  const crossings: string[] = []
  let last = 0
  if (calibrated)
    for (const b of f?.bars ?? []) {
      const pair = f?.ranges?.[b.at]
      if (pair && validPair(pair, b.score) && crosses(pair)) {
        const at = Date.parse(b.at)
        if (at - last !== 60000) crossings.push(b.at)
        last = at
      }
    }
  return { s, reading, direct, review, crossings: review?.crossings ?? crossings }
}
export const crosses = ([low, high]: Pair) => low < protocol.threshold && high >= protocol.threshold
