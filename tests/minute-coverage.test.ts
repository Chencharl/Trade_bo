import assert from 'node:assert/strict'
import test from 'node:test'
import protocol from '../research/etf-minute-forward.json'
import { measureCoverage, validAudit } from '../src/lab/minuteCoverage'

const openAt = '2026-12-10T14:30:00Z'
const at = (minute: number, sec = 0) => Date.parse(openAt) + minute * 60000 + sec * 1000
const stamp = (minute: number, sec = 0) => new Date(at(minute, sec)).toISOString()
const session = { openAt, closeAt: stamp(390) }
const receipt = stamp(26, 35)
const point = (m: number, s: number) => ({
  at: stamp(m),
  observedAt: stamp(m, s),
  price: 50,
  score: 0.4,
})
const recovered = { price: 50, score: 0.4, digest: 'd'.repeat(64), receivedAt: stamp(50) }
const audit = {
  receipt,
  expected: 3,
  timely: 1,
  recovered: { [stamp(27)]: recovered, [stamp(28)]: recovered },
}

test('independent clock counts an empty session after the official receipt, even with a stopped writer', () => {
  const m = measureCoverage(session, receipt, [], undefined, at(400))
  assert.deepEqual([m.count, m.before, m.due.length, m.missed, m.p95], [0, 26, 363, 363, null])
  assert.equal(m.stalled, true)
  const pending = measureCoverage(session, null, [], undefined, at(60))
  assert.equal(pending.overdue, true)
  assert.equal(pending.due.length, 0)
  assert.equal(
    measureCoverage({ ...session, closeAt: stamp(210) }, receipt, [], undefined, at(400)).due
      .length,
    183,
  )
})
test('current minute has an arrival window, live wins over replay and only live delays count', () => {
  const m = measureCoverage(session, receipt, [point(28, 29), point(29, 8)], audit, at(30, 59))
  assert.deepEqual(
    [m.count, m.due.length, m.missed, m.recovered, m.latency, m.p95],
    [2, 3, 1, 1, 8, 29],
  )
  assert.equal(m.due[1].backfill, undefined)
  assert.equal(m.slots[29].status, 'waiting')
  const later = measureCoverage(session, receipt, [point(28, 29), point(29, 8)], audit, at(34))
  assert.equal(later.stalled, true)
  assert.equal(later.missed, 5)
})
test('a different model, wrong receipt or early backfill is refused', () => {
  const record = {
    ...session,
    modelHash: protocol.modelHash,
    version: 'etf-minute-coverage-1',
    day: protocol.start,
    funds: { SPY: audit, VTI: audit },
  }
  assert.ok(validAudit(record, protocol.start))
  assert.ok(!validAudit({ ...record, modelHash: 'wrong' }, protocol.start))
  assert.ok(!validAudit(record, '2026-12-11'))
  assert.ok(
    !validAudit(
      { ...record, funds: { ...record.funds, SPY: { ...audit, receipt: stamp(29) } } },
      protocol.start,
    ),
  )
  assert.ok(
    !validAudit(
      {
        ...record,
        funds: {
          ...record.funds,
          SPY: {
            ...audit,
            recovered: { [stamp(27)]: { ...recovered, receivedAt: stamp(27, 59) } },
          },
        },
      },
      protocol.start,
    ),
  )
})
