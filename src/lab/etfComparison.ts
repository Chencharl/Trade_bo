import { keys, type ForwardReport, type Close } from './forwardLedger'

export const firstFill = '2026-12-04'
const firstSignal = '2026-12-03'
type Bar = { day: string; open: number; close: number; div: number; pay: string; prior: Close }
type Metric = { net: number; drawdown: number }

function closedSessions(report: ForwardReport) {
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
    if (!close) break
    if (
      close.phase !== 'close' ||
      close.date !== event.date ||
      prior?.nextOpenAt !== event.marketAt ||
      (prior.signal && Date.parse(prior.recordedAt) >= Date.parse(event.marketAt))
    )
      throw Error('Unmatched session')
    if (!bars.length && (event.date !== firstFill || prior.date !== firstSignal))
      throw Error('Missing launch')
    bars.push({
      day: event.date,
      open: event.level,
      close: close.level,
      div: event.distribution,
      pay: event.payable ?? '',
      prior,
    })
  }
  return bars
}

// Fractional shares in index units; using the same scale for all prices and dividends
// cancels the anchor. Unrealized dividends remain part of wealth from their ex-date.
function account(
  bars: Bar[],
  rule: (typeof keys)[number],
  protocol: ForwardReport['protocol'],
): Metric {
  let cash = protocol.capital,
    peak = cash,
    wealth = cash,
    drawdown = 0,
    shares = 0,
    target = 0
  let credits: { pay: string; amount: number }[] = []
  const fee = protocol.feeBp / 10000,
    slip = protocol.slipBp / 10000
  for (const b of bars) {
    if (b.div && shares) credits.push({ pay: b.pay, amount: b.div * shares })
    for (const c of credits) if (c.pay < b.day) cash += c.amount
    credits = credits.filter((c) => c.pay >= b.day)
    target = rule === 'market' ? 1 : (b.prior.signal?.targets[rule] ?? target)
    if (target && cash > 1e-8) {
      shares += cash / (b.open * (1 + slip) * (1 + fee))
      cash = 0
    } else if (!target && shares) {
      cash += shares * b.open * (1 - slip) * (1 - fee)
      shares = 0
    }
    wealth = cash + shares * b.close + credits.reduce((n, c) => n + c.amount, 0)
    peak = Math.max(peak, wealth)
    drawdown = Math.max(drawdown, 1 - wealth / peak)
  }
  return { net: wealth / protocol.capital - 1, drawdown }
}

export function compareEtfs(spy: ForwardReport, vti: ForwardReport) {
  const a = closedSessions(spy),
    b = closedSessions(vti)
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (a[i].day !== b[i].day) throw Error('Mismatched trading dates')
  if (!n) return null
  function metrics(rows: Bar[], report: ForwardReport) {
    const common = rows.slice(0, n)
    return {
      model: account(common, 'model', report.protocol),
      trend: account(common, 'trend', report.protocol),
      market: account(common, 'market', report.protocol),
    }
  }
  return { through: a[n - 1].day, sessions: n, SPY: metrics(a, spy), VTI: metrics(b, vti) }
}
