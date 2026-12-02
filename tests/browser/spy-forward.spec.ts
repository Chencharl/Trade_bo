import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { ForwardReport } from '../../src/lab/forwardLedger'
const initial: ForwardReport = JSON.parse(
  readFileSync('public/research/spy-forward-start.json', 'utf8'),
)
const base = process.env.TRADEBO_SPY_URL || '/'
const feed = '**/forward-data/ledger.json*'

test('the forward test opens from Strategy Lab, reports an unavailable ledger and retries', async ({
  page,
}) => {
  await page.route(
    'https://api.github.com/repos/Chencharl/Trade_bo/git/ref/heads/forward-data*',
    (route) => route.fulfill({ status: 503, body: '' }),
  )
  let fail = true
  await page.route(feed, (route) =>
    fail ? route.fulfill({ status: 503, body: '' }) : route.fulfill({ json: initial }),
  )
  await page.goto(base + '#lab')
  await page.getByRole('link', { name: 'Forward test', exact: true }).click()
  await expect(page).toHaveURL(/#lab-forward$/)
  await expect(page.getByRole('alert')).toBeVisible()
  fail = false
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByRole('heading', { name: 'From signal to next open' })).toBeVisible()
  await expect(page.locator('.fw-accounts')).toContainText('$10,000.00')
  await expect(page.locator('.fw-gaps')).toContainText('—')
  await expect(page.getByText('No model exit has filled yet.', { exact: false })).toBeVisible()
  await page.getByRole('link', { name: 'Historical test', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'SPY at the next open' })).toBeVisible()
})

