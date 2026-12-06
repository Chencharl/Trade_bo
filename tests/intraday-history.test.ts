import assert from 'node:assert/strict'
import test from 'node:test'
import { sessionPath, validBatches, type Batch, type QuotePoint } from '../src/lab/intradayHistory'
const start = Date.parse('2026-12-07T14:30:00Z')
const iso = (min: number) => new Date(start + min * 60000).toISOString()
const point = (n: number, score: number | null): QuotePoint => [iso(n), 100 + n, score, 'minute']
const batch = (n: number, points: QuotePoint[], joined = true): Batch => ({
  at: iso(n),
  quoteAt: points.at(-1)?.[0] ?? iso(n - 1),
  price: 100,
  digest: 'a'.repeat(64),
  joined,
  openingAt: iso(1),
  points,
})
test('observed duration, equality at recovery and recrossing use market times', () => {
  const list = [
    batch(3, [point(1, null), point(2, 0.48), point(3, 0.47)]),
    batch(6, [point(4, 0.5), point(5, 0.49), point(6, 0.51)]),
  ]
  assert.ok(validBatches(list, iso(0), iso(390)))
  const { crossings } = sessionPath(list)
  assert.deepEqual(
    crossings.map((c) => [c.below, c.point.at]),
    [2, 4, 5, 6].map((t, i) => [i % 2 === 0, Date.parse(iso(t))]),
  )
  assert.equal(crossings[1].uncertain, false)
  assert.equal(crossings[1].point.at - crossings[0].point.at, 120000)
})
test('a missing minute, dropped poll or null score makes the crossing duration unknown', () => {
  for (const after of [
    [batch(5, [point(5, 0.51)])],
    [batch(3, [], false), batch(4, [point(3, 0.51)])],
    [batch(4, [point(3, null), point(4, 0.51)])],
  ]) {
    const { crossings } = sessionPath([batch(2, [point(2, 0.49)]), ...after])
    assert.equal(crossings[1].uncertain, true)
  }
  const damaged = batch(1, [point(0, 0.49)])
  assert.equal(validBatches([damaged], iso(0), iso(390)), false)
  assert.equal(
    validBatches([batch(2, [point(2, 0.49)]), batch(3, [point(1, 0.49)])], iso(0), iso(390)),
    false,
  )
})
