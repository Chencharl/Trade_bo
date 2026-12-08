import { useCallback, useEffect, useState } from 'react'
import { loadFundSnapshot, time, type SymbolName } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import type { Text } from './spyDaily'

const step = 300000
type Poll = { at: string; quoteAt: string; price: number; fresh: boolean }
type Recovery = { receivedAt: string; price: number; digest: string }
type Schedule = { openAt: string; closeAt: string }
type Receipt = Schedule & {
  version: string
  symbol: SymbolName
  day: string
  checkedThrough: string
  polls: Record<string, Poll[]>
  recovered: Record<string, Recovery>
}
const iso = (n: number) => new Date(n).toISOString().replace('.000Z', '+00:00')
const hm = (s: string) => time(s).slice(11, 16)
const hms = (s: string) => time(s).slice(11, 19)
const price = (n: number) => '$' + n.toFixed(2)
const positive = (n: number) => Number.isFinite(n) && n > 0

function windows(session: Schedule) {
  const start = Date.parse(session.openAt),
    end = Date.parse(session.closeAt)
  const count = Math.max(0, Math.ceil((end - start - 120000) / step))
  if (!Number.isFinite(count) || count > 78) throw Error('Invalid regular session')
  return Array.from({ length: count }, (_, i) => iso(start + 120000 + i * step))
}

export function validSampling(r: Receipt, symbol: SymbolName, day: string) {
  try {
    const end = Date.parse(r.closeAt),
      checked = Date.parse(r.checkedThrough)
    if (
      r.version !== 'etf-sampling-1' ||
      r.symbol !== symbol ||
      r.day !== day ||
      r.openAt.slice(0, 10) !== day ||
      r.closeAt.slice(0, 10) !== day ||
      !(Date.parse(r.openAt) <= checked && checked <= end)
    )
      return false
    const keys = new Set(windows(r))
    if (
      !keys.size ||
      !r.polls ||
      typeof r.polls !== 'object' ||
      !r.recovered ||
      typeof r.recovered !== 'object' ||
      Array.isArray(r.polls) ||
      Array.isArray(r.recovered)
    )
      return false
    return (
      Object.entries(r.polls).every(
        ([key, polls]) =>
          keys.has(key) &&
          Array.isArray(polls) &&
          polls.length > 0 &&
          polls.every((p, i) => {
            const at = Date.parse(p.at),
              quote = Date.parse(p.quoteAt),
              due = Date.parse(key)
            return (
              at >= due &&
              at < Math.min(due + step, end) &&
              at <= checked &&
              quote <= at &&
              quote >= Date.parse(r.openAt) &&
              (!i || at > Date.parse(polls[i - 1].at)) &&
              positive(p.price) &&
              p.fresh === (quote >= due - 120000 && at - quote <= step)
            )
          }),
      ) &&
      Object.entries(r.recovered).every(
        ([key, v]) =>
          keys.has(key) &&
          positive(v.price) &&
          Date.parse(v.receivedAt) >= Math.min(Date.parse(key) + step, end) &&
          /^[a-f0-9]{64}$/.test(v.digest),
      )
    )
  } catch {
    return false
  }
}
const rank = (r: Receipt) => Date.parse(r.checkedThrough)
function useCoverage(symbol: SymbolName, day: string) {
  const read = useCallback(
    (signal: AbortSignal) =>
      loadFundSnapshot<Receipt>(
        'sampling/' + symbol.toLowerCase() + '/' + day + '.json',
        signal,
        (r) => validSampling(r, symbol, day),
      ),
    [symbol, day],
  )
  return usePublicSnapshot(read, rank, undefined, 60000)
}

function Cell({
  due,
  end,
  now,
  data,
  t,
}: {
  due: string
  end: number
  now: number
  data: Receipt | null
  t: Text
}) {
  const polls = data?.polls[due] ?? [],
    found = data?.recovered[due]
  const deadline = Math.min(Date.parse(due) + step, end)
  if (now < Date.parse(due) && !polls.length) return <td>{t('Upcoming', '待采')}</td>
  return (
    <td>
      {polls.map((p) => (
        <div className="sampling-poll" key={p.at}>
          <b>{hms(p.at)}</b> {p.fresh ? t('live', '实时') : t('stale quote', '行情滞后')}
          <small>
            {t('Quote', '行情')} {hms(p.quoteAt)} · {price(p.price)}
          </small>
        </div>
      ))}
      {!polls.length && (
        <span>
          {!data
            ? t('Receipt unavailable', '台账未到')
            : now < deadline
              ? t('Awaiting poll', '等待采集')
              : Date.parse(data.checkedThrough) < deadline
                ? t('No receipt yet', '尚无采集回执')
                : t('Missed live', '实时漏采')}
        </span>
      )}
      {found && (
        <small className="sampling-backfill">
          {t('Backfilled', '补采')} {price(found.price)} · {time(found.receivedAt)}
        </small>
      )}
    </td>
  )
}

