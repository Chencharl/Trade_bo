import { useCallback } from 'react'
import { time, loadSignalSnapshot, type Close, type SymbolName } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import { pct, type Text } from './spyDaily'

type Trend = {
  monthEnd: string
  threeMonth: number
  aboveMean: number
  branch: 'negative-return' | 'mean-test' | 'carry'
  nextRule: 'exit-band' | 'empty-band' | 'needs-cycle' | 'buy-below'
  floor: number
  ceiling: number
}
type Evidence = {
  symbol: SymbolName
  version: string
  close: string
  recordedAt: string
  nextOpenAt: string
  dailyReview: string
  monthlyReview: string
  signal: Close['signal']
  trend: Trend
}
const rank = (e: Evidence) => Date.parse(e.recordedAt)
const complete = () => true
const signed = (x: number) => (x > 0 ? '+' : '') + pct(x)

function nextCondition(tr: Trend, t: Text) {
  switch (tr.nextRule) {
    case 'empty-band':
      return t(
        'The trend rule cannot sell at the next month-end.',
        '这条趋势规则在下次月末无法触发清仓。',
      )
    case 'needs-cycle':
      return t(
        'An exit needs a new negative three-month reading first, then a later recovery.',
        '须先出现新的三个月负收益，再在后续月末回升，才可能清仓。',
      )
    case 'buy-below':
      return (
        t(
          'Buy back if the return from this close finishes below ',
          '若从本次收盘到月末的总回报低于 ',
        ) +
        signed(tr.floor) +
        t('.', '，则买回。')
      )
    case 'exit-band':
      return (
        t(
          'Exit if the return from this close ends the month between ',
          '若从本次收盘到月末的总回报落在 ',
        ) +
        signed(tr.floor) +
        t(' and ', ' 至 ') +
        signed(tr.ceiling) +
        t(' (inclusive).', '（含边界），则清仓。')
      )
  }
}

export default function SignalBasis({
  symbol,
  close,
  threshold,
  t,
}: {
  symbol: SymbolName
  close: Close
  threshold: number
  t: Text
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      loadSignalSnapshot(symbol, signal, (x: Evidence) => {
        const tr = x?.trend
        return (
          x?.version === 'etf-signal-evidence-1' &&
          x.symbol === symbol &&
          x.close === close.date &&
          x.recordedAt === close.recordedAt &&
          x.nextOpenAt === close.nextOpenAt &&
          x.signal?.probability === close.signal?.probability &&
          (['trend', 'model', 'market'] as const).every(
            (k) => x.signal?.targets[k] === close.signal?.targets[k],
          ) &&
          !!tr &&
          /^\d{4}-\d{2}-\d{2}$/.test(tr.monthEnd) &&
          tr.monthEnd <= close.date &&
          [tr.threeMonth, tr.aboveMean, tr.floor, tr.ceiling].every(Number.isFinite) &&
          ['negative-return', 'mean-test', 'carry'].includes(tr.branch) &&
          ['exit-band', 'empty-band', 'needs-cycle', 'buy-below'].includes(tr.nextRule) &&
          Date.parse(x.monthlyReview) >= Date.parse(x.dailyReview) &&
          Date.parse(x.dailyReview) > Date.parse(close.nextOpenAt)
        )
      }),
    [close, symbol],
  )
  const { data, error, retry } = usePublicSnapshot(load, rank, complete)
  const score = close.signal!.probability,
    gap = score - threshold
  const tr = data?.trend
  return (
    <section className="signal-basis" aria-label={symbol + t(' signal evidence', ' 信号依据')}>
      <div className="signal-model">
        <span>
          {t('Model score', '模型分数')} <strong>{pct(score)}</strong>
        </span>
        <span>
          {gap === 0
            ? t('At the holding cutoff', '达到持仓线') + ' ' + pct(threshold)
            : t(
                Math.abs(100 * gap).toFixed(2) +
                  (gap > 0 ? ' pp above' : ' pp below') +
                  ' the ' +
                  pct(threshold) +
                  ' cutoff',
                (gap > 0 ? '高于' : '低于') +
                  ' ' +
                  pct(threshold) +
                  ' 持仓线 ' +
                  Math.abs(100 * gap).toFixed(2) +
                  ' 个百分点',
              )}
        </span>
      </div>
      <div className="signal-scale" aria-hidden="true">
        <i style={{ width: pct(score) }} />
        <b style={{ left: pct(threshold) }} />
      </div>
      {data && tr ? (
        <>
          <div className="trend-reading">
            <strong>
              {t('Monthly trend', '月度趋势')} · {tr.monthEnd}
            </strong>
            <p>
              {tr.branch === 'negative-return'
                ? t(
                    'The three-month return was negative, so the rule holds the ETF.',
                    '三个月收益为负，反转规则持有 ETF。',
                  )
                : tr.branch === 'carry'
                  ? t(
                      'The rule carried its previous position at the last month-end.',
                      '上个月末没有新触发条件，沿用此前仓位。',
                    )
                  : close.signal!.targets.trend
                    ? t(
                        'The month ended above the ten-month average, so the rule stayed invested.',
                        '月末高于十个月均线，维持持仓。',
                      )
                    : t(
                        'The month ended at or below the ten-month average, so the rule chose cash.',
                        '月末位于或低于十个月均线，规则转为现金。',
                      )}
            </p>
            <div className="signal-values">
              <span>
                {t('3-month return', '三个月收益')} <b>{signed(tr.threeMonth)}</b>
              </span>
              <span>
                {t('vs 10-month average', '相对十个月均线')} <b>{signed(tr.aboveMean)}</b>
              </span>
            </div>
            <p className="next-condition">{nextCondition(tr, t)}</p>
            <details>
              <summary>{t('Thresholds and review times', '查看阈值和复核时间')}</summary>
              {tr.nextRule === 'empty-band' && (
                <p>
                  {t(
                    'The same month-end total return would have to be at least ',
                    '从本次收盘到月末的同一总回报须同时达到至少 ',
                  )}
                  {signed(tr.floor)}
                  {t(' and at most ', ' 且至多 ')}
                  {signed(tr.ceiling)}
                  {t('.', '。')}
                </p>
              )}
              <p>
                {t('Next model close', '下次模型收盘复核')} · {time(data.dailyReview)}
                <br />
                {t('Next trend close', '下次趋势月末复核')} · {time(data.monthlyReview)}
              </p>
            </details>
          </div>
        </>
      ) : (
        <small>
          {t('Waiting for trend evidence matching this close.', '等待与本次收盘匹配的趋势依据。')}{' '}
          {error && <button onClick={retry}>{t('Reload trend details', '重新读取依据')}</button>}
        </small>
      )}
    </section>
  )
}
