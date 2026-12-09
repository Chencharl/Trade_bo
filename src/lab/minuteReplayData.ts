import type { SymbolName } from './forwardLedger'

export const minuteDays = ['2026-12-07', '2026-12-08'] as const
export const delays = [5, 10, 15] as const
const cutoff = 500000
export type MinuteSession = {
  symbol: SymbolName
  day: string
  openAt: string
  closeAt: string
  openingRecordedAt: string
  scores: (number | null)[]
}
export type MinuteStudy = {
  version: string
  receiptRevision: string
  sessions: Record<string, Record<SymbolName, MinuteSession>>
}
export const minuteAt = (s: MinuteSession, index: number) =>
  Date.parse(s.openAt) + (index + 1) * 60000
export function inspectMinutes(s: MinuteSession) {
  // split is the index of the first bar ending at or after receipt arrival.
  const split = Math.max(
    0,
    Math.min(
      s.scores.length,
      Math.ceil((Date.parse(s.openingRecordedAt) - Date.parse(s.openAt)) / 60000) - 1,
    ),
  )
  const runs: { first: number; last: number; recovered: number | null; duration: number | null }[] =
    []
  let lowest: number | null = null,
    below = 0
  const counts = [0, 0],
    confirmations = [
      [0, 0, 0],
      [0, 0, 0],
    ]
  let firstLow = -1
  for (const [i, score] of s.scores.entries()) {
    if (score !== null) {
      counts[Number(i >= split)]++
      if (lowest === null || score < s.scores[lowest]!) lowest = i
    }
    if (score !== null && score < cutoff) {
      below++
      if (firstLow === -1) firstLow = i
    }
    const low = firstLow >= 0
    if (low && (score === null || score >= cutoff || i === s.scores.length - 1)) {
      const last = score !== null && score < cutoff ? i : i - 1
      const recovered = score !== null && score >= cutoff ? i : null
      const hasStart = firstLow > 0 && s.scores[firstLow - 1] !== null
      runs.push({
        first: firstLow,
        last,
        recovered,
        duration: hasStart && recovered !== null ? recovered - firstLow : null,
      })
      // Each distinct stretch can confirm once per rule. The bell is too late for an intraday alert.
      const lastIntraday = Math.min(last, s.scores.length - 2)
      for (const phase of [0, 1]) {
        const from = phase ? Math.max(split, firstLow) : firstLow
        const to = phase ? lastIntraday : Math.min(lastIntraday, split - 1)
        for (const [k, minutes] of delays.entries())
          if (to - from >= minutes) confirmations[phase][k]++
      }
      firstLow = -1
    }
  }
  return { split, counts, lowest, below, runs, confirmations }
}

export async function loadMinuteStudy(signal: AbortSignal): Promise<MinuteStudy> {
  const response = await fetch('./research/etf-minute-replay.json', { signal })
  if (!response.ok) throw Error('Minute study unavailable')
  const r: MinuteStudy = await response.json()
  if (
    r.version !== 'etf-minute-close-replay-1' ||
    r.receiptRevision !== 'f9cfecc2014c38b8fb9c304cd0ee54da695185a4'
  )
    throw Error('Unknown study')
  for (const day of minuteDays)
    for (const fund of ['SPY', 'VTI'] as const) {
      const s = r.sessions[day][fund]
      if (
        s.day !== day ||
        s.symbol !== fund ||
        Date.parse(s.openAt) !== Date.parse(day + 'T14:30:00Z') ||
        Date.parse(s.closeAt) !== Date.parse(day + 'T21:00:00Z') ||
        !(Date.parse(s.openingRecordedAt) >= Date.parse(s.openAt)) ||
        !Array.isArray(s.scores) ||
        s.scores.length !== 390 ||
        s.scores.some((v) => v !== null && (!Number.isInteger(v) || v < 0 || v > 1000000))
      )
        throw Error('Invalid minute session')
    }
  return r
}
