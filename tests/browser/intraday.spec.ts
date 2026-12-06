import { test, expect } from '@playwright/test'
import type { IntradayBook, IntradayDay } from '../../src/lab/intradayData'
import type { Monitor } from '../../src/lab/openingMonitorData'

test('one ETF can recover from its first warning while the other still awaits its opening; compare the official close', async ({
  page,
}) => {
  const day = '2026-12-07',
    stamp = (clock: string) => day + 'T' + clock + ':00Z'
  const openAt = stamp('14:30'),
    closeAt = stamp('21:00'),
    hash = '782089554c0bc852fe2727b6e3ca17b006684456633df2f772cac27ce5f0d2ca'
  const sample = {
    price: 101,
    score: 0.54,
    kind: 'trade' as const,
    at: stamp('15:10'),
    observedAt: stamp('15:11'),
    digest: 'a'.repeat(64),
  }
  const base: IntradayDay = {
    openAt,
    closeAt,
    latest: sample,
    threshold: {
      flatScore: 0.54,
      lowestPrice: 80.8,
      firstBelow: {
        price: 98,
        score: 0.499,
        move: 98 / 101 - 1,
        precedingPrice: 98.01,
        precedingScore: 0.5,
      },
    },
    first: {
      ...sample,
      at: stamp('15:08'),
      kind: 'minute',
      score: 0.489,
      price: 97.8,
      latestAt: sample.at,
      latestPrice: sample.price,
      latestScore: 0.54,
    },
    scannedThrough: sample.at,
    closing: null,
  }
  const spy: IntradayBook = {
    version: 'etf-intraday-1',
    symbol: 'SPY',
    modelHash: hash,
    revision: 1,
    days: { [day]: base },
  }
  const vti: IntradayBook = {
    ...spy,
    symbol: 'VTI',
    days: {
      [day]: {
        ...base,
        latest: {
          ...sample,
          price: 58,
          score: null,
          at: stamp('14:52'),
          observedAt: stamp('14:53'),
        },
        threshold: null,
        first: null,
        scannedThrough: null,
      },
    },
  }
  for (const r of [spy, vti]) {
    const monitor: Monitor = {
      symbol: r.symbol,
      version: 'etf-observed-open-1',
      modelHash: hash,
      observations: 15,
      source: 'a'.repeat(40),
      nextObservation: stamp('21:20'),
      days: {
        [day]: {
          priorDay: '2026-12-04',
          priorPrice: 100,
          openAt,
          closeAt,
          nextOpenAt: '2026-12-08T14:30:00Z',
          opening: null,
          closing: null,
          sale: null,
        },
      },
    }
    await page.route('**/open-' + r.symbol.toLowerCase() + '.json*', (route) =>
      route.fulfill({ json: monitor }),
    )
    await page.route('**/intraday-' + r.symbol.toLowerCase() + '.json*', (route) =>
      route.fulfill({ json: r }),
    )
  }
  await page.clock.setFixedTime(new Date(stamp('15:12')))
  await page.goto('/?session=2026-12-07#lab-open')
  const s = page.getByRole('region', { name: 'SPY intraday readings' }),
    v = page.getByRole('region', { name: 'VTI intraday readings' })
  await expect(s).toContainText('$101.00')
  await expect(s).toContainText('54.00%')
  await expect(s).toContainText('$3.00 (2.97%)')
  await expect(s).toContainText('10:10:00 ET')
  await expect(s).toContainText('10:08:00 ET')
  await expect(s).toContainText('Already back at or above 50%')
  await expect(v).toContainText('$58.00')
  await expect(v).toContainText('Waiting for the verified opening receipt')
  await expect(v).toContainText('Quote over 10 minutes old')
  const finish = { actual: 0.48, action: 'sell' as const, agrees: true, recordedAt: stamp('21:26') }
  spy.days[day].closing = finish
  spy.revision++
  vti.days[day] = { ...base, closing: { ...finish, action: 'hold', actual: 0.51 } }
  vti.revision++
  await page.clock.setFixedTime(new Date(stamp('21:30')))
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(s).toContainText('Confirmed at the close')
  await expect(s).toContainText('48.00%')
  await expect(v).toContainText('warning did not become a sale')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('region', { name: 'SPY 盘中读数' })).toContainText('收盘正式减仓')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
