import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
test.beforeEach(async ({ page }) => {
  await page.route('https://raw.githubusercontent.com/**', (r) =>
    r.fulfill({ status: 404, body: '' }),
  )
  await page.route('https://api.github.com/**', (r) => r.fulfill({ status: 404, body: '' }))
})
const protocol = JSON.parse(readFileSync('research/etf-minute-forward.json', 'utf8'))
const day = protocol.start
const stamp = (minute: number, sec = 0) =>
  new Date(Date.UTC(2026, 11, 10, 15, minute, sec)).toISOString()
const bar = (m: number, p: number, score: number) => ({
  at: stamp(m),
  price: p,
  score,
  observedAt: stamp(m, 8),
  digest: 'a'.repeat(64),
})
const bars = [
  bar(0, 100, 0.49),
  bar(1, 100, 0.47),
  bar(2, 99, 0.46),
  bar(3, 99, 0.48),
  bar(4, 98, 0.47),
  bar(5, 99, 0.49999),
  bar(6, 99, 0.5),
  bar(7, 100, 0.49),
  bar(9, 98, 0.44),
]
const book = {
  version: protocol.version,
  modelHash: protocol.modelHash,
  day,
  openAt: stamp(-30),
  closeAt: stamp(360),
  through: stamp(9),
  finished: false,
  funds: {
    SPY: {
      receipt: stamp(-15),
      seen: stamp(-1, 55),
      bars,
      episodes: [
        { first: bars[0], five: bars[5], recovery: bars[6], end: 'recovered' },
        { first: bars[7], five: null, recovery: null, end: 'gap' },
        { first: bars[8], five: null, recovery: null, end: 'open' },
      ],
    },
    VTI: { receipt: null, seen: null, bars: [], episodes: [] },
  },
  notices: { ['SPY|5 min|' + stamp(0)]: { number: 123, sentAt: stamp(5, 17) } },
}
const closing = {
  action: 'sell',
  score: 0.46,
  marketAt: stamp(360),
  recordedAt: stamp(389),
  nextOpenAt: '2026-12-11T14:30:00Z',
  fill: {
    marketAt: '2026-12-11T14:30:00Z',
    recordedAt: '2026-12-11T14:55:01Z',
    side: 'sell',
    fillPrice: 99.98,
    shares: 2,
    commission: 0.019996,
    slippage: 0.04,
  },
}
test('read both forward rules and their delivery, gaps and verified paper fill', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-10T15:09:20Z'))
  await page.route('**/minute-forward-index.json*', (r) =>
    r.fulfill({ json: { version: protocol.version, dates: [day] } }),
  )
  await page.route('**/open-*.json*', (r) => r.fulfill({ status: 503, body: '' }))
  await page.route('**/minute-forward/' + day + '.json*', (r) => r.fulfill({ json: book }))
  await page.route('**/minute-forward-checks.json*', (r) =>
    r.fulfill({ json: { version: protocol.version, funds: { SPY: { [day]: closing }, VTI: {} } } }),
  )
  await page.route('**/minute-coverage/' + day + '.json*', (r) =>
    r.fulfill({
      json: {
        day,
        version: 'etf-minute-coverage-1',
        modelHash: protocol.modelHash,
        openAt: book.openAt,
        closeAt: book.closeAt,
        funds: {
          SPY: {
            receipt: stamp(-15),
            expected: 24,
            timely: 8,
            recovered: {
              [stamp(8)]: {
                price: 98,
                score: 0.41,
                digest: 'a'.repeat(64),
                receivedAt: stamp(9, 1),
              },
            },
          },
          VTI: { receipt: null, expected: 0, timely: 0, recovered: {} },
        },
      },
    }),
  )
  await page.goto('/#lab-open')
  const section = page.locator('.fw-study')
  await expect(section).toHaveAccessibleName('Forward minute warnings')
  const spy = section.getByRole('article', { name: 'SPY forward warnings' })
  await expect(spy).toContainText('3 immediate')
  await expect(spy).toContainText('1 confirmed at 5 min')
  const row = spy.getByRole('row').filter({ hasText: '10:05:00' })
  await expect(row).toContainText('10:00:00')
  await expect(row).toContainText('-1.000%')
  await expect(row).toContainText('10:06:00')
  await expect(row.getByRole('link')).toHaveText('Sent 10:05:17')
  await expect(spy).toContainText('Missed minutes 16')
  await expect(spy).toContainText('9 / 25 due')
  await expect(spy).toContainText('36.0%')
  await expect(spy.locator('.mc-metrics dt + dd')).toHaveText(['36.0%', '8 s', '1'])
  await spy.locator('summary').focus()
  await page.keyboard.press('Enter')
  const detail = spy.getByRole('region', { name: 'SPY minute log' })
  await expect(detail.getByRole('row').filter({ hasText: '10:08' })).toContainText(
    '$98.00 · 41.00%',
  )
  await spy.locator('summary').click()
  await expect(spy).toContainText('Unknown after gap')
  await expect(spy).toContainText('Sold 2.0000 × $99.9800')
  await expect(section.getByRole('article', { name: 'VTI forward warnings' })).toContainText(
    'Opening receipt overdue',
  )
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 800 })
  await expect(page.getByText('缺采后未知', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('an empty finished ledger stays at zero even with recovered low scores', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-10T22:00:00Z'))
  const empty = { receipt: null, seen: null, bars: [], episodes: [] }
  const replay = {
    receipt: stamp(-4, 35),
    expected: 363,
    timely: 0,
    recovered: Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => [
        stamp(i),
        { price: 90, score: 0.4, receivedAt: stamp(366), digest: 'b'.repeat(64) },
      ]),
    ),
  }
  await page.route('**/open-*.json*', (r) => r.fulfill({ status: 503, body: '' }))
  await page.route('**/minute-forward/' + day + '.json*', (r) =>
    r.fulfill({
      json: {
        ...book,
        finished: true,
        through: stamp(359),
        funds: { SPY: empty, VTI: empty },
        notices: {},
      },
    }),
  )
  await page.route('**/minute-coverage/' + day + '.json*', (r) =>
    r.fulfill({
      json: {
        day,
        version: 'etf-minute-coverage-1',
        modelHash: protocol.modelHash,
        openAt: book.openAt,
        closeAt: book.closeAt,
        funds: { SPY: replay, VTI: replay },
      },
    }),
  )
  await page.goto('/?session=' + day + '#lab-open')
  for (const s of ['SPY', 'VTI']) {
    const card = page.getByRole('article', { name: s + ' forward warnings' })
    await expect(card.locator('.mc-metrics dt + dd')).toHaveText(['0.0%', '—', '6'])
    await expect(card).toContainText('0 / 363 due')
    await expect(card).toContainText('Blank 357')
    await expect(card).toContainText('Warning activity is unknown')
    await expect(card).toContainText('— immediate')
    await expect(card).not.toContainText('No breach')
  }
})
