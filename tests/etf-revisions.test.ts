import assert from 'node:assert/strict'
import test from 'node:test'
import protocol from '../research/etf-minute-forward.json'
import {
  validRevision,
  revisionStats,
  marks,
  type Reread,
  type Pair,
} from '../src/lab/revisionData'
import { measureCoverage } from '../src/lab/minuteCoverage'
const day = '2026-12-15',
  openAt = day + 'T14:30:00Z'
const at = (i: number) => new Date(Date.parse(openAt) + i * 60000).toISOString()
const rows: Pair[] = [
  [1, 10, 9, null, null],
  ...Array.from({ length: 6 }, (_, i): Pair => [
    21 + i,
    10,
    i === 1 ? 11 : 10,
    0.49,
    i === 1 ? 0.5 : 0.49,
  ]),
]
const f: Reread = {
  rows,
  retrieved: at(50),
  digest: 'b'.repeat(64),
  original: [[21], [26]],
  revised: [[21, 23], []],
}
const report = {
  day,
  version: 'etf-revisions-1',
  openAt,
  through: at(30),
  modelHash: protocol.modelHash,
  afterClose: false,
  funds: { SPY: f, VTI: f },
}
test('paired reads separate raw prices, crossings, missing rechecks and sustained warnings', () => {
  assert.ok(validRevision(report, day))
  assert.deepEqual(revisionStats(f).flags, [rows[2]])
  assert.equal(revisionStats(f).changed, 2)
  assert.equal(revisionStats(f).scored, 6)
  assert.deepEqual(
    marks(
      rows.map((r) => (r[0] === 22 ? [22, 10, null, 0.49, null] : r)),
      3,
    ),
    [[21, 23], []],
  )
  for (const variant of [
    { ...f, original: f.revised },
    { ...f, retrieved: at(44) },
    { ...f, rows: rows.concat([rows[3]]) },
    { ...f, rows: [[1, 10, 11, 0.4, 0.6], ...rows.slice(1)] as Pair[] },
  ]) {
    assert.equal(validRevision({ ...report, funds: { SPY: variant, VTI: f } }, day), false)
  }
  assert.equal(validRevision({ ...report, afterClose: true }, day), false)
  assert.equal(validRevision({ ...report, modelHash: 'wrong' }, day), false)
})
test('an unpublished batch stays pending, but a dead collector still shows its gaps', () => {
  const s = { openAt, closeAt: at(390), batchMinutes: 5, sealedThrough: at(25) }
  const live = [21, 22, 23, 24, 25].map((i) => ({
    at: at(i),
    observedAt: at(i),
    price: 100,
    score: 0.45,
  }))
  assert.equal(measureCoverage(s, at(21), live, undefined, Date.parse(at(30))).missed, 0)
  assert.equal(measureCoverage(s, at(21), live, undefined, Date.parse(at(36))).missed, 4)
  assert.equal(measureCoverage(s, at(21), live, undefined, Date.parse(at(397))).missed, 364)
})

import { comparePrints, validSip, sipVersion } from '../src/lab/revisionData'
test('private SIP file must share the day, opening prices, scores, digest and timestamp', () => {
  const sip = { ...report, version: sipVersion, funds: { SPY: f, VTI: f } }
  assert.ok(validSip(sip, report))
  assert.ok(!validSip(report, report))
  for (const other of [
    { ...sip, day: '2026-12-16' },
    { ...sip, modelHash: 'x' },
    { ...sip, funds: { SPY: { ...f, digest: 'a'.repeat(64) }, VTI: f } },
    { ...sip, funds: { SPY: { ...f, rows: rows.slice(1) }, VTI: f } },
    {
      ...sip,
      funds: { SPY: { ...f, rows: [[1, 11, 8, null, null] as Pair, ...rows.slice(1)] }, VTI: f },
    },
  ])
    assert.ok(!validSip(other, report))
})
test('one common clock, equality, unscored prices and partial windows', () => {
  const equal = { ...f, rows: rows.map(([m, p, , x]): Pair => [m, p, p, x, x]) }
  const a = comparePrints(equal, f)
  assert.equal(a.paired, 7)
  assert.equal(a.scored, 6)
  assert.equal(a.windows, 1)
  assert.deepEqual([...a.flips], [22])
  assert.deepEqual(
    a.paths.map((p) => p.five),
    [[26], [26], []],
  )
  assert.deepEqual([...a.shifted], [26])
  const gap = comparePrints(equal, { ...f, rows: f.rows.filter((r) => r[0] !== 22) })
  assert.equal(gap.windows, 0)
  assert.deepEqual(
    gap.paths.map((p) => p.five),
    [[], [], []],
  )
  assert.deepEqual(
    gap.paths.map((p) => p.low),
    [
      [21, 23],
      [21, 23],
      [21, 23],
    ],
  )
  assert.equal(comparePrints(equal, { ...f, rows: [] }).scored, 0)
  assert.equal(comparePrints(equal).paths.length, 2)
})
test('same warning totals can conceal a one-minute change', () => {
  const path = (delayed: boolean) => ({
    ...f,
    rows: Array.from({ length: 7 }, (_, j): Pair => [
      21 + j,
      10,
      delayed && !j ? 11 : 10,
      0.49999,
      delayed && !j ? 0.5 : 0.49999,
    ]),
  })
  const a = comparePrints(path(false), path(true))
  assert.deepEqual(
    a.paths.map((p) => p.five),
    [[26], [26], [27]],
  )
  assert.deepEqual([...a.shifted], [26, 27])
  assert.equal(a.focus?.[0], 27)
})
