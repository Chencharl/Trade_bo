import type { IntradayClose } from './intradayData'
import type { sessionPath } from './intradayHistory'

export const warningReviewVersion = 'etf-warning-episodes-1'

type PriceMark = { at: number; price: number }
type Span = { from: number; to: number }

export type WarningEpisode = {
  index: number
  start: PriceMark
  recoveryAt: number | null
  endAt: number
  endPrice: number | null
  low: PriceMark
  net: number | null
  drop: number
  duration: number | null
  gap: boolean
  endsAtClose: boolean
  spans: Span[]
}

// Work in source order: a minute close and a trade can cross in opposite
// directions in the same second. Wall-clock ranges alone cannot separate them.
export function warningEpisodes(
  path: ReturnType<typeof sessionPath>,
  bell: number,
  close?: IntradayClose | null,
  closePrice?: number,
): WarningEpisode[] {
  const episodes: WarningEpisode[] = []
  for (let i = 0; i < path.crossings.length; i += 2) {
    const first = path.crossings[i]
    const recovery = path.crossings[i + 1]
    const lastIndex = recovery?.index ?? path.readings.length - 1
    const last = path.readings[lastIndex]
    const start = first.point
    const closingScore = close?.actual ?? null
    const endsAtClose = !recovery && closingScore !== null
    const recoveryAt = recovery?.point.at ?? (endsAtClose && closingScore >= 0.5 ? bell : null)
    const endAt = endsAtClose ? bell : last.at
    const endPrice = endsAtClose ? (closePrice ?? null) : last.price
    const gapAtBell =
      endsAtClose && (path.trailingBreak || last.score === null || bell - last.at > 60000)
    const gap = recovery?.uncertain ?? (path.broken || gapAtBell)
    let low: PriceMark = start
    const spans: Span[] = []
    let span: Span | undefined
    for (let j = first.index; j <= lastIndex; j++) {
      const point = path.readings[j]
      if (point.price < low.price) low = point
      if (point.score === null) {
        span = undefined
      } else if (!span || point.split) {
        span = { from: point.at, to: point.at }
        spans.push(span)
      } else {
        span.to = point.at
      }
    }
    if (endsAtClose) {
      if (endPrice !== null && endPrice < low.price) low = { at: bell, price: endPrice }
      if (span && !gapAtBell) span.to = bell
      else spans.push({ from: bell, to: bell })
    }
    episodes.push({
      index: first.index,
      start,
      recoveryAt,
      endAt,
      endPrice,
      low,
      gap,
      endsAtClose,
      spans,
      net: endPrice === null ? null : (endPrice - start.price) / start.price,
      drop: (start.price - low.price) / start.price,
      duration: recoveryAt === null || gap ? null : recoveryAt - start.at,
    })
  }
  return episodes
}
