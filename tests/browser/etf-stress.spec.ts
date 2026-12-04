import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
const snapshot = () =>
  JSON.parse(readFileSync('public/research/etf-stress-2026-12-04.json', 'utf8'))
test('compare a historical exit, size the position and change the following opening independently', async ({
  page,
}) => {
  await page.goto('/?asof=2026-12-04#lab-stress')
  const spy = page.getByRole('article', { name: 'SPY historical stress replay' }),
    vti = page.getByRole('article', { name: 'VTI historical stress replay' })
  await expect(spy).toContainText('-$433.85')
  await expect(vti).toContainText('-$417.25')
  await page.getByRole('button', { name: 'Five down days' }).click()
  await expect(spy).toContainText('-$1,495.21')
  await expect(vti).toContainText('-$1,419.94')
  await page.getByLabel('Inspect a close').selectOption('4')
  await expect(spy.locator('.stress-inspect')).toContainText('40.27%')
  await spy.locator('summary').focus()
  await page.keyboard.press('Enter')
  await expect(spy).toContainText('2026-12-14 09:30:00 ET')
  await page.getByLabel('Position per ETF').fill('20000')
  await expect(spy).toContainText('-$2,990.42')
  await page.getByRole('button', { name: 'Try my own moves' }).click()
  const custom = page.getByRole('article', { name: 'SPY custom stress test' })
  await expect(custom).toContainText('48.63%')
  await expect(custom).toContainText('-2.66%')
  const quoted = custom.locator('.stress-sandbox-sale')
  const prior = await quoted.innerText()
  await page.getByRole('slider', { name: 'Following opening gap' }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(quoted).not.toHaveText(prior)
  await expect(custom).toContainText('48.63%')
  await page.getByRole('slider', { name: 'Opening gap', exact: true }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(custom).toContainText('52.22%')
  await expect(custom).toContainText('No sale cost')
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 780 })
  await expect(page.getByRole('heading', { name: '怎么跌，模型才会卖出？' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

test('latest evidence fails closed, dated study remains accessible and a missing close gets no projection', async ({
  page,
}) => {
  const real = snapshot()
  const corrupted = snapshot()
  corrupted.funds.SPY.cases.gap.sale.day = '2026-12-07'
  let payload = corrupted
  await page.route('**/forward-data/stress.json*', (r) => r.fulfill({ json: payload }))
  await page.goto('/#lab')
  await page.getByRole('link', { name: 'Test a drop before the next open' }).click()
  await expect(page.getByText('Could not verify this snapshot.')).toBeVisible()
  await page.getByLabel('Starting point').selectOption('dated')
  await expect(page.getByRole('article', { name: 'SPY historical stress replay' })).toContainText(
    '-$433.85',
  )
  real.funds.VTI = null
  payload = real
  await page.getByLabel('Starting point').selectOption('latest')
  await expect(page.getByText('No score recorded at this close.')).toBeVisible()
  await expect(page.getByRole('article', { name: 'SPY historical stress replay' })).toContainText(
    '-$433.85',
  )
})
