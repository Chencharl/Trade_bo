import { test, expect } from '@playwright/test'

test('compare waits, inspect a missed closing exit, and separate receipt periods and gaps', async ({
  page,
}) => {
  await page.goto('/#lab-minute')
  const research = page.getByRole('region', { name: 'Minute warning study' })
  const spy = research.getByRole('article', { name: 'SPY wait comparison' })
  const vti = research.getByRole('article', { name: 'VTI wait comparison' })
  const row = (name: string) =>
    spy.getByRole('rowheader', { name, exact: true }).first().locator('..')
  await expect(row('5 min').getByRole('cell')).toHaveText(['222', '244', '0 / 66', '+0.049%'])
  await expect(vti).toContainText('313')
  await spy.locator('summary').click()
  await expect(spy).toContainText('48 / 222')
  await expect(spy).toContainText('-0.102%')
  const select = research.getByLabel('Session (ET)')
  await expect(select).toHaveValue('2026-11-25')
  await expect(select.locator('option')).toHaveCount(99)
  const spyDay = research.getByRole('article', { name: 'SPY session detail' })
  await spyDay.locator('.wait-events button').first().click()
  await expect(spyDay.locator('svg rect')).toHaveCount(1)
  await expect(
    research.getByRole('article', { name: 'VTI session detail' }).locator('svg rect'),
  ).toHaveCount(0)
  await research.getByLabel('Show', { exact: true }).selectOption('miss-2')
  await expect(select.locator('option')).toHaveCount(2)
  await select.selectOption('2023-04-10')
  await expect(research.getByRole('article', { name: 'VTI session detail' })).toContainText(
    'Immediate missed',
  )
  await research.getByRole('button', { name: 'Before opening receipt', exact: true }).click()
  await expect(spy).toContainText('1,645')
  await research.getByRole('button', { name: 'After opening receipt', exact: true }).click()
  await expect(spy).toContainText('No exits')
  await research.getByRole('button', { name: 'Historical replay', exact: true }).click()
  await research.getByLabel('Show', { exact: true }).selectOption('all')
  await select.selectOption('2026-11-09')
  await expect(spyDay).toContainText('79 / 390')
  await spyDay.locator('summary').click()
  await expect(
    spyDay.getByRole('rowheader', { name: '09:31' }).locator('..').getByRole('cell').first(),
  ).toBeEmpty()
  await page.getByRole('button', { name: '中文' }).click()
  await page.setViewportSize({ width: 320, height: 800 })
  await expect(
    page
      .getByRole('region', { name: '分钟预警研究' })
      .getByRole('columnheader', { name: '过滤快回升' })
      .first(),
  ).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
