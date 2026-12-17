import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import ScoreBands from './ScoreBands'
import { start, type Profile, type Pair } from './scoreBandData'
import MinuteCoverage from './CoveragePanel'
import { validAudit, rankAudit, type Audit, type PriceOnly } from './minuteCoverage'
import type { OpenDay } from './openingMonitorData'
import protocol from '../../research/etf-minute-forward.json'
import { loadFundSnapshot, time, type SymbolName } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import type { Text } from './spyDaily'
import './forward-warnings.css'

export const warningStart = protocol.start
type Sessions = { version: string; dates: string[] }
function readSessions(signal: AbortSignal) {
  return loadFundSnapshot<Sessions>(
    'minute-forward-index.json',
    signal,
    (v) =>
      v?.version === protocol.version &&
      Array.isArray(v.dates) &&
      v.dates.every(
        (d, i) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= warningStart && (!i || d > v.dates[i - 1]),
      ),
  )
}
const countSessions = (v: Sessions) => v.dates.length
export function useWarningSessions() {
  return usePublicSnapshot(readSessions, countSessions).data?.dates ?? []
}
type Bar = { at: string; observedAt: string; price: number; score: number; digest: string }
type Episode = {
  first: Bar
  five: Bar | null
  recovery: Bar | null
  end: 'open' | 'gap' | 'recovered' | 'bell'
}
type Fund = {
  priceOnly?: PriceOnly[]
  ranges?: Record<string, Pair>
  receipt: string | null
  seen: string | null
  bars: Bar[]
  episodes: Episode[]
}
export type Book = {
  calibration?: { version: string; funds: Partial<Record<SymbolName, Profile>> }
  version: string
  modelHash: string
  day: string
  openAt: string
  closeAt: string
  through: string | null
  finished: boolean
  funds: Record<SymbolName, Fund>
  notices: Record<string, { number: number; sentAt: string }>
}
type Fill = {
  marketAt: string
  recordedAt: string
  side: 'sell' | 'buy' | 'reinvest' | null
  shares: number
  fillPrice: number | null
  commission: number
  slippage: number
}
type Decision = {
  action: 'sell' | 'buy' | 'cash' | 'hold' | 'missed'
  score: number | null
  marketAt: string
  recordedAt: string
  nextOpenAt: string
  fill: Fill | null
}
type Checks = { version: string; funds: Record<SymbolName, Record<string, Decision>> }
const symbols = ['SPY', 'VTI'] as const
const sec = (stamp: string) => time(stamp).slice(11, 19)
const price = (p: number) => '$' + p.toFixed(4)
const move = (a: Bar, b: Bar) => {
  const p = (b.price / a.price - 1) * 100
  return (p > 0 ? '+' : '') + p.toFixed(3) + '%'
}
const dateOk = (s: string) => Number.isFinite(Date.parse(s))
const bound = (p: number) => Number.isFinite(p) && p >= 0 && p <= 1
function validBook(b: Book, day: string) {
  try {
    return (
      b.version === protocol.version &&
      b.modelHash === protocol.modelHash &&
      b.day === day &&
      b.openAt.slice(0, 10) === day &&
      b.closeAt.slice(0, 10) === day &&
      dateOk(b.closeAt) &&
      Date.parse(b.closeAt) > Date.parse(b.openAt) &&
      (b.through === null || dateOk(b.through)) &&
      typeof b.finished === 'boolean' &&
      symbols.every((s) => {
        const f = b.funds[s]
        if (
          (f.receipt === null) !== (f.seen === null) ||
          (f.receipt !== null && !(Date.parse(f.seen!) >= Date.parse(f.receipt)))
        )
          return false
        const bars = new Map(f.bars.map((v) => [v.at, v]))
        const same = (v: Bar) => {
          const a = bars.get(v.at)
          return a?.price === v.price && a.score === v.score && a.observedAt === v.observedAt
        }
        return (
          f.bars.every((v, i) => {
            const at = Date.parse(v.at),
              received = Date.parse(v.observedAt)
            return (
              f.seen &&
              at >= Date.parse(f.seen) &&
              at > Date.parse(b.openAt) &&
              at % 60000 === 0 &&
              received >= at &&
              received - at < 60000 &&
              received < Date.parse(b.closeAt) &&
              v.price > 0 &&
              Number.isFinite(v.price) &&
              bound(v.score) &&
              /^[a-f0-9]{64}$/.test(v.digest) &&
              (!i || at > Date.parse(f.bars[i - 1].at))
            )
          }) &&
          f.episodes.every(
            (e) =>
              same(e.first) &&
              e.first.score < 0.5 &&
              (!e.five ||
                (same(e.five) &&
                  e.five.score < 0.5 &&
                  Date.parse(e.five.at) - Date.parse(e.first.at) === 300000)) &&
              ['open', 'gap', 'recovered', 'bell'].includes(e.end) &&
              (e.end === 'recovered'
                ? !!e.recovery && same(e.recovery) && e.recovery.score >= 0.5
                : e.recovery === null),
          )
        )
      }) &&
      Object.values(b.notices).every(
        (n) => Number.isInteger(n.number) && n.number > 0 && dateOk(n.sentAt),
      )
    )
  } catch {
    return false
  }
}
const rankBook = (b: Book) =>
  (b.finished ? 1 : 0) +
  Object.keys(b.notices).length +
  symbols.reduce((n, s) => n + b.funds[s].bars.length + Number(!!b.funds[s].seen), 0) +
  (b.through ? Date.parse(b.through) / 60000 : 0)
