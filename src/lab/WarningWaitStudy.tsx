import { useEffect, useMemo, useRef, useState } from 'react'
import { time, type SymbolName } from './forwardLedger'
import { readHistory } from './intradayHistory'
import type { IntradayBook } from './intradayData'
import type { Monitor } from './openingMonitorData'
import { pct, type Text } from './spyDaily'
import {
  compareWaits,
  isQuick,
  replayWaits,
  studyDays,
  waits,
  waitStudyVersion,
  type WaitTape,
} from './warningWaits'

const signed = (n: number) => (n > 0 ? '+' : '') + pct(n)
const money = (n: number) => '$' + n.toFixed(2)
const et = (n: number) => time(new Date(n).toISOString())
const clock = (n: number) => et(n).slice(11, 19)

function useStudy(
  symbol: SymbolName,
  book: IntradayBook | null,
  monitor: Monitor | null,
  through: string,
) {
  const archives = useRef(new Map<string, WaitTape>())
  const [revision, refresh] = useState(0),
    [failed, setFailed] = useState(false),
    [attempt, retry] = useState(0)
  useEffect(() => {
    if (!book) return
    const controller = new AbortController()
    const missing = Object.entries(book.days).filter(
      ([day, r]) => day <= through && r.historyArchived && !archives.current.has(day),
    )
    setFailed(false)
    if (missing.length) {
      async function load() {
        // Archive files are immutable. Retain only their compact replay in memory.
        for (let i = 0; i < missing.length; i += 4) {
          await Promise.all(
            missing.slice(i, i + 4).map(async ([day, r]) => {
              const archive = await readHistory(symbol, day, r, book!.modelHash, controller.signal)
              if (!controller.signal.aborted)
                archives.current.set(day, replayWaits(archive.batches))
            }),
          )
          if (controller.signal.aborted) return
        }
        refresh((n) => n + 1)
      }
      void load().catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    }
    return () => controller.abort()
  }, [symbol, book, through, attempt])
  const study = useMemo(() => {
    if (!book || !monitor) return { result: null }
    if (
      Object.entries(book.days).some(
        ([d, r]) => d <= through && r.historyArchived && !archives.current.has(d),
      )
    )
      return { result: null }
    try {
      const days = studyDays(book, monitor, through, archives.current)
      return { result: { days, ...compareWaits(days) } }
    } catch {
      return { result: null, mismatch: true }
    }
  }, [book, monitor, through, revision, attempt])
  return { ...study, failed, retry: () => retry((n) => n + 1) }
}

