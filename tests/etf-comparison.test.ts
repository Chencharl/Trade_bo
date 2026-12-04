import assert from 'node:assert/strict'
import test from 'node:test'
import { compareEtfs, latestSession } from '../src/lab/etfComparison'
import { etfFixture } from './etf-fixture'

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-10, a + ' vs ' + b)
test('matched portfolios include entry costs, cash carry, paid dividends and drawdown from starting cash', () => {
  const a = etfFixture('SPY'),
    b = etfFixture('VTI')
  const r = compareEtfs(a, b)!
  assert.equal(r.sessions, 3)
  assert.equal(r.through, '2026-12-08')
  const buy = 1.0002 * 1.0001,
    sell = 0.9998 * 0.9999
  const qty = 10000 / (100 * buy)
  // Model owns the dividend before its sale at 90. Cash is held across the missed signal.
  const modelWealth = qty * (90 * sell + 1)
  near(r.SPY.model.net, modelWealth / 10000 - 1)
  near(r.SPY.model.drawdown, 1 - modelWealth / (qty * 110))
  near(r.VTI.model.drawdown, 1 - modelWealth / (qty * 105))
  near(r.SPY.market.net, ((qty + qty / (100 * buy)) * 120) / 10000 - 1)
  near(r.SPY.market.drawdown, 1 - 96 / 110)
  near(r.VTI.market.drawdown, 1 - 96 / 105)
  // The trend buys on the ex-date, so it receives no distribution.
  near(r.VTI.trend.net, 120 / (90 * buy) - 1)
  near(r.VTI.trend.drawdown, 0)
})

test('cutoff uses the last shared close and ignores SPY wealth before launch or after that close', () => {
  const a = etfFixture('SPY'),
    b = etfFixture('VTI')
  b.events = b.events.slice(0, 5)
  const common = compareEtfs(a, b)!
  assert.equal(common.through, '2026-12-04')
  assert.equal(common.sessions, 1)
  a.events[a.events.length - 1].level = 1000000
  a.accounts.market.ending = 1000000
  assert.deepEqual(compareEtfs(a, b), common)
  b.events = b.events.slice(0, 3)
  assert.equal(compareEtfs(a, b), null)
  const early = a.events[1]
  if (early.phase === 'close') early.recordedAt = '2026-12-04T14:31:00Z'
  assert.throws(() => compareEtfs(a, b), /Unmatched session/)
})

test('latest session separates the opening fill, daily close-to-close profit and next target', () => {
  const r = etfFixture('SPY'),
    events = r.events
  const qty = 10000 / (100 * 1.0002 * 1.0001),
    scale = r.protocol.baseClose / 100
  r.events = events.slice(0, 3)
  const open = latestSession(r)
  assert.equal(open.next, null)
  assert.equal(open.accounts.model.dayNet, null)
  near(open.accounts.model.trade!.shares, qty / scale)
  near(open.accounts.model.trade!.fill, 100 * 1.0002 * scale)
  near(open.accounts.model.trade!.cost, 10000 - qty * 100)
  r.events = events.slice(0, 4)
  const friday = latestSession(r)
  near(friday.accounts.model.dayNet!, qty * 110 - 10000)
  assert.equal(friday.accounts.model.target, 1)
  assert.equal(friday.next?.signal?.targets.model, 0)
  r.events = events.slice(0, 6)
  const monday = latestSession(r)
  assert.equal(monday.accounts.model.trade!.side, 'sell')
  near(monday.accounts.model.dayNet!, qty * (90 * 0.9998 * 0.9999 + 1 - 110))
  assert.equal(monday.next?.signal, null)
  r.events = events
  const tuesday = latestSession(r)
  near(tuesday.accounts.model.dayNet!, 0)
  assert.equal(tuesday.accounts.model.trade, null)
  assert.equal(tuesday.accounts.market.trade!.side, 'reinvest')
})
