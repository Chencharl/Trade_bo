import { test, expect } from '@playwright/test'
test('matched minute paths, fixed gaps, signed examples and keyboard comparisons', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/#lab-price')
  const lab = page.getByRole('region', { name: 'Price sensitivity study' })
  const vti = lab.getByRole('article', { name: 'VTI day replay' })
  await expect(vti).toContainText('Later 21 min')
  await expect(lab.getByLabel('Historical session').locator('option')).toHaveCount(111)
  await expect(lab.getByText('No closing gap')).toHaveCount(2)
  await vti.getByRole('button', { name: 'Test 14:46' }).click()
  await expect(lab.locator('.ps-clock div').filter({ hasText: '14:36' })).toHaveCount(2)
  await lab.getByLabel('Gap source').selectOption('t')
  await expect(lab.getByLabel('VTI results')).toContainText('47 min on 33 days')
  await lab.getByRole('button', { name: 'P95 gap' }).click()
  await expect(lab.getByLabel('VTI results')).toContainText('1 / 101 held days')
  await lab.getByRole('button', { name: /SPY Exit flips/ }).click()
  await expect(lab.getByLabel('Historical session')).toHaveValue('2026-10-22')
  await expect(lab.getByLabel('SPY day replay')).toContainText('Hold → Exit')
  await lab.getByRole('slider').press('ArrowLeft')
  await expect(lab.getByLabel('SPY day replay')).toContainText('Hold → Hold')
  await lab.getByRole('button', { name: /VTI Gone/ }).click()
  await expect(vti).toContainText('15:58 → —')
  await expect(vti).toContainText('Exit → Exit')
  await lab.getByLabel('Filter sessions').selectOption('gaps')
  await expect(lab.getByText(/Incomplete day/)).toBeVisible()
  await expect(lab.getByLabel('Historical session').locator('option')).toHaveCount(13)
  await page.setViewportSize({ width: 360, height: 810 })
  await page.getByRole('button', { name: '中文' }).click()
  await page.getByRole('button', { name: /VTI 减仓翻转/ }).click()
  await expect(page.getByLabel('VTI 当日回放')).toContainText('减仓 → 持有')
  await expect(page.getByLabel('VTI 当日回放')).toContainText('50.00028%')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

test('links preserve the price experiment and each fund has its own near dates', async ({
  page,
}) => {
  await page.goto('/?priceDay=2026-10-22&shock=20#lab-price')
  await expect(page.getByLabel('SPY day replay')).toContainText('Hold → Exit')
  const dates = page.getByLabel('Historical session').locator('option')
  for (const [k, n] of [
    ['SPY', 95],
    ['VTI', 96],
    ['both', 80],
  ] as const) {
    await page.getByLabel('Filter sessions').selectOption(k)
    await expect(dates).toHaveCount(n)
  }
})
