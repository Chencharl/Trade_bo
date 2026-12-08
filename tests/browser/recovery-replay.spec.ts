import { test, expect } from '@playwright/test'
import { warningWaitFixture } from './warningWaitFixture'

test('show live and recovered dots at their own times, then reconcile each closing receipt', async ({
  page,
}) => {
  const day = '2026-12-07'
  const stamp = (m: number) => new Date(Date.parse(day + 'T14:30:00Z') + m * 60000).toISOString()
  let closed = false
  for (const symbol of ['SPY', 'VTI'] as const) {
    const f = symbol.toLowerCase()
    const spy = symbol === 'SPY'
    const { book, monitor } = warningWaitFixture(symbol)
    await page.route('**/open-' + f + '.json*', (r) => r.fulfill({ json: monitor }))
    await page.route('**/intraday-' + f + '.json*', (r) =>
      r.fulfill({ json: { ...book, days: {} } }),
    )
    await page.route('**/replay/' + f + '/' + day + '.json*', (r) =>
      r.fulfill({
        json: {
          version: 'etf-recovery-replay-1',
          symbol,
          day,
          modelHash: book.modelHash,
          auditHash: 'a'.repeat(64),
          seedHash: spy
            ? 'e56b5481c198328a72eb2570ee7708ec8e66f091d39a088b7bbd8e1596c9dc13'
            : '76a79c149de595998048ba4510e4e1b794d36c80cd930691c97aefe93ec28ed0',
          openAt: stamp(0),
          closeAt: stamp(390),
          checkedThrough: stamp(closed ? 390 : 25),
          openingRecordedAt: stamp(5),
          live: [[stamp(15), 101, spy ? 0.54 : 0.49, stamp(16)]],
          replay: [
            [stamp(2), 100, 0.5, stamp(20)],
            [stamp(7), 99, 0.48, stamp(20)],
          ],
          comparison: {
            replayBelow: 1,
            beforeOpeningBelow: 0,
            extraFirstAlert: spy ? 1 : 0,
            earlierCandidateAt: spy ? null : stamp(7),
          },
          closing: closed
            ? { recordedAt: stamp(415), action: spy ? 'hold' : 'sell', actual: spy ? 0.55 : 0.47 }
            : null,
        },
      }),
    )
  }
  await page.clock.setFixedTime(new Date(stamp(25)))
  await page.goto('/?session=' + day + '#lab-open')
  const region = page.getByRole('region', { name: 'Recovered-price replay' })
  const spy = region.getByRole('article', { name: 'SPY replay' }),
    vti = region.getByRole('article', { name: 'VTI replay' })
  await expect(spy).toContainText('Possible extra first alerts · 1')
  await expect(vti).toContainText('Possible extra first alerts · 0')
  await expect(vti).toContainText('Possible earlier warning')
  await expect(spy).toContainText('Awaiting receipt')
  await expect(
    spy.getByRole('img', { name: 'SPY Live scores · 1 points' }).locator('ellipse'),
  ).toHaveCount(1)
  await expect(
    spy.getByRole('img', { name: 'SPY Replay scores · 2 points' }).locator('ellipse'),
  ).toHaveCount(2)
  await expect(region.locator('svg line')).toHaveCount(4)
  await expect(region.locator('svg :is(path,polyline)')).toHaveCount(0)
  const details = spy.locator('summary')
  await details.focus()
  await page.keyboard.press('Enter')
  const row = (time: string) =>
    spy.getByRole('rowheader', { name: time }).locator('..').getByRole('cell')
  await expect(row('09:32:00').first()).toBeEmpty()
  await expect(row('09:32:00').last()).toContainText('50.00% · $100.00')
  await expect(row('09:32:00').last()).toContainText('Before opening receipt')
  await expect(row('09:45:00').first()).toContainText('54.00%')
  await expect(row('09:45:00').last()).toBeEmpty()
  closed = true
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(spy).toContainText('Held 55.00%')
  await expect(vti).toContainText('Scheduled sale 47.00%')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('region', { name: '补采价回放' })).toContainText(
    '正式收盘 · 决定减仓 47.00%',
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
