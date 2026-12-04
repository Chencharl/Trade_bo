import { keys, type ForwardReport, type Close } from './forwardLedger'

export const firstFill = '2026-12-04'
const firstSignal = '2026-12-03'
type Bar = {
  day: string
  open: number
  close: number | null
  div: number
  pay: string
  prior: Close
}
type Metric = { net: number; drawdown: number }

function sessions(report: ForwardReport) {
  const bars: Bar[] = []
  let prior: Close | undefined
  for (let i = 0; i < report.events.length; i++) {
    const event = report.events[i]
    if (event.phase === 'close') {
      prior = event
      continue
    }
    if (event.date < firstFill) continue
    const close = report.events[i + 1]
    if (
      (close && (close.phase !== 'close' || close.date !== event.date)) ||
      prior?.nextOpenAt !== event.marketAt ||
      (prior.signal && Date.parse(prior.recordedAt) >= Date.parse(event.marketAt))
    )
      throw Error('Unmatched session')
    if (!bars.length && (event.date !== firstFill || prior.date !== firstSignal))
      throw Error('Missing launch')
    bars.push({
      day: event.date,
      open: event.level,
      close: close?.level ?? null,
      div: event.distribution,
      pay: event.payable ?? '',
      prior,
    })
  }
  return bars
}

// Fractional shares in index units; using the same scale for all prices and dividends
// cancels the anchor. Unrealized dividends remain part of wealth from their ex-date.
function account(bars: Bar[], rule: (typeof keys)[number], protocol: ForwardReport['protocol']) {
  let cash = protocol.capital,
    peak = cash,
    wealth = cash,
    drawdown = 0,
    shares = 0,
    target = 0
  let credits: { pay: string; amount: number }[] = []
  const fee = protocol.feeBp / 10000,
    slip = protocol.slipBp / 10000
  let dayNet: number | null = null
  let trade: {
    side: 'buy' | 'sell' | 'reinvest'
    shares: number
    fill: number
    cost: number
  } | null = null
  for (const b of bars) {
    if (b.div && shares) credits.push({ pay: b.pay, amount: b.div * shares })
    for (const c of credits) if (c.pay < b.day) cash += c.amount
    credits = credits.filter((c) => c.pay >= b.day)
    target = rule === 'market' ? 1 : (b.prior.signal?.targets[rule] ?? target)
    const oldShares = shares
    if (target && cash > 1e-8) {
      shares += cash / (b.open * (1 + slip) * (1 + fee))
      cash = 0
    } else if (!target && shares) {
      cash += shares * b.open * (1 - slip) * (1 - fee)
      shares = 0
    }
    const delta = shares - oldShares
    trade = null
    if (delta !== 0) {
      const fill = b.open * (1 + (delta > 0 ? slip : -slip))
      const scale = protocol.baseClose / 100
      const qty = Math.abs(delta)
      trade = {
        side: delta < 0 ? 'sell' : oldShares ? 'reinvest' : 'buy',
        shares: qty / scale,
        fill: fill * scale,
        cost: qty * (fill * fee + b.open * slip),
      }
    }
    if (b.close === null) {
      dayNet = null
      continue
    }
    const previous = wealth
    wealth = cash + shares * b.close + credits.reduce((n, c) => n + c.amount, 0)
    dayNet = wealth - previous
    peak = Math.max(peak, wealth)
    drawdown = Math.max(drawdown, 1 - wealth / peak)
  }
  return { net: wealth / protocol.capital - 1, drawdown, target, trade, dayNet }
}

export function compareEtfs(spy: ForwardReport, vti: ForwardReport) {
  const a = sessions(spy).filter((b) => b.close !== null),
    b = sessions(vti).filter((b) => b.close !== null)
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (a[i].day !== b[i].day) throw Error('Mismatched trading dates')
  if (!n) return null
  function metrics(rows: Bar[], report: ForwardReport) {
    const common = rows.slice(0, n)
    function result(k: (typeof keys)[number]): Metric {
      const { net, drawdown } = account(common, k, report.protocol)
      return { net, drawdown }
    }
    return {
      model: result('model'),
      trend: result('trend'),
      market: result('market'),
    }
  }
  return { through: a[n - 1].day, sessions: n, SPY: metrics(a, spy), VTI: metrics(b, vti) }
}

export function latestSession(report: ForwardReport) {
  const bars = sessions(report)
  const last = report.events.at(-1)
  const next = last?.phase === 'close' && last.date >= firstSignal ? last : null
  if (next?.signal && Date.parse(next.recordedAt) >= Date.parse(next.nextOpenAt))
    throw Error('Late signal')
  const accounts = {
    model: account(bars, 'model', report.protocol),
    trend: account(bars, 'trend', report.protocol),
    market: account(bars, 'market', report.protocol),
  }
  return { day: bars.at(-1)?.day, last, next, accounts }
}
