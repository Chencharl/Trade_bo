import type { ReactNode } from 'react'
import { keys, repo, time, type SymbolName } from './forwardLedger'
import {
  finished,
  loadRecap,
  progress,
  recapUrl,
  symbols,
  type FundDay,
  type Order,
  type Recap,
  type Terms,
} from './launchReport'
import { money, names, pct, signedMoney, signedPercent, type Text } from './spyDaily'
import { usePublicSnapshot } from './useForwardLedger'
import './etf-forward.css'

export const dollars = (n: number) => (Math.abs(n) < 0.005 ? money(0) : signedMoney(n))
function Fill({ order, side, t }: { order: Order; side: 'sell' | 'buy' | 'reinvest'; t: Text }) {
  if (!order.shares)
    return (
      <>
        {order.heldShares
          ? t('Held ', '继续持有 ') + order.heldShares.toFixed(4) + t(' shares', ' 股')
          : t('Stayed in cash', '保持现金')}
        <small>
          {t('Cost', '成本')} {money(0)}
        </small>
      </>
    )
  const action =
    side === 'sell'
      ? t('Sold', '卖出')
      : side === 'reinvest'
        ? t('Reinvested', '再投资买入')
        : t('Bought', '买入')
  return (
    <>
      <b>
        {action} {order.shares.toFixed(4)} {t('shares', '股')}
      </b>
      <small>
        {t('Fill', '成交价')} {money(order.fillPrice!)}
      </small>
      <small>
        {t('Fee', '手续费')} {money(order.commission)} · {t('Slip', '滑点')} {money(order.slippage)}
      </small>
    </>
  )
}

