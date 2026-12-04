import { expect, test } from '@playwright/test'
import { etfFixture } from '../etf-fixture'

test('Friday receipts show the Monday paper plan even when the review archive is unavailable', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-04T22:00:00Z'))
  const spy = etfFixture('SPY'),
    vti = etfFixture('VTI')
  for (const [s, r] of [
    ['ledger', spy],
    ['vti', vti],
  ] as const) {
    r.events = r.events.slice(0, 4)
    const friday = r.events[3]
    if (friday.phase === 'close' && friday.signal) friday.signal.probability = 0.4
    r.nextObservation = '2026-12-07T14:50:00Z'
    await page.route('**/forward-data/' + s + '.json*', (route) => route.fulfill({ json: r }))
  }
  const close = spy.events[3]
  if (close.phase !== 'close' || !close.signal) throw Error('Missing close fixture')
  const evidence = {
    version: 'etf-signal-evidence-1',
    symbol: 'SPY',
    close: close.date,
    recordedAt: close.recordedAt,
    nextOpenAt: close.nextOpenAt,
    dailyReview: '2026-12-07T21:00:00Z',
    monthlyReview: '2026-12-31T21:00:00Z',
    signal: close.signal,
    trend: {
      monthEnd: '2026-11-30',
      branch: 'negative-return',
      nextRule: 'empty-band',
      threeMonth: -0.04,
      aboveMean: 0.003,
      floor: 0.05,
      ceiling: 0.01,
    },
  }
  await page.route('**/forward-data/signal-spy.json*', (r) => r.fulfill({ json: evidence }))
  await page.route('**/forward-data/signal-vti.json*', (r) => r.fulfill({ json: evidence })) // Wrong ETF.
  await page.route('**/git/ref/heads/forward-data*', (r) => r.fulfill({ status: 503 }))
  await page.route('**/reviews/index.json*', (r) => r.fulfill({ status: 503 }))
  await page.goto('/#lab-etf-reviews')
  const panel = page.getByRole('region', { name: 'Latest paper-trading update' })
  const fund = panel.getByRole('article', { name: 'SPY latest paper session' })
  await expect(fund).toContainText('2026-12-07 09:30:00 ET')
  await expect(fund).toContainText('Sell to cash')
  await expect(fund).toContainText('The trend rule cannot sell at the next month-end')
  await expect(fund).toContainText('10.00 pp below the 50.00% cutoff')
  const control = fund.locator('summary').filter({ hasText: 'Thresholds and review times' })
  await control.focus()
  await control.press('Enter')
  await expect(fund.getByText(/at least.*5.00%.*at most.*1.00%/)).toBeVisible()
  await expect(fund).toContainText('2026-12-31 16:00:00 ET')
  const other = panel.getByRole('article', { name: 'VTI latest paper session' })
  await expect(other).toContainText('Waiting for trend evidence matching this close')
  await expect(other).not.toContainText('The trend rule cannot sell')

  await expect(fund).toContainText('Buy at the open')
  await expect(fund.getByRole('row', { name: /Model/ })).toContainText('+$996.70')
  await expect(fund.getByRole('row', { name: /Model/ })).toContainText('Cost $3.00')
  await expect(fund.getByRole('row', { name: /Trend/ })).toContainText('Held cash')
  await expect(page.getByRole('alert')).toContainText('archive')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('heading', { name: '最新模拟交易动态' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('an open fill is visible before closing P&L and a missed signal never offers a new order', async ({
  page,
}) => {
  const spy = etfFixture('SPY')
  const events = spy.events
  spy.events = events.slice(0, 5)
  spy.nextObservation = '2026-12-07T21:20:00Z'
  await page.clock.setFixedTime(new Date('2026-12-07T16:00:00Z'))
  await page.route('**/forward-data/ledger.json*', (r) => r.fulfill({ json: spy }))
  await page.route('**/forward-data/vti.json*', (r) => r.fulfill({ json: etfFixture('VTI') }))
  await page.route('**/git/ref/heads/forward-data*', (r) => r.fulfill({ status: 503 }))
  await page.goto('/#lab')
  const fund = page.getByRole('article', { name: 'SPY latest paper session' })
  await expect(fund).toContainText('Day P&L is pending')
  await expect(fund).toContainText('Signal used at the open')
  await expect(fund).toContainText('Model score')
  await expect(fund.getByRole('row', { name: /Model/ })).toContainText('Sold')
  await expect(
    fund.getByRole('row', { name: /Model/ }).getByText('—', { exact: true }),
  ).toHaveCount(2)
  spy.events = events.slice(0, 6)
  spy.events[5].recordedAt = '2026-12-08T06:30:00Z'
  spy.nextObservation = '2026-12-08T14:50:00Z'
  await page.clock.setFixedTime(new Date('2026-12-08T16:30:00Z'))
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(fund).toContainText('Close signal missed')
  await expect(fund).not.toContainText('Model score')
  await expect(fund).toContainText('Receipt overdue')
  await expect(fund).not.toContainText('Buy at the open')
})
