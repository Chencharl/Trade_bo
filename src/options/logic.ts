export type Side = 'call' | 'put'
export type Candle = [string, number, number, number, number]
type Levels = { trigger: number; limit: number; stop: number; target: number }
export type Plan = {
  close: number
  change: number
  ma20: number
  ma50: number
  atr: number
  side: Side | null
  series: Candle[]
  levels: Record<Side, Levels>
  loaded: string
}
export type OptionRow = {
  occ: string
  expiry: string
  strike: number
  dte: number
  delta: number
  theta: number
  iv: number
  ivMedian: number | null
  spread: number
  decay: number
  bid: number
  ask: number
  oi: number | null
  volume: number | null
  lastTrade: string | null
  spot: number
  spotAt: string
  issues: string[]
}
export type Chain = {
  mode: 'trigger' | 'preview'
  side: Side
  readAt: string
  eligible: number
  count: number
  checked: number
  reason: string | null
  rows: OptionRow[]
  expiries: string[]
}
export type Row = {
  chain?: Chain | null
  symbol: string
  plan: Plan | null
  bar: { price: number; at: string; received: string } | null
  status: string
  exit: string | null
}
export type Watch = {
  symbol: string
  side: Side
  expiry: string
  strike: number
  stop: number
  target: number
  reviewDay: string
  created: string
}
export type Notice = {
  contract?: Pick<OptionRow, 'occ' | 'strike' | 'expiry'> & { ask?: number }
  reason?: string | null
  day: string
  id: number
  symbol: string
  side: Side | null
  code: string
  price: number | null
  time: string
  at: string | null
}
export type Breakdown = {
  direction: number
  time: number
  iv: number
  spread: number
  residual: number
  mid: number
  quoteChange: number
}
export type Observation = {
  id: number | null
  snapshot: number | null
  side: Side
  bar: NonNullable<Row['bar']>
  symbol: string
  day: string
  levels: Levels
  deadline: string
  ending: {
    at: string
    seenAt: string
    bar: Row['bar']
    reason: string
    gaps: number
    expected: number
  } | null
  initial: (OptionRow & { readAt: string }) | null
  final:
    | (Pick<OptionRow, 'occ' | 'bid' | 'ask' | 'iv' | 'spot' | 'spotAt' | 'lastTrade'> & {
        readAt: string
      })
    | null
  reason: string | null
  change: number | null
  parts: Breakdown | null
}
export type Board = {
  forward?: {
    version: string
    symbols: string[]
    start: string
    signals: Observation[]
    coverage: { day: string; due: number; seen: Record<string, number> } | null
  }
  version: string
  day: string
  asOf: string
  now: string
  start: string
  end: string
  due: string | null
  phase: string
  lastTick: string | null
  failed: boolean
  mac: boolean
  horizon: string[]
  reviewAt?: string
  funds: Row[]
  inbox: Notice[]
  preferences: { desktop: boolean; muted: string[]; watches: Record<string, Watch> }
}
export const names: Record<string, string> = {
  SPY: '标普 500',
  VTI: '全美股市',
  QQQ: '纳斯达克 100',
  IWM: '美国小盘股',
  SMH: '半导体',
  XLV: '医疗保健',
  XLE: '能源',
  XLF: '金融',
  TLT: '长期美债',
  GLD: '黄金',
}
export const status: Record<string, string> = {
  study: '前向退出复核',
  chain: '期权筛选',
  watch: '等突破',
  waiting: '待开盘',
  neutral: '观望',
  pending: '等新报价',
  missing: '行情缺失',
  unavailable: '缺日线',
  settling: '等待收盘核对',
  review: '复核开仓条件',
  chase: '超过追价上限',
  stop: '触及失效位',
  target: '达到目标位',
  time: '到达时间上限',
  expiry: '距到期 ≤ 14 天',
  expired: '已到期，核对券商记录',
  offline: '行情中断，条件未知',
}
export const et = (iso: string) =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
    .format(new Date(iso))
    .slice(5)
export const fmt = (p: number) => p.toFixed(2)
export const title = (d: Side) => (d === 'call' ? 'Call' : 'Put')
export function noticeText(e: Notice) {
  return [
    e.symbol,
    e.side ? title(e.side) : '',
    status[e.code],
    e.code === 'study' && e.contract
      ? e.contract.expiry +
        ' $' +
        fmt(e.contract.strike) +
        ' · ' +
        status[e.reason ?? ''] +
        '，若持有请核对平仓'
      : '',
    e.code === 'chain'
      ? e.contract
        ? e.contract.expiry +
          ' $' +
          fmt(e.contract.strike) +
          (e.contract.ask ? ' · 参考卖价 $' + fmt(e.contract.ask) : '') +
          ' · 请核对券商报价'
        : e.reason === 'filtered' || e.reason === 'noExpiry'
          ? '无合格合约，跳过'
          : '资料不足，跳过'
      : '',
    e.price ? 'ETF $' + fmt(e.price) : '',
    e.at ? et(e.at) + ' ET' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function ticket(
  side: Side,
  day: string,
  expiry: string,
  strike: number,
  bid: number,
  ask: number,
  budget: number,
  fee: number,
) {
  const dte = (Date.parse(expiry) - Date.parse(day)) / 86400000
  if (
    ![strike, bid, ask, budget, fee, dte].every(Number.isFinite) ||
    [strike, bid, ask, budget].some((x) => x <= 0 || x >= 1000000) ||
    fee < 0 ||
    fee > 100 ||
    bid > ask ||
    !Number.isInteger(dte) ||
    dte <= 0 ||
    [strike, bid, ask, budget, fee].some((x) => Math.round(x * 100) / 100 !== x)
  )
    return null
  const costCents = Math.round(ask * 100) * 100 + Math.round(fee * 100)
  const spread = (ask - bid) / ((ask + bid) / 2)
  const breakEven = strike + ((side === 'call' ? 1 : -1) * costCents) / 10000
  const reasons = []
  if (dte < 30 || dte > 60) reasons.push('不在 30–60 天窗口')
  if (spread > 0.1 + 1e-10) reasons.push('买卖价差超过中价的 10%')
  if (costCents > Math.round(budget * 100)) reasons.push('一张已超预算')
  if (breakEven <= 0) reasons.push('到期无法回本')
  return { cost: costCents / 100, spread, breakEven, dte, reasons }
}
export function rank(row: Row, b: Board) {
  if (row.exit) return -4
  if (b.preferences.watches[row.symbol]) return -3
  if (row.status === 'review') return -2
  const p = row.plan
  if (!p?.side) return p ? 100 : 101
  return Math.abs((row.bar?.price ?? p.close) - p.levels[p.side].trigger) / p.atr
}
