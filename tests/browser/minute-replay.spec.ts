import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { MinuteStudy } from '../../src/lab/minuteReplayData'

test('dated minute replay compares both funds, gaps and eligibility on desktop and mobile', async ({
  page,
}) => {
  const path = 'public/research/etf-minute-replay.json'
  const report: MinuteStudy = JSON.parse(readFileSync(path, 'utf8'))
  const spy = report.sessions['2026-12-08'].SPY
  spy.openingRecordedAt = '2026-12-08T14:37:01Z'
  spy.scores = Array<number | null>(390).fill(510000)
  spy.scores.fill(499999, 1, 15)
  spy.scores[9] = null
  await page.route('**/research/etf-minute-replay.json', (r) => r.fulfill({ json: report }))
  await page.goto('/?session=2026-12-08#lab-open')
  const section = page.getByRole('region', { name: 'One-minute replay' })
  const card = section.getByRole('article', { name: 'SPY minute replay' })
  await expect(card).toContainText('389 / 390 minute closes')
  await expect(card).toContainText('2 low stretches')
  const waits = card.getByRole('table', { name: 'Confirmations by waiting time' })
  await expect(waits.getByRole('row', { name: /Before receipt/ }).getByRole('cell')).toHaveText([
    '7',
    '1',
    '0',
    '0',
  ])
  await expect(waits.getByRole('row', { name: /After receipt/ }).getByRole('cell')).toHaveText([
    '382',
    '0',
    '0',
    '0',
  ])
  await expect(card.locator('.minute-runs tbody tr').first().locator('td').last()).toBeEmpty()
  await expect(card.locator('.minute-runs tbody tr').last().locator('td').last()).toBeEmpty()
  const values = card.locator('summary')
  await values.focus()
  await page.keyboard.press('Enter')
  const row = (m: string) =>
    card.getByRole('rowheader', { name: m, exact: true }).locator('..').getByRole('cell')
  await expect(row('09:40').first()).toBeEmpty()
  await expect(row('09:40').last()).toBeEmpty()
  await expect(row('09:38').first()).toBeEmpty()
  await expect(row('09:38').last()).toHaveText('<50.00%')
  await expect(section.getByRole('article', { name: 'VTI minute replay' })).toContainText('65.67%')
  await page
    .getByRole('navigation', { name: 'Minute replay dates' })
    .getByRole('link', { name: '12-07' })
    .click()
  await expect(section).toContainText('2026-12-07')
  await expect(section.locator('.minute-plot .minute-before')).toHaveCount(780)
  await expect(section.locator('.minute-plot .minute-after')).toHaveCount(0)
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(page.getByRole('region', { name: '一分钟回放' })).toContainText('盘中可提醒时段为零')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
