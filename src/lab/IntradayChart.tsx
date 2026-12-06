import { useCallback, useMemo, useState } from 'react'
import { time, type SymbolName } from './forwardLedger'
import { pct, type Text } from './spyDaily'
import type { IntradayDay, IntradayClose } from './intradayData'
import { sessionPath, readHistory, type Batch, type Reading } from './intradayHistory'
import { usePublicSnapshot } from './useForwardLedger'

const clock = (stamp: number | string) => time(new Date(stamp).toISOString()).slice(11, 19)
const money = (price: number) => '$' + price.toFixed(2)
const scoreText = (n: number) => (n < 0.5 && pct(n) === '50.00%' ? '<50.00%' : pct(n))
const rank = (a: { batches: Batch[] }) => a.batches.length
const archived = () => true

type Props = {
  symbol: SymbolName
  openAt: string
  closeAt: string
  close?: IntradayClose | null
  closePrice?: number
  t: Text
}
export function ArchivedIntradayChart({
  row,
  day,
  hash,
  ...props
}: Props & { row: IntradayDay; day: string; hash: string }) {
  const { symbol, t } = props
  const read = useCallback(
    (signal: AbortSignal) => readHistory(symbol, day, row, hash, signal),
    [symbol, day, row.openAt, row.closeAt, hash],
  )
  const { data, error, retry } = usePublicSnapshot(read, rank, archived)
  return (
    <>
      {!data && (
        <small>
          {error ? (
            <button onClick={retry}>{t('Reload sample history', '重新读取采样历史')}</button>
          ) : (
            t('Loading saved samples…', '正在读取历史采样…')
          )}
        </small>
      )}
      <IntradayChart {...props} batches={data?.batches} />
    </>
  )
}

