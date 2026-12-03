import { keys, type SymbolName } from './forwardLedger'
type Rule = (typeof keys)[number]
export type Order = {
  side?: 'buy' | 'sell' | 'reinvest' | null
  heldShares?: number
  shares: number
  fillPrice: number | null
  commission: number
  slippage: number
}
type Receipt = { marketAt: string; recordedAt: string; run: string | null }
type Signal = Receipt & {
  nextOpenAt: string
  probability: number | null
  targets: Record<'model' | 'trend', number> | null
}
type Opening = Receipt & {
  price: number
  orders: Record<Rule, Order>
  ledgerFills: (Order & { rule: Rule; side: 'buy' | 'sell' | 'reinvest' })[]
}
export type Terms = { etf: number; position: number; cost: number; net: number; vsHold: number }
type Closing = Receipt & { price: number; change: number; accounts: Record<Rule, Terms> }
export type FundDay = { signal: Signal | null; open: Opening | null; close: Closing | null }
export type Recap = {
  version: string
  signalDay: string
  tradeDay: string
  capital: number
  funds: Record<SymbolName, FundDay>
  difference: Record<Rule, Terms> | null
}

export const recapFile = 'recap-2026-12-04.json'
export const recapUrl =
  'https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/' + recapFile
export const symbols = ['SPY', 'VTI'] as const
export const phases = ['signal', 'open', 'close'] as const
export const progress = (r: Recap) =>
  symbols.reduce((n, s) => n + phases.filter((p) => r.funds[s][p] !== null).length, 0)
export const finished = (r: Recap) => r.difference !== null

function receipt(r: Receipt) {
  return (
    Number.isFinite(Date.parse(r.marketAt)) &&
    Number.isFinite(Date.parse(r.recordedAt)) &&
    (r.run === null || /^\d+$/.test(r.run))
  )
}
function order(o: Order) {
  return (
    o &&
    [o.shares, o.commission, o.slippage].every((v) => Number.isFinite(v) && v >= 0) &&
    (o.shares === 0 ? o.fillPrice === null : Number.isFinite(o.fillPrice) && o.fillPrice! > 0)
  )
}
function terms(v: Terms) {
  return v && [v.etf, v.position, v.cost, v.net, v.vsHold].every(Number.isFinite)
}
function valid(r: Recap) {
  if (
    r?.version !== 'etf-launch-recap-1' ||
    r.signalDay !== '2026-12-03' ||
    r.tradeDay !== '2026-12-04' ||
    r.capital !== 10000
  )
    return false
  return validDay(r)
}

export function validDay(r: Recap) {
  for (const s of symbols) {
    const f = r.funds?.[s]
    if (!f || phases.some((p) => f[p] !== null && (!f[p] || !receipt(f[p]!)))) return false
    if (
      f.signal &&
      (!Number.isFinite(Date.parse(f.signal.nextOpenAt)) ||
        (f.signal.targets === null
          ? f.signal.probability !== null
          : ![0, 1].includes(f.signal.targets.model) ||
            ![0, 1].includes(f.signal.targets.trend) ||
            !Number.isFinite(f.signal.probability)))
    )
      return false
    if (
      f.open &&
      (!f.signal ||
        !(f.open.price > 0) ||
        !keys.every((k) => order(f.open!.orders[k])) ||
        !Array.isArray(f.open.ledgerFills) ||
        !f.open.ledgerFills.every(
          (o) => order(o) && keys.includes(o.rule) && ['buy', 'sell', 'reinvest'].includes(o.side),
        ))
    )
      return false
    if (
      f.close &&
      (!f.open ||
        !(f.close.price > 0) ||
        !Number.isFinite(f.close.change) ||
        !keys.every((k) => terms(f.close!.accounts[k])))
    )
      return false
  }
  return symbols.every((s) => r.funds[s].close !== null)
    ? keys.every((k) => terms(r.difference?.[k] as Terms))
    : r.difference === null
}
export async function loadRecap(signal: AbortSignal): Promise<Recap> {
  const minute = Math.floor(Date.now() / 60000)
  const options: RequestInit = {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  }
  const urls = [
    'https://api.github.com/repos/Chencharl/Trade_bo/contents/' +
      recapFile +
      '?ref=forward-data&v=' +
      minute,
    recapUrl + '?v=' + minute,
  ]
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        ...options,
        headers: { Accept: 'application/vnd.github.raw+json' },
      })
      if (res.ok) {
        const value = await res.json()
        if (valid(value)) return value
      }
    } catch (error) {
      if (signal.aborted) throw error
    }
  }
  throw Error('Launch recap unavailable')
}
