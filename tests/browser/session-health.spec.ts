import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
const plan = JSON.parse(readFileSync('research/etf-session-health.json', 'utf8'))

test.beforeEach(async ({ page }) => {
  await page.route('**/api/etf-sip/**', (route) => route.fulfill({ status: 404, body: '' }))
})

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
  await expect(panel.locator('.rv-scroll tbody').first()).toContainText('49.990%')
  await panel.locator('input[type=checkbox]').first().check()
  await expect(panel.locator('.rv-scroll tbody').first()).toContainText('$706.0000')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(panel).toContainText('50% 判断改变于 09:51')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('independent source stays local, highlights changed confirmations, rejects wrong days and can be removed', async ({
  page,
}) => {
  const day = '2026-12-15',
    openAt = day + 'T14:30:00Z',
    closeAt = day + 'T21:00:00Z'
  const modelHash = JSON.parse(readFileSync('research/etf-minute-forward.json', 'utf8')).modelHash
  const f = {
    timely: 390,
    median: 8,
    p95: 8,
    gaps: [],
    gap: null,
    receipt: day + 'T14:50:01Z',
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
        funds: { SPY: f, VTI: f },
      },
    },
  }
  const leg = (start: number, shift: boolean) => ({
    retrieved: day + 'T21:38:00Z',
    digest: 'b'.repeat(64),
    rows: Array.from({ length: 7 }, (_, i) => [
      21 + i,
      start,
      shift && !i ? start + 1 : start,
      0.49,
      shift && !i ? 0.5 : 0.49,
    ]),
    original: [[21], [26]],
    revised: shift ? [[22], [27]] : [[21], [26]],
  })
  const original = {
    version: 'etf-revisions-1',
    day,
    modelHash,
    openAt,
    through: closeAt,
    afterClose: true,
    funds: { SPY: leg(700, false), VTI: leg(350, false) },
  }
  const sip = {
    ...original,
    version: 'etf-sip-check-1',
    funds: { ...original.funds, SPY: leg(700, true) },
  }
  const leaks: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('etf-sip-check-1') || r.postData()?.includes('etf-sip-check-1'))
      leaks.push('upload')
  })
  await page.route('https://raw.githubusercontent.com/**', (r) =>
    r.fulfill({ status: 404, body: '' }),
  )
  await page.route('https://api.github.com/**', (r) => r.fulfill({ status: 404, body: '' }))
  await page.route('**/session-health.json*', (r) => r.fulfill({ json: h }))
  await page.route('**/revisions/' + day + '.json*', (r) => r.fulfill({ json: original }))
  await page.goto('/?session=' + day + '#lab-open')
  const panel = page.locator('.rv')
  await expect(panel).toContainText('No independent conclusion')
  const load = (d: string) =>
    panel.locator('input[type=file]').setInputFiles({
      name: 'source.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...sip, day: d })),
    })
  await load('2026-12-16')
  await expect(panel).toContainText('Report rejected')
  await load(day)
  const spy = panel.locator('article').first()
  await expect(spy).toContainText('5-minute warning times differ')
  await expect(spy.locator('.rv-confirm')).toContainText('Alpaca SIP · 09:57')
  await expect(panel.locator('article').last()).toContainText('Same confirmations')
  await spy.locator('select').selectOption('21')
  await expect(spy).toContainText('$701.0000')
  await panel.getByRole('button', { name: 'Yahoo only' }).click()
  await expect(spy).toContainText('Same confirmations')
  await panel.getByRole('button', { name: 'Compare three' }).click()
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 820 })
  await expect(spy).toContainText('5 分钟预警时间不同')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await panel.getByRole('button', { name: '清除' }).click()
  await expect(panel).toContainText('未载入 Alpaca SIP')
  expect(leaks).toEqual([])
})
