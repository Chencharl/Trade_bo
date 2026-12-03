import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { etfFixture } from '../etf-fixture'
import type { Index, Week } from '../../src/lab/sessionReports'

function archive(count: number) {
  const dir = mkdtempSync(join(tmpdir(), 'tradebo-reviews-'))
  try {
    for (const s of ['SPY', 'VTI'] as const) {
      const r = etfFixture(s)
      const missed = r.events[5]
      missed.recordedAt = '2026-12-08T06:30:00Z'
      if (count > 8) {
        const last = r.events[7]
        if (last.phase !== 'close' || !last.signal) throw Error('Missing closing signal')
        last.signal.targets = { model: 1, trend: 0, market: 1 }
        r.events.push({
          ...r.events[6],
          date: '2026-12-09',
          marketAt: '2026-12-09T14:30:00Z',
          recordedAt: '2026-12-09T14:55:00Z',
          level: 98,
        })
      }
      r.events = r.events.slice(0, count)
      writeFileSync(join(dir, s === 'SPY' ? 'ledger.json' : 'vti.json'), JSON.stringify(r))
    }
    execFileSync('python3', ['scripts/etf_session_reviews.py', dir])
    const index: Index = JSON.parse(readFileSync(join(dir, 'reviews/index.json'), 'utf8'))
    const files = Object.fromEntries(
      index.weeks.map((e) => [
        e.blob,
        readFileSync(join(dir, 'reviews', e.week + '.json'), 'utf8'),
      ]),
    )
    files[index.pathBlob!] = readFileSync(join(dir, 'reviews', 'path.json'), 'utf8')
    return { index, files }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('daily date links, missed signals, matched weekly drivers and mobile controls', async ({
  page,
}) => {
  const frozen = archive(8)
  await page.route('**/reviews/index.json*', (r) => r.fulfill({ json: frozen.index }))
  await page.route('**/git/blobs/*', (r) =>
    r.fulfill({
      body: frozen.files[r.request().url().split('/').pop()!],
      contentType: 'application/json',
    }),
  )
  await page.goto('/?date=2026-12-07#lab-etf-reviews')
  const day = page.getByRole('combobox', { name: 'Trading day', exact: true })
  const receipts = page.getByRole('table', { name: 'Session receipts' })
  await expect(day).toHaveValue('2026-12-07')
  await expect(receipts).toContainText('2026-12-04 · close signal')
  await expect(receipts.getByText(/Sold .* shares/)).toHaveCount(2)
  const weekly = page.getByRole('table', { name: 'Weekly dollar contributions' })
  await expect(weekly.getByRole('row').nth(2)).toContainText('12-07')
  await page.getByRole('combobox', { name: 'Compare', exact: true }).selectOption('SPY')
  await page.getByRole('combobox', { name: 'Sort days by', exact: true }).selectOption('position')
  const row = weekly.getByRole('row').filter({ has: page.getByRole('link', { name: '12-08' }) })
  await row.getByRole('link').click()
  await expect(day).toHaveValue('2026-12-08')
  await expect(page).toHaveURL(/date=2026-12-08#lab-etf-reviews/)
  await expect(receipts).toContainText('Missed · carry position')
  await expect(receipts).toContainText('Held ')
  await page.getByRole('combobox', { name: 'Strategy', exact: true }).selectOption('trend')
  await page
    .getByRole('combobox', { name: 'Week starting', exact: true })
    .selectOption('2026-11-30')
  await expect(day).toHaveValue('2026-12-04')
  await expect(receipts).toContainText('2026-12-03 · close signal')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('table', { name: '每周美元归因' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('pending dates, partial closes, immutable fallback and safe refresh', async ({ page }) => {
  let data = archive(2)
  let wrongBytes = false
  await page.route('**/reviews/index.json*', (r) => r.fulfill({ json: data.index }))
  await page.route('**/git/blobs/*', (r) => r.fulfill({ status: 503 }))
  await page.route('**/reviews/path.json*', (r) =>
    r.fulfill({ body: data.files[data.index.pathBlob!] }),
  )
  await page.route(/\/reviews\/\d{4}-\d\d-\d\d\.json/, (r) => {
    const entry = data.index.weeks.find((e) => r.request().url().includes(e.week))!
    const valid = data.files[entry.blob]
    return r.fulfill({ body: wrongBytes ? valid + ' ' : valid })
  })
  await page.goto('/?date=2026-12-04#lab-etf-reviews')
  const book = page.getByRole('table', { name: 'Session receipts' })
  await expect(book.getByText('Awaiting receipt')).toHaveCount(4)
  await expect(page.getByRole('table', { name: 'Weekly dollar contributions' })).toHaveCount(0)
  data = archive(8)
  wrongBytes = true
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await refresh()
  await expect(page.getByRole('alert')).toContainText('last verified week')
  await expect(book.getByText('Awaiting receipt')).toHaveCount(4)
  wrongBytes = false
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(book.getByText('Awaiting receipt')).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Trading day', exact: true })).toHaveValue(
    '2026-12-04',
  )
  const week: Week = JSON.parse(data.files[data.index.weeks[0].blob])
  expect(week.commonCloses).toEqual(['2026-12-04'])
})

test('paired paths link both opening trades to one interval and survive a refresh', async ({
  page,
}) => {
  let data = archive(6)
  await page.route('**/reviews/index.json*', (r) => r.fulfill({ json: data.index }))
  await page.route('**/git/blobs/*', (r) =>
    r.fulfill({ body: data.files[r.request().url().split('/').pop()!] }),
  )
  await page.goto('/#lab-etf-reviews')
  const chart = page.getByRole('region', { name: 'Growth of $10,000 and drawdown' })
  await chart.getByRole('button', { name: 'SPY Model Sold 2026-12-07' }).click()
  await expect(chart).toContainText('Still in cash through 2026-12-07 close')
  await expect(chart.getByRole('button', { name: /SPY Model Bought back/ })).toHaveCount(0)
  await chart.getByRole('button', { name: 'Drawdown', exact: true }).click()
  await expect(chart.getByRole('group', { name: 'SPY drawdown chart' })).toBeVisible()
  data = archive(9)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const buy = chart.getByRole('button', { name: 'SPY Model Bought back 2026-12-09' })
  await buy.focus()
  await buy.press('Enter')
  await expect(chart).toContainText('Bought back 2026-12-09 open')
  const index = data.index
  const spell = JSON.parse(data.files[index.pathBlob!]).funds.SPY.spells.find(
    (s: { rule: string }) => s.rule === 'model',
  )
  const money = (n: number) =>
    Math.abs(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  const numbers = chart.locator('.spell-numbers dd')
  await expect(numbers.nth(0)).toHaveText(money(spell.avoided))
  await expect(numbers.nth(1)).toHaveText(money(spell.missed))
  await expect(numbers.nth(3)).toHaveText((spell.net < 0 ? '−' : '+') + money(spell.net))
  await chart.getByRole('button', { name: 'VTI Trend Sold 2026-12-09' }).click()
  await expect(chart).toContainText('Still in cash through 2026-12-09 open')
  await chart.getByRole('button', { name: '2026-12-09 receipts' }).click()
  await expect(page.getByRole('combobox', { name: 'Trading day' })).toHaveValue('2026-12-09')
  await expect(page.getByRole('table', { name: 'Session receipts' })).toContainText(
    '2026-12-08 · close signal',
  )
  await page.setViewportSize({ width: 320, height: 810 })
  await page.getByRole('button', { name: '中文' }).click()
  await expect(
    page
      .getByRole('region', { name: '一万美元的净值与回撤' })
      .getByText('扣费后相对持有 VTI', { exact: true }),
  ).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
