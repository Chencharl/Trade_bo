import { loadFundSnapshot, type SymbolName } from './forwardLedger'
type Crossing = {
  price: number
  move: number
  score: number
  precedingPrice: number | null
  precedingScore: number | null
}
type Opening = {
  price: number
  gap: number
  distribution: number
  recordedAt: string
  preparedAt: string
  shares: number
  flatScore: number
  lowestPrice: number
  firstBelow: Crossing | null
}
type Closing = {
  price: number
  change: number
  modeled: number
  actual: number | null
  agrees: boolean | null
  action: 'sell' | 'buy' | 'hold' | 'cash' | 'missed'
  recordedAt: string
}
export type Sale = {
  day: string
  entry: string
  marketAt: string
  recordedAt: string
  openPrice: number
  fill: number
  shares: number
  fee: number
  slip: number
  overnightNet: number
  sessionNet: number
  positionNet: number
}
export type OpenDay = {
  priorDay: string
  priorPrice: number
  openAt: string
  closeAt: string
  nextOpenAt: string
  opening: Opening | null
  closing: Closing | null
  sale: Sale | null
}
export type Monitor = {
  version: string
  symbol: SymbolName
  modelHash: string
  observations: number
  source: string
  nextObservation: string
  days: Record<string, OpenDay>
}
const prob = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1
const pos = (v: number) => Number.isFinite(v) && v > 0
const near = (a: number, b: number) => Math.abs(a - b) < 1e-7
const stamp = (v: string) => Number.isFinite(Date.parse(v))
function validDay(day: string, v: OpenDay) {
  const { opening: o, closing: c, sale: s } = v
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !pos(v.priorPrice) ||
    !(v.priorDay < day) ||
    v.openAt.slice(0, 10) !== day ||
    v.closeAt.slice(0, 10) !== day ||
    !(
      Date.parse(v.openAt) < Date.parse(v.closeAt) &&
      Date.parse(v.closeAt) < Date.parse(v.nextOpenAt)
    )
  )
    return false
  if (!o) return o === null && c === null && s === null
  if (
    !pos(o.price) ||
    !pos(o.lowestPrice) ||
    o.lowestPrice > o.price ||
    !near(o.price / v.priorPrice - 1, o.gap) ||
    !prob(o.flatScore) ||
    !(Number.isFinite(o.shares) && o.shares >= 0) ||
    !(Number.isFinite(o.distribution) && o.distribution >= 0) ||
    !stamp(o.preparedAt) ||
    !(Date.parse(o.recordedAt) >= Date.parse(v.openAt))
  )
    return false
  const b = o.firstBelow
  if (b) {
    if (!(
      b.price >= o.lowestPrice &&
      b.price <= o.price &&
      prob(b.score) &&
      b.score < 0.5 &&
      near(b.price / o.price - 1, b.move)
    ))
      return false
    if (
      b.precedingPrice === null
        ? b.price !== o.price || b.precedingScore !== null || b.score !== o.flatScore
        : !(
            b.precedingPrice > b.price &&
            b.precedingPrice <= o.price &&
            b.precedingScore !== null &&
            prob(b.precedingScore) &&
            b.precedingScore >= 0.5
          )
    )
      return false
  } else if (b !== null || o.flatScore < 0.5) return false
  if (!c) return c === null && s === null
  if (
    !pos(c.price) ||
    !near(c.price / o.price - 1, c.change) ||
    !prob(c.modeled) ||
    !(Date.parse(c.recordedAt) >= Date.parse(v.closeAt))
  )
    return false
  if (c.actual === null) return c.action === 'missed' && c.agrees === null && s === null
  if (
    !prob(c.actual) ||
    typeof c.agrees !== 'boolean' ||
    (c.agrees && Math.abs(c.actual - c.modeled) > 1e-10) ||
    c.action !== (c.actual < 0.5 ? (o.shares > 0 ? 'sell' : 'cash') : o.shares > 0 ? 'hold' : 'buy')
  )
    return false
  return (
    s === null ||
    (c.action === 'sell' &&
      s.marketAt === v.nextOpenAt &&
      s.day === s.marketAt.slice(0, 10) &&
      s.entry <= day &&
      Date.parse(s.recordedAt) >= Date.parse(s.marketAt) &&
      pos(s.openPrice) &&
      pos(s.fill) &&
      pos(s.shares) &&
      near(s.shares, o.shares) &&
      near(s.fill, s.openPrice * 0.9998) &&
      near(s.fee, s.fill * s.shares * 0.0001) &&
      near(s.slip, s.openPrice * s.shares * 0.0002) &&
      [s.overnightNet, s.sessionNet, s.positionNet].every(Number.isFinite))
  )
}
export const rankMonitor = (v: Monitor) => v.observations
export function validMonitor(r: Monitor, symbol: SymbolName) {
  try {
    return (
      r.version === 'etf-observed-open-1' &&
      r.symbol === symbol &&
      r.modelHash === '782089554c0bc852fe2727b6e3ca17b006684456633df2f772cac27ce5f0d2ca' &&
      /^[a-f0-9]{40}$/.test(r.source) &&
      Number.isInteger(r.observations) &&
      r.observations > 0 &&
      stamp(r.nextObservation) &&
      Object.keys(r.days).length > 0 &&
      Object.entries(r.days).every(([d, v]) => validDay(d, v))
    )
  } catch {
    return false
  }
}
export function loadMonitor(symbol: SymbolName, signal: AbortSignal) {
  return loadFundSnapshot<Monitor>('open-' + symbol.toLowerCase() + '.json', signal, (r) =>
    validMonitor(r, symbol),
  )
}
