import protocol from '../../research/etf-minute-forward.json'
import type { SymbolName } from './forwardLedger'

const minute = 60_000
type Print = { at: string; observedAt: string; price: number; score: number }
type Recovered = { receivedAt: string; price: number; score: number; digest: string }
export type PriceOnly = Omit<Print, 'score'> & { digest: string }
type BellReplay = Omit<Recovered, 'score'> & { at: string; version: string }
type AuditFund = {
  bellReplay?: BellReplay
  receipt: string | null
  expected: number
  timely: number
  recovered: Record<string, Recovered>
}
export type Audit = {
  version: string
  day: string
  modelHash: string
  openAt: string
  closeAt: string
  funds: Record<SymbolName, AuditFund>
}
export type Window = {
  openAt: string
  closeAt: string
  sealedThrough?: string
  batchMinutes?: number
}
export function validAudit(v: Audit, day: string) {
  try {
    const start = Date.parse(v.openAt),
      end = Date.parse(v.closeAt)
    return (
      v.version === 'etf-minute-coverage-1' &&
      v.modelHash === protocol.modelHash &&
      v.day === day &&
      v.openAt.slice(0, 10) === day &&
      end > start &&
      end - start <= 390 * minute &&
      (['SPY', 'VTI'] as const).every((s) => {
        const f = v.funds[s]
        const bell = f.bellReplay
        if (
          bell !== undefined &&
          !(
            bell.version === 'etf-closing-1' &&
            !('score' in bell) &&
            bell.at === v.closeAt &&
            Date.parse(bell.receivedAt) >= end + minute &&
            Number.isFinite(bell.price) &&
            bell.price > 0 &&
            /^[a-f0-9]{64}$/.test(bell.digest)
          )
        )
          return false
        return (
          Number.isInteger(f.expected) &&
          f.expected >= 0 &&
          Number.isInteger(f.timely) &&
          f.timely >= 0 &&
          f.timely <= f.expected &&
          (f.receipt === null || Date.parse(f.receipt) >= start) &&
          Object.entries(f.recovered).every(([stamp, p]) => {
            const at = Date.parse(stamp)
            return (
              f.receipt &&
              at >= Date.parse(f.receipt) &&
              at > start &&
              at < end &&
              at % minute === 0 &&
              Date.parse(p.receivedAt) >= at + minute &&
              p.price > 0 &&
              Number.isFinite(p.price) &&
              p.score >= 0 &&
              p.score <= 1 &&
              Number.isFinite(p.score) &&
              /^[a-f0-9]{64}$/.test(p.digest)
            )
          })
        )
      })
    )
  } catch {
    return false
  }
}
export const rankAudit = (v: Audit) =>
  Object.values(v.funds).reduce(
    (n, f) =>
      n +
      f.expected +
      Number(!!f.bellReplay) +
      Number(!!f.receipt) +
      Object.keys(f.recovered).length,
    0,
  )

export function measureCoverage(
  session: Window,
  receipt: string | null,
  bars: Print[],
  audit: AuditFund | undefined,
  now: number,
) {
  const open = Date.parse(session.openAt),
    close = Date.parse(session.closeAt)
  const gate = Date.parse(receipt ?? '')
  const live = new Map(bars.map((p) => [Date.parse(p.at), p]))
  const replay = new Map(
    Object.entries(audit?.recovered ?? {}).map(([stamp, p]) => [Date.parse(stamp), p]),
  )
  const sealed = Date.parse(session.sealedThrough ?? '')
  const dueThrough =
    session.batchMinutes === 5 && sealed >= open && sealed < close && now < close + 7 * minute
      ? Math.max(sealed, now - 7 * minute)
      : now
  const slots = []
  for (let at = open + minute; at < close; at += minute) {
    const point = live.get(at)
    const backfill = point ? undefined : replay.get(at)
    const status =
      at > now
        ? 'future'
        : !receipt || at < gate
          ? 'before'
          : point
            ? 'live'
            : at + minute > now || at > dueThrough
              ? 'waiting'
              : backfill
                ? 'replay'
                : 'gap'
    slots.push({ at, point, backfill, status })
  }
  const due = slots.filter((r) => ['live', 'gap', 'replay'].includes(r.status))
  const delays = due
    .flatMap((r) => (r.point ? [(Date.parse(r.point.observedAt) - r.at) / 1000] : []))
    .sort((a, b) => a - b)
  const latest = bars.at(-1)
  const missed = due.length - delays.length
  const recovered = due.filter((r) => r.status === 'replay').length
  return {
    slots,
    due,
    missed,
    recovered,
    count: delays.length,
    before: slots.filter((r) => r.status === 'before').length,
    latency: latest ? (Date.parse(latest.observedAt) - Date.parse(latest.at)) / 1000 : null,
    p95: delays[Math.ceil(delays.length * 0.95) - 1] ?? null,
    ended: now >= close,
    overdue: !receipt && now >= open + 30 * minute,
    stalled: due.length >= 3 && due.slice(-3).every((r) => r.status !== 'live'),
    age: latest ? Math.max(0, Math.floor((now - Date.parse(latest.at)) / minute)) : null,
  }
}

export function closingReceipts(
  session: Window,
  slots: ReturnType<typeof measureCoverage>['slots'],
  prices: PriceOnly[] | undefined,
  audit: AuditFund | undefined,
  now: number,
) {
  const end = Date.parse(session.closeAt)
  const last = slots.at(-1)
  if (!last || now < end || session.batchMinutes !== 5) return []
  const live = prices?.find(
    (p) =>
      p.at === session.closeAt &&
      !('score' in p) &&
      Date.parse(p.observedAt) >= end &&
      Date.parse(p.observedAt) < end + minute &&
      Number.isFinite(p.price) &&
      p.price > 0 &&
      /^[a-f0-9]{64}$/.test(p.digest),
  )
  const replay = live ? undefined : audit?.bellReplay
  const waiting =
    now < end + minute || (session.sealedThrough !== session.closeAt && now < end + 7 * minute)
  const score = last.point ?? (last.status === 'replay' ? last.backfill : undefined)
  return [
    {
      at: last.at,
      status: last.status,
      price: score?.price,
      score: score?.score,
      received:
        last.point?.observedAt ??
        (last.status === 'replay' ? last.backfill?.receivedAt : undefined),
    },
    {
      at: end,
      status: live ? 'live' : replay ? 'replay' : waiting ? 'waiting' : 'gap',
      price: live?.price ?? replay?.price,
      score: undefined,
      received: live?.observedAt ?? replay?.receivedAt,
    },
  ]
}