export default function IntradayChart({
  symbol,
  openAt,
  closeAt,
  close,
  closePrice,
  batches,
  t,
}: Props & { batches?: Batch[] }) {
  const { readings, crossings, broken } = useMemo(() => sessionPath(batches ?? []), [batches])
  const [batchChoice, setBatch] = useState('')
  const batch = batches?.find((b) => b.at === batchChoice) ?? batches?.at(-1)
  const start = Date.parse(openAt),
    end = Date.parse(closeAt)
  const left = 57,
    right = 467,
    width = 482
  const x = (at: number) => left + ((at - start) / (end - start)) * (right - left)
  const values = readings.map((p) => p.price)
  if (closePrice !== undefined) values.push(closePrice)
  const lo = values.length ? Math.min(...values) : 0,
    hi = values.length ? Math.max(...values) : 1
  const pad = Math.max(0.01, (hi - lo) * 0.12),
    min = lo - pad,
    max = hi + pad
  const yPrice = (n: number) => 93 - ((n - min) / (max - min)) * 64
  const yScore = (n: number) => 210 - n * 78
  const first = crossings[0],
    back = crossings[1],
    last = readings.filter((p) => p.score !== null).at(-1)
  const recoveredAtClose = Boolean(first && !back && close?.actual != null && close.actual >= 0.5)
  const ending = back?.point ?? (recoveredAtClose ? { at: end } : last)
  const duration = first && ending ? (ending.at - first.point.at) / 60000 : 0
  const durationText =
    duration < 1 && duration > 0
      ? Math.round(duration * 60) + t(' sec', ' 秒')
      : Number(duration.toFixed(1)) + t(' min', ' 分钟')
  const gap = back
    ? back.uncertain
    : broken || Boolean(recoveredAtClose && last && end - last.at > 60000)
  const middle = Math.round((start + end) / 2 / 3600000) * 3600000
  const ticks = [start, middle, end]
  function line(metric: 'price' | 'score', y: (v: number) => number) {
    let pen = false
    return readings
      .map((p) => {
        if (p[metric] === null) {
          pen = false
          return ''
        }
        const command = pen && !p.split ? 'L' : 'M'
        pen = true
        return command + x(p.at).toFixed(2) + ' ' + y(p[metric]).toFixed(2)
      })
      .join(' ')
  }
  function dots(p: Reading, i: number) {
    return (
      <g key={i}>
        <title>
          {clock(p.at)} ET · {money(p.price)} · {p.score === null ? '—' : scoreText(p.score)}
        </title>
        <circle cx={x(p.at)} cy={yPrice(p.price)} r="1.6" className="price-dot" />
        {p.score !== null && (
          <circle cx={x(p.at)} cy={yScore(p.score)} r="1.8" className="score-dot" />
        )}
      </g>
    )
  }
  const action = close
    ? {
        sell: t('Sale scheduled', '正式减仓，待模拟卖出'),
        hold: t('Continue holding', '继续持有'),
        cash: t('Already in cash', '原已空仓'),
        buy: t('Purchase scheduled', '安排模拟买回'),
        missed: t('Closing signal missed', '正式收盘信号漏记'),
      }[close.action]
    : null
  return (
    <div
      className="session-history"
      aria-label={symbol + t(' session history', ' 盘中历史')}
      role="group"
    >
      <svg
        viewBox={'0 0 ' + width + ' 238'}
        role="img"
        aria-label={
          symbol +
          t(
            ' price and score from open to close, Eastern time',
            ' 从开盘到收盘的价格与模型分数，美东时间',
          )
        }
      >
        {ticks.map((at, i) => (
          <g key={at}>
            <line x1={x(at)} x2={x(at)} y1="25" y2="210" className="time-grid" />
            <text x={x(at)} y="231" textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}>
              {clock(at).slice(0, 5)}
              {i === 2 ? ' ET' : ''}
            </text>
          </g>
        ))}
        <text x="2" y="16" className="lane-label">
          {t('Price · USD', '价格 · 美元')}
        </text>
        <text x="2" y="122" className="lane-label">
          {t('Model score', '模型分数')}
        </text>
        {[29, 93, 132, 210].map((y) => (
          <line key={y} x1={left} x2={right} y1={y} y2={y} className="time-grid" />
        ))}
        {values.length > 0 &&
          [max, min].map((v) => (
            <text key={v} x={left - 6} y={yPrice(v) + 3} textAnchor="end">
              {v.toFixed(2)}
            </text>
          ))}
        {[0, 0.5, 1].map((v) => (
          <text key={v} x={left - 6} y={yScore(v) + 3} textAnchor="end">
            {v * 100}%
          </text>
        ))}
        <line className="cutoff" x1={left} x2={right} y1={yScore(0.5)} y2={yScore(0.5)} />
        <path className="price-path" d={line('price', yPrice)} />
        <path className="score-path" d={line('score', yScore)} />
        {readings.map(dots)}
        {crossings.map(({ point, below }, i) => (
          <path
            key={i}
            className={below ? 'breach-mark' : 'recovery-mark'}
            transform={'translate(' + x(point.at) + ' ' + yScore(point.score!) + ')'}
            d={below ? 'M-5 -6H5L0 4Z' : 'M-5 6H5L0 -4Z'}
          >
            <title>
              {(below ? t('Below 50%', '低于 50%') : t('Back to 50% or above', '回到 50% 或以上')) +
                ' · ' +
                clock(point.at) +
                ' ET'}
            </title>
          </path>
        ))}
        {closePrice !== undefined && (
          <rect
            x={right - 3}
            y={yPrice(closePrice) - 3}
            width="6"
            height="6"
            className="close-mark"
          />
        )}
        {close?.actual != null && (
          <rect
            x={right - 4}
            y={yScore(close.actual) - 4}
            width="8"
            height="8"
            className="close-mark"
          >
            <title>
              {action} · {clock(end)} ET · {scoreText(close.actual)}
            </title>
          </rect>
        )}
      </svg>
      <div className="history-events">
        {first && (
          <div>
            <b className="history-down">▼</b>
            <span>{t('First below 50%', '首次低于 50%')}</span>
            <time>{clock(first.point.at)} ET</time>
          </div>
        )}
        {back && (
          <div>
            <b className="history-up">▲</b>
            <span>{t('First recovery to 50%', '首次回到 50% 或以上')}</span>
            <time>{clock(back.point.at)} ET</time>
          </div>
        )}
        {recoveredAtClose && (
          <div>
            <b className="history-up">▲</b>
            <span>{t('First recovery seen at the close', '首次在正式收盘时观察到回升')}</span>
            <time>{clock(end)} ET</time>
          </div>
        )}
        {first && ending && (
          <small>
            {gap
              ? t('Duration unknown across a sampling gap.', '中间有采样空档，持续时长未知。')
              : !back && !recoveredAtClose && duration === 0
                ? t(
                    'One below-threshold sample. Duration pending.',
                    '只采到一个低分点，尚无法计算时长。',
                  )
                : back || recoveredAtClose
                  ? t(
                      'Time between observed breach and recovery',
                      '从首次跌破到首次回升的采样间隔',
                    ) +
                    ' · ' +
                    durationText
                  : t('First breach to last below-threshold reading', '首次跌破至末次低分采样') +
                    ' · ' +
                    durationText}
          </small>
        )}
        {close && (
          <div>
            <b>■</b>
            <span>{action}</span>
            <time>{clock(end)} ET</time>
          </div>
        )}
        {close && (
          <small>
            {t('Closing receipt recorded', '收盘回执记录于')} {time(close.recordedAt)}
          </small>
        )}
      </div>
      <details>
        <summary>
          {t('Sampling record', '采样记录')} · {batches?.length ?? 0}
        </summary>
        <small>
          {t(
            'Gaps have no sampled price or eligible score. Times are Eastern.',
            '空白表示缺少行情或当时无法评分。时间均为美东时间。',
          )}
        </small>
        {batch && (
          <>
            <label>
              {t('Collection', '采集时间')}{' '}
              <select value={batch.at} onChange={(e) => setBatch(e.target.value)}>
                {batches!.map((b) => (
                  <option key={b.at} value={b.at}>
                    {clock(b.at)} ET
                  </option>
                ))}
              </select>
            </label>
            <small>
              {t('Latest quote in this collection', '本次采集的最新报价')} · {clock(batch.quoteAt)}{' '}
              ET · {money(batch.price)}
            </small>
            {batch.points.length ? (
              <table>
                <thead>
                  <tr>
                    <th>{t('Quote (ET)', '行情（美东）')}</th>
                    <th>{t('Price', '价格')}</th>
                    <th>{t('Score', '分数')}</th>
                  </tr>
                </thead>
                <tbody>
                  {batch.points.map(([at, p, s], i) => (
                    <tr key={i}>
                      <td>{clock(at)}</td>
                      <td>{money(p)}</td>
                      <td>{s === null ? '—' : scoreText(s)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <small>
                {t('No new price observation in this poll.', '本次采集没有新的行情点。')}
              </small>
            )}
          </>
        )}
      </details>
    </div>
  )
}
