import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compareWaits,
  isQuick,
  replayWaits,
  studyDays,
  type WaitDay,
} from '../src/lab/warningWaits'
import type { Batch, QuotePoint } from '../src/lab/intradayHistory'
import type { IntradayBook } from '../src/lab/intradayData'
import type { Monitor } from '../src/lab/openingMonitorData'

const base = Date.parse('2026-12-08T14:30:00Z')
const stamp = (m: number) => new Date(base + m * 60000).toISOString()
const p = (m: number, s: number | null = 0.4, price = 100 - m): QuotePoint => [
  stamp(m),
  price,
  s,
  'minute',
]
const low = (start: number, end: number) =>
  Array.from({ length: end - start + 1 }, (_, i) => p(i + start))
const b = (points: QuotePoint[], joined = true, m = 40): Batch => ({
  joined,
  at: stamp(m),
  quoteAt: points.at(-1)?.[0] ?? stamp(m),
  price: points.at(-1)?.[1] ?? 99,
  digest: 'a'.repeat(64),
  openingAt: stamp(0),
  points,
})
const close = (action: 'sell' | 'hold' | 'cash' | 'missed'): WaitDay['close'] => ({
  actual: action === 'missed' ? null : action === 'hold' ? 0.6 : 0.4,
  action,
  agrees: action === 'missed' ? null : true,
  recordedAt: stamp(415),
})
test('replay checks elapsed timestamps, quote order, and the price at confirmation and at collection', () => {
  const tape = replayWaits([b([...low(0, 5), p(5, 0.5, 101), p(6, 0.4), p(7, 0.5)])])
  assert.equal(tape.episodes.length, 2)
  const e = tape.episodes[0]
  assert.deepEqual(
    e.hits.map((h) => h?.price ?? null),
    [100, 95, null, null],
  )
  assert.equal(e.hits[1]?.at, base + 300000)
  assert.equal(e.hits[1]?.pollAt, base + 40 * 60000)
  assert.equal(e.hits[1]?.pollPrice, 93)
  assert.equal(isQuick(e, 1), false)
  assert.equal(isQuick(e, 2), true)
  const recoveredAtDeadline = replayWaits([b([...low(0, 4), p(5, 0.5)])]).episodes[0]
  assert.equal(recoveredAtDeadline.hits[1], null)
  assert.ok(isQuick(recoveredAtDeadline, 1))
  const seconds = replayWaits([b([p(0.5), p(1), ...low(2, 5), p(5.5)])]).episodes[0]
  assert.equal(seconds.hits[1]?.at, base + 5.5 * 60000)
})
test('a missed minute, empty unjoined poll, and null score reset a still-open episode without duplicating confirmations', () => {
  for (const batches of [
    [b(low(0, 4), true, 4), b(low(7, 22), true, 22)],
    [b(low(0, 4), true, 4), b([], false, 5), b(low(5, 20), true, 20)],
    [b([...low(0, 4), p(5, null), ...low(6, 21)], true, 21)],
  ]) {
    const { episodes } = replayWaits(batches)
    assert.equal(episodes.length, 1)
    const hits = episodes[0].hits
    assert.deepEqual(
      hits.map((h) => h !== null),
      [true, true, true, true],
    )
    const restart = batches.length === 2 ? 7 : batches.length === 3 ? 5 : 6
    assert.deepEqual(
      hits.slice(1).map((h) => h!.at - base),
      [5, 10, 15].map((w) => (w + restart) * 60000),
    )
  }
  const interrupted = replayWaits([b([p(0), p(5, 0.52)])]).episodes[0]
  assert.equal(interrupted.hits[1], null)
  assert.equal(isQuick(interrupted, 1), false)
})
test('one missed sale per assessable day, no double-counting, no sale invented for cash, pending or missing receipts', () => {
  const day = (date: string, points: QuotePoint[], action: WaitDay['close']): WaitDay => ({
    day: date,
    tape: replayWaits([b(points)]),
    close: action,
  })
  const days = [
    day('a', [...low(0, 5), p(6, 0.5), p(7, 0.4), p(8, 0.5)], close('sell')),
    day('b', [p(0, 0.52)], close('sell')),
    day('c', [], close('sell')),
    day('d', [p(0), p(1, 0.5)], close('cash')),
    day('e', [p(0, 0.51)], null),
    day('f', [], close('missed')),
  ]
  const stats = compareWaits(days)
  assert.equal(stats.sales, 3)
  assert.equal(stats.assessedSales, 2)
  assert.equal(stats.closed, 4)
  assert.equal(stats.missingCloses, 1)
  assert.equal(stats.pending, 1)
  assert.deepEqual(
    stats.rows.map((r) => r.missed),
    [1, 1, 2, 2],
  )
  assert.deepEqual(
    stats.rows.map((r) => r.quick),
    [0, 2, 3, 3],
  )
  assert.deepEqual(
    stats.rows.map((r) => r.confirmed),
    [3, 1, 0, 0],
  )
  assert.ok(Math.abs(stats.rows[1].meanReturn! + 0.05) < 1e-12)
  assert.equal(stats.rows[1].meanDollars, -5)
  assert.equal(stats.rows[2].meanReturn, null)
  const rising = compareWaits([
    day(
      'a',
      low(0, 15).map(([at, , s, k], i) => [at, 100 + i, s, k]),
      close('hold'),
    ),
  ])
  assert.ok(rising.rows[3].meanReturn! > 0)
})
test('archived dates, missing history, and the selected date determine the evidence set', () => {
  const dates = ['2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09']
  const index = {
    symbol: 'SPY',
    modelHash: 'hash',
    days: { [dates[1]]: { historyArchived: true, openAt: stamp(0), closeAt: stamp(390) } },
  } as unknown as IntradayBook
  const monitor = {
    symbol: 'SPY',
    modelHash: 'hash',
    days: Object.fromEntries(
      dates.map((d) => [d, { openAt: stamp(0), closeAt: stamp(390), closing: close('sell') }]),
    ),
  } as unknown as Monitor
  assert.throws(() => studyDays(index, monitor, dates[2], new Map()), /Missing archived session/)
  const days = studyDays(index, monitor, dates[2], new Map([[dates[1], replayWaits([b([p(1)])])]]))
  assert.deepEqual(
    days.map((d) => d.day),
    dates.slice(1, 3),
  )
  assert.equal(compareWaits(days).assessedSales, 1)
})

test('a contiguous official closing recovery can settle an episode but never triggers a pre-close alert', () => {
  const day = '2026-12-08'
  const index = {
    symbol: 'SPY',
    modelHash: 'hash',
    days: { [day]: { historyArchived: true, openAt: stamp(0), closeAt: stamp(20) } },
  } as unknown as IntradayBook
  const monitor = {
    symbol: 'SPY',
    modelHash: 'hash',
    days: { [day]: { openAt: stamp(0), closeAt: stamp(20), closing: close('hold') } },
  } as unknown as Monitor
  for (const [last, quick] of [
    [19, 1],
    [18, 0],
  ]) {
    const tape = replayWaits([b(low(15, last), true, last)])
    const [d] = studyDays(index, monitor, day, new Map([[day, tape]]))
    const stats = compareWaits([d]).rows[1]
    assert.equal(stats.confirmed, 0)
    assert.equal(stats.quick, quick)
    assert.equal(tape.episodes[0].recovery, null)
  }
})
