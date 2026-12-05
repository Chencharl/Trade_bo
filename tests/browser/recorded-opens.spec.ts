import { test, expect } from '@playwright/test'
import type { Monitor, OpenDay } from '../../src/lab/openingMonitorData'
const monday = '2026-12-07',
  tuesday = '2026-12-08'
const session = (day: string, prior: string, next: string): OpenDay => ({
  priorDay: prior,
  priorPrice: 100,
  openAt: day + 'T14:30:00Z',
  closeAt: day + 'T21:00:00Z',
  nextOpenAt: next + 'T14:30:00Z',
  opening: null,
  closing: null,
  sale: null,
})
const report = (symbol: 'SPY' | 'VTI'): Monitor => ({
  symbol,
  version: 'etf-observed-open-1',
  modelHash: '782089554c0bc852fe2727b6e3ca17b006684456633df2f772cac27ce5f0d2ca',
  observations: 10,
  source: 'a'.repeat(40),
  nextObservation: monday + 'T14:50:00Z',
  days: { [monday]: session(monday, '2026-12-04', tuesday) },
})
test('a recorded gap arrives independently, closes are checked and the sale stays on its originating session', async ({
  page,
}) => {
  const spy = report('SPY'),
    vti = report('VTI')
  for (const r of [spy, vti])
    await page.route('**/open-' + r.symbol.toLowerCase() + '.json*', (route) =>
      route.fulfill({ json: r }),
    )
  await page.clock.setFixedTime(new Date('2026-12-05T17:00:00Z'))
  await page.goto('/?session=2026-12-07#lab-open')
  const s = page.getByRole('article', { name: 'SPY opening monitor' }),
    v = page.getByRole('article', { name: 'VTI opening monitor' })
  await expect(s).toContainText('Waiting for the opening print')
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const day = spy.days[monday]
  day.opening = {
    price: 96.12345,
    gap: -0.0387655,
    distribution: 0,
    preparedAt: monday + 'T14:54:00Z',
    recordedAt: monday + 'T14:53:00Z',
    shares: 10,
    flatScore: 0.53,
    lowestPrice: 76.9,
    firstBelow: {
      price: 95.83,
      score: 0.49999,
      move: 95.83 / 96.12345 - 1,
      precedingPrice: 95.84,
      precedingScore: 0.50001,
    },
  }
  spy.observations++
  await refresh()
  await expect(s).toContainText('Gap -3.88%')
  await expect(s).toContainText('$95.83')
  await expect(v).toContainText('Waiting for the opening print')
  day.closing = {
    price: 95.82,
    change: 95.82 / 96.12345 - 1,
    actual: 0.49,
    modeled: 0.49,
    agrees: true,
    action: 'sell',
    recordedAt: monday + 'T21:26:00Z',
  }
  spy.days[tuesday] = session(tuesday, monday, '2026-12-09')
  spy.observations++
  await refresh()
  await expect(s).toContainText('Recorded score 49.00%')
  await expect(s).toContainText('Sale pending')
  day.sale = {
    day: tuesday,
    marketAt: day.nextOpenAt,
    recordedAt: tuesday + 'T14:53:00Z',
    openPrice: 94,
    fill: 94 * 0.9998,
    shares: 10,
    fee: 94 * 0.9998 * 10 * 0.0001,
    slip: 94 * 10 * 0.0002,
    entry: '2026-12-04',
    overnightNet: -18.48,
    sessionNet: -60.28,
    positionNet: -75.98,
  }
  spy.observations++
  await refresh()
  await expect(s).toContainText('-$75.98')
  await expect(s).toContainText('10.0000 shares at $93.98')
  await page.getByLabel('Session (ET)').selectOption(tuesday)
  await expect(s).toContainText('Sale from the preceding signal')
  await expect(s).toContainText('-$75.98')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(s.or(page.getByRole('article', { name: 'SPY 开盘跟踪' }))).toContainText(
    '上次收盘信号',
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