export function Review({ r, t, daily = false }: { r: Recap; t: Text; daily?: boolean }) {
  const labels = { ...names(t), market: t('Buy & hold', '一直持有') }
  const has = (p: keyof FundDay) => symbols.some((s) => r.funds[s][p] !== null)
  function row(label: string, value: (f: FundDay, s: SymbolName) => ReactNode, group = false) {
    return (
      <tr key={label} className={group ? 'launch-stage' : undefined}>
        <th scope="row">{label}</th>
        {symbols.map((s) => (
          <td key={s}>{value(r.funds[s], s) ?? '—'}</td>
        ))}
      </tr>
    )
  }
  function stage(label: string, p: keyof FundDay) {
    return row(
      label,
      (f) => {
        const receipt = f[p]
        if (!receipt) return t('Awaiting receipt', '等待回执')
        const text = time(receipt.recordedAt)
        return (
          <>
            {daily ? time(receipt.marketAt).slice(11) : t('Recorded', '已记录')}
            <small>
              {daily && t('Logged ', '回执 ')}
              {receipt.run ? <a href={repo + '/actions/runs/' + receipt.run}>{text}</a> : text}
            </small>
          </>
        )
      },
      true,
    )
  }
  const outcomes = has('close') && (
    <>
      {row(
        t('Buy & hold · net P&L', '一直持有 · 净盈亏'),
        (f) => f.close && dollars(f.close.accounts.market.net),
      )}
      {(['model', 'trend'] as const).map((k) =>
        row(
          labels[k] + t(' vs holding', '对比持有'),
          (f) =>
            f.close && (
              <>
                <b>{dollars(f.close.accounts[k].vsHold)}</b>
                <small>
                  {t('Net P&L', '账户净盈亏')} {dollars(f.close.accounts[k].net)}
                </small>
              </>
            ),
        ),
      )}
    </>
  )
  return (
    <>
      <section className="etf-score launch-book">
        <table
          aria-label={
            daily
              ? t('Session receipts', '当日交易回执')
              : t('First-session receipts', '首日交易回执')
          }
        >
          <thead>
            <tr>
              <th scope="col">{t('Eastern time', '美东时间')}</th>
              <th scope="col">SPY</th>
              <th scope="col">VTI</th>
            </tr>
          </thead>
          <tbody>
            {daily && outcomes && (
              <>
                <tr className="launch-stage">
                  <th scope="row" colSpan={3}>
                    {t('Day’s result after costs', '当日扣费后结果')}
                  </th>
                </tr>
                {outcomes}
              </>
            )}
            {stage(
              daily
                ? r.signalDay + t(' · close signal', ' · 收盘信号')
                : t('Dec 3 · 16:00 close signal', '12 月 3 日 · 16:00 收盘信号'),
              'signal',
            )}
            {has('signal') &&
              (['model', 'trend'] as const).map((k) =>
                row(labels[k], (f, s) => {
                  const signal = f.signal
                  if (!signal) return null
                  if (!signal.targets)
                    return daily
                      ? t('Missed · carry position', '漏记 · 延续前一仓位')
                      : t('Missed · carry cash', '漏记 · 延续现金')
                  return (
                    <>
                      <b>{signal.targets[k] ? t('Hold ', '持有 ') + s : t('Cash', '现金')}</b>
                      {k === 'model' && (
                        <small>
                          {t('Model score', '模型分数')} {pct(signal.probability!)}
                        </small>
                      )}
                    </>
                  )
                }),
              )}
            {stage(
              daily
                ? r.tradeDay + t(' · simulated open', ' · 模拟开盘')
                : t('Dec 4 · 09:30 simulated open', '12 月 4 日 · 09:30 模拟开盘'),
              'open',
            )}
            {has('open') && (
              <>
                {row(t('ETF opening price', 'ETF 开盘价'), (f) => f.open && money(f.open.price))}
                {keys.map((k) =>
                  row(
                    labels[k],
                    (f) =>
                      f.open && (
                        <Fill
                          order={f.open.orders[k]}
                          side={f.open.orders[k].side ?? 'buy'}
                          t={t}
                        />
                      ),
                  ),
                )}
              </>
            )}
            {stage(
              daily
                ? r.tradeDay + t(' · close', ' · 收盘')
                : t('Dec 4 · 16:00 close', '12 月 4 日 · 16:00 收盘'),
              'close',
            )}
            {has('close') && (
              <>
                {row(
                  t('ETF close · move since open', 'ETF 收盘价 · 较开盘涨跌'),
                  (f) =>
                    f.close && (
                      <>
                        {money(f.close.price)} <small>{signedPercent(f.close.change)}</small>
                      </>
                    ),
                )}
                {!daily && outcomes}
              </>
            )}
          </tbody>
        </table>
        {has('open') && (
          <details>
            <summary>
              {t('Trades in the original forward ledgers', '查看原前向账本当日成交')}
            </summary>
            <p className="etf-note">
              {t(
                'The original SPY account began earlier and may already own shares. The comparison above starts both funds in cash on Dec 4.',
                '原 SPY 账户启动较早，开盘前可能已有持股。上方对照账户均从 12 月 4 日开盘前的现金起步。',
              )}
            </p>
            <table aria-label={t('Original simulated orders', '原账本模拟成交')}>
              <thead>
                <tr>
                  <th scope="col">{t('Account', '账户')}</th>
                  <th scope="col">SPY</th>
                  <th scope="col">VTI</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) =>
                  row(labels[k], (f) => {
                    if (!f.open) return t('Awaiting receipt', '等待回执')
                    const orders = f.open.ledgerFills.filter((o) => o.rule === k)
                    return orders.length
                      ? orders.map((o, i) => (
                          <div key={i}>
                            <Fill order={o} side={o.side} t={t} />
                          </div>
                        ))
                      : t('No trade', '无成交')
                  }),
                )}
              </tbody>
            </table>
          </details>
        )}
      </section>
      <section className="etf-score launch-bridge" aria-labelledby="launch-bridge-title">
        <h3 id="launch-bridge-title">
          {t('Why did VTI finish ahead or behind SPY?', 'VTI 比 SPY 多赚或少赚在哪里？')}
        </h3>
        {r.difference ? (
          <>
            <table aria-label={t('VTI minus SPY in dollars', 'VTI 减 SPY 的美元归因')}>
              <thead>
                <tr>
                  <th scope="col">{t('VTI − SPY · dollars', 'VTI − SPY · 美元')}</th>
                  {(['model', 'trend'] as const).map((k) => (
                    <th scope="col" key={k}>
                      {labels[k]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ['etf', t('ETF price move', 'ETF 本身涨跌')],
                    ['position', t('Position vs holding', '仓位选择')],
                    ['cost', t('Trading costs', '交易成本')],
                    ['net', t('Net P&L difference', '净盈亏差额')],
                    ['vsHold', t('Difference in gains over holding', '各自相对持有的超额之差')],
                  ] as [keyof Terms, string][]
                ).map(([field, name]) => (
                  <tr key={field} className={field === 'net' ? 'launch-total' : undefined}>
                    <th scope="row">{name}</th>
                    {(['model', 'trend'] as const).map((k) => (
                      <td key={k}>{dollars(r.difference![k][field])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="etf-note">
              {t(
                'The first three rows add to the net gap. The last row also deducts the difference between the two buy-and-hold accounts. Totals use unrounded amounts.',
                '前三行相加为净盈亏差额。最后一行再扣除两只 ETF 各自持有账户的盈亏差。合计使用未取整金额。',
              )}
            </p>
          </>
        ) : (
          <p className="etf-note">
            {daily
              ? t('Waiting for both closing receipts.', '等待两组收盘回执。')
              : t(
                  'The ETF move, position and trading-cost breakdown appears once both Dec 4 closing receipts arrive.',
                  '收到两只 ETF 的 12 月 4 日收盘回执后，这里会列出 ETF 涨跌、仓位和交易成本各贡献多少美元。',
                )}
          </p>
        )}
      </section>
    </>
  )
}

export default function LaunchRecap({ t }: { t: Text }) {
  const { data, error, retry } = usePublicSnapshot(loadRecap, progress, finished)
  return (
    <div className="etf-pair launch-recap">
      <header className="spy-intro">
        <div className="spy-period">
          {t('DECEMBER 3–4, 2026 · EASTERN TIME', '2026 年 12 月 3–4 日 · 美东时间')}
        </div>
        <h2>{t('SPY / VTI opening-day review', 'SPY / VTI 首日复盘')}</h2>
        <p>
          {t(
            'Each account starts with $10,000 in cash. The Dec 3 close sets the position for the Dec 4 open.',
            '每个对照账户从 10,000 美元现金起步。12 月 3 日的收盘信号决定 12 月 4 日的开盘仓位。',
          )}
        </p>
      </header>
      {error && (
        <p role="alert">
          {data
            ? t(
                'Refresh failed. Showing the last verified recap.',
                '更新失败，当前显示上次读取的复盘。',
              )
            : t('Could not load the dated recap.', '暂时无法读取本次复盘。')}{' '}
          <button onClick={retry}>{t('Retry', '重试')}</button>
        </p>
      )}
      {data ? (
        <Review r={data} t={t} />
      ) : (
        !error && <p role="status">{t('Loading the recap…', '正在读取复盘…')}</p>
      )}
      <p className="etf-note">
        <a href={recapUrl}>{t('Download recap JSON', '复盘 JSON')}</a> ·{' '}
        <a href={repo + '/blob/main/docs/STRATEGY_ETF_FORWARD.md#december-34-opening-day-review'}>
          {t('Calculation', '计算口径')}
        </a>{' '}
        ·{' '}
        <a href={repo + '/actions/workflows/spy-forward.yml'}>
          {t('Scheduled updates', '定时采集')}
        </a>
      </p>
    </div>
  )
}
