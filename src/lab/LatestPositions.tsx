import { useMemo } from 'react'
import { latestSession } from './etfComparison'
import { ledger, vtiLedger, time, type SymbolName } from './forwardLedger'
import { useForwardLedger } from './useForwardLedger'
import SignalBasis from './SignalBasis'
import { money, type Text } from './spyDaily'
import { dollars } from './LaunchRecap'
import './latest-positions.css'

const rules = ['model', 'trend'] as const
function plan(held: number, target: number, t: Text) {
  if (held === target) return held ? t('Stay invested', '继续持有') : t('Stay in cash', '继续空仓')
  return target ? t('Buy at the open', '开盘买入') : t('Sell to cash', '开盘卖出至空仓')
}

function Fund({ symbol, t }: { symbol: SymbolName; t: Text }) {
  const { data, error, retry } = useForwardLedger(symbol)
  const session = useMemo(() => {
    try {
      return data ? latestSession(data) : null
    } catch {
      return null
    }
  }, [data])
  const receipt = session?.last
  const next = session?.next
  const close = data?.events.filter((e) => e.phase === 'close').at(-1)
  const late = data && Date.now() >= Date.parse(data.nextObservation) + 30 * 60000
  return (
    <article
      className="position-fund"
      aria-label={symbol + ' ' + t('latest paper session', '最近模拟交易')}
    >
      <header>
        <h3>{symbol}</h3>
        {receipt && (
          <span>
            {receipt.date} · {receipt.phase === 'close' ? t('Close', '收盘') : t('Open', '开盘')}
          </span>
        )}
      </header>
      {(!data || !session || error) && (
        <p>
          {error || (data && !session) ? (
            <>
              {data && session
                ? t('Refresh failed. Showing the last receipt.', '更新失败，显示上次回执。')
                : t('The public receipt could not be verified.', '暂时无法核对公开回执。')}{' '}
              <button onClick={retry}>{t('Retry ', '重试 ') + symbol}</button>
            </>
          ) : (
            t('Loading receipts…', '正在读取回执…')
          )}
        </p>
      )}
      {session && data && (
        <>
          {late && (
            <p className="position-overdue">
              {t('Receipt overdue. Last expected at ', '回执延迟，原预计时间 ')}
              {time(data.nextObservation)}.
            </p>
          )}
          {next ? (
            <>
              <div className="position-caption">
                {t('Recorded plan for the open', '已记录的模拟开盘计划')} · {time(next.nextOpenAt)}
              </div>
              {next.signal ? (
                rules.map((k) => (
                  <div className="position-plan" key={k}>
                    <span>
                      {k === 'model' ? t('Model', '模型') : t('Trend filter', '趋势过滤')}
                    </span>
                    <strong>{plan(session.accounts[k].target, next.signal!.targets[k], t)}</strong>
                  </div>
                ))
              ) : (
                <p>
                  {t(
                    'Close signal missed. Each strategy carries its previous position.',
                    '收盘信号漏记，各策略延续原仓位。',
                  )}
                </p>
              )}
            </>
          ) : (
            <p className="position-caption">
              {t(
                'Next signal pending. Earliest next receipt',
                '等待下一次信号，下一份回执最早预计',
              )}{' '}
              · {time(data.nextObservation)}
            </p>
          )}
          {close?.signal && (
            <>
              {!next && (
                <small className="position-caption">
                  {t('Signal used at the open', '本次开盘所用信号')} · {close.date}
                </small>
              )}
              <SignalBasis
                key={close.recordedAt}
                symbol={symbol}
                close={close}
                threshold={data.protocol.threshold!}
                t={t}
              />
            </>
          )}
          {session.day && (
            <table aria-label={symbol + ' ' + t('session results', '当日结果')}>
              <caption>
                {session.day} · {t('Simulated results', '模拟结果')}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t('Strategy', '策略')}</th>
                  <th scope="col">{t('At the open', '开盘操作')}</th>
                  <th scope="col">{t('Net P&L', '扣费盈亏')}</th>
                  <th scope="col">{t('vs holding', '相对持有')}</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((k) => {
                  const a = session.accounts[k],
                    trade = a.trade,
                    hold = session.accounts.market.dayNet
                  const side =
                    trade?.side === 'sell'
                      ? t('Sold', '卖出')
                      : trade?.side === 'reinvest'
                        ? t('Reinvested', '再投资')
                        : t('Bought', '买入')
                  return (
                    <tr key={k}>
                      <th scope="row">{k === 'model' ? t('Model', '模型') : t('Trend', '趋势')}</th>
                      <td>
                        {trade ? (
                          <>
                            {side} {trade.shares.toFixed(4)} {t('shares', '股')}
                            <small>@ {money(trade.fill)}</small>
                            <small>
                              {t('Cost', '成本')} {money(trade.cost)}
                            </small>
                          </>
                        ) : a.target ? (
                          t('Held ETF', '继续持有')
                        ) : (
                          t('Held cash', '保持现金')
                        )}
                      </td>
                      <td>{a.dayNet === null ? '—' : dollars(a.dayNet)}</td>
                      <td>{a.dayNet === null || hold === null ? '—' : dollars(a.dayNet - hold)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
          {!session.day && (
            <p>
              {t(
                'Paired accounts start at the December 4 open.',
                '配对账户从 12 月 4 日开盘起步。',
              )}
            </p>
          )}
          {session.day && receipt?.phase === 'open' && (
            <p className="position-caption">
              {t('Day P&L is pending the close.', '当日盈亏待收盘回执。')}
            </p>
          )}
          {receipt && (
            <small className="position-source">
              {t('Recorded ', '记录于 ')}
              {time(receipt.recordedAt)} ·{' '}
              <a href={symbol === 'SPY' ? ledger : vtiLedger}>{t('Receipt', '原始回执')}</a>
            </small>
          )}
        </>
      )}
    </article>
  )
}

export default function LatestPositions({ t }: { t: Text }) {
  return (
    <section className="latest-positions" aria-labelledby="positions-title">
      <h2 id="positions-title">{t('Latest paper-trading update', '最新模拟交易动态')}</h2>
      <p>
        {t(
          'Each strategy started with $10,000 per ETF on December 4. A closing signal sets the position for the next trading day’s open.',
          '各策略在 12 月 4 日从每只 ETF 一万美元起步，收盘信号决定下一交易日的开盘仓位。',
        )}
      </p>
      <a className="stress-entry" href="#lab-open">
        {t('Use the actual opening gaps →', '用实际开盘价查看减仓条件 →')}
      </a>
      {' · '}
      <a className="stress-entry" href="#lab-stress">
        {t('Test a drop before the next open →', '测一测：怎么跌才会触发减仓 →')}
      </a>
      <div className="position-pair">
        <Fund symbol="SPY" t={t} />
        <Fund symbol="VTI" t={t} />
      </div>
      <small className="position-source">
        <a href="https://github.com/Chencharl/Trade_bo/issues?q=is%3Aissue%20in%3Atitle%20paper">
          {t('Signal changes and opening checks on GitHub', '在 GitHub 查看变仓提醒与开盘核对')}
        </a>
      </small>
    </section>
  )
}
