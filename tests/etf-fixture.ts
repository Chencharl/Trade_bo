import { readFileSync } from 'node:fs'
import type { ForwardReport, SymbolName } from '../src/lab/forwardLedger'

export function etfFixture(symbol: SymbolName) {
  const r: ForwardReport = JSON.parse(
    readFileSync('public/research/' + symbol.toLowerCase() + '-forward-start.json', 'utf8'),
  )
  const dates = ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09']
  for (let i = 0; i < 4; i++) {
    const day = dates[i]
    const marketAt = day + 'T14:30:00Z'
    r.events.push({
      phase: 'open',
      date: day,
      marketAt,
      recordedAt: day + 'T14:55:00Z',
      run: null,
      level: [100, 100, 90, 100][i],
      distribution: i === 2 ? 1 : 0,
      payable: i === 2 ? day : '',
    })
    r.events.push({
      phase: 'close',
      date: day,
      marketAt: day + 'T21:00:00Z',
      recordedAt: day + 'T21:27:00Z',
      nextOpenAt: dates[i + 1] + 'T14:30:00Z',
      run: null,
      level: [100, symbol === 'SPY' ? 110 : 105, 95, 120][i],
      signal:
        i === 2
          ? null
          : {
              probability: 0.6,
              targets: { model: i === 0 ? 1 : 0, trend: i === 0 ? 0 : 1, market: 1 },
            },
    })
  }
  r.nextObservation = '2026-12-09T14:50:00Z'
  return r
}
