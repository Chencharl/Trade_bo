import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  validReport,
  totals,
  replay,
  timeET,
  thresholds,
  evaluate,
  type Report,
  type Tape,
} from '../src/lab/priceStressData'

const study: Report = JSON.parse(readFileSync('public/research/price-stress.json', 'utf8'))

test('a gap or recovery restarts the entire five-minute clock, with no alert at the bell', () => {
  const f: Tape = {
    ...study.days['2022-01-25'].SPY,
    missing: [26],
    lows: [
      [21, 25],
      [27, 32],
      [34, 38],
    ],
    grid: [
      [28, 1, 2],
      [33, 1, 1],
      [39, 1, 2],
    ],
  }
  assert.deepEqual(replay(f, 39, 0).before, [32])
  assert.deepEqual(replay(f, 39, 1).after, [34])
  assert.equal(replay(f, 39, 1).closeFlip, true)
  assert.equal(replay(f, 39, 2).kind, 'lost')
  assert.equal(replay(f, 39, 3).kind, 'same')
  assert.equal(replay(f, 39, 1).changes.includes(39), false)
})

test('reject mismatched models, overlap, time gaps, and a measured path extended to the closing auction', () => {
  assert.ok(validReport(study))
  assert.ok(!validReport({ ...study, modelHash: 'other' }))
  const invalid = structuredClone(study),
    p = invalid.days['2022-01-25']
  p.VTI.flips.t.push(p.bell)
  assert.ok(!validReport(invalid))
  p.VTI.flips.t.pop()
  const previous = p.VTI.grid[0]
  p.VTI.grid.unshift(previous)
  assert.ok(!validReport(invalid))
  p.VTI.grid.shift()
  p.VTI.missing.push(p.VTI.closest[0])
  assert.ok(!validReport(invalid))
})

test('paired timing and daily decisions use different denominators, preserving secondary alerts', () => {
  const yahoo = evaluate(study.days, 'y'),
    other = evaluate(study.days, 't')
  for (const s of ['SPY', 'VTI'] as const) {
    const f = totals(yahoo, s)
    assert.equal(f.n, 98)
    assert.equal(f.held, 101)
    assert.equal(f.exits, null)
    assert.deepEqual(
      [f.flips, f.flipDays, f.any, f.counts.early, f.counts.late, f.counts.lost, f.counts.added],
      s === 'SPY' ? [31, 20, 10, 1, 1, 0, 0] : [42, 30, 9, 1, 2, 0, 0],
    )
    assert.equal(totals(other, s).any, s === 'SPY' ? 10 : 11)
    assert.equal(totals(evaluate(study.days, 0), s).any, 0)
  }
  const vti = yahoo.find((x) => x.day === '2022-01-25')!.VTI
  assert.deepEqual([timeET(vti.before[0]), timeET(vti.after[0])], ['14:25', '14:46'])
  assert.equal(totals(evaluate(study.days, 'tmax+'), 'SPY').exits, 3)
})

test('minimum offsets match a full scan of both directions, including gains, losses and nonmonotone shifts', () => {
  for (const s of ['SPY', 'VTI'] as const) {
    const seen: Record<string, number> = {}
    for (let i = 1; i <= 200; i++)
      for (const k of [-i, i])
        for (const p of Object.values(study.days)) {
          const f = p[s]
          const result = replay(f, p.bell, k)
          if (f.held && f.close < 0.5 !== f.closeGrid[k + 200] < 5e7) seen.exit ??= k
          if (p.SPY.missing.length || p.VTI.missing.length) continue
          // Independent six-close rolling test on low sets, without the run builder.
          const low = new Set<number>()
          for (const [a, b] of f.lows) for (let m = a; m <= b; m++) low.add(m)
          const first = () => {
            let run = 0
            for (let m = 21; m < p.bell; m++) {
              run = low.has(m) ? run + 1 : 0
              if (run === 6) return m
            }
          }
          const a = first()
          for (const [m, l, r] of f.grid)
            if (k >= l && k <= r) {
              if (low.has(m)) low.delete(m)
              else low.add(m)
            }
          const b = first()
          assert.equal(result.before[0], a)
          assert.equal(result.after[0], b)
          if (a !== b)
            seen[
              a === undefined ? 'added' : b === undefined ? 'lost' : a < b ? 'late' : 'early'
            ] ??= k
        }
    const found = thresholds(study.days, s)
    assert.deepEqual(Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.tick])), seen)
    assert.deepEqual(
      seen,
      s === 'SPY'
        ? { early: 9, late: -6, added: 86, lost: -52, exit: 20 }
        : { early: 1, late: -1, added: 118, lost: -2, exit: -32 },
    )
  }
})
