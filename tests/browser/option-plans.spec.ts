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
  await page.locator('.op-optional summary').click()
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

test('the chain distinguishes previews, new triggers, wide markets and data gaps without posting', async ({
  page,
}) => {
  const b = example(),
    f = b.funds[0]
  const contract = {
    occ: 'IWM270129P00100000',
    strike: 100,
    expiry: '2027-01-29',
    dte: 42,
    bid: 2.5,
    ask: 2.55,
    iv: 0.2,
    ivMedian: 0.21,
    spread: 0.05 / 2.525,
    decay: 0.012,
    volume: 43,
    oi: 750,
    lastTrade: '2026-12-17T20:58:00Z',
    delta: -0.488,
    theta: -0.03,
    issues: [],
    spot: 100,
    spotAt: '2026-12-17T21:00:00Z',
  }
  b.reviewAt = '2026-12-24T17:30:00Z'
  f.chain = {
    mode: 'preview',
    side: 'put',
    readAt: '2026-12-17T22:00:00Z',
    count: 19,
    checked: 6,
    eligible: 1,
    expiries: [contract.expiry],
    reason: null,
    rows: [contract],
  }
  let writes = 0
  await page.route('**/api/options', (r) => {
    if (r.request().method() !== 'GET') writes++
    return r.fulfill({ json: { ...b, now: new Date().toISOString() } })
  })
  await page.setViewportSize({ width: 320, height: 880 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/#lab-options')
  const panel = page.locator('.op-chain'),
    refresh = () => page.getByRole('button', { name: '刷新计划' }).click()
  await expect(panel).toContainText('盘前预筛 · 尚未触发')
  await expect(panel).toContainText('12-24 12:30 ET')
  await expect(panel).toContainText('−$3.00 / 天')
  await expect(panel).toContainText('买卖报价无时间戳')
  await panel.locator('summary').press('Enter')
  await expect(panel.locator('.op-chain-line')).toContainText('最近成交 12-17 15:58:00 ET')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.locator('.op-optional summary').click()
  await page.getByLabel('买价 Bid').fill('1')
  await page.getByLabel('卖价 Ask').fill('2')
  await page.locator('.op-optional summary').click()
  await panel.getByRole('button').press('Enter')
  await expect(page.getByLabel('到期日')).toHaveValue(contract.expiry)
  await expect(page.getByLabel('行权价')).toHaveValue('100.00')
  await expect(page.getByLabel('买价 Bid')).toHaveValue('')
  await expect(page.getByLabel('卖价 Ask')).toHaveValue('')
  await expect(page.getByLabel('买价 Bid')).toBeFocused()
  b.phase = 'open'
  f.status = 'review'
  f.bar = { price: 99, at: '2026-12-18T14:35:00Z', received: '2026-12-18T14:35:12Z' }
  f.chain = {
    ...f.chain,
    mode: 'trigger',
    readAt: '2026-12-18T14:35:21Z',
    rows: [
      {
        ...contract,
        occ: 'IWM270129P00099000',
        strike: 99,
        spot: 99,
        spotAt: f.bar.at,
        lastTrade: f.bar.at,
      },
    ],
  }
  b.inbox = [
    {
      id: 1,
      day: b.day,
      code: 'chain',
      side: 'put',
      symbol: 'IWM',
      time: new Date().toISOString(),
      at: f.bar.at,
      price: 99,
      contract: f.chain.rows[0],
    },
  ]
  await refresh()
  await expect(panel).toContainText('触发后重筛')
  await expect(panel.locator('h2')).toContainText('$99.00 Put')
  await expect(page.locator('.op-toast')).toContainText('2027-01-29 $99.00')
  f.chain = {
    ...f.chain,
    eligible: 0,
    reason: 'filtered',
    rows: [{ ...contract, bid: 2.25, ask: 2.75, spread: 0.2, issues: ['spread'] }],
  }
  await refresh()
  await expect(panel).toContainText('最窄价差仍为 20.00%')
  await expect(panel.getByRole('button')).toHaveCount(0)
  f.chain = { ...f.chain, reason: 'stale', rows: [] }
  await refresh()
  await expect(panel).toContainText('行情延迟')
  await expect(panel).not.toContainText('Put')
  expect(writes).toBe(0)
})

test('forward review shows frozen exits, unresolved quotes and price drivers without user input', async ({
  page,
}) => {
  const b = example()
  b.preferences.desktop = true
  const bar = { price: 99, at: '2026-12-18T14:35:00Z', received: '2026-12-18T14:35:10Z' }
  const a = {
    occ: 'IWM270129P00099000',
    expiry: '2027-01-29',
    strike: 99,
    dte: 42,
    delta: -0.48,
    theta: -0.03,
    iv: 0.2,
    ivMedian: 0.21,
    decay: 0.012,
    spread: 0.02,
    volume: 15,
    oi: 250,
    spot: 99,
    spotAt: bar.at,
    issues: [],
    lastTrade: bar.at,
    bid: 2.45,
    ask: 2.55,
    readAt: bar.received,
  }
  const end = { price: 95, at: '2026-12-18T14:40:00Z', received: '2026-12-18T14:40:10Z' }
  const x = {
    id: 1,
    side: 'put' as const,
    symbol: 'IWM',
    snapshot: 42,
    bar,
    day: b.day,
    deadline: '2026-12-24T17:30:00Z',
    levels: b.funds[0].plan!.levels.put,
    initial: a,
    ending: { reason: 'target', bar: end, seenAt: end.received, at: end.at, gaps: 0, expected: 1 },
    final: { ...a, spotAt: end.at, spot: 95, bid: 4.45, ask: 4.55, iv: 0.18, readAt: end.received },
    reason: null,
    parts: {
      direction: 242,
      time: -1,
      iv: -36,
      residual: -5,
      spread: -10,
      mid: 200,
      quoteChange: 190,
    },
    change: -4.04,
  }
  b.forward = {
    start: b.day,
    version: 'etf-option-forward-1',
    symbols: ['IWM'],
    coverage: { day: b.day, seen: { IWM: 2 }, due: 2 },
    signals: [x],
  }
  let writes = 0
  await page.route('**/api/options', (r) => {
    if (r.request().method() !== 'GET') writes++
    return r.fulfill({ json: { ...b, now: new Date().toISOString() } })
  })
  await page.setViewportSize({ width: 320, height: 850 })
  await page.goto('/#lab-options')
  await expect(page.locator('.op-plans')).toContainText('Mac 提醒已开')
  await expect(page.locator('.op-ended')).toContainText('参考买价 $4.45')
  await expect(page.locator('.op-study')).toContainText('标的方向符合 1 / 1 次')
  await expect(page.locator('.op-study')).toContainText('退出买价高于触发卖价 1 / 1 份')
  await expect(page.locator('.op-impact')).toContainText('−$36.00')
  await expect(page.locator('.op-impact-total')).toContainText('+$190.00')
  await expect(page.getByLabel('买价 Bid')).not.toBeVisible()
  await expect(page.locator('.op-receipt a')).toHaveAttribute('href', '/api/options/evidence/42')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  b.forward.signals = [
    {
      ...x,
      final: null,
      parts: null,
      ending: { ...x.ending, gaps: 1, at: '2020-01-02T16:00:00Z' },
    },
  ]
  await page.getByRole('button', { name: '刷新计划' }).click()
  await expect(page.locator('.op-receipt')).toContainText('影响金额未知')
  await expect(page.locator('.op-study')).toContainText('0 完整')
  await expect(page.locator('.op-impact')).toHaveCount(0)
  expect(writes).toBe(0)
})
