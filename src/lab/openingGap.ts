import { keys, type ForwardReport } from './forwardLedger'

type Account = (typeof keys)[number]
export const activeAccounts = ['model', 'trend'] as const
type Book = { shares: number; cashAndReceivables: number }
const dollarsAt = (book: Book, price: number) => book.cashAndReceivables + book.shares * price

/** opening-gap-1: mark both sides of the comparison at the selected opening print. */
export function openingGap(r: ForwardReport, day: string) {
  const account = (): Book => ({ shares: 0, cashAndReceivables: r.protocol.capital })
  const books = { model: account(), trend: account(), market: account() }
  const fills = new Map<string, ForwardReport['fills']>()
  for (const f of r.fills) {
    if (f.date > day) continue
    const list = fills.get(f.date)
    if (list) list.push(f)
    else fills.set(f.date, [f])
  }
  const scale = r.protocol.baseClose / 100
  let previousClose = r.protocol.baseClose
  function carry(k: Account) {
    return {
      prior: dollarsAt(books[k], previousClose) - dollarsAt(books.market, previousClose),
      shares: books[k].shares,
    }
  }
  for (const e of r.events) {
    if (e.date > day) break
    const price = e.level * scale
    if (e.phase === 'close') {
      if (e.date === day) break
      previousClose = price
      continue
    }
    const dividend = e.distribution * scale
    const before = { model: carry('model'), trend: carry('trend'), market: carry('market') }
    const fee = { model: 0, trend: 0, market: 0 }
    const slip = { ...fee }
    for (const k of keys) books[k].cashAndReceivables += books[k].shares * dividend
    for (const f of fills.get(e.date) ?? []) {
      const sign = f.side === 'sell' ? -1 : 1
      const b = books[f.rule]
      b.shares += sign * f.shares
      // Notional uses the simulated fill price, so it already includes slippage.
      b.cashAndReceivables -= sign * f.notional + f.commission
      fee[f.rule] += f.commission
      slip[f.rule] += f.slippage
    }
    if (e.date === day) {
      function result(k: Account) {
        const exposure = before[k].shares - before.market.shares
        return {
          ...before[k],
          price: exposure * (price - previousClose),
          dividend: exposure * dividend,
          commission: fee.market - fee[k],
          slippage: slip.market - slip[k],
          total: dollarsAt(books[k], price) - dollarsAt(books.market, price),
        }
      }
      return { marketShares: before.market.shares, model: result('model'), trend: result('trend') }
    }
  }
  const pending = (k: Account) => ({
    ...carry(k),
    price: null,
    dividend: null,
    commission: null,
    slippage: null,
    total: null,
  })
  return { marketShares: books.market.shares, model: pending('model'), trend: pending('trend') }
}