type Props = {
  symbol: SymbolName
  book: IntradayBook | null
  monitor: Monitor | null
  through: string
  t: Text
  chosen: number
  choose: (i: number) => void
  sourceError: boolean
}
export default function WarningWaitStudy({
  chosen,
  choose,
  symbol,
  book,
  monitor,
  through,
  t,
  sourceError,
}: Props) {
  const { result, failed, retry, mismatch } = useStudy(symbol, book, monitor, through)
  const label = (n: number) => (n === 0 ? t('Immediate', '即时') : n + t(' min', ' 分'))
  const episodes =
    result?.days.flatMap((d) => d.tape.episodes.map((e) => ({ day: d.day, e }))) ?? []
  const row = result?.rows[chosen]
  const last = result?.days
    .map((d) => d.tape.latest)
    .filter((v): v is number => v !== null)
    .at(-1)
  const dollars = (n: number) => (n < 0 ? '−' : n > 0 ? '+' : '') + money(Math.abs(n))
  return (
    <section
      className="wait-study"
      data-calculation={waitStudyVersion}
      aria-label={symbol + t(' alert wait comparison', ' 提醒等待时间对照')}
    >
      <h4>{t('Wait before alerting?', '跌破 50% 后要等多久？')}</h4>
      <small>
        {t('Forward record through ', '前向记录截至 ')}
        {through} ET
      </small>
      {failed && (
        <p>
          {t('A session archive could not be read.', '有交易日档案未能读取。')}{' '}
          <button onClick={retry}>{t('Retry study', '重试复盘')}</button>
        </p>
      )}
      {sourceError && (
        <p>
          {t(
            'Source refresh failed. Check the last quote time.',
            '来源更新失败，请核对末次行情时间。',
          )}
        </p>
      )}
      {mismatch ? (
        <p>
          {t(
            'The source records disagree on the fund, model or trading hours.',
            '两份回执的基金、模型或交易时间不匹配。',
          )}
        </p>
      ) : !result ? (
        !failed && (
          <p>
            {t(
              'Waiting for matching intraday and closing records.',
              '等待读取匹配的盘中采样与收盘回执。',
            )}
          </p>
        )
      ) : (
        <>
          <p className="wait-evidence">
            <strong>
              {result.episodes} {t('sampled warnings', '段实测预警')}
            </strong>{' '}
            · {result.scores} {t('scores', '个有效分数')} · {result.sales}{' '}
            {t('closing sales', '个收盘减仓日')}
          </p>
          <table>
            <thead>
              <tr>
                {[
                  t('Wait', '等待'),
                  t('Confirmed', '确认段数'),
                  t('Quick recoveries filtered', '滤去快回升'),
                  t('Sell days missed', '漏报／减仓日'),
                  t('Mean price move', '确认时均涨跌'),
                ].map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((v, i) => (
                <tr
                  key={v.minutes}
                  className={i === chosen ? 'wait-selected' : ''}
                  onClick={() => choose(i)}
                >
                  <th scope="row">
                    <button type="button" aria-pressed={i === chosen} onClick={() => choose(i)}>
                      {label(v.minutes)}
                    </button>
                  </th>
                  <td>{v.confirmed}</td>
                  <td>{v.quick}</td>
                  <td>{result.assessedSales ? v.missed + ' / ' + result.assessedSales : '—'}</td>
                  <td>{v.meanReturn === null ? '—' : signed(v.meanReturn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!result.episodes && (
            <p>
              {t('No sampled breach to compare yet.', '尚无采样到的跌破，无法判断等待是否值得。')}
            </p>
          )}
          {result.episodes > 0 && !result.sales && (
            <p>
              {t('No official sale yet to test missed warnings.', '尚无正式减仓日可检验漏报。')}
            </p>
          )}
          <small>
            {result.scoredDays} {t('days scored', '天有评分')} · {result.noScores}{' '}
            {t('without scores', '天无评分')} · {result.closed}{' '}
            {t('verified closes', '天有正式收盘决定')} · {result.pending}{' '}
            {t('awaiting close', '天待收盘回执')}
            {result.missingCloses > 0 &&
              ' · ' + result.missingCloses + t(' missing closing signals', ' 天收盘漏记')}
          </small>
          {result.sales > result.assessedSales && (
            <small>
              {result.sales - result.assessedSales}{' '}
              {t('sale days lack scores and are unassessed.', '个减仓日缺少评分，无法核对。')}
            </small>
          )}
          {last != null && (
            <small>
              {t('Last sampled quote', '末次采样行情')} · {et(last)}
            </small>
          )}
          <details>
            <summary>
              {t('Inspect confirmations', '核对确认记录')} · {label(waits[chosen])}
            </summary>
            <p>
              {t(
                'A gap restarts the timer. Quick means a continuously observed recovery within the chosen wait before any confirmation.',
                '漏采、缺分或回到 50% 都会重新计时。「快回升」指采样连续、未确认便在所选时限内回到 50%。',
              )}
            </p>
            <p>
              {t(
                'One miss per official sale day with scores and no prior confirmation. Price change is measured from the initial breach to the qualifying quote. Each confirmed episode has equal weight.',
                '有评分且收盘正式减仓，当天没有过该规则的确认，计一次漏报。涨跌从首次跌破价算到确认行情价，按确认段等权平均。',
              )}
            </p>
            {row?.meanDollars != null && (
              <p>
                {t('Mean change at confirmation per share', '确认时平均每股涨跌')} ·{' '}
                {dollars(row.meanDollars)} ({row.confirmed} {t('confirmations', '段确认')})
              </p>
            )}
            {row && result.assessedSales > 0 && chosen > 0 && (
              <p>
                {t(
                  'Additional sale days missed versus immediate alerts',
                  '相比即时提醒，额外漏掉的减仓日',
                )}{' '}
                · {row.missed - result.rows[0].missed}
              </p>
            )}
            {row && row.unconfirmedGap > 0 && (
              <small>
                {t('Unconfirmed episodes with a sampling gap', '有漏采且未确认的预警')} ·{' '}
                {row.unconfirmedGap}
              </small>
            )}
            {episodes.length > 0 && (
              <ul>
                {episodes
                  .slice()
                  .reverse()
                  .map(({ day, e }, i) => {
                    const hit = e.hits[chosen]
                    return (
                      <li key={day + '-' + i}>
                        <strong>
                          {day} · {clock(e.start.at)} ET
                        </strong>{' '}
                        {money(e.start.price)}
                        <br />
                        {hit ? (
                          <>
                            {t('Confirmed', '确认')} {clock(hit.at)} ET · {money(hit.price)} (
                            {signed(hit.price / e.start.price - 1)})<br />
                            {t('Available at poll', '采集时可见')} {clock(hit.pollAt)} ET ·{' '}
                            {money(hit.pollPrice)}
                          </>
                        ) : isQuick(e, chosen) ? (
                          t('Quick recovery filtered', '快回升，已滤去')
                        ) : e.interrupted ? (
                          t(
                            'No confirmation across sampled runs; coverage gap.',
                            '连续采样未达确认，区间有漏采。',
                          )
                        ) : e.recovery !== null ? (
                          t('Recovered without confirmation.', '回升前未确认。')
                        ) : (
                          t('No confirmation in the saved samples.', '已采样区间内未确认。')
                        )}
                      </li>
                    )
                  })}
              </ul>
            )}
          </details>
        </>
      )}
    </section>
  )
}
