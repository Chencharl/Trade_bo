import { useCallback, useState } from 'react'
import { ledger, time, vtiLedger, type SymbolName } from './forwardLedger'
import { loadMonitor, rankMonitor, type Monitor, type Sale } from './openingMonitorData'
import { pct, type Text } from './spyDaily'
import { usePublicSnapshot } from './useForwardLedger'
import SessionHealth from './SessionHealth'
import ForwardWarnings, { useWarningSessions, warningStart } from './ForwardWarnings'
import IntradayPanel from './IntradayPanel'
import { intradayStart } from './intradayData'
import RecoveryReplay from './RecoveryReplay'
import MinuteReplay from './MinuteReplay'
import { minuteDays } from './minuteReplayData'
import SamplingCoverage from './SamplingCoverage'
import './stress.css'
import './opening-monitor.css'

const usd = (v: number) => v.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const change = (v: number) => (v > 0 ? '+' : '') + pct(v)
const score = (v: number) => (v < 0.5 && pct(v) === '50.00%' ? '<50.00%' : pct(v))
const actions = {
  sell: ['Sell at the next open', '下次开盘模拟卖出'],
  hold: ['Continue holding', '继续持有'],
  buy: ['Buy at the next open', '下次开盘模拟买入'],
  cash: ['Stay in cash', '继续空仓'],
  missed: ['Signal missed · carry position', '收盘信号漏记 · 延续原仓位'],
} as const
function useMonitor(symbol: SymbolName) {
  const read = useCallback((signal: AbortSignal) => loadMonitor(symbol, signal), [symbol])
  return usePublicSnapshot(read, rankMonitor)
}

function SaleReceipt({ sale, t }: { sale: Sale; t: Text }) {
  return (
    <div className="observed-sale">
      <h4>
        {t('Simulated sale', '模拟卖出')} · {time(sale.marketAt)}
      </h4>
      <p>
        <b>{sale.shares.toFixed(4)}</b> {t('shares at', '股，成交价')} <b>{usd(sale.fill)}</b>
      </p>
      <dl>
        <div>
          <dt>
            {t('Net P&L since entry', '建仓以来扣费盈亏')} · {sale.entry}
          </dt>
          <dd>{usd(sale.positionNet)}</dd>
        </div>
        <div>
          <dt>{t('Signal close to sale, net', '信号收盘至卖出，扣费后')}</dt>
          <dd>{usd(sale.overnightNet)}</dd>
        </div>
        <div>
          <dt>{t('Prior close through sale, net', '触发日前收盘至卖出，扣费后')}</dt>
          <dd>{usd(sale.sessionNet)}</dd>
        </div>
        <div>
          <dt>{t('Sale commission / slippage', '卖出手续费 / 滑点')}</dt>
          <dd>
            {usd(sale.fee)} / {usd(sale.slip)}
          </dd>
        </div>
      </dl>
      <small>
        {t('Fill recorded', '成交记录于')} {time(sale.recordedAt)}
      </small>
    </div>
  )
}

