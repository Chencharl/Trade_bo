import { test, expect } from '@playwright/test'
import { warningWaitFixture } from './warningWaitFixture'

test('compare planned and actual collections, isolate historical prices and recover a pending audit independently', async ({
  page,
}) => {
  const day = '2026-12-07'
  const stamp = (m: number, s = 0) =>
    new Date(Date.parse(day + 'T14:30:00Z') + m * 60000 + s * 1000)
      .toISOString()
      .replace('.000Z', '+00:00')
  let refreshed = false
  for (const symbol of ['SPY', 'VTI'] as const) {
    const f = symbol.toLowerCase()
    const { book, monitor } = warningWaitFixture(symbol)
    await page.route('**/open-' + f + '.json*', (r) => r.fulfill({ json: monitor }))
    await page.route('**/intraday-' + f + '.json*', (r) =>
      r.fulfill({ json: { ...book, days: {} } }),
    )
    await page.route('**/sampling/' + f + '/' + day + '.json*', (r) =>
      r.fulfill({
        json: {
          version: 'etf-sampling-1',
          symbol,
          day,
          openAt: stamp(0),
          closeAt: stamp(390),
          checkedThrough: stamp(refreshed ? 30 : 25),
          polls:
            symbol === 'SPY'
              ? {
                  [stamp(7)]: [{ at: stamp(8, 2), quoteAt: stamp(7, 50), fresh: true, price: 102 }],
                  [stamp(12)]: [{ at: stamp(13), quoteAt: stamp(5), fresh: false, price: 99 }],
                }
              : {},
          recovered:
            symbol === 'SPY' || refreshed
              ? { [stamp(2)]: { price: 86, receivedAt: stamp(21), digest: 'd'.repeat(64) } }
              : {},
        },
      }),
    )
  }
  await page.clock.setFixedTime(new Date(stamp(26)))
  await page.goto('/?session=' + day + '#lab-open')
  const log = page.getByRole('region', { name: 'Five-minute collection log' })
  await expect(log).toContainText('SPY 1 / 5 due windows live')
  await expect(log).toContainText('VTI 0 / 5 due windows live')
  const row = (key: string) => log.getByRole('rowheader', { name: key, exact: true }).locator('..')
  await expect(row('09:32').getByRole('cell').first()).toContainText('Missed live')
  await expect(row('09:32').getByRole('cell').first()).toContainText(
    'Backfilled $86.00 · 2026-12-07 09:51:00 ET',
  )
  await expect(row('09:32').getByRole('cell').last()).not.toContainText('Backfilled')
  await expect(row('09:37')).toContainText('09:38:02 live')
  await expect(row('09:42')).toContainText('stale quote')
  await log.getByRole('combobox').selectOption('live')
  await expect(log.getByRole('rowheader')).toHaveCount(1)
  await log.getByRole('combobox').selectOption('all')
  await expect(log.getByRole('rowheader')).toHaveCount(78)
  await expect(row('15:57')).toContainText('Upcoming')
  refreshed = true
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(row('09:32').getByRole('cell').last()).toContainText('Backfilled')
  await expect(page.getByRole('region', { name: 'SPY alert wait comparison' })).toContainText(
    '0 sampled warnings',
  )
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('region', { name: '五分钟采集对照' })).toContainText('行情滞后')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
