import test from 'node:test'
import assert from 'node:assert/strict'
import { ticket } from '../src/options/logic'

test('one standard long option uses ask, opening fee and the chosen direction', () => {
  const a = ticket('call', '2026-12-18', '2027-01-29', 100, 2.5, 2.55, 255.65, 0.65)!
  assert.equal(a.dte, 42)
  assert.equal(a.cost, 255.65)
  assert.equal(a.breakEven, 102.5565)
  assert.deepEqual(a.reasons, [])
  const p = ticket('put', '2026-12-18', '2027-01-29', 100, 2.5, 2.55, 255.64, 0.65)!
  assert.equal(p.breakEven, 97.4435)
  assert.deepEqual(p.reasons, ['一张已超预算'])
})
test('ignore stale, crossed, zero and malformed quotes and flag wide markets independently of direction', () => {
  for (const bid of [0, -1, 3, 2.001, NaN, Infinity])
    assert.equal(ticket('put', '2026-12-18', '2027-01-29', 100, bid, 2.55, 300, 0), null)
  for (const d of ['', 'bad', '2026-12-18', '2026-11-24'])
    assert.equal(ticket('call', '2026-12-18', d, 99, 2, 3, 300, 0), null)
  assert.equal(ticket('call', '2026-12-18', '2026-12-24', 99, 2, 3, 250, 0)!.reasons.length, 3)
})