const rankChecks = (r: Checks) =>
  symbols.reduce(
    (n, s) => n + Object.values(r.funds[s]).reduce((m, c) => m + 1 + Number(!!c.fill), 0),
    0,
  )
function readChecks(signal: AbortSignal) {
  return loadFundSnapshot<Checks>(
    'minute-forward-checks.json',
    signal,
    (r) =>
      r?.version === protocol.version &&
      symbols.every(
        (s) =>
          !!r.funds?.[s] &&
          Object.entries(r.funds[s]).every(
            ([d, c]) =>
              c.marketAt.slice(0, 10) === d &&
              dateOk(c.recordedAt) &&
              dateOk(c.nextOpenAt) &&
              ['hold', 'cash', 'sell', 'buy', 'missed'].includes(c.action) &&
              (c.action === 'missed' ? c.score === null : bound(c.score!)) &&
              (!c.fill ||
                (c.fill.marketAt === c.nextOpenAt &&
                  dateOk(c.fill.recordedAt) &&
                  ['buy', 'sell', 'reinvest', null].includes(c.fill.side) &&
                  Number.isFinite(c.fill.commission) &&
                  Number.isFinite(c.fill.slippage))),
          ),
      ),
  )
}
const actionLabels = {
  sell: ['Reduce to cash', '减仓至空仓'],
  buy: ['Buy', '买入'],
  hold: ['Hold', '继续持有'],
  cash: ['Stay in cash', '继续空仓'],
  missed: ['Closing signal missing', '收盘信号漏记'],
} as const
const fillLabels = {
  sell: ['Sold', '卖出'],
  buy: ['Bought', '买入'],
  reinvest: ['Reinvested', '再投资'],
} as const
const scoreText = (v: number) =>
  v < 0.5 && (v * 100).toFixed(2) === '50.00' ? '<50.00%' : (v * 100).toFixed(2) + '%'
