import { expect, test } from '@playwright/test'
import { etfFixture } from '../etf-fixture'

test('ETF comparison advances on shared closes, shows a separate hold benchmark and survives a failed refresh', async ({
  page,
}) => {
  const spy = etfFixture('SPY'),
    vti = etfFixture('VTI')
  const history = vti.events
  vti.events = history.slice(0, 3)
  await page.clock.setFixedTime(new Date('2026-12-08T22:00:00Z'))
  await page.route('**/forward-data/ledger.json*', (r) => r.fulfill({ json: spy }))
  let failed = false
  await page.route('**/forward-data/vti.json*', (r) =>
    failed ? r.fulfill({ status: 503 }) : r.fulfill({ json: vti }),
  )
  await page.route('**/git/ref/heads/forward-data*', (r) => r.fulfill({ status: 503 }))
  await page.goto('/#lab')
  await page.getByRole('link', { name: 'SPY vs VTI' }).click()
  const returns = page.getByRole('table', { name: 'Net return', exact: true })
  await expect(page.getByRole('status')).toContainText('Waiting for the first shared close')
  await expect(returns).toHaveCount(0)
  vti.events = history
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await refresh()
  await expect(page.getByText(/3 closes/)).toBeVisible()
  await expect(returns.getByRole('row', { name: /Neural model/ })).toContainText('-9.05%')
  const dd = page.getByRole('table', { name: 'Maximum drawdown' })
  await expect(dd.getByRole('row', { name: /Buy & hold/ })).toContainText('12.73%')
  failed = true
  await refresh()
  await expect(page.getByRole('alert')).toContainText('VTI')
  await expect(page.getByText(/3 closes/)).toBeVisible()
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 830 })
  await expect(page.getByRole('table', { name: '最大回撤' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