function Card({
  waitIndex,
  setWaitIndex,
  symbol,
  report,
  day,
  t,
}: {
  symbol: SymbolName
  waitIndex: number
  setWaitIndex: (i: number) => void
  report: Monitor | null
  day: string
  t: Text
}) {
  const item = report?.days[day],
    open = item?.opening,
    close = item?.closing,
    cross = open?.firstBelow
  const previousSale = item && report?.days[item.priorDay]?.sale
  return (
    <article
      className="stress-fund observed-card"
      aria-label={symbol + t(' opening monitor', ' 开盘跟踪')}
    >
      <header>
        <h3>{symbol}</h3>
        <span>{day || '—'} ET</span>
      </header>
      {day >= intradayStart && (
        <IntradayPanel
          symbol={symbol}
          day={day}
          monitor={report}
          t={t}
          waitIndex={waitIndex}
          setWaitIndex={setWaitIndex}
        />
      )}
      {!item ? (
        <p>{t('Awaiting a matching session receipt.', '等待本交易日的回执。')}</p>
      ) : (
        <>
          <div className="observed-stage">
            <h4>{t('Observed opening', '实际开盘')}</h4>
            {open ? (
              <>
                <p className="observed-price">
                  <strong>{usd(open.price)}</strong>{' '}
                  <span>
                    {t('Gap', '跳空')} {change(open.gap)}
                  </span>
                </p>
                <small>
                  {t('Prior close', '前收盘')} {usd(item.priorPrice)} · {t('Recorded', '记录于')}{' '}
                  {time(open.recordedAt)}
                </small>
              </>
            ) : (
              <>
                <p>{t('Waiting for the opening print', '等待实际开盘价')}</p>
                <small>
                  {time(item.openAt)} · {t('Prior close', '前收盘')} {usd(item.priorPrice)}
                </small>
              </>
            )}
          </div>
          <div className="observed-stage observed-threshold">
            <h4>{t('Closing price for a score below 50%', '使收盘分数低于 50% 的首个价格')}</h4>
            {!open ? (
              <p>
                {t(
                  'Calculated when this ETF’s opening receipt arrives.',
                  '这只 ETF 的开盘回执到达后自动计算。',
                )}
              </p>
            ) : (
              <>
                {cross ? (
                  cross.precedingPrice === null ? (
                    <p>
                      <b>{usd(open.price)}</b> ·{' '}
                      {t(
                        'Already below 50% if the close equals the open.',
                        '若以开盘价收盘，分数已低于 50%。',
                      )}
                    </p>
                  ) : (
                    <p>
                      <strong>{usd(cross.price)}</strong> · {t('down', '较开盘下跌')}{' '}
                      {usd(open.price - cross.price)} ({pct(-cross.move)}) <br />
                      <small>
                        {t('Model score at this price', '该收盘价对应分数')} {score(cross.score)} ·{' '}
                        {t('At the previous price', '上一档')} {usd(cross.precedingPrice)} /{' '}
                        {score(cross.precedingScore!)}
                      </small>
                    </p>
                  )
                ) : (
                  <p>
                    <b>{t('No trigger in the tested range', '已测范围内无触发价')}</b>
                    <br />
                    <small>
                      {t('Tested from the open down to', '从开盘向下逐美分测至')}{' '}
                      {usd(open.lowestPrice)} ({change(open.lowestPrice / open.price - 1)})
                    </small>
                  </p>
                )}
                <small>
                  {t('Score if the price closes at the open', '若以开盘价收盘，分数为')}{' '}
                  {score(open.flatScore)}
                  {open.shares === 0 ? t(' · Account holds cash', ' · 账户当前空仓') : ''}
                </small>
                {Date.parse(open.preparedAt) >= Date.parse(item.closeAt) && (
                  <small>
                    {t(
                      'Opening scenario reconstructed after the close.',
                      '此开盘情景为收盘后复算。',
                    )}
                  </small>
                )}
              </>
            )}
          </div>
          <div className="observed-stage">
            <h4>{t('Closing check', '收盘核对')}</h4>
            {close ? (
              <>
                <p>
                  <b>{t(actions[close.action][0], actions[close.action][1])}</b>
                </p>
                <div>
                  {t('Recorded close', '实际收盘')} {usd(close.price)} ·{' '}
                  {t('Change from open', '较开盘')} {change(close.change)}
                </div>
                <p>
                  {close.actual === null ? (
                    t('No official score recorded.', '未记录正式分数。')
                  ) : (
                    <>
                      {t('Recorded score', '回执分数')} <b>{score(close.actual)}</b> ·{' '}
                      {t('Recalculated', '条件重算')} {score(close.modeled)}{' '}
                      <strong>
                        {close.agrees ? t('· Matched', '· 一致') : t('· Mismatch', '· 不一致')}
                      </strong>
                    </>
                  )}
                </p>
                <small>
                  {t('Recorded', '记录于')} {time(close.recordedAt)}
                </small>
              </>
            ) : (
              <p>
                {t('Awaiting the close', '等待收盘')} · {time(item.closeAt)}
              </p>
            )}
          </div>
          {item.sale ? (
            <SaleReceipt sale={item.sale} t={t} />
          ) : close?.action === 'sell' ? (
            <p>
              {t('Sale pending', '模拟卖出待成交')} · {time(item.nextOpenAt)}
            </p>
          ) : null}
          {previousSale && previousSale.day === day && (
            <details open>
              <summary>
                {t('Sale from the preceding signal', '上次收盘信号在本次开盘的成交')}
              </summary>
              <SaleReceipt sale={previousSale} t={t} />
            </details>
          )}
          <a className="observed-source" href={symbol === 'SPY' ? ledger : vtiLedger}>
            {t('Original receipts', '原始回执')}
          </a>
        </>
      )}
    </article>
  )
}

