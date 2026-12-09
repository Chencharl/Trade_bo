import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inspectMinutes, type MinuteSession, type MinuteStudy } from '../src/lab/minuteReplayData'

const openAt = '2026-12-08T14:30:00Z'
const iso = (minutes: number) => new Date(Date.parse(openAt) + minutes * 60000).toISOString()
const study = (scores: (number | null)[], receipt = 0) =>
  inspectMinutes({
    symbol: 'SPY',
    day: '2026-12-08',
    openAt,
    closeAt: iso(scores.length),
    openingRecordedAt: iso(receipt),
    scores,
  })
const high = 500000,
  low = 499999
const lows = (n: number) => Array<number>(n).fill(low)

test('confirmation is elapsed time below the cutoff, not the number of low closes', () => {
  const r = study([high, ...lows(5), high, ...lows(6), high, ...lows(11), high, ...lows(16), high])
  assert.deepEqual(r.confirmations[1], [3, 2, 1])
  assert.deepEqual(
    r.runs.map((x) => x.duration),
    [5, 6, 11, 16],
  )
  assert.equal(r.below, 38)
})
test('receipt availability resets a still-running dip, with equality at the receipt eligible', () => {
  const tape = [high, ...lows(15), high]
  const exact = study(tape, 7)
  assert.deepEqual(exact.counts, [6, 11])
  assert.deepEqual(exact.confirmations, [
    [0, 0, 0],
    [1, 0, 0],
  ])
  assert.equal(exact.runs.length, 1)
  assert.equal(exact.runs[0].duration, 15)
  assert.deepEqual(study(tape, 7.01).counts, [7, 10])
  assert.deepEqual(study(tape, 7.01).confirmations, [
    [1, 0, 0],
    [1, 0, 0],
  ])
  assert.deepEqual(study(tape, 90).confirmations, [
    [1, 1, 0],
    [0, 0, 0],
  ])
})
test('a gap leaves duration unknown and resets the timer; the final bar cannot issue an alert', () => {
  const gap = study([high, ...lows(5), null, ...lows(6), high])
  assert.deepEqual(gap.confirmations[1], [1, 0, 0])
  assert.deepEqual(gap.runs, [
    { first: 1, last: 5, recovered: null, duration: null },
    { first: 7, last: 12, recovered: 13, duration: null },
  ])
  assert.deepEqual(study([high, ...lows(6)]).confirmations[1], [0, 0, 0])
  assert.deepEqual(study([high, ...lows(6), high]).confirmations[1], [1, 0, 0])
  assert.equal(study([low, high]).runs[0].duration, null)
  assert.equal(study([null, null]).lowest, null)
})
test('both frozen sessions retain all scheduled bar ends, real minima, coverage and receipts', () => {
  const report: MinuteStudy = JSON.parse(
    readFileSync(new URL('../public/research/etf-minute-replay.json', import.meta.url), 'utf8'),
  )
  for (const [day, funds] of Object.entries(report.sessions))
    for (const s of Object.values(funds) as MinuteSession[]) {
      const result = inspectMinutes(s)
      const monday = day === '2026-12-07'
      assert.deepEqual(result.counts, monday ? [390, 0] : [224, 166])
      assert.equal(result.lowest, monday ? 5 : 23)
      assert.equal(
        s.scores[result.lowest!],
        monday ? (s.symbol === 'SPY' ? 678847 : 680051) : s.symbol === 'SPY' ? 654271 : 656694,
      )
      assert.deepEqual(result.runs, [])
      assert.deepEqual(result.confirmations, [
        [0, 0, 0],
        [0, 0, 0],
      ])
    }
})
