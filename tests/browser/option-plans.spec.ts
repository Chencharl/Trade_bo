import { test, expect } from '@playwright/test'
import type { Board, Candle } from '../../src/options/logic'

function example(): Board {
  return {
    version: 'etf-option-watch-1',
    day: '2026-12-18',
    asOf: '2026-12-17',
    now: new Date().toISOString(),
    start: '2026-12-18T14:30:00Z',
    end: '2026-12-18T21:00:00Z',
    phase: 'upcoming',
    due: null,
    mac: true,
    lastTick: null,
    failed: false,
    horizon: ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'],
    funds: [
      {
        symbol: 'IWM',
        plan: {
          side: 'put',
          change: -1,
          close: 100,
          atr: 2,
          ma20: 110,
          ma50: 115,
          series: Array.from({ length: 50 }, (_, i): Candle => [
            new Date(Date.UTC(2026, 11, 17 - 49 + i)).toISOString().slice(0, 10),
            150 - i,
            151 - i,
            99,
            149 - i,
          ]),
          levels: {
            put: { trigger: 99, stop: 101, target: 95, limit: 98 },
            call: { trigger: 105, stop: 103, target: 109, limit: 106 },
          },
          loaded: '2026-12-17T22:00:00Z',
        },
        bar: null,
        exit: null,
        status: 'waiting',
      },
    ],
    inbox: [],
    preferences: { muted: [], desktop: false, watches: {} },
  }
}

test('plan screen keeps contract inputs private, shows alerts and never creates fills', async ({
  page,
}) => {
  const b = example(),
    writes: unknown[] = []
  await page.route('**/api/options', (route) => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON()
      writes.push(data)
      if (data.watch)
        b.preferences.watches.IWM = {
          ...data.watch,
          created: new Date().toISOString(),
          reviewDay: '2026-12-24',
        }
      if (data.remove) delete b.preferences.watches.IWM
      return route.fulfill({ json: { ok: true } })
    }
    return route.fulfill({ json: { ...b, now: new Date().toISOString() } })
  })
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/#lab-options')
  await expect(page.getByText('Put 观察 · 等待向下突破')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  const chart = page.getByRole('img', { name: /50 个交易日/ })
  await chart.press('ArrowLeft')
  await expect(page.locator('.op-ohlc')).toContainText('12-16')
  for (const [k, v] of Object.entries({
    到期日: '2027-01-29',
    行权价: '100',
    '买价 Bid': '2.50',
    '卖价 Ask': '2.55',
    单笔风险预算: '300',
    每张开仓费: '0.65',
  })) {
    await page.getByLabel(k).fill(v)
  }
  await expect(page.getByText('$97.4435')).toBeVisible()
  expect(writes).toHaveLength(0)
  await page.getByRole('button', { name: '设置卖出平仓提醒' }).click()
  await page.getByRole('button', { name: '保存退出提醒' }).click()
  await expect(page.locator('.op-watch')).toContainText('跟踪退出条件')
  expect(writes).toEqual([
    {
      watch: {
        symbol: 'IWM',
        side: 'put',
        day: b.day,
        expiry: '2027-01-29',
        strike: 100,
        stop: 101,
        target: 95,
      },
    },
  ])
  b.inbox = [
    {
      id: 1,
      day: b.day,
      time: new Date().toISOString(),
      at: null,
      symbol: 'IWM',
      price: 101,
      code: 'stop',
      side: 'put',
    },
  ]
  b.funds[0].exit = 'stop'
  await page.getByRole('button', { name: '刷新计划' }).click()
  await expect(page.locator('.op-toast')).toContainText('触及失效位')
  await expect(page.locator('.op-watch')).toContainText('请复核卖出平仓')
  await page.getByRole('button', { name: '移除退出提醒' }).click()
  await expect(page.locator('.op-watch')).toHaveCount(0)
  expect(writes).toHaveLength(2)
  b.failed = true
  await page.getByRole('button', { name: '刷新计划' }).click()
  await expect(page.getByText('行情服务已断开，暂停判断')).toBeVisible()
})
