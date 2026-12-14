import assert from 'node:assert/strict'
import test from 'node:test'
import {
  plan,
  validHealth,
  rankHealth,
  type Health,
  type Statistics,
} from '../src/lab/sessionHealthData'

const field: Statistics = {
  timely: 389,
  median: 8,
  p95: 29,
  gaps: [[0, 1]],
  gap: { start: '2026-12-15T14:30:00Z', end: '2026-12-15T14:31:00Z', minutes: 1 },
  receipt: '2026-12-15T14:50:31Z',
  scored: 369,
  eligible: 369,
  flags: ['missing'],
}
const report: Health = {
  version: plan.version,
  complete: false,
  days: {
    '2026-12-15': {
      openAt: '2026-12-15T14:30:00Z',
      closeAt: '2026-12-15T21:00:00Z',
      expected: 390,
      through: '2026-12-15T21:00:00Z',
      final: true,
      funds: { SPY: field, VTI: { ...field } },
    },
  },
}
test('only full exchange dates count, with the 390th minute reserved for prices', () => {
  assert.ok(validHealth(report))
  assert.equal(validHealth({ ...report, complete: true }), false)
  const empty = { ...report, days: {} }
  assert.ok(validHealth(empty))
  assert.ok(rankHealth(report) > rankHealth(empty))
  const shortened = structuredClone(report)
  shortened.days[plan.dates[0]].closeAt = '2026-12-15T18:00:00Z'
  assert.equal(validHealth(shortened), false)
})
test('reject wrong gap lengths, overlaps, mismatched grades or data beyond a deadline', () => {
  for (const fields of [
    { timely: 390 },
    { scored: 370 },
    { gap: null },
    {
      gaps: [
        [0, 1],
        [0, 1],
      ],
    },
    { p95: 60 },
    { median: 34 },
    { p95: 30 },
    { flags: [] },
    { receipt: null },
    { receipt: '2026-12-15T14:34:00Z' },
  ]) {
    const changed = structuredClone(report)
    Object.assign(changed.days[plan.dates[0]].funds.SPY, fields)
    assert.equal(validHealth(changed), false, JSON.stringify(fields))
  }
})
