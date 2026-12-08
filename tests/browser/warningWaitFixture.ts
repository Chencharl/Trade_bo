// Generated observations for browser checks and the labeled documentation image.
import type { IntradayBook, IntradayDay } from '../../src/lab/intradayData'
import type { Batch, QuotePoint } from '../../src/lab/intradayHistory'
import type { Monitor } from '../../src/lab/openingMonitorData'

export function warningWaitFixture(symbol: 'SPY' | 'VTI') {
  const day = '2026-12-07'
  const stamp = (m: number) => new Date(Date.parse(day + 'T14:30:00Z') + m * 60000).toISOString()
  const spy = symbol === 'SPY'
  const episodes = [
    [1, 2],
    [5, spy ? 7 : 4],
    [15, spy ? 12 : 8],
    [30, spy ? 18 : 12],
  ]
  const modelHash = '782089554c0bc852fe2727b6e3ca17b006684456633df2f772cac27ce5f0d2ca'
  const base = spy ? 110 : 80
  const batches: Batch[] = []
  for (let m = 0; m <= 50; m += 5) {
    const points: QuotePoint[] = []
    for (let k = Math.max(0, m - 4); k <= m; k++) {
      if (!spy && (k === 34 || k === 38)) continue
      const low = episodes.find(([start, n]) => k >= start && k < start + n)
      points.push([
        stamp(k),
        low ? base - 0.2 * (k - low[0] + 1) : base,
        low ? 0.48 : 0.52,
        'minute',
      ])
    }
    const last = points.at(-1)!
    batches.push({
      at: stamp(m + 0.1),
      quoteAt: last[0],
      price: last[1],
      digest: 'a'.repeat(64),
      joined: m > 0,
      openingAt: stamp(0),
      points,
    })
  }
  const latest = {
    at: stamp(50),
    observedAt: stamp(50.1),
    price: base,
    score: 0.52,
    kind: 'minute' as const,
    digest: 'a'.repeat(64),
  }
  const first = {
    ...latest,
    at: stamp(1),
    observedAt: stamp(5.1),
    score: 0.48,
    price: base - 0.2,
    latestAt: stamp(5),
    latestPrice: base - 0.2,
    latestScore: 0.48,
  }
  const row: IntradayDay = {
    openAt: stamp(0),
    closeAt: stamp(390),
    latest,
    first,
    scannedThrough: latest.at,
    threshold: { flatScore: 0.52, lowestPrice: base * 0.8, firstBelow: null },
    closing: { actual: 0.48, action: 'sell', agrees: true, recordedAt: stamp(415) },
    ...(spy ? { historyArchived: true } : { batches }),
  }
  const book: IntradayBook = {
    version: 'etf-intraday-2',
    symbol,
    modelHash,
    revision: 1,
    days: { [day]: row },
  }
  const archive = {
    version: book.version,
    symbol,
    modelHash,
    day,
    openAt: row.openAt,
    closeAt: row.closeAt,
    batches,
  }
  const monitor: Monitor = {
    version: 'etf-observed-open-1',
    symbol,
    modelHash,
    observations: 10,
    source: 'a'.repeat(40),
    nextObservation: stamp(1000),
    days: {
      [day]: {
        priorDay: '2026-12-04',
        priorPrice: base,
        openAt: row.openAt,
        closeAt: row.closeAt,
        nextOpenAt: '2026-12-08T14:30:00Z',
        opening: null,
        closing: null,
        sale: null,
      },
    },
  }
  return { day, book, archive, monitor }
}
