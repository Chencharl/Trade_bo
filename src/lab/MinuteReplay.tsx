import { useState } from 'react'
import { time } from './forwardLedger'
import { pct, type Text } from './spyDaily'
import { usePublicSnapshot } from './useForwardLedger'
import {
  delays,
  inspectMinutes,
  loadMinuteStudy,
  minuteAt,
  type MinuteSession,
} from './minuteReplayData'

const rank = () => 0
const final = () => true
const clock = (s: MinuteSession, i: number) =>
  time(new Date(minuteAt(s, i)).toISOString()).slice(11, 16)
const asPercent = (ppm: number) =>
  ppm < 500000 && pct(ppm / 1000000) === '50.00%' ? '<50.00%' : pct(ppm / 1000000)

function MinuteFund({ s, range, t }: { s: MinuteSession; range: number[]; t: Text }) {
  const { split, counts, lowest, below, runs, confirmations } = inspectMinutes(s)
  const [showRows, setShowRows] = useState(false)
  const x = (i: number) => 47 + ((i + 1) * 430) / s.scores.length
  const y = (v: number) => 10 + (74 * (range[1] - v)) / (range[1] - range[0])
  const observed = counts[0] + counts[1]
  const early = t('Before receipt', '回执前'),
    late = t('After receipt', '回执后')
  return (
    <article aria-label={s.symbol + t(' minute replay', ' 分钟回放')}>
      <header>
        <h4>{s.symbol}</h4>
        <span>
          {observed} / {s.scores.length} {t('minute closes', '个分钟收盘点')}
        </span>
      </header>
      <p className="minute-finding">
        <strong>
          {!observed
            ? t('No scores available', '暂无分数')
            : below
              ? runs.length + t(' low stretches', ' 段低分')
              : t('No close below 50%', '没有分钟收盘分数低于 50%')}
        </strong>
      </p>
      {lowest !== null && (
        <p>
          {t('Lowest', '最低')} <b>{asPercent(s.scores[lowest]!)}</b> · {clock(s, lowest)} ET ·{' '}
          {lowest < split ? early : late}
        </p>
      )}
      <svg
        className="minute-plot"
        viewBox="0 0 490 107"
        role="img"
        aria-label={
          s.symbol +
          t(' minute-close scores by opening receipt availability', ' 按开盘回执划分的分钟收盘分数')
        }
      >
        <line
          x1="47"
          x2="477"
          y1={y(500000)}
          y2={y(500000)}
          strokeDasharray="4 3"
          stroke="#7d8da0"
        />
        {[range[1], 500000].map((v) => (
          <text key={v} x="40" y={y(v) + 3} textAnchor="end">
            {v / 10000}%
          </text>
        ))}
        {s.scores.map((v, i) =>
          v === null ? null : (
            <circle
              key={i}
              cx={x(i)}
              cy={y(v)}
              r="0.85"
              className={i < split ? 'minute-before' : 'minute-after'}
            />
          ),
        )}
        <text x="47" y="102">
          {clock(s, -1)}
        </text>
        <text x="477" y="102" textAnchor="end">
          {clock(s, s.scores.length - 1)} ET
        </text>
      </svg>
      <p className="minute-clock">
        {t('Opening receipt', '开盘回执')} · {time(s.openingRecordedAt)}
      </p>
      <table className="minute-waits">
        <caption>{t('Confirmations by waiting time', '按等待时间统计的确认次数')}</caption>
        <thead>
          <tr>
            <th>{t('Period', '时段')}</th>
            <th>{t('Scores', '评分点')}</th>
            {delays.map((n) => (
              <th key={n}>
                {n} {t('min', '分钟')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[early, late].map((label, p) => (
            <tr key={label}>
              <th scope="row">
                <i className={p ? 'minute-after' : 'minute-before'} />
                {label}
              </th>
              <td>{counts[p]}</td>
              {confirmations[p].map((c, k) => (
                <td key={k}>{counts[p] ? c : null}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {split === s.scores.length && (
        <small>
          {t(
            'The receipt arrived after the last intraday opportunity. No alert was possible.',
            '盘中可提醒时段为零，开盘回执到达时交易已结束。',
          )}
        </small>
      )}
      {runs.length > 0 && (
        <table className="minute-runs">
          <caption>{t('Stretches below 50% · ET', '低于 50% 的区段 · 美东时间')}</caption>
          <thead>
            <tr>
              {[
                t('First low', '首个低分'),
                t('Last low', '末个低分'),
                t('Recovered', '回升'),
                t('Duration', '持续时间'),
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.first}>
                <td>{clock(s, r.first)}</td>
                <td>{clock(s, r.last)}</td>
                <td>{r.recovered === null ? null : clock(s, r.recovered)}</td>
                <td>{r.duration === null ? null : r.duration + t(' min', ' 分钟')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <details onToggle={(e) => setShowRows(e.currentTarget.open)}>
        <summary>{t('Inspect each minute', '核对每一分钟')}</summary>
        {showRows && (
          <div className="replay-values">
            <table>
              <thead>
                <tr>
                  <th>ET</th>
                  <th>{early}</th>
                  <th>{late}</th>
                </tr>
              </thead>
              <tbody>
                {s.scores.map((v, i) => (
                  <tr key={i}>
                    <th scope="row">{clock(s, i)}</th>
                    <td>{v !== null && i < split ? asPercent(v) : null}</td>
                    <td>{v !== null && i >= split ? asPercent(v) : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </article>
  )
}
export default function MinuteReplay({ day, t }: { day: string; t: Text }) {
  const { data, error, retry } = usePublicSnapshot(loadMinuteStudy, rank, final)
  const pair = data?.sessions[day]
  const values = pair
    ? [...pair.SPY.scores, ...pair.VTI.scores].filter((v): v is number => v !== null)
    : []
  const range = [
    Math.max(0, Math.floor((Math.min(500000, ...values) - 10000) / 50000) * 50000),
    Math.min(1000000, Math.ceil((Math.max(500000, ...values) + 10000) / 50000) * 50000),
  ]
  return (
    <section className="sampling minute-replay" aria-label={t('One-minute replay', '一分钟回放')}>
      <div className="sampling-title">
        <h3>{t('One-minute replay', '一分钟回放')}</h3>
        <span>{day} · ET</span>
      </div>
      <p>
        {t(
          'Each dot uses an actual minute close. Gray scores predate the opening receipt. Blue scores could have qualified for a warning.',
          '每个点按实际分钟收盘价回算。灰色点早于开盘回执，蓝色点可用于模拟提醒。',
        )}
      </p>
      {pair ? (
        <div className="replay-funds">
          {[pair.SPY, pair.VTI].map((s) => (
            <MinuteFund key={s.day + s.symbol} s={s} range={range} t={t} />
          ))}
        </div>
      ) : error ? (
        <p>
          {t('Minute study unavailable.', '分钟回放暂时无法读取。')}{' '}
          <button onClick={retry}>{t('Reload minute study', '重载分钟回放')}</button>
        </p>
      ) : (
        <p>{t('Loading minute closes…', '正在读取分钟数据…')}</p>
      )}
      <small>
        {t(
          'Each low stretch can confirm once per wait before the bell. Timing restarts after a missing close or when the opening receipt arrives. Only the after-receipt row counts toward possible alerts.',
          '每段连续低分在收盘前对每种等待规则最多确认一次。缺一分钟或开盘回执到达，都从下一个符合条件的评分点重新计时。可能提醒次数只看回执后这一行。',
        )}
      </small>
    </section>
  )
}