export default function OpeningMonitor({
  t,
  showCoverage = true,
}: {
  t: Text
  showCoverage?: boolean
}) {
  const spy = useMonitor('SPY'),
    vti = useMonitor('VTI')
  const warningDates = useWarningSessions()
  const dates = Array.from(
    new Set([
      ...Object.keys(spy.data?.days ?? {}),
      ...Object.keys(vti.data?.days ?? {}),
      ...warningDates,
    ]),
  ).sort()
  const [waitIndex, setWaitIndex] = useState(1)
  const [choice, choose] = useState(() => new URLSearchParams(location.search).get('session') || '')
  const today = time(new Date().toISOString()).slice(0, 10)
  const day = choice || dates.find((d) => d >= today) || dates.at(-1) || ''
  const overview = showCoverage && <SessionHealth t={t} day={day} choose={choose} />
  const lastWithOpen = dates
    .filter((d) => d < day && (spy.data?.days[d]?.opening || vti.data?.days[d]?.opening))
    .at(-1)
  return (
    <section
      className="stress-study observed"
      aria-label={t('Recorded opening thresholds', '实际开盘减仓条件')}
    >
      <div className="stress-heading">
        <div>
          <h2>{t('SPY and VTI session monitor', 'SPY 与 VTI 交易日跟踪')}</h2>
          <p>
            {t(
              'Follow each fund’s price and provisional score. The official close determines the next paper order.',
              '盘中看价格和模型分数，收盘核对是否正式减仓，下一交易日查看模拟成交。',
            )}
          </p>
        </div>
        <label>
          {t('Session (ET)', '交易日（美东）')}{' '}
          <select value={choice} onChange={(e) => choose(e.target.value)}>
            <option value="">{t('Follow the session', '自动跟随交易日')}</option>
            {choice && !dates.includes(choice) && <option value={choice}>{choice}</option>}
            {dates
              .slice()
              .reverse()
              .map((d) => (
                <option key={d}>{d}</option>
              ))}
          </select>
        </label>
      </div>
      <p className="observed-note">
        {t(
          'Minute warnings and five-minute snapshots run separately. Official receipts follow a 20-minute data delay.',
          '分钟预警和五分钟快照分别采集。正式开盘与收盘回执至少延迟 20 分钟。',
        )}{' '}
        {!showCoverage && (
          <a href="#lab-open">{t('Five-minute collection log', '查看五分钟采集对照')} ↗</a>
        )}{' '}
        {lastWithOpen && !spy.data?.days[day]?.opening && !vti.data?.days[day]?.opening && (
          <button onClick={() => choose(lastWithOpen)}>
            {t('View completed session', '查看上一交易日')} {lastWithOpen}
          </button>
        )}
      </p>
      {day >= warningStart && /^\d{4}-\d{2}-\d{2}$/.test(day) ? (
        <ForwardWarnings
          overview={overview}
          key={day}
          day={day}
          t={t}
          sessions={{ SPY: spy.data?.days[day], VTI: vti.data?.days[day] }}
        />
      ) : (
        <>
          {overview}
          <p>
            <a href={'?session=' + warningStart + '#lab-open'}>
              {t('Forward alerts · immediate vs 5 minutes', '前向预警 · 立即与满 5 分钟')} ·{' '}
              {warningStart} ↗
            </a>
          </p>
        </>
      )}
      <nav className="minute-links" aria-label={t('Minute replay dates', '分钟回放日期')}>
        <a href="#lab-minute">{t('Compare all minute warnings', '比较全样本分钟预警')}</a>
        {minuteDays.map((d) => (
          <a
            key={d}
            aria-current={showCoverage && day === d ? 'date' : undefined}
            onClick={() => {
              if (showCoverage) choose(d)
            }}
            href={'?session=' + d + '#lab-open'}
          >
            {d.slice(5)}
          </a>
        ))}
      </nav>
      {showCoverage && minuteDays.some((d) => d === day) && <MinuteReplay day={day} t={t} />}
      {(
        [
          ['SPY', spy],
          ['VTI', vti],
        ] as const
      ).map(([s, r]) =>
        r.error ? (
          <p key={s}>
            {s} · {t('Refresh failed.', '更新失败。')}{' '}
            <button onClick={r.retry}>{t('Reload opening receipts', '重载开盘回执')}</button>
          </p>
        ) : r.data && Date.now() > Date.parse(r.data.nextObservation) + 30 * 60000 ? (
          <p key={s}>
            {s} · {t('Receipt overdue. Expected', '回执延迟，原预计时间')}{' '}
            {time(r.data.nextObservation)}
          </p>
        ) : null,
      )}
      {showCoverage && day >= intradayStart && /^\d{4}-\d{2}-\d{2}$/.test(day) && (
        <>
          <RecoveryReplay key={'replay-' + day} day={day} t={t} />
          <SamplingCoverage
            key={day}
            day={day}
            schedule={spy.data?.days[day] ?? vti.data?.days[day]}
            t={t}
          />
        </>
      )}
      <div className="stress-pair">
        <Card
          symbol="SPY"
          report={spy.data}
          waitIndex={waitIndex}
          setWaitIndex={setWaitIndex}
          day={day}
          t={t}
        />
        <Card
          symbol="VTI"
          report={vti.data}
          waitIndex={waitIndex}
          setWaitIndex={setWaitIndex}
          day={day}
          t={t}
        />
      </div>
      <details className="stress-method">
        <summary>{t('How the price is checked', '条件价与盈亏口径')}</summary>
        <p>
          {t(
            'Each check saves new minute closes and the latest regular-session trade. Missing polls leave gaps. A brief move between samples can go unseen. From December 10 the paired forward rules use fresh minute closes. Each new low stretch and each five-minute confirmation have separate GitHub delivery receipts.',
            '每次保留新取得的分钟收盘价和最新常规时段成交价。开盘回执前分数留空，漏采时曲线断开。12 月 10 日起，每段新低分及其满五分钟确认分别发送 GitHub 提醒，记录实际发出时间。',
          )}
        </p>
        <p>
          {t(
            'Starting at the exact open, test lower closing prices one cent at a time through a 20% decline. The first score strictly below 50% is shown. A larger decline can produce a different decision. Ex-date distributions enter the frozen model. A sale uses the matched paper account, with 1 bp commission and 2 bp slippage. Position P&L includes entry costs and earned distributions.',
            '先测实际开盘价，再逐美分向下测试至下跌 20%，显示首次使分数严格低于 50% 的收盘价。更低的价格可能得到不同结果。模型计入除息分配。模拟卖出采用配对账户的持股数，扣除 1 基点手续费及 2 基点滑点。建仓以来盈亏计入建仓成本和应得分红。',
          )}
        </p>
      </details>
      <a className="stress-entry" href="#lab-stress">
        {t('Compare with hypothetical price paths →', '对照假设下跌路径 →')}
      </a>
    </section>
  )
}