test('record times, missed signals, fills and each cash window remain legible on a phone', async ({
  page,
}) => {
  await page.route(
    'https://api.github.com/repos/Chencharl/Trade_bo/git/ref/heads/forward-data*',
    (route) => route.fulfill({ status: 503, body: '' }),
  )
  const r = structuredClone(initial)
  const header = {
    date: '2026-12-01',
    level: 100,
    marketAt: '2026-12-01T21:00:00Z',
    recordedAt: '2026-12-01T21:30:04Z',
    run: '123',
  }
  r.events = [
    {
      ...header,
      phase: 'close',
      signal: { probability: 0.45, targets: { model: 0, trend: 1, market: 1 } },
      nextOpenAt: '2026-12-02T14:30:00Z',
    },
    {
      ...header,
      date: '2026-12-02',
      phase: 'open',
      distribution: 0,
      marketAt: '2026-12-02T14:30:00Z',
      recordedAt: '2026-12-02T15:02:30Z',
    },
    {
      ...header,
      date: '2026-12-02',
      phase: 'close',
      marketAt: '2026-12-02T21:00:00Z',
      recordedAt: '2026-12-03T14:54:00Z',
      signal: null,
      nextOpenAt: '2026-12-03T14:30:00Z',
    },
  ]
  r.accounts.model = { ending: 10090, net: 0.009, fees: 7, target: 0 }
  r.accounts.trend.ending = 10100
  const windows = {
    model: { net: -0.0006, commission: 1, slippage: 2 },
    trend: { net: -0.02, commission: 0, slippage: 0 },
    market: { net: -0.02, commission: 0, slippage: 0 },
  }
  r.episodes = [
    {
      exit: '2026-12-02',
      reentry: '2026-12-04',
      through: '2026-12-04',
      days: 2,
      avoided: 0.05,
      missed: 0.03,
      windows,
    },
    {
      exit: '2026-12-08',
      reentry: null,
      through: '2026-12-08',
      days: 1,
      avoided: 0.01,
      missed: 0,
      windows,
    },
  ]
  r.fills = [
    {
      ...header,
      rule: 'model',
      side: 'sell',
      date: '2026-12-02',
      marketAt: '2026-12-02T14:30:00Z',
      recordedAt: '2026-12-02T15:02:30Z',
      commission: 1,
      slippage: 2,
      notional: 9998,
      shares: 10,
      fillPrice: 999.8,
    } as ForwardReport['fills'][number],
  ]
  await page.route(feed, (route) => route.fulfill({ json: r }))
  await page.goto(base + '#lab-forward')
  const gap = page.locator('.fw-gaps')
  await expect(gap).toContainText('−$10.00')
  await expect(gap).toContainText('+$90.00')
  await expect(page.locator('.fw-period')).toContainText('Still in cash')
  await page.getByLabel('Exit open').selectOption('2026-12-02')
  await expect(page.locator('.fw-spell')).toContainText('5.00%')
  await expect(page.locator('.fw-spell')).toContainText('3.00%')
  await expect(page.locator('.fw-spell')).toContainText('$3.00')
  await expect(page.getByText('+$194.00', { exact: true })).toHaveCount(2)
  await expect(page.getByText('Missed · carry', { exact: true })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: '16:30:04 ET' })).toBeVisible()
  await page.getByText('Simulated opening fills', { exact: false }).click()
  await expect(page.locator('.fw-details')).toContainText('10:02:30 ET')
  await expect(page.locator('.fw-details')).toContainText('$999.80')
  await page.getByRole('button', { name: '中文', exact: true }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('heading', { name: '从收盘信号到次日开盘' })).toBeVisible()
  await expect(page.getByText('漏记 · 延续仓位', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
test('a missed close, a pending instruction and an actual opening fill stay distinct', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-03T15:00:00Z'))
  const r = structuredClone(initial)
  r.protocol.baseClose = 100
  r.nextObservation = '2026-12-03T21:20:00Z'
  const close = (
    day: string,
    next: string,
    signal: {
      probability: number
      targets: { model: number; trend: number; market: number }
    } | null,
  ) => ({
    date: day,
    level: 100,
    phase: 'close' as const,
    marketAt: day + 'T21:00:00Z',
    recordedAt: signal ? day + 'T21:24:00Z' : next + 'T05:30:00Z',
    run: '123',
    signal,
    nextOpenAt: next + 'T14:30:00Z',
  })
  const open = (day: string) => ({
    date: day,
    phase: 'open' as const,
    distribution: 0,
    marketAt: day + 'T14:30:00Z',
    recordedAt: day + 'T14:55:00Z',
    run: '124',
    level: 101,
  })
  const s = { probability: 0.62, targets: { model: 1, trend: 0, market: 1 } }
  r.events = [
    close('2026-11-30', '2026-12-01', null),
    open('2026-12-01'),
    close('2026-12-01', '2026-12-02', s),
  ]
  const fill = (day: string, rule: 'model' | 'market') => ({
    ...open(day),
    rule,
    side: 'buy' as const,
    commission: 1,
    slippage: 2,
    fillPrice: 101.02,
    shares: 98.97,
    notional: 9998,
  })
  r.fills = [fill('2026-12-01', 'market')]
  await page.route(feed, (route) => route.fulfill({ json: r }))
  await page.goto(base + '#lab-forward')
  const panel = page.getByRole('region', { name: 'Opening review' })
  const trades = panel.getByRole('table', { name: 'Simulated opening trades' })
  const model = trades.getByRole('row', { name: /Neural model/ })
  await expect(model).toContainText('Buy SPY')
  await expect(model).toContainText('Awaiting print')
  await expect(model.getByRole('cell', { name: '—', exact: true })).toHaveCount(2)
  await expect(trades.getByRole('row', { name: /Trend filter/ })).toContainText('Keep cash')
  await page.getByLabel('Opening session').selectOption('2026-12-01')
  await expect(panel).toContainText('close signal missed')
  await expect(model).toContainText('Carry cash')
  await expect(model).toContainText('No trade')
  await expect(model.getByRole('cell', { name: '$0.00', exact: true })).toHaveCount(2)
  await expect(trades.getByRole('row', { name: /Buy & hold SPY/ })).toContainText(
    '98.9700 shares at $101.02',
  )
  await expect(panel).toContainText('+1.00% from prior close')
  const breakdown = panel.getByRole('table', { name: 'Opening gap versus holding SPY' })
  await expect(page).toHaveURL(/opening=2026-12-01#lab-forward$/)
  await expect(breakdown.getByRole('row', { name: /Commission difference/ })).toContainText(
    '+$1.00',
  )
  await page.getByLabel('Opening session').selectOption('2026-12-02')
  await expect(breakdown.getByRole('row', { name: /Net gap at this open/ })).toContainText('—')
  r.events.push(open('2026-12-02'))
  r.fills.push(fill('2026-12-02', 'model'))
  r.events.push(close('2026-12-02', '2026-12-03', s))
  await page.reload()
  await expect(page.getByLabel('Opening session')).toHaveValue('2026-12-02')
  await expect(breakdown.getByRole('row', { name: /Slippage difference/ })).toContainText('−$2.00')
  await expect(model).toContainText('$1.00')
  await expect(model).toContainText('$2.00')
  const trend = trades.getByRole('row', { name: /Trend filter/ })
  await expect(trend).toContainText('Keep cash')
  await expect(trend).toContainText('No trade')
  const journal = page
    .locator('.fw-section')
    .filter({ has: page.getByRole('heading', { name: 'Signals recorded after the close' }) })
  await journal.getByRole('button', { name: 'Missed (1)' }).click()
  await expect(journal.getByRole('row')).toHaveCount(2)
  await expect(journal).toContainText('2026-11-30 16:00:00 ET')
  await journal.getByRole('button', { name: 'Missed (1)' }).click()
  await expect(journal.getByRole('row')).toHaveCount(4)
})

test('an overdue branch cache is checked against a public immutable revision and never replaces a newer view', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-02T23:00:00Z'))
  const stale = structuredClone(initial)
  stale.nextObservation = '2026-12-02T21:20:00Z'
  const fresh = structuredClone(stale)
  fresh.events.push({
    date: '2026-12-02',
    phase: 'close',
    level: 100,
    run: '123',
    marketAt: '2026-12-02T21:00:00Z',
    recordedAt: '2026-12-02T21:25:00Z',
    signal: { probability: 0.69, targets: { model: 1, trend: 1, market: 1 } },
    nextOpenAt: '2026-12-03T14:30:00Z',
  })
  fresh.nextObservation = '2026-12-03T14:50:00Z'
  const sha = 'a'.repeat(40)
  let unavailable = false
  await page.route(feed, (route) => route.fulfill({ json: stale }))
  await page.route(
    'https://api.github.com/repos/Chencharl/Trade_bo/git/ref/heads/forward-data*',
    (route) =>
      unavailable
        ? route.fulfill({ status: 503, body: '' })
        : route.fulfill({ json: { object: { sha } } }),
  )
  await page.route('**/' + sha + '/ledger.json', (route) => route.fulfill({ json: fresh }))
  await page.goto(base + '#lab-forward')
  await expect(page.getByRole('region', { name: 'Opening review' })).toContainText('2026-12-02')
  await expect(page.locator('.fw-delay')).toHaveCount(0)
  unavailable = true
  const req = page.waitForResponse(
    (r) => r.url().includes('/git/ref/heads/forward-data') && r.status() === 503,
  )
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await req
  await expect(page.getByRole('region', { name: 'Opening review' })).toContainText('2026-12-02')
})
