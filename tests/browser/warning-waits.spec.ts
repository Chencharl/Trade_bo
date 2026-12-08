import { test, expect } from '@playwright/test'
import { warningWaitFixture } from './warningWaitFixture'

test('compare the four delays on both funds, inspect a quote and its collection, and select the same wait by keyboard', async ({
  page,
}) => {
  for (const symbol of ['SPY', 'VTI'] as const) {
    const { book, archive, monitor, day } = warningWaitFixture(symbol)
    const fund = symbol.toLowerCase()
    await page.route('**/open-' + fund + '.json*', (r) => r.fulfill({ json: monitor }))
    await page.route('**/intraday-' + fund + '.json*', (r) => r.fulfill({ json: book }))
    await page.route('**/intraday/' + fund + '/' + day + '.json*', (r) =>
      r.fulfill({ json: archive }),
    )
  }
  await page.goto('/?session=2026-12-07#lab-open')
  const spy = page.getByRole('region', { name: 'SPY alert wait comparison' })
  const vti = page.getByRole('region', { name: 'VTI alert wait comparison' })
  for (const panel of [spy, vti]) {
    await expect(panel).toContainText('4 sampled warnings')
    await expect(panel.getByRole('row')).toHaveCount(5)
  }
  const row = (panel: typeof spy, index: number) =>
    panel.locator('tbody tr').nth(index).getByRole('cell')
  await expect(row(spy, 1)).toHaveText(['3', '1', '0 / 1', '-0.91%'])
  await expect(row(vti, 1)).toHaveText(['1', '2', '0 / 1', '-1.25%'])
  await expect(row(spy, 2)).toHaveText(['2', '2', '0 / 1', '-1.82%'])
  await expect(row(vti, 2)).toHaveText(['0', '3', '1 / 1', '—'])
  await expect(row(spy, 3)).toHaveText(['1', '3', '0 / 1', '-2.73%'])
  await spy.getByRole('button', { name: '10 min' }).focus()
  await page.keyboard.press('Enter')
  await expect(vti.getByRole('button', { name: '10 min' })).toHaveAttribute('aria-pressed', 'true')
  for (const panel of [spy, vti]) await panel.locator('summary').click()
  await expect(spy).toContainText('Confirmed 10:10:00 ET · $107.80')
  await expect(spy).toContainText('Available at poll 10:10:06 ET')
  await expect(vti).toContainText('Additional sale days missed versus immediate alerts · 1')
  await expect(vti).toContainText('Unconfirmed episodes with a sampling gap · 1')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('region', { name: 'VTI 提醒等待时间对照' })).toContainText(
    '相比即时提醒',
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
