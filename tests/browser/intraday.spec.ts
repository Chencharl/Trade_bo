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
  await expect(s).toContainText('The closing signal scheduled a paper sale')
  await expect(s).toContainText('48.00%')
  await expect(v).toContainText('No sale was scheduled')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('region', { name: 'SPY 盘中读数' })).toContainText('收盘正式减仓')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('saved session paths keep price-only minutes and gaps, and distinguish a confirmed sale from a recovery', async ({
  page,
}) => {
  const day = '2026-12-07',
    start = Date.parse(day + 'T14:30:00Z'),
    stamp = (m: number) => new Date(start + m * 60000).toISOString()
  const hash = '782089554c0bc852fe2727b6e3ca17b006684456633df2f772cac27ce5f0d2ca'
  let publishClose = false
  for (const symbol of ['SPY', 'VTI'] as const) {
    const spy = symbol === 'SPY',
      openAt = stamp(0),
      closeAt = stamp(390)
    const { version, modelHash } = { version: 'etf-intraday-2', modelHash: hash }
    const points = (m: number, score: number | null): [string, number, number | null, 'minute'] => [
      stamp(m),
      100 + m,
      score,
      'minute',
    ]
    const last = spy ? 11 : 20,
      score = spy ? 0.5 : 0.52
    const batches = [
      {
        at: stamp(2),
        quoteAt: stamp(2),
        price: 102,
        digest: 'a'.repeat(64),
        joined: true,
        openingAt: null,
        points: [points(2, null)],
      },
      {
        at: stamp(6),
        quoteAt: stamp(6),
        price: 106,
        digest: 'b'.repeat(64),
        joined: true,
        openingAt: stamp(3),
        points: [points(3, 0.55), points(4, 0.49), points(5, 0.48), points(6, 0.47)],
      },
      {
        at: stamp(last),
        quoteAt: stamp(last),
        price: 100 + last,
        digest: 'c'.repeat(64),
        joined: spy,
        openingAt: stamp(3),
        points: spy
          ? [points(7, 0.47), points(8, 0.51), points(9, 0.48), points(10, 0.44), points(11, 0.5)]
          : [points(20, 0.52)],
      },
    ]
    const c = {
      actual: spy ? 0.48 : 0.52,
      action: spy ? 'sell' : 'hold',
      agrees: true,
      recordedAt: stamp(415),
    }
    const latest = {
      at: stamp(last),
      price: 100 + last,
      score,
      kind: 'minute',
      observedAt: stamp(last),
      digest: 'c'.repeat(64),
    }
    const row = {
      openAt,
      closeAt,
      latest,
      threshold: { flatScore: score, lowestPrice: 99, firstBelow: null },
      first: {
        ...latest,
        at: stamp(4),
        price: 104,
        score: 0.49,
        observedAt: stamp(6),
        latestAt: stamp(6),
        latestPrice: 106,
        latestScore: 0.47,
      },
      scannedThrough: stamp(last),
      closing: c,
      ...(spy ? { batches } : { historyArchived: true }),
    }
    const updatedRow = {
      ...row,
      latest: { ...latest, at: stamp(13), observedAt: stamp(13), price: 113 },
      scannedThrough: stamp(13),
      batches: [
        ...batches,
        {
          ...batches[2],
          at: stamp(13),
          quoteAt: stamp(13),
          price: 113,
          points: [points(12, 0.48), points(13, 0.5)],
        },
      ],
    }
    const monitor = {
      symbol,
      version: 'etf-observed-open-1',
      modelHash: hash,
      observations: 10,
      source: 'a'.repeat(40),
      nextObservation: stamp(1000),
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
    await page.route('**/open-' + symbol.toLowerCase() + '.json*', (r) =>
      r.fulfill({ json: monitor }),
    )
    await page.route('**/intraday-' + symbol.toLowerCase() + '.json*', (r) =>
      r.fulfill({
        json: {
          version,
          symbol,
          modelHash,
          revision: publishClose ? 5 : 4,
          days: { [day]: spy ? (publishClose ? updatedRow : { ...row, closing: null }) : row },
        },
      }),
    )
    if (!spy)
      await page.route('**/intraday/vti/' + day + '.json*', (r) =>
        r.fulfill({ json: { version, symbol, modelHash, day, openAt, closeAt, batches } }),
      )
  }
  await page.goto('/?session=' + day + '#lab-open')
  const s = page.getByRole('group', { name: 'SPY session history' }),
    v = page.getByRole('group', { name: 'VTI session history' })
  const rows = s.getByRole('region', { name: 'Warning episodes' }).getByRole('button')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0).locator('[data-column=duration] .episode-value')).toHaveText('4 min')
  await expect(rows.nth(1).locator('[data-column=duration] .episode-value')).toHaveText('2 min')
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(v.locator('.episode-highlight')).toHaveAttribute('data-start', stamp(4))
  await rows.nth(0).click()
  await expect(s.locator('.episode-highlight')).toHaveAttribute('data-start', stamp(4))
  await expect(rows.nth(0)).toHaveAttribute('aria-pressed', 'true')
  await rows.nth(1).focus()
  await page.keyboard.press('Space')
  await expect(s.locator('.episode-highlight')).toHaveAttribute('data-start', stamp(9))
  await expect(v.locator('.episode-highlight')).toHaveAttribute('data-start', stamp(4))
  await expect(v.locator('.episode-highlight > g')).toHaveCount(2)
  await expect(v.locator('[data-column=duration] .episode-value')).toBeEmpty()

  await expect(s).toContainText('Awaiting receipt')
  publishClose = true
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(s).toContainText('Sale scheduled')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(2).locator('[data-column=duration] .episode-value')).toHaveText('1 min')
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(s).toContainText('09:34:00 ET')
  await expect(s).toContainText('16:25:00 ET')
  await expect(v).toContainText('Sampling gap. Recovery duration is unknown.')
  await expect(v).toContainText('Continue holding')
  expect((await v.locator('.score-path').getAttribute('d'))?.match(/M/g)?.length).toBe(2)
  expect(await s.locator('.score-dot').count()).toBe((await s.locator('.price-dot').count()) - 1)
  await s.locator('summary').focus()
  await page.keyboard.press('Enter')
  await s.getByLabel('Collection').selectOption(stamp(2))
  await expect(s.getByRole('table')).toContainText('—')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 800 })
  await expect(page.getByRole('group', { name: 'VTI 盘中历史' })).toContainText('回升用时留空')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
