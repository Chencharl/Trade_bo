import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { openingGap } from '../src/lab/openingGap'
import type { ForwardReport } from '../src/lab/forwardLedger'

function fixture() {
  const r: ForwardReport = JSON.parse(
    readFileSync('public/research/spy-forward-start.json', 'utf8'),
  )
  r.protocol.baseClose = 100
  const open = (date: string, level: number, distribution: number) => ({
    date,
    level,
    distribution,
    phase: 'open' as const,
    marketAt: date + 'T14:30:00Z',
    recordedAt: date + 'T14:53:00Z',
    run: null,
  })
  const first = open('2026-12-01', 100, 0)
  const second = open('2026-12-02', 101, 0.25)
  const close = {
    ...first,
    phase: 'close' as const,
    level: 102,
    marketAt: first.date + 'T21:00:00Z',
    recordedAt: first.date + 'T21:27:00Z',
    nextOpenAt: second.marketAt,
    signal: null,
  }
  r.events = [first, close, second]
  const fill = (
    e: typeof first,
    rule: 'model' | 'trend' | 'market',
    side: 'buy' | 'sell' | 'reinvest',
    shares: number,
    fillPrice: number,
    commission: number,
  ) => ({
    ...e,
    rule,
    side,
    shares,
    fillPrice,
    commission,
    notional: shares * fillPrice,
    slippage: shares * Math.abs(e.level - fillPrice),
  })
  r.fills = [
    fill(first, 'market', 'buy', 80, 100.02, 0.8),
    fill(first, 'trend', 'buy', 20, 100.02, 0.2),
    fill(second, 'market', 'reinvest', 1, 101.03, 0.01),
    fill(second, 'model', 'buy', 70, 101.03, 0.71),
    fill(second, 'trend', 'sell', 20, 100.97, 0.2),
  ]
  return r
}

test('opening gaps reconcile buys, sales and reinvestments with overnight shares and dividends', () => {
  const r = fixture()
  const actual = openingGap(r, '2026-12-02')
  assert.equal(actual.marketShares, 80)
  const expected = {
    model: {
      shares: 0,
      prior: -157.6,
      price: 80,
      dividend: -20,
      commission: -0.7,
      slippage: -2.07,
      total: -100.37,
    },
    trend: {
      shares: 20,
      prior: -118.2,
      price: 60,
      dividend: -15,
      commission: -0.19,
      slippage: -0.57,
      total: -73.96,
    },
  }
  for (const k of ['model', 'trend'] as const) {
    for (const field of Object.keys(expected[k]) as (keyof typeof expected.model)[]) {
      assert.ok(Math.abs(actual[k][field]! - expected[k][field]) < 1e-8, k + ' ' + field)
    }
  }
  // A later re-mark or fill must never change the opening retained in a shared link.
  const first = openingGap(r, '2026-12-01')
  r.events[2].level = 15
  r.fills.at(-1)!.notional = 50000
  r.accounts.model.ending = 123
  assert.deepEqual(openingGap(r, '2026-12-01'), first)
})

test('an unobserved open has only the carried gap; today’s fills cannot supply a price', () => {
  const r = fixture()
  r.events.pop()
  const result = openingGap(r, '2026-12-02')
  assert.ok(Math.abs(result.model.prior + 157.6) < 1e-8)
  assert.equal(result.marketShares, 80)
  assert.equal(result.model.shares, 0)
  for (const key of ['model', 'trend'] as const) {
    for (const field of ['price', 'dividend', 'commission', 'slippage', 'total'] as const) {
      assert.equal(result[key][field], null)
    }
  }
})
