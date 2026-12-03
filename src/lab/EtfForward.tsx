import {
  keys,
  time,
  repo,
  ledger,
  vtiLedger,
  type ForwardReport,
  type SymbolName,
} from './forwardLedger'
import { compareEtfs, firstFill } from './etfComparison'
import { useForwardLedger } from './useForwardLedger'
import { names, pct, type Text } from './spyDaily'
import './etf-forward.css'

const symbols = ['SPY', 'VTI'] as const
function points(value: number, t: Text) {
  const v = Number((value * 100).toFixed(2))
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + t(' pp', ' 个百分点')
}

function Status({ r, symbol, t }: { r: ForwardReport | null; symbol: SymbolName; t: Text }) {
  const recent = r?.events.slice().reverse()
  const close = recent?.find((e) => e.phase === 'close')
  const opening = recent?.find((e) => e.phase === 'open' && r && e.date >= r.protocol.firstOpen)
  const href = symbol === 'SPY' ? ledger : vtiLedger
  return (
    <section>
      <h3>
        {symbol} <a href={href}>{t('Ledger', '账本')} ↗</a>
      </h3>
      {close?.phase === 'close' ? (
        <>
          <p>
            {t('Close recorded', '收盘记录')} · {time(close.recordedAt)}
          </p>
          <p>
            {close.signal ? (
              <>
                {t('Model', '模型')}{' '}
                <b>{close.signal.targets.model ? symbol : t('Cash', '现金')}</b> ·{' '}
                {t('Trend', '趋势')}{' '}
                <b>{close.signal.targets.trend ? symbol : t('Cash', '现金')}</b>
              </>
            ) : (
              t('Missed close signal · carry prior holdings', '收盘信号漏记 · 延续原仓位')
            )}
          </p>
          <small>
            {t('For the open', '对应开盘')} · {time(close.nextOpenAt)}
          </small>
        </>
      ) : (
        <p>
          {r
            ? t('First signal due after the close on ', '首个信号待收盘采集 · ') +
              r.protocol.firstSignal +
              ' ET'
            : t('Waiting for ledger', '等待读取账本')}
        </p>
      )}
      {!close && r?.activation && (
        <small>
          {t('Data source checked', '行情源已核验')} · {time(r.activation.recordedAt)}
        </small>
      )}
      {opening && (
        <p>
          {t('Latest simulated open', '最近模拟开盘')} · {time(opening.marketAt)}
        </p>
      )}
      {r && Date.now() > Date.parse(r.nextObservation) + 30 * 60000 && (
        <small>
          {t('Receipt overdue since', '采集延迟，预计时间')} {time(r.nextObservation)}
        </small>
      )}
    </section>
  )
}

export default function EtfForward({ t }: { t: Text }) {
  const spy = useForwardLedger('SPY'),
    vti = useForwardLedger('VTI')
  let result: ReturnType<typeof compareEtfs> = null
  let invalid = false
  try {
    if (spy.data && vti.data) result = compareEtfs(spy.data, vti.data)
  } catch {
    invalid = true
  }
  const labels = { ...names(t), market: t('Buy & hold', '一直持有') }
  return (
    <div className="etf-pair">
      <header className="spy-intro">
        <div className="spy-period">
          {t('FORWARD TEST', '前向测试')} · {t('US EQUITIES', '美股')}
        </div>
        <h2>
          SPY <span>/</span> VTI
        </h2>
        <p>
          {t(
            'Same model and trend filter. Each trades its own ETF against buying and holding that fund.',
            '同一个模型、同一条趋势规则。每组交易自己的 ETF，并与一直持有该 ETF 比较。',
          )}
        </p>
      </header>
      <section className="etf-score" aria-labelledby="etf-marks">
        <div className="etf-head">
          <h2 id="etf-marks">{t('Matched trading days', '共同交易日表现')}</h2>
          <span>
            {result
              ? firstFill +
                ' — ' +
                result.through +
                ' · ' +
                result.sessions +
                t(' closes', ' 个收盘')
              : t('First common open · Dec 4, 2026', '共同起点 · 2026 年 12 月 4 日开盘')}{' '}
            ET
          </span>
        </div>
        {(spy.error || vti.error || invalid) && (
          <p role="alert">
            {invalid
              ? t('The two trading calendars could not be reconciled.', '两组交易日期无法核对。')
              : [spy.error && 'SPY', vti.error && 'VTI'].filter(Boolean).join(' / ') +
                t(' ledger unavailable.', ' 账本暂不可用。')}{' '}
            <button
              onClick={() => {
                spy.retry()
                vti.retry()
              }}
            >
              {t('Retry', '重试')}
            </button>
          </p>
        )}
        {!result && !spy.error && !vti.error && !invalid && (
          <p role="status">
            {spy.data && vti.data
              ? t(
                  'Waiting for the first shared close on Dec 4 at 16:00 ET. Each account starts with $10,000 at the open. Net return and maximum drawdown appear after both closing receipts arrive.',
                  '等待 12 月 4 日 16:00（美东）的首个共同收盘。每个账户在开盘时从 10,000 美元现金起步，收到两组收盘回执后显示扣费收益和最大回撤。',
                )
              : t('Loading both ledgers…', '正在读取两组账本…')}
          </p>
        )}
        {result &&
          (['net', 'drawdown'] as const).map((metric) => (
            <table key={metric}>
              <caption>
                {metric === 'net'
                  ? t('Net return', '扣费收益率')
                  : t('Maximum drawdown', '最大回撤')}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t('Strategy', '策略')}</th>
                  <th scope="col">SPY</th>
                  <th scope="col">VTI</th>
                  <th scope="col">VTI − SPY</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k}>
                    <th scope="row">{labels[k]}</th>
                    {symbols.map((s) => (
                      <td key={s}>
                        {pct(result[s][k][metric])}
                        {k !== 'market' && (
                          <small>
                            {points(result[s][k][metric] - result[s].market[metric], t)}
                          </small>
                        )}
                      </td>
                    ))}
                    <td>
                      {points(result.VTI[k][metric] - result.SPY[k][metric], t)}
                      {k !== 'market' && (
                        <small>
                          {points(
                            result.VTI[k][metric] -
                              result.VTI.market[metric] -
                              (result.SPY[k][metric] - result.SPY.market[metric]),
                            t,
                          )}
                        </small>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        {result && (
          <p className="etf-note">
            {t(
              'Smaller figures compare each strategy with holding its ETF. The last column shows how much each figure changes on VTI. Lower drawdowns are better.',
              '小号数字表示与持有本组 ETF 的差距。最右列给出换到 VTI 后两项数字各变了多少。回撤越小，表示从高点跌得越少。',
            )}
          </p>
        )}
      </section>
      <div className="etf-status">
        <Status symbol="SPY" r={spy.data} t={t} />
        <Status symbol="VTI" r={vti.data} t={t} />
      </div>
      <p className="etf-note">
        {t(
          'Per trade: 0.01% commission and 0.02% adverse slippage. Returns and drawdowns use completed daily closes.',
          '每笔成交计 0.01% 手续费和 0.02% 不利滑点。收益和回撤均按已完成的每日收盘计算。',
        )}{' '}
        <a href={repo + '/blob/main/docs/STRATEGY_ETF_FORWARD.md'}>
          {t('Method and receipts', '口径与回执')} ↗
        </a>
      </p>
    </div>
  )
}
