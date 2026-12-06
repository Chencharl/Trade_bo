import assert from 'node:assert/strict'
import test from 'node:test'
import { sessionPath, validBatches, type Batch, type QuotePoint } from '../src/lab/intradayHistory'
import { warningEpisodes } from '../src/lab/warningEpisodes'
import type { IntradayClose } from '../src/lab/intradayData'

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

const bar = (m: number, price: number, score: number | null): QuotePoint => [
  iso(m),
  price,
  score,
  'minute',
]
const closeReceipt = (score: number | null, action: IntradayClose['action']): IntradayClose => ({
  actual: score,
  action,
  agrees: score === null ? null : true,
  recordedAt: iso(415),
})
test('each sampled breach gets its own entry, low and endpoint including ordered trades at the same second', () => {
  const path = sessionPath([
    batch(6, [
      bar(1, 80, 0.5),
      bar(2, 100, 0.49),
      bar(3, 96, 0.48),
      bar(4, 101, 0.5),
      bar(4, 80, 0.49),
      bar(4, 72, 0.5),
      bar(5, 88, 0.49),
      bar(6, 87, 0.45),
    ]),
  ])
  const episodes = warningEpisodes(path, Date.parse(iso(7)), closeReceipt(0.42, 'sell'), 84)
  assert.equal(episodes.length, 3)
  assert.deepEqual(
    episodes.map((e) => [e.start.price, e.low.price, e.endPrice, e.duration]),
    [
      [100, 96, 101, 120000],
      [80, 72, 72, 0],
      [88, 84, 84, null],
    ],
  )
  assert.equal(episodes[0].drop, 0.04)
  assert.equal(episodes[0].net, 0.01)
  assert.equal(episodes[1].net, -0.1)
  assert.equal(episodes[2].recoveryAt, null)
  assert.equal(episodes[2].endsAtClose, true)
  assert.deepEqual(episodes.slice(0, 2), warningEpisodes(path, Date.parse(iso(7))).slice(0, 2))
})
test('gaps leave recovery duration blank, split the highlight and preserve observed prices', () => {
  const path = sessionPath([
    batch(2, [bar(1, 100, 0.48), bar(2, 98, null)]),
    batch(9, [bar(8, 95, 0.47), bar(9, 102, 0.5)], false),
    batch(11, [bar(10, 110, 0.48), bar(11, 109, 0.52)]),
  ])
  const [a, b] = warningEpisodes(path, Date.parse(iso(390)), closeReceipt(0.6, 'hold'), 1000)
  assert.deepEqual([a.duration, a.drop, a.net], [null, 0.05, 0.02])
  assert.deepEqual(
    a.spans,
    [
      [1, 1],
      [8, 9],
    ].map(([f, t]) => ({ from: Date.parse(iso(f)), to: Date.parse(iso(t)) })),
  )
  assert.equal(b.duration, 60000)
  assert.equal(b.low.price, 109)
})
test('the official bell can supply recovery, never an intraday start or an inferred endpoint price', () => {
  const bell = Date.parse(iso(390)),
    path = sessionPath([batch(389, [bar(388, 100, 0.49), bar(389, 99, 0.47)])])
  assert.equal(warningEpisodes(sessionPath([]), bell, closeReceipt(0.1, 'sell'), 50).length, 0)
  const [good] = warningEpisodes(path, bell, closeReceipt(0.5, 'buy'), 97)
  assert.deepEqual(
    [good.recoveryAt, good.duration, good.net, good.low.price],
    [bell, 120000, -0.03, 97],
  )
  const [noPrice] = warningEpisodes(path, bell, closeReceipt(0.5, 'hold'))
  assert.deepEqual([noPrice.net, noPrice.endPrice], [null, null])
  const [gap] = warningEpisodes(
    sessionPath([batch(387, [bar(387, 100, 0.4)])]),
    bell,
    closeReceipt(0.5, 'hold'),
    99,
  )
  assert.equal(gap.duration, null)
  assert.equal(gap.spans.length, 2)
  const [emptyPoll] = warningEpisodes(
    sessionPath([batch(389, [bar(389, 100, 0.4)]), batch(389.5, [], false)]),
    bell,
    closeReceipt(0.5, 'hold'),
    99,
  )
  assert.equal(emptyPoll.duration, null)
  const [missed] = warningEpisodes(path, bell, closeReceipt(null, 'missed'), 10)
  assert.deepEqual([missed.recoveryAt, missed.endPrice, missed.low.price], [null, 99, 99])
})
