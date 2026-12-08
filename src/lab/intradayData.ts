import { loadFundSnapshot, type SymbolName } from './forwardLedger'
import { validBatches, type Batch } from './intradayHistory'
import type { OpenDay } from './openingMonitorData'

export const intradayStart = '2026-12-07'
type Sample = {
  at: string
  observedAt: string
  price: number
  score: number | null
  kind: 'minute' | 'trade' | 'open'
  digest: string
}
type First = Sample & { score: number; latestScore: number; latestAt: string; latestPrice: number }
type Distance = Pick<NonNullable<OpenDay['opening']>, 'flatScore' | 'lowestPrice' | 'firstBelow'>
export type IntradayClose = Pick<
  NonNullable<OpenDay['closing']>,
  'actual' | 'action' | 'agrees' | 'recordedAt'
>
export type IntradayDay = {
  batches?: Batch[]
  historyArchived?: true
  openAt: string
  closeAt: string
  latest: Sample
  threshold: Distance | null
  first: First | null
  scannedThrough: string | null
  closing: IntradayClose | null
}
export type IntradayBook = {
  version: string
  symbol: SymbolName
  modelHash: string
  revision: number
  days: Record<string, IntradayDay>
}
const positive = (n: number) => Number.isFinite(n) && n > 0
const prob = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1
function validDay(day: string, r: IntradayDay) {
  const start = Date.parse(r.openAt),
    end = Date.parse(r.closeAt)
  const inSession = (v: string) => Date.parse(v) >= start && Date.parse(v) < end
  const validSample = (s: Sample) =>
    positive(s.price) &&
    (s.score === null || prob(s.score)) &&
    inSession(s.at) &&
    inSession(s.observedAt) &&
    Date.parse(s.at) <= Date.parse(s.observedAt) &&
    ['minute', 'trade', 'open'].includes(s.kind) &&
    /^[a-f0-9]{64}$/.test(s.digest)
  if (
    day < intradayStart ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    day !== r.openAt.slice(0, 10) ||
    day !== r.closeAt.slice(0, 10) ||
    (r.batches !== undefined &&
      (!validBatches(r.batches, r.openAt, r.closeAt) || r.historyArchived)) ||
    (r.historyArchived !== undefined && r.historyArchived !== true) ||
    !validSample(r.latest)
  )
    return false
  const d = r.threshold,
    b = d?.firstBelow,
    f = r.first,
    c = r.closing
  if (d) {
    if (
      !prob(d.flatScore) ||
      d.flatScore !== r.latest.score ||
      !positive(d.lowestPrice) ||
      d.lowestPrice > r.latest.price
    )
      return false
    if (b) {
      if (
        !prob(b.score) ||
        !positive(b.price) ||
        b.score >= 0.5 ||
        b.price < d.lowestPrice ||
        b.price > r.latest.price ||
        !Number.isFinite(b.move) ||
        Math.abs(b.price / r.latest.price - 1 - b.move) > 1e-8
      )
        return false
    } else if (b !== null || d.flatScore < 0.5) return false
  } else if (d !== null || r.latest.score !== null) return false
  if (
    r.scannedThrough !== null &&
    (!inSession(r.scannedThrough) || Date.parse(r.scannedThrough) > Date.parse(r.latest.at))
  )
    return false
  if (f === undefined) return false
  if (
    f &&
    (!validSample(f) ||
      !prob(f.score) ||
      f.score >= 0.5 ||
      !positive(f.latestPrice) ||
      !prob(f.latestScore) ||
      !inSession(f.latestAt) ||
      Date.parse(f.at) > Date.parse(f.latestAt) ||
      Date.parse(f.latestAt) > Date.parse(f.observedAt) ||
      !r.scannedThrough ||
      Date.parse(f.at) > Date.parse(r.scannedThrough))
  )
    return false
  if (c) {
    if (!(Date.parse(c.recordedAt) >= end)) return false
    if (c.action === 'missed') return c.actual === null && c.agrees === null
    return (
      c.actual !== null &&
      prob(c.actual) &&
      typeof c.agrees === 'boolean' &&
      (c.actual < 0.5 ? ['sell', 'cash'] : ['buy', 'hold']).includes(c.action)
    )
  }
  return c === null
}
export const rankIntraday = (r: IntradayBook) => r.revision
export function validIntradayBook(r: IntradayBook, symbol: SymbolName) {
  try {
    return (
      ['etf-intraday-1', 'etf-intraday-2'].includes(r.version) &&
      r.symbol === symbol &&
      r.modelHash === '782089554c0bc852fe2727b6e3ca17b006684456633df2f772cac27ce5f0d2ca' &&
      Number.isInteger(r.revision) &&
      r.revision > 0 &&
      r.days !== null &&
      typeof r.days === 'object' &&
      !Array.isArray(r.days) &&
      Object.entries(r.days).every(([k, v]) => validDay(k, v))
    )
  } catch {
    return false
  }
}
export function readIntraday(symbol: SymbolName, signal: AbortSignal) {
  return loadFundSnapshot<IntradayBook>('intraday-' + symbol.toLowerCase() + '.json', signal, (r) =>
    validIntradayBook(r, symbol),
  )
}