export default function SamplingCoverage({
  day,
  schedule,
  t,
}: {
  day: string
  schedule?: Schedule
  t: Text
}) {
  const spy = useCoverage('SPY', day),
    vti = useCoverage('VTI', day)
  const session = schedule ?? spy.data ?? vti.data
  const [filter, setFilter] = useState('recent'),
    [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(id)
  }, [])
  const slots = session ? windows(session) : []
  const end = session ? Date.parse(session.closeAt) : 0
  const due = slots.filter((s) => Date.parse(s) <= now)
  const data = [spy, vti].map((r) =>
    r.data &&
    session &&
    Date.parse(r.data.openAt) === Date.parse(session.openAt) &&
    Date.parse(r.data.closeAt) === end
      ? r.data
      : null,
  )
  const shown =
    filter === 'all'
      ? slots
      : filter === 'live'
        ? due.filter((s) => data.some((r) => r?.polls[s]?.some((p) => p.fresh)))
        : filter === 'recovered'
          ? due.filter((s) => data.some((r) => r?.recovered[s]))
          : due.length
            ? due.slice(-5)
            : slots.slice(0, 5)
  return (
    <section className="sampling" aria-label={t('Five-minute collection log', '五分钟采集对照')}>
      <div className="sampling-title">
        <h3>{t('Five-minute collection log', '五分钟采集对照')}</h3>
        <span>{day} · ET</span>
      </div>
      <p>
        {t(
          'Actual collection times appear beside the scheduled time. Backfills use the minute close at the scheduled time and are excluded from live warnings.',
          '计划时间旁列出实际采集时间。补采使用计划时刻的分钟收盘价，单列并排除在实时预警之外。',
        )}
      </p>
      {session && (
        <>
          <div className="sampling-count">
            {data.map((r, i) => (
              <span key={i}>
                <b>{i ? 'VTI' : 'SPY'}</b>{' '}
                {r ? (
                  <>
                    {due.filter((s) => r.polls[s]?.some((p) => p.fresh)).length} / {due.length}{' '}
                    {t('due windows live', '个已到时段有实时行情')} ·{' '}
                    {Object.keys(r.recovered).length} {t('backfilled', '个补采')}
                    <small>
                      {t('Audited through', '已核对至')} {hms(r.checkedThrough)} ET ·{' '}
                      {
                        due.filter(
                          (s) =>
                            Math.min(Date.parse(s) + step, end) <= Date.parse(r.checkedThrough) &&
                            !r.polls[s]?.some((p) => p.fresh),
                        ).length
                      }{' '}
                      {t('missed live windows', '个时段实时漏采')}
                    </small>
                  </>
                ) : (
                  t('Awaiting audit', '等待核对')
                )}
              </span>
            ))}
          </div>
          <label className="sampling-filter">
            {t('Show windows', '显示时段')}{' '}
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="recent">{t('Latest five', '最近五个')}</option>
              <option value="all">
                {t('All', '全部')} ({slots.length})
              </option>
              <option value="live">{t('With live prices', '有实时行情')}</option>
              <option value="recovered">{t('With backfills', '有补采')}</option>
            </select>
          </label>
          <table>
            <thead>
              <tr>
                <th>{t('Due (ET)', '计划（美东）')}</th>
                <th>{t('SPY actual', 'SPY 实际')}</th>
                <th>{t('VTI actual', 'VTI 实际')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => (
                <tr key={s}>
                  <th scope="row">{hm(s)}</th>
                  {data.map((r, i) => (
                    <Cell key={i} due={s} end={end} now={now} data={r} t={t} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length && (
            <p>
              {t(
                'No matching windows in the available records.',
                '已读取的记录中没有符合条件的时段。',
              )}
            </p>
          )}
        </>
      )}
      {(day === '2026-12-07' || day === '2026-12-08') && (
        <small>
          <a href="https://github.com/Chencharl/Trade_bo/blob/main/docs/STRATEGY_ETF_STRESS.md#five-minute-collection-record">
            {t('Why December 7–8 had gaps', '12 月 7–8 日为什么漏采')}
          </a>
        </small>
      )}
      {!session && <p>{t('Waiting for exchange hours.', '等待交易所时段回执。')}</p>}
      {[spy, vti].map(
        (r, i) =>
          r.error && (
            <small key={i}>
              {i ? 'VTI' : 'SPY'} · {t('Audit refresh unavailable.', '采集台账更新失败。')}{' '}
              <button onClick={r.retry}>
                {i ? 'VTI' : 'SPY'} · {t('Reload collection log', '重载采集台账')}
              </button>
            </small>
          ),
      )}
    </section>
  )
}
