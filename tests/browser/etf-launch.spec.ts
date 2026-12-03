import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { etfFixture } from '../etf-fixture'
import type { Recap } from '../../src/lab/launchReport'

function review(spyEvents: number, vtiEvents: number): Recap {
  const dir = mkdtempSync(join(tmpdir(), 'tradebo-launch-test-'))
  try {
    for (const symbol of ['SPY', 'VTI'] as const) {
      const r = etfFixture(symbol)
      if (symbol === 'VTI') {
        const close = r.events[1]
        if (close.phase === 'close' && close.signal)
          close.signal = { probability: 0.33, targets: { model: 0, trend: 1, market: 1 } }
      }
      r.events = r.events.slice(0, symbol === 'SPY' ? spyEvents : vtiEvents)
      writeFileSync(join(dir, symbol === 'SPY' ? 'ledger.json' : 'vti.json'), JSON.stringify(r))
    }
    return JSON.parse(
      execFileSync('python3', ['scripts/etf_launch_recap.py', dir], { encoding: 'utf8' }),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('dated recap advances independently by receipt and keeps a completed first day', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-04T21:32:00Z'))
  await page.route('**/forward-data/ledger.json*', (r) => r.fulfill({ json: etfFixture('SPY') }))
  await page.route('**/forward-data/vti.json*', (r) => r.fulfill({ json: etfFixture('VTI') }))
  let snapshot = review(0, 0)
  let fail = false,
    reads = 0
  await page.route('**/recap-2026-12-04.json*', (r) => {
    reads++
    return fail ? r.fulfill({ status: 503 }) : r.fulfill({ json: snapshot })
  })
  await page.goto('/#lab-etfs')
  await page.getByRole('link', { name: 'Dec 3–4 recap' }).click()
  const book = page.getByRole('table', { name: 'First-session receipts' })
  await expect(book.getByText('Awaiting receipt')).toHaveCount(6)
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  snapshot = review(2, 0)
  await refresh()
  await expect(book.getByText('Hold SPY', { exact: true })).toBeVisible()
  await expect(book.getByText('Awaiting receipt')).toHaveCount(5)
  snapshot = review(3, 2)
  await refresh()
  await expect(book.getByText(/Bought .* shares/)).toHaveCount(2)
  await expect(book.getByText(/Model score 33.00%/)).toBeVisible()
  snapshot = review(4, 3)
  await refresh()
  await expect(book.getByRole('row', { name: /Neural model vs holding/ })).toContainText('$0.00')
  await expect(page.getByRole('table', { name: 'VTI minus SPY in dollars' })).toHaveCount(0)
  fail = true
  await refresh()
  await expect(page.getByRole('alert')).toContainText('last verified recap')
  await expect(book.getByText(/Bought .* shares/)).toHaveCount(4)
  fail = false
  snapshot = review(8, 8)
  await page.getByRole('button', { name: 'Retry' }).click()
  const attribution = page.getByRole('table', { name: 'VTI minus SPY in dollars' })
  await expect(attribution.getByRole('row', { name: /Net P&L difference/ })).toContainText(
    '−$996.70',
  )
  await page.getByText('Trades in the original forward ledgers', { exact: true }).click()
  await expect(
    page.getByRole('table', { name: 'Original simulated orders' }).getByText('No trade'),
  ).toHaveCount(6)
  const finalReads = reads
  await refresh()
  expect(reads).toBe(finalReads)
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('table', { name: 'VTI 减 SPY 的美元归因' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
