import { ledger, type SymbolName } from './forwardLedger'

export const caseIds = ['gap', 'intraday', 'streak'] as const
export type CaseId = (typeof caseIds)[number]
export const symbols: SymbolName[] = ['SPY', 'VTI']
export const dated = './research/etf-stress-2026-12-04.json'
const published = ledger.replace('ledger.json', 'stress.json')
export type Step = { day: string; gap: number; intraday: number; closeMove: number; score: number }
export type Sale = {
  index: number
  day: string
  openPrice: number
  fillPrice: number
  signalMove: number
  waitMove: number
  slip: number
  fee: number
  net: number
}
export type Path = { steps: Step[]; sale: Sale | null }
export type Fund = {
  price: number
  score: number
  held: boolean
  recordedAt: string
  cases: Record<CaseId, Path>
  grid: number[][]
  thresholds: { gap: number | null; intraday: number | null }
}
export type StressReport = {
  version: string
  asOf: string
  days: string[]
  opens: string[]
  closes: string[]
  history: Record<CaseId, string[]>
  feeBp: number
  slipBp: number
  modelHash: string
  pathHash: string
  grid: { min: number; max: number; step: number }
  funds: Record<SymbolName, Fund | null>
}
const probability = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1
const same = (a: number, b: number) => Math.abs(a - b) < 1e-9
const day = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s)

export function validReport(r: StressReport) {
  try {
    if (
      r.version !== 'etf-stress-1' ||
      r.modelHash !== '782089554c0bc852fe2727b6e3ca17b006684456633df2f772cac27ce5f0d2ca' ||
      r.pathHash !== '2946852fec04cd677a5d38bfd41ad99346a0d8e5bc89918d281df847ca4dcc39' ||
      r.feeBp !== 1 ||
      r.slipBp !== 2 ||
      !day(r.asOf) ||
      r.days.length !== 6 ||
      r.opens.length !== 6 ||
      r.closes.length !== 5 ||
      r.grid.min !== -1000 ||
      r.grid.max !== 500 ||
      r.grid.step !== 25
    )
      return false
    if (
      !r.days.every(
        (d, i) =>
          day(d) &&
          d > (i ? r.days[i - 1] : r.asOf) &&
          r.opens[i].startsWith(d) &&
          Number.isFinite(Date.parse(r.opens[i])) &&
          (i === 5 ||
            (r.closes[i].startsWith(d) && Date.parse(r.closes[i]) > Date.parse(r.opens[i]))),
      )
    )
      return false
    if (
      !caseIds.every(
        (k) =>
          r.history[k].length === 6 &&
          r.history[k].every((d, i, a) => day(d) && (!i || d > a[i - 1])),
      )
    )
      return false
    return symbols.every((s) => {
      const f = r.funds[s]
      if (f === null) return true
      if (
        !Number.isFinite(f.price) ||
        f.price <= 0 ||
        !probability(f.score) ||
        typeof f.held !== 'boolean' ||
        !Number.isFinite(Date.parse(f.recordedAt)) ||
        f.grid.length !== 61 ||
        !f.grid.every(
          (row) => row.length === 61 && row.every((v) => Number.isInteger(v) && v >= 0 && v <= 1e6),
        ) ||
        !['gap', 'intraday'].every((k) => {
          const v = f.thresholds[k as 'gap' | 'intraday']
          return v === null || (Number.isInteger(v) && v >= 0 && v <= 1000)
        })
      )
        return false
      return caseIds.every((k) => {
        const c = f.cases[k]
        if (
          c.steps.length !== 5 ||
          !c.steps.every(
            (v, i) =>
              v.day === r.days[i] &&
              [v.gap, v.intraday, v.closeMove].every((n) => Number.isFinite(n) && n > -1) &&
              probability(v.score),
          )
        )
          return false
        const i = c.steps.findIndex((v) => v.score < 0.5),
          a = c.sale
        if (!f.held || i === -1) return a === null
        return (
          !!a &&
          a.index === i &&
          a.day === r.days[i + 1] &&
          a.openPrice > 0 &&
          same(a.signalMove, c.steps[i].closeMove) &&
          same(a.waitMove, a.openPrice / f.price - 1 - a.signalMove) &&
          same(a.fillPrice, a.openPrice * (1 - r.slipBp / 10000)) &&
          same(a.slip, ((a.openPrice / f.price) * r.slipBp) / 10000) &&
          same(a.fee, ((a.fillPrice / f.price) * r.feeBp) / 10000) &&
          same(a.net, a.signalMove + a.waitMove - a.slip - a.fee)
        )
      })
    })
  } catch {
    return false
  }
}

export const rankStress = (r: StressReport) => Date.parse(r.asOf)
export async function loadStress(signal: AbortSignal, pinned: boolean) {
  const response = await fetch(
    pinned ? dated : published + '?v=' + Math.floor(Date.now() / 60000),
    {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      credentials: 'omit',
      cache: 'no-store',
    },
  )
  if (!response.ok) throw Error('Stress snapshot unavailable')
  const value: StressReport = await response.json()
  if (!validReport(value) || (pinned && value.asOf !== '2026-12-04'))
    throw Error('Invalid stress snapshot')
  return value
}
