import { loadFundSnapshot, type SymbolName } from './forwardLedger'
import type { IntradayDay } from './intradayData'

export type QuotePoint = [at: string, price: number, score: number | null, kind: 'trade' | 'minute']
export type Batch = {
  at: string
  quoteAt: string
  price: number
  digest: string
  eligibilityVersion?: 'etf-sampling-1'
  joined: boolean
  openingAt: string | null
  points: QuotePoint[]
}
export type Reading = {
  at: number
  price: number
  score: number | null
  split: boolean
  pollAt: number
  pollPrice: number
}
export type Crossing = { index: number; point: Reading; below: boolean; uncertain: boolean }
export function validBatches(batches: Batch[], openAt: string, closeAt: string) {
  const start = Date.parse(openAt),
    end = Date.parse(closeAt)
  let previousPoll = -Infinity,
    previousPoint = -Infinity
  return (
    Array.isArray(batches) &&
    batches.every((b) => {
      const poll = Date.parse(b.at),
        quote = Date.parse(b.quoteAt),
        basis = b.openingAt === null ? null : Date.parse(b.openingAt)
      if (!(
        poll >= start &&
        poll < end &&
        poll > previousPoll &&
        quote >= start &&
        quote <= poll &&
        Number.isFinite(b.price) &&
        b.price > 0 &&
        typeof b.joined === 'boolean' &&
        (b.eligibilityVersion === undefined || b.eligibilityVersion === 'etf-sampling-1') &&
        /^[a-f0-9]{64}$/.test(b.digest) &&
        (basis === null || (basis >= start && basis <= poll)) &&
        Array.isArray(b.points)
      ))
        return false
      previousPoll = poll
      return b.points.every(([time, price, score, kind]) => {
        const at = Date.parse(time)
        if (!(
          at >= start &&
          at >= previousPoint &&
          at <= quote &&
          Number.isFinite(price) &&
          price > 0 &&
          ['minute', 'trade'].includes(kind) &&
          (score === null ||
            (Number.isFinite(score) && score >= 0 && score <= 1 && basis !== null && at >= basis))
        ))
          return false
        previousPoint = at
        return true
      })
    })
  )
}

export function sessionPath(batches: Batch[]) {
  const readings: Reading[] = [],
    crossings: Crossing[] = []
  let previous: Reading | undefined,
    below = false,
    broken = false,
    newSegment = true
  for (const batch of batches) {
    if (!batch.joined) newSegment = true
    for (const [stamp, price, score] of batch.points) {
      const at = Date.parse(stamp)
      const split = newSegment || !previous || at - previous.at > 60000
      const point = {
        at,
        price,
        score,
        split,
        pollAt: Date.parse(batch.at),
        pollPrice: batch.price,
      }
      readings.push(point)
      if (split || score === null) broken = true
      if (score !== null && score < 0.5 !== below) {
        below = score < 0.5
        crossings.push({ index: readings.length - 1, point, below, uncertain: broken })
        broken = false
      }
      previous = point
      newSegment = false
    }
  }
  return { readings, crossings, broken: broken || newSegment, trailingBreak: newSegment }
}

type Archive = {
  version: string
  symbol: SymbolName
  day: string
  modelHash: string
  openAt: string
  closeAt: string
  batches: Batch[]
}
export function validArchive(
  r: Archive,
  symbol: SymbolName,
  day: string,
  row: IntradayDay,
  hash: string,
) {
  try {
    return (
      r.version === 'etf-intraday-2' &&
      r.symbol === symbol &&
      r.modelHash === hash &&
      r.day === day &&
      r.openAt === row.openAt &&
      r.closeAt === row.closeAt &&
      validBatches(r.batches, r.openAt, r.closeAt)
    )
  } catch {
    return false
  }
}
export function readHistory(
  symbol: SymbolName,
  day: string,
  row: IntradayDay,
  hash: string,
  signal: AbortSignal,
) {
  return loadFundSnapshot<Archive>(
    'intraday/' + symbol.toLowerCase() + '/' + day + '.json',
    signal,
    (r) => validArchive(r, symbol, day, row, hash),
  )
}
