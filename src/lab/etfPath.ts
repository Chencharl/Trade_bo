import { keys, type SymbolName } from './forwardLedger'
import { symbols } from './launchReport'
import { readArchiveBlob } from './sessionReports'

export type ActiveRule = 'model' | 'trend'
export type Balances = Record<(typeof keys)[number], number>
export type PathMark = { date: string; close: { value: Balances; drawdown: Balances } | null }
export type CashInterval = {
  rule: ActiveRule
  start: string
  initial: boolean
  buy: string | null
  through: string
  phase: 'open' | 'close'
  avoided: number
  missed: number
  commission: number
  slippage: number
  holdCosts: number
  net: number
}
export type FundPath = { marks: PathMark[]; spells: CashInterval[] }
export type EquityPath = { version: string; capital: number; funds: Record<SymbolName, FundPath> }
const dateKey = /^\d{4}-\d\d-\d\d$/
function validFund(fund: FundPath) {
  const { marks, spells } = fund
  if (!Array.isArray(marks) || !Array.isArray(spells)) return false
  const dates = new Set(marks.map((m) => m.date))
  return (
    marks.every(
      (m, i) =>
        dateKey.test(m.date) &&
        (!i || marks[i - 1].date < m.date) &&
        (m.close === null
          ? i === marks.length - 1
          : keys.every(
              (k) =>
                Number.isFinite(m.close!.value[k]) &&
                m.close!.value[k] > 0 &&
                Number.isFinite(m.close!.drawdown[k]) &&
                m.close!.drawdown[k] <= 0 &&
                m.close!.drawdown[k] >= -1,
            )),
    ) &&
    spells.every(
      (s) =>
        ['model', 'trend'].includes(s.rule) &&
        typeof s.initial === 'boolean' &&
        dates.has(s.start) &&
        dates.has(s.through) &&
        s.start <= s.through &&
        (s.buy === null || (s.buy === s.through && s.phase === 'open')) &&
        ['open', 'close'].includes(s.phase) &&
        [s.avoided, s.missed, s.commission, s.slippage, s.holdCosts].every(
          (x) => Number.isFinite(x) && x >= 0,
        ) &&
        Number.isFinite(s.net),
    )
  )
}
export function loadPath(blob: string, signal: AbortSignal) {
  return readArchiveBlob<EquityPath>(
    blob,
    'path.json',
    signal,
    (p) =>
      p.version === 'etf-path-1' &&
      p.capital === 10000 &&
      symbols.every((s) => validFund(p.funds[s])),
  )
}
