import { useState } from 'react'
import { time, type SymbolName } from './forwardLedger'
import {
  closingReceipts,
  measureCoverage,
  type PriceOnly,
  type Audit,
  type Window,
} from './minuteCoverage'
import type { Text } from './spyDaily'

const clock = (at: string | number) => time(new Date(at).toISOString()).slice(11, 19)
const seconds = (s: number | null) => (s === null ? '—' : s + ' s')
const quote = (p: { price: number; score: number }) =>
  '$' + p.price.toFixed(2) + ' · ' + (p.score * 100).toFixed(2) + '%'

export default function MinuteCoverage({
  session,
  s,
  official,
  f,
  audit,
  now,
  t,
}: {
  session: Window
  s: SymbolName
  official?: string
  f: {
    priceOnly?: PriceOnly[]
    receipt: string | null
    seen: string | null
    bars: Parameters<typeof measureCoverage>[2]
  }
  audit?: Audit
  now: number
  t: Text
}) {
  const [expanded, toggle] = useState(false)
  const a = audit?.funds[s]
  const receipt = official ?? f.receipt ?? a?.receipt ?? null
  const mismatch =
    [f.receipt, a?.receipt].some((r) => r && Date.parse(r) !== Date.parse(receipt!)) ||
    (audit &&
      (Date.parse(audit.openAt) !== Date.parse(session.openAt) ||
        Date.parse(audit.closeAt) !== Date.parse(session.closeAt)))
  if (mismatch)
    return (
      <p className="mc-alert">
        {t('Receipts disagree. Coverage withheld.', '回执不一致，暂不计算覆盖率。')}
      </p>
    )
  const m = measureCoverage(session, receipt, f.bars, a, now)
  const rate = m.due.length ? ((m.count / m.due.length) * 100).toFixed(1) + '%' : '—'
  const labels = {
    live: t('Timely', '实时'),
    replay: t('Replay only', '仅补采'),
    gap: t('Blank', '仍缺'),
    before: t('Before receipt', '回执前'),
  }
  const tail = closingReceipts(session, m.slots, f.priceOnly, a, now)
  const statusLabels: Record<string, string> = { ...labels, waiting: t('Pending', '待确认') }
  const missedLabel = t('Missed minutes', '漏采分钟数')
  return (
    <div className="mc">
      {session.sealedThrough && session.batchMinutes === 5 && (
        <small>
          {t('Window sealed through ', '已封存至 ')}
          {clock(session.sealedThrough)} ET · {t('5-minute batches', '每 5 分钟汇总')}
        </small>
      )}
      <dl className="mc-metrics">
        <div>
          <dt>{t('Warning coverage', '预警覆盖率')}</dt>
          <dd>{rate}</dd>
          <dd>
            <small>
              {m.count} / {receipt ? m.due.length : '—'} {t('due', '应采')}
            </small>
          </dd>
        </div>
        <div>
          <dt>{t('Latest delay', '最近采集延迟')}</dt>
          <dd>{seconds(m.latency)}</dd>
          <dd>
            <small>
              {t('95th percentile', '95 分位')} {seconds(m.p95)}
            </small>
          </dd>
        </div>
        <div>
          <dt>{t('Replay only', '仅补采')}</dt>
          <dd>{a && receipt ? m.recovered : '—'}</dd>
          <dd>
            <small>
              {a && receipt
                ? labels.gap + ' ' + (m.missed - m.recovered)
                : t('No audit yet', '暂无核查记录')}
            </small>
          </dd>
        </div>
      </dl>
      {m.overdue ? (
        <p className="mc-alert">
          {t('Opening receipt overdue. Timer blocked.', '开盘回执逾期，预警尚未计时。')}
        </p>
      ) : !receipt ? (
        <p>{t('Timer awaits the opening receipt.', '等待开盘回执，尚未开始计时。')}</p>
      ) : m.due.length > 0 && !m.count ? (
        <p className="mc-alert">
          {t('No live data. Warning activity is unknown.', '实时采集为零，无法判断是否发生预警。')}
        </p>
      ) : !m.ended && m.stalled ? (
        <p className="mc-alert">
          {t('Live data is stale. Last close', '实时采集已中断，最近行情距今')} {m.age}{' '}
          {t('min ago', '分钟')}
        </p>
      ) : null}
      <div className="mc-strip" aria-hidden="true">
        {m.slots.map((r) => (
          <i key={r.at} className={r.status} />
        ))}
      </div>
      <div className="mc-axis">
        <span>{clock(session.openAt).slice(0, 5)}</span>
        <span>{t('New York time', '美东时间')}</span>
        <span>{clock(session.closeAt).slice(0, 5)}</span>
      </div>
      <div className="mc-key">
        {Object.entries(labels).map(([k, v]) => (
          <span key={k}>
            <i className={k} />
            {v}
          </span>
        ))}
      </div>
      {tail.length > 0 && (
        <div className="mc-tail">
          {tail.map((row, i) => (
            <div key={row.at}>
              <span>
                {clock(row.at).slice(0, 5)}{' '}
                {i === 0 ? t('Score', '评分') : t('Price only', '仅计价')}
              </span>
              <span>
                {row.price === undefined ? '—' : '$' + row.price.toFixed(2)}
                {row.score !== undefined && <strong> · {(row.score * 100).toFixed(2)}%</strong>}
              </span>
              <small className={row.status}>
                {statusLabels[row.status]}
                {row.received && (
                  <>
                    {' '}
                    ·{' '}
                    {time(row.received).slice(
                      time(row.received).slice(0, 10) === time(session.closeAt).slice(0, 10)
                        ? 11
                        : 5,
                    )}
                  </>
                )}
              </small>
            </div>
          ))}
        </div>
      )}
      <p className="fw-coverage">
        {receipt && (
          <>
            {t('Opening receipt', '开盘回执')} {clock(receipt)} ·{' '}
            {t('Collector saw it', '采集器取得')} {f.seen ? clock(f.seen) : '—'}
            <br />
            {labels.before} {m.before} · {missedLabel} {m.missed}
          </>
        )}
      </p>
      {m.due.length > 0 && (
        <details onToggle={(e) => toggle(e.currentTarget.open)}>
          <summary>{t('Inspect minute receipts', '查看逐分钟明细')}</summary>
          {expanded && (
            <div
              className="mc-log"
              tabIndex={0}
              role="region"
              aria-label={s + t(' minute log', ' 分钟明细')}
            >
              <table>
                <thead>
                  <tr>
                    <th>{t('Due ET', '应采 ET')}</th>
                    <th>{t('Live receipt / lag', '实收 / 延迟')}</th>
                    <th>{t('Live / score', '实时 / 分数')}</th>
                    <th>{t('Replay / score', '补采 / 分数')}</th>
                  </tr>
                </thead>
                <tbody>
                  {m.due
                    .slice()
                    .reverse()
                    .map((r) => (
                      <tr key={r.at}>
                        <td>{clock(r.at).slice(0, 5)}</td>
                        <td>
                          {r.point ? (
                            <>
                              {clock(r.point.observedAt)}
                              <small>
                                {seconds((Date.parse(r.point.observedAt) - r.at) / 1000)}
                              </small>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>{r.point ? quote(r.point) : '—'}</td>
                        <td>
                          {r.backfill ? (
                            <>
                              {quote(r.backfill)}
                              <small>{time(r.backfill.receivedAt)}</small>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </details>
      )}
    </div>
  )
}
