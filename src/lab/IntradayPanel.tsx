import WarningWaitStudy from './WarningWaitStudy'
import IntradayChart, { ArchivedIntradayChart } from './IntradayChart'
import { useCallback } from 'react'
import { time, type SymbolName } from './forwardLedger'
import { readIntraday, rankIntraday, type IntradayClose, type IntradayDay } from './intradayData'
import { usePublicSnapshot } from './useForwardLedger'
import { pct, type Text } from './spyDaily'
import type { Monitor } from './openingMonitorData'

const usd = (v: number) => v.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const scored = (n: number) => (n < 0.5 && pct(n) === '50.00%' ? '<50.00%' : pct(n))

function result(row: IntradayDay | undefined, c: IntradayClose, t: Text) {
  if (c.action === 'missed')
    return t('Closing signal missed. Outcome unavailable.', '收盘信号漏记，无法核对预警。')
  if (!row?.scannedThrough)
    return t(
      'No eligible intraday score recorded for comparison.',
      '没有可用于核对的盘中评分记录。',
    )
  if (!row.first)
    return c.action === 'sell'
      ? t(
          'The close triggered a sale without a recorded intraday warning.',
          '收盘触发减仓，盘中样本未捕获预警。',
        )
      : t('No sampled warning or formal sale.', '盘中样本无预警，收盘也未减仓。')
  if (c.action === 'sell')
    return t(
      'The closing signal scheduled a paper sale at the next open.',
      '收盘正式减仓，安排下次开盘模拟卖出。',
    )
  if (c.action === 'cash')
    return t(
      'The score closed below 50%. The account was already in cash.',
      '收盘仍低于 50%，账户原已空仓，没有新增减仓。',
    )
  return t(
    'The closing score was in the holding range. No sale was scheduled.',
    '收盘分数处于持仓区间，当日未安排卖出。',
  )
}

export default function IntradayPanel({
  waitIndex,
  setWaitIndex,
  symbol,
  day,
  monitor,
  t,
}: {
  symbol: SymbolName
  day: string
  waitIndex: number
  setWaitIndex: (i: number) => void
  monitor: Monitor | null
  t: Text
}) {
  const read = useCallback((signal: AbortSignal) => readIntraday(symbol, signal), [symbol])
  const { data, error, retry } = usePublicSnapshot(read, rankIntraday, undefined, 60000)
  const receipt = monitor?.days[day]
  const row = data?.days[day],
    q = row?.latest,
    range = row?.threshold,
    hit = range?.firstBelow,
    warning = row?.first
  const c = receipt?.closing || row?.closing
  const now = Date.now(),
    bell = Date.parse(receipt?.closeAt ?? row?.closeAt ?? ''),
    closed = now >= bell
  const stale = q && !closed && now - Date.parse(q.at) > 10 * 60000
  const session = receipt ?? row
  const chart = session && {
    symbol,
    openAt: session.openAt,
    closeAt: session.closeAt,
    close: c,
    closePrice: receipt?.closing?.price,
    t,
  }
  return (
    <>
      <WarningWaitStudy
        symbol={symbol}
        book={data}
        monitor={monitor}
        through={day}
        t={t}
        chosen={waitIndex}
        choose={setWaitIndex}
        sourceError={error}
      />
      <section
        className="observed-intraday"
        aria-label={symbol + t(' intraday readings', ' 盘中读数')}
      >
        <h4>{t('Session history', '交易日走势')}</h4>
        {chart &&
          (row?.historyArchived && data ? (
            <ArchivedIntradayChart
              key={symbol + day}
              {...chart}
              row={row}
              day={day}
              hash={data.modelHash}
            />
          ) : (
            <IntradayChart key={symbol + day} {...chart} batches={row?.batches} />
          ))}
        {row && !row.historyArchived && !row.batches && (
          <small>{t('Only a summary was saved for this session.', '该交易日只留存了摘要。')}</small>
        )}
        {error && (
          <small>
            {t('Quote refresh failed.', '行情更新失败。')}{' '}
            <button onClick={retry}>{t('Reload quotes', '重载行情')}</button>
          </small>
        )}
        {q ? (
          <>
            <div className="intraday-numbers">
              <div>
                <small>{t('Latest sampled price', '最新采样价')}</small>
                <strong>{usd(q.price)}</strong>
              </div>
              <div>
                <small>{t('Score if closed here', '若此刻收盘的分数')}</small>
                <strong>{q.score === null ? '—' : scored(q.score)}</strong>
              </div>
            </div>
            <small>
              {q.kind === 'minute'
                ? t('Minute ending', '行情分钟截至')
                : t('Quote time', '行情时间')}{' '}
              {time(q.at)} · {t('Received', '采集于')} {time(q.observedAt)}
            </small>
            {stale && (
              <p className="intraday-warning">
                {t('Quote over 10 minutes old.', '行情时间距当前已超过 10 分钟。')}
              </p>
            )}
            <p>
              {!range ? (
                t(
                  'Score unavailable for this quote. Waiting for the verified opening receipt or a fresh price.',
                  '该报价暂无分数，等待已核验的开盘回执和有效新行情。',
                )
              ) : hit ? (
                hit.move === 0 ? (
                  <>
                    <b>{t('At the warning level', '已达到预警条件')}</b> ·{' '}
                    {t('Additional decline', '还需下跌')} {usd(0)}
                  </>
                ) : (
                  <>
                    {t('Nearest lower trigger', '最近的下方触发价')} <b>{usd(hit.price)}</b> ·{' '}
                    {t('another', '还需下跌')}{' '}
                    <b>
                      {usd(q.price - hit.price)} ({pct(-hit.move)})
                    </b>
                  </>
                )
              ) : (
                <>
                  {t(
                    'No trigger within a 20% decline from this quote. Tested to ',
                    '从当前价向下测试 20% 未找到触发价，已测至 ',
                  )}
                  {usd(range.lowestPrice)}
                  {t('.', '。')}
                </>
              )}
            </p>
          </>
        ) : (
          <p>
            {!data
              ? t('Loading intraday receipts…', '正在读取盘中回执…')
              : closed
                ? t('No intraday quote recorded for this session.', '本交易日没有盘中行情记录。')
                : t('Waiting for the first regular-session quote.', '等待本交易日的首个盘中报价。')}
          </p>
        )}
        {warning ? (
          <div className="intraday-warning">
            <b>
              {t('First warning', '首次预警')} · {time(warning.at)}
            </b>
            <br />
            {usd(warning.price)} · {scored(warning.score)}
            <small>
              {t('Detected', '发现于')} {time(warning.observedAt)}
              {warning.latestScore >= 0.5 &&
                t(
                  ' · Already back at or above 50% when detected.',
                  ' · 发现时最新分数已回到 50% 或以上。',
                )}
            </small>
          </div>
        ) : row?.scannedThrough ? (
          <small>
            {t('No sub-50% warning sampled through ', '截至此时未采到低于 50% 的预警：')}
            {time(row.scannedThrough)}
          </small>
        ) : null}
        {c && data ? (
          <p className="intraday-result">
            <b>{t('Close review', '收盘核对')}</b> · {result(row, c, t)}{' '}
            {c.actual !== null && scored(c.actual)}{' '}
            {c.agrees === false ? t('(model check differs)', '（模型复算不一致）') : ''}
          </p>
        ) : warning ? (
          <small>{t('Closing confirmation pending.', '等待收盘确认。')}</small>
        ) : null}
      </section>
    </>
  )
}
