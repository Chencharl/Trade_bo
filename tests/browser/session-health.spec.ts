import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
const plan = JSON.parse(readFileSync('research/etf-session-health.json', 'utf8'))

test('five session scorecard shows missing days, receipt delay, raw price coverage and finished days separately', async ({
  page,
}) => {
  const day = '2026-12-15',
    openAt = day + 'T14:30:00Z',
    closeAt = day + 'T21:00:00Z'
  await page.clock.setFixedTime(new Date('2026-12-16T16:15:00Z'))
  const spy = {
    timely: 390,
    median: 8,
    p95: 12,
    receipt: day + 'T14:52:01Z',
    gaps: [],
    gap: null,
    scored: 367,
    eligible: 367,
    flags: [],
  }
  const vti = {
    timely: 0,
    median: null,
    p95: null,
    receipt: null,
    gaps: [[0, 390]],
    gap: { start: openAt, end: closeAt, minutes: 390 },
    scored: 0,
    eligible: 0,
    flags: ['missing', 'lateOpen'],
  }
  const h = {
    version: plan.version,
    complete: false,
    days: {
      [day]: {
        openAt,
        closeAt,
        through: closeAt,
        expected: 390,
        final: true,
        funds: { SPY: spy, VTI: vti },
      },
    },
  }
  await page.route('**/session-health.json*', (r) => r.fulfill({ json: h }))
  await page.goto('/#lab-open')
  const section = page.getByRole('region', { name: 'Full session coverage' })
  await expect(section).toContainText('1 / 5 reviewed')
  await expect(section).toContainText('0 without alerts')
  await expect(section).toContainText('Update overdue')
  const left = section.getByRole('group', { name: 'SPY session quality' })
  const right = section.getByRole('group', { name: 'VTI session quality' })
  await expect(left).toContainText('390 / 390')
  await expect(left).toContainText('8 / 12 s')
  await expect(left).toContainText('Scored 367/367')
  await expect(right).toContainText('390 min')
  await expect(right).toContainText('09:30–16:00')
  await expect(right).toContainText('Late opening receipt')
  const select = section.getByRole('button', { name: 'Dec 15' })
  await select.focus()
  await page.keyboard.press('Enter')
  await expect(select).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 800 })
  await expect(page.getByRole('region', { name: '全交易时段覆盖率' })).toContainText('12 月 21 日')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('price rechecks distinguish decision flips from pre-receipt revisions and missing comparisons', async ({
  page,
}) => {
  const day = '2026-12-15',
    openAt = day + 'T14:30:00Z',
    closeAt = day + 'T21:00:00Z'
  const modelHash = JSON.parse(readFileSync('research/etf-minute-forward.json', 'utf8')).modelHash
  const fund = {
    timely: 390,
    median: 8,
    p95: 8,
    gaps: [],
    gap: null,
    receipt: day + 'T14:50:23Z',
    scored: 369,
    eligible: 369,
    flags: [],
  }
  const h = {
    version: plan.version,
    complete: false,
    days: {
      [day]: {
        openAt,
        closeAt,
        through: closeAt,
        expected: 390,
        final: true,
        funds: { SPY: fund, VTI: fund },
      },
    },
  }
  const spy = {
    retrieved: day + 'T21:37:05Z',
    digest: 'a'.repeat(64),
    rows: [
      [2, 702, 701, null, null],
      [21, 700, 701, 0.4999, 0.5],
      [22, 706, 706, 0.51, 0.51],
      [23, 708, null, 0.51, null],
    ],
    original: [[21], []],
    revised: [[], []],
  }
  const vti = {
    ...spy,
    rows: [
      [1, 342, 342, null, null],
      [21, 345, 345.01, 0.55, 0.551],
    ],
    original: [[], []],
  }
  const report = {
    day,
    modelHash,
    version: 'etf-revisions-1',
    openAt,
    through: closeAt,
    afterClose: true,
    funds: { SPY: spy, VTI: vti },
  }
  await page.route('https://raw.githubusercontent.com/**', (r) =>
    r.fulfill({ status: 404, body: '' }),
  )
  await page.route('https://api.github.com/**', (r) => r.fulfill({ status: 404, body: '' }))
  await page.route('**/session-health.json*', (r) => r.fulfill({ json: h }))
  await page.route('**/revisions/' + day + '.json*', (r) => r.fulfill({ json: report }))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?session=' + day + '#lab-open')
  await page.locator('.sh-day button').first().click()
  const panel = page.locator('.rv')
  await expect(panel).toContainText('50% decision changed at 09:51')
  await expect(panel).toContainText('No threshold flips across 1 scored minute')
  await expect(panel).toContainText('No later price · 1')
  await panel.locator('summary').first().focus()
  await page.keyboard.press('Enter')
  await expect(panel.locator('tbody').first()).toContainText('49.990%')
  await panel.locator('input').first().check()
  await expect(panel.locator('tbody').first()).toContainText('$706.0000')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(panel).toContainText('50% 判断改变于 09:51')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
