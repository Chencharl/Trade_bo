import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
const { modelHash, version: protocol } = JSON.parse(
  readFileSync('research/etf-minute-forward.json', 'utf8'),
)
const version = 'etf-score-band-1',
  day = '2026-12-16'
const at = (m: number, sec = 0) => new Date(Date.UTC(2026, 11, 16, 15, m, sec)).toISOString()
const profile = { dates: ['2026-12-15'], count: 30, matched: 27, radius: 0.02 }
const calibration = { version, funds: { SPY: profile, VTI: profile } }
const fund = {
  receipt: at(-10),
  seen: at(-9),
  episodes: [],
  bars: [0, 1].map((i) => ({
    at: at(i),
    observedAt: at(i, 8),
    score: 0.5,
    price: 60,
    digest: '0'.repeat(64),
  })),
  ranges: { [at(0)]: [0.499, 0.5], [at(1)]: [0.499, 0.501] },
}
const book = {
  day,
  version: protocol,
  modelHash,
  calibration,
  openAt: at(-30),
  closeAt: at(360),
  through: at(1),
  finished: false,
  funds: { SPY: fund, VTI: { ...fund, ranges: { [at(1)]: [0.5, 0.501] } } },
  notices: { ['SPY|band|' + at(0)]: { number: 123, sentAt: at(0, 20) } },
}

test.beforeEach(async ({ page }) => {
  await page.route('https://raw.githubusercontent.com/**', (r) =>
    r.fulfill({ status: 404, body: '' }),
  )
  await page.route('https://api.github.com/**', (r) => r.fulfill({ status: 404, body: '' }))
  await page.route('**/api/etf-bands/**', (r) => r.fulfill({ status: 404, body: '' }))
  await page.route('**/minute-forward/' + day + '.json*', (r) => r.fulfill({ json: book }))
  await page.clock.setFixedTime(new Date(at(2, 12)))
})

test('side by side ranges distinguish strict 50% boundaries and link one receipt', async ({
  page,
}) => {
  await page.goto('/?session=' + day + '#lab-open')
  const band = page.getByRole('region', { name: 'Signal stability' })
  const left = band.getByRole('article', { name: 'SPY' })
  await expect(left).toContainText('Could flip at 50%')
  await expect(left).toContainText('49.900% – 50.100%')
  const link = left.locator('summary')
  await expect(link).toContainText('Crossings 1 · 10:00 ET · Alert sent')
  await link.focus()
  await page.keyboard.press('Enter')
  await expect(left.getByRole('link')).toHaveAttribute('href', /issues\/123$/)
  const right = band.getByRole('article', { name: 'VTI' })
  await expect(right).toContainText('Stable · invested')
  await expect(right).toContainText('Lower edge equals 50%')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 790 })
  await expect(page.getByRole('region', { name: '信号稳定性' })).toContainText('跨过 50% · 不稳定')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('only a newer local score replaces the public reading and missing ranges stay missing', async ({
  page,
}) => {
  await page.route('**/api/etf-bands/**', (r) =>
    r.fulfill({
      json: {
        day,
        modelHash,
        version,
        funds: {
          SPY: { at: at(2), score: 0.4997, pair: null, profile },
          VTI: { at: at(0), score: 0.3, pair: [0.2, 0.4], profile },
        },
      },
    }),
  )
  await page.goto('/?local=1&session=' + day + '#lab-open')
  const panel = page.locator('.score-bands')
  await expect(panel.locator('article').first()).toContainText('Local · 10:02 ET')
  await expect(panel.locator('article').first()).toContainText('Range unavailable')
  await expect(panel.locator('article').last()).toContainText('Published · 10:01 ET')
  await expect(panel).not.toContainText('30.000%')
})

test('closing audit separates an altered confirmation from a missing comparison and official hold', async ({
  page,
}) => {
  const review = {
    preview: false,
    profile,
    scored: 9,
    covered: 8,
    sample: { count: 8, matched: 1 },
    latest: [at(9), 0.501, 0.498, 0.505],
    crossings: [at(0)],
    stress: [[], [at(7)], []],
    yahoo: [[], []],
    three: null,
    close: { score: 0.5002, range: [0.499, 0.501], action: 'hold', recordedAt: at(385) },
  }
  await page.clock.setFixedTime(new Date(at(415)))
  await page.route('**/signal-bands.json*', (r) =>
    r.fulfill({
      json: {
        modelHash,
        version,
        days: { [day]: { asOf: at(405), funds: { SPY: review, VTI: review } } },
      },
    }),
  )
  await page.goto('/?session=' + day + '#lab-open')
  const left = page.locator('.score-bands article').first()
  await expect(left).toContainText('Decision could flip')
  await expect(left).toContainText('Hold 50.020%')
  await expect(left).toContainText('Changed')
  await expect(left).toContainText('All three readings · Insufficient data')
  await left.getByText('Confirmation times & coverage').click()
  await expect(left).toContainText('Lower edge 10:07')
  await expect(left).toContainText('First price missing')
})