function Outcome({ c, t, unavailable }: { c?: Decision; t: Text; unavailable: boolean }) {
  const fill = c?.fill
  return (
    <dl className="fw-outcome">
      <div>
        <dt>{t('Official close', '正式收盘')}</dt>
        <dd>
          {c ? (
            <>
              {t(actionLabels[c.action][0], actionLabels[c.action][1])}
              {c.score !== null && ' · ' + scoreText(c.score)}
              <small>{time(c.recordedAt)}</small>
            </>
          ) : unavailable ? (
            t('Receipt unavailable', '回执暂不可用')
          ) : (
            t('Awaiting receipt', '等待回执')
          )}
        </dd>
      </div>
      <div>
        <dt>{t('Next paper open', '次日开盘模拟核对')}</dt>
        <dd>
          {fill ? (
            <>
              {fill.side === null ? (
                t('Verified · no trade', '已核对 · 无成交')
              ) : (
                <>
                  {t(fillLabels[fill.side][0], fillLabels[fill.side][1])} {fill.shares.toFixed(4)} ×{' '}
                  {price(fill.fillPrice!)}
                </>
              )}
              <small>
                {time(fill.marketAt)} · {t('Fee', '手续费')} {price(fill.commission)} ·{' '}
                {t('Slip', '滑点')} {price(fill.slippage)}
              </small>
            </>
          ) : c ? (
            <>
              {t('Pending', '待核对')}
              <small>{time(c.nextOpenAt)}</small>
            </>
          ) : (
            '—'
          )}
        </dd>
      </div>
    </dl>
  )
}
function Card({
  b,
  s,
  check,
  t,
  error,
  audit,
  official,
  now,
}: {
  b: Book
  s: SymbolName
  check?: Decision
  t: Text
  error: boolean
  audit?: Audit
  official?: string
  now: number
}) {
  const f = b.funds[s],
    latest = f.bars.at(-1)
  const notice = (e: Episode, rule: string) => {
    const n = b.notices[s + '|' + rule + '|' + e.first.at]
    return n ? (
      <a href={'https://github.com/Chencharl/Trade_bo/issues/' + n.number}>
        {t('Sent', '已发')} {sec(n.sentAt)}
      </a>
    ) : (
      <small>{t('Delivery pending', '待发送')}</small>
    )
  }
  return (
    <article aria-label={s + t(' forward warnings', ' 前向预警')}>
      <header>
        <h3>{s}</h3>
        <span>
          {latest
            ? t('Last live score', '最近实时分数') +
              ' ' +
              scoreText(latest.score) +
              ' · ' +
              sec(latest.at)
            : t('No scored minutes', '暂无已评分分钟')}
        </span>
      </header>
      <MinuteCoverage session={b} s={s} f={f} audit={audit} official={official} now={now} t={t} />
      <p className="fw-count">
        <b>{latest ? f.episodes.length : '—'}</b> {t('immediate', '次立即提醒条件成立')}{' '}
        <span> / </span>
        <b>{latest ? f.episodes.filter((e) => e.five).length : '—'}</b>{' '}
        {t('confirmed at 5 min', '次满 5 分钟确认')}
      </p>
      {f.episodes.length > 0 ? (
        <table>
          <thead>
            <tr>
              <th>{t('First low / immediate', '首次低分 / 立即')}</th>
              <th>{t('5 min / price move', '满 5 分钟 / 涨跌')}</th>
              <th>{t('Recovery', '回升')}</th>
            </tr>
          </thead>
          <tbody>
            {[...f.episodes].reverse().map((e) => (
              <tr key={e.first.at}>
                <td>
                  <b>{sec(e.first.at)}</b>
                  <small>{price(e.first.price)}</small>
                  {notice(e, 'immediate')}
                </td>
                <td>
                  {e.five ? (
                    <>
                      <b>{sec(e.five.at)}</b>
                      <small>
                        {move(e.first, e.five)} · {price(e.five.price)}
                      </small>
                      {notice(e, '5 min')}
                    </>
                  ) : e.end === 'open' ? (
                    t('Timing', '计时中')
                  ) : e.end === 'gap' ? (
                    t('Reset at gap', '缺采，已重置')
                  ) : (
                    t('Did not confirm', '未确认')
                  )}
                </td>
                <td>
                  {e.recovery ? (
                    <>
                      <b>{sec(e.recovery.at)}</b>
                      <small>
                        {(Date.parse(e.recovery.at) - Date.parse(e.first.at)) / 60000}{' '}
                        {t('min', '分钟')}
                      </small>
                    </>
                  ) : e.end === 'gap' ? (
                    t('Unknown after gap', '缺采后未知')
                  ) : e.end === 'bell' ? (
                    t('Still low at last pre-close minute', '收盘前最后一分钟仍低于 50%')
                  ) : (
                    t('Awaiting recovery', '等待回升')
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="fw-empty">
          {latest
            ? t('No breach in the observed minute closes.', '已采到的分钟收盘分数均未跌破。')
            : t('No live observations to evaluate.', '暂无实时记录可供评估。')}
        </p>
      )}
      <Outcome c={check} t={t} unavailable={error} />
    </article>
  )
}
export default function ForwardWarnings({
  day,
  t,
  sessions,
  overview,
}: {
  overview?: ReactNode
  day: string
  t: Text
  sessions: Record<SymbolName, OpenDay | undefined>
}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15000)
    return () => window.clearInterval(timer)
  }, [])
  const loadAudit = useCallback(
    (signal: AbortSignal) =>
      loadFundSnapshot<Audit>('minute-coverage/' + day + '.json', signal, (v) =>
        validAudit(v, day),
      ),
    [day],
  )
  const audit = usePublicSnapshot(loadAudit, rankAudit, undefined, 60000)
  const read = useCallback(
    (signal: AbortSignal) =>
      loadFundSnapshot<Book>('minute-forward/' + day + '.json', signal, (b) => validBook(b, day)),
    [day],
  )
  const book = usePublicSnapshot(read, rankBook, undefined, 30000)
  const checks = usePublicSnapshot(readChecks, rankChecks, undefined, 60000)
  // A network failure is not evidence of zero live closes. Only fall back to
  // an independent audit that actually records no timely observations.
  const session =
    audit.data && symbols.every((s) => audit.data!.funds[s].timely === 0) ? audit.data : null
  const empty = { receipt: null, seen: null, bars: [], episodes: [] }
  const view =
    book.data ??
    (session && book.error
      ? {
          day,
          openAt: session.openAt,
          closeAt: session.closeAt,
          through: null,
          finished: now >= Date.parse(session.closeAt),
          version: protocol.version,
          modelHash: protocol.modelHash,
          notices: {},
          funds: { SPY: empty, VTI: empty },
        }
      : null)
  return (
    <>
      {day >= start && <ScoreBands day={day} t={t} book={book.data} now={now} />}
      {overview}
      <section className="fw-study" aria-label={t('Forward minute warnings', '分钟前向预警')}>
        <h2>{t('Immediate vs 5-minute warnings', '立即提醒与 5 分钟确认')}</h2>
        <p>
          {day} ET ·{' '}
          {t(
            'Six consecutive low minute closes span five minutes. A missing minute restarts the clock.',
            '连续六个低于 50% 的分钟收盘点才满五分钟。缺一分钟，重新计时。',
          )}
        </p>
        {view ? (
          <>
            <p className="fw-note">
              {t(
                'Coverage starts at the official opening receipt. Delay runs from minute close to collection. Replays never count toward live alerts.',
                '覆盖率从正式开盘回执起算。延迟指分钟收盘到采集的时间。补采仅供回放，不计入实时覆盖率或预警。',
              )}
            </p>
            <div className="fw-pair">
              {symbols.map((s) => (
                <Card
                  key={s}
                  b={view}
                  audit={audit.data ?? undefined}
                  official={sessions[s]?.opening?.recordedAt}
                  now={now}
                  s={s}
                  check={checks.data?.funds[s][day]}
                  error={checks.error}
                  t={t}
                />
              ))}
            </div>
            <small>
              {view.finished
                ? t('Session ended', '本次交易已收盘')
                : t('Forward collection', '前向采集')}
              {view.through
                ? ' · ' + t('Coverage checked through', '采样覆盖已核至') + ' ' + sec(view.through)
                : ''}
            </small>
          </>
        ) : !book.error ? (
          <p>{t('Loading session record…', '正在读取本次交易记录…')}</p>
        ) : null}
        {book.error && (
          <p>
            {t('Session record unavailable.', '交易日记录暂不可用。')}{' '}
            <button onClick={book.retry}>{t('Retry', '重试')}</button>
          </p>
        )}
        {audit.error && (
          <button onClick={audit.retry}>{t('Reload replay receipts', '重载补采回执')}</button>
        )}
        {checks.error && (
          <button onClick={checks.retry}>
            {t('Reload closing and opening receipts', '重载收盘及开盘回执')}
          </button>
        )}
      </section>
    </>
  )
}
