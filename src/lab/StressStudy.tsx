import { useCallback, useState } from 'react'
import { time, type SymbolName } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import { pct, type Text } from './spyDaily'
import {
  caseIds,
  dated,
  loadStress,
  rankStress,
  symbols,
  type CaseId,
  type Fund,
  type Path,
  type StressReport,
} from './stressReport'
import './stress.css'

const amount = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const signed = (n: number) => (n > 0 ? '+' : '') + pct(n)
const short = (d: string) => d.slice(5).replace('-', '/')
const labels = {
  gap: ['Gap down', '跳空低开'],
  intraday: ['Intraday fall', '盘中下跌'],
  streak: ['Five down days', '连跌五天'],
} as const
const final = () => true

function ScoreChart({
  fund,
  path,
  r,
  symbol,
  active,
  t,
}: {
  fund: Fund
  path: Path
  r: StressReport
  symbol: SymbolName
  active: number
  t: Text
}) {
  const values = [fund.score, ...path.steps.map((v) => v.score)]
  const x = (i: number) => 32 + i * 60
  const y = (v: number) => 110 - 89 * v
  const breach = path.steps.findIndex((v) => v.score < 0.5)
  const sale = path.sale
  return (
    <svg
      className="stress-chart"
      viewBox="0 0 385 149"
      role="img"
      aria-label={
        symbol +
        t(' closing model scores. ', ' 收盘模型分数。') +
        (breach < 0
          ? t('No close below 50%.', '没有收盘跌破 50%。')
          : t('First close below 50% on ', '首次收盘跌破 50% 于 ') + r.days[breach])
      }
    >
      {[1, 0.5, 0].map((v) => (
        <g key={v}>
          <line
            x1="32"
            x2="362"
            y1={y(v)}
            y2={y(v)}
            className={v === 0.5 ? 'stress-cutoff' : 'stress-guide'}
          />
          <text x="26" y={y(v) + 3} textAnchor="end">
            {v * 100}%
          </text>
        </g>
      ))}
      {sale && (
        <line
          x1={x(sale.index + 1.5)}
          x2={x(sale.index + 1.5)}
          y1="13"
          y2="113"
          className="stress-open-mark"
        />
      )}
      <polyline
        points={values.map((v, i) => x(i) + ',' + y(v)).join(' ')}
        className="stress-line"
      />
      {values.map((v, i) => (
        <g key={i}>
          {i === active + 1 && <circle cx={x(i)} cy={y(v)} r="7.5" className="stress-focus" />}
          <circle
            cx={x(i)}
            cy={y(v)}
            r={i === breach + 1 && breach >= 0 ? 4.6 : 3}
            className={i === breach + 1 && breach >= 0 ? 'stress-cross' : 'stress-dot'}
          />
        </g>
      ))}
      {[r.asOf, ...r.days.slice(0, 5)].map((d, i) => (
        <text key={d} x={x(i)} y="132" textAnchor="middle">
          {short(d)}
        </text>
      ))}
      {sale && (
        <path className="stress-sell" d={`M ${x(sale.index + 1.5) - 4} 114 l 8 0 -4 -6 z`} />
      )}
    </svg>
  )
}
function HistoryCard({
  symbol,
  fund,
  id,
  r,
  t,
  capital,
  active,
}: {
  symbol: SymbolName
  fund: Fund
  id: CaseId
  r: StressReport
  t: Text
  capital: number | null
  active: number
}) {
  const c = fund.cases[id],
    sale = c.sale,
    step = c.steps[active]
  const dollars = (v: number) => (capital === null ? '—' : amount(capital * v))
  const cross = c.steps.findIndex((d) => d.score < 0.5)
  return (
    <article
      className="stress-fund"
      aria-label={symbol + t(' historical stress replay', ' 历史压力重放')}
    >
      <header>
        <h3>{symbol}</h3>
        <span>
          {t('Starting score', '起点分数')} {pct(fund.score)}
        </span>
      </header>
      <div className="stress-outcome">
        <strong>{sale ? dollars(sale.net) : '—'}</strong>
        <span>
          {t('Net P&L at first sale', '首次模拟卖出时的净盈亏')}
          {sale ? ' · ' + signed(sale.net) : ''}
        </span>
      </div>
      <p>
        {sale ? (
          <>
            {short(r.days[sale.index])} {t('closing score', '收盘分数')}{' '}
            <b>{pct(c.steps[sale.index].score)}</b> → {short(sale.day)}{' '}
            {t('opening sale price', '开盘卖价')} <b>{amount(sale.fillPrice)}</b>
          </>
        ) : !fund.held ? (
          t(
            'No continuing ETF position at this close.',
            '本次收盘没有延续至下一交易日的 ETF 持仓。',
          )
        ) : (
          t('No sale in these five closes.', '五个收盘都没有触发卖出。')
        )}
      </p>
      {fund.held && fund.thresholds.gap !== null && (
        <small className="stress-boundary">
          {t(
            'If flat after the open, the first exit score occurs at a gap of ',
            '若开盘后持平，首次触发减仓的跳空为 ',
          )}
          <b>{signed(-fund.thresholds.gap / 10000)}</b>
          {t(' (0.01-point steps).', '（每档 0.01 个百分点）。')}
        </small>
      )}
      <ScoreChart fund={fund} path={c} r={r} symbol={symbol} active={active} t={t} />
      <div className="stress-inspect">
        <b>
          {short(step.day)} · {t('close', '收盘')}
        </b>
        <span>
          {t('Gap', '跳空')} {signed(step.gap)}
        </span>
        <span>
          {t('Intraday', '盘中')} {signed(step.intraday)}
        </span>
        <span>
          {t('Score', '分数')} <b>{pct(step.score)}</b>
        </span>
      </div>
      {sale && (
        <details>
          <summary>{t('Where the sale P&L came from', '卖出盈亏是怎么算的')}</summary>
          <dl>
            {[
              [t('Through the signal close', '起点至触发收盘'), sale.signalMove],
              [t('Waiting for the next open', '等待次日开盘'), sale.waitMove],
              [t('Sale slippage', '卖出滑点'), -sale.slip],
              [t('Commission', '手续费'), -sale.fee],
            ].map(([label, v]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{dollars(Number(v))}</dd>
              </div>
            ))}
          </dl>
          <p>
            {t('Signal', '信号')} · {time(r.closes[sale.index])}
            <br />
            {t('Simulated sale', '模拟卖出')} · {time(r.opens[sale.index + 1])}
          </p>
        </details>
      )}
      {!sale && cross >= 0 && (
        <small>
          {t('First score below cutoff', '首次低于持仓线')} · {r.days[cross]}
        </small>
      )}
    </article>
  )
}

function Move({ label, value, set }: { label: string; value: number; set: (v: number) => void }) {
  return (
    <label className="stress-move">
      <span>
        {label}
        <b>{signed(value / 10000)}</b>
      </span>
      <input
        type="range"
        min="-1000"
        max="500"
        step="25"
        value={value}
        aria-label={label}
        aria-valuetext={signed(value / 10000)}
        onChange={(e) => set(Number(e.target.value))}
      />
    </label>
  )
}

function Sandbox({ r, t, capital }: { r: StressReport; t: Text; capital: number | null }) {
  const [gap, setGap] = useState(-275),
    [inside, setInside] = useState(0),
    [next, setNext] = useState(0)
  return (
    <>
      <div className="stress-sliders">
        <Move label={t('Opening gap', '当天开盘跳空')} value={gap} set={setGap} />
        <Move label={t('Open to close', '当天开盘至收盘')} value={inside} set={setInside} />
        <Move label={t('Following opening gap', '次日开盘跳空')} value={next} set={setNext} />
      </div>
      <div className="stress-pair">
        {symbols.map((s) => {
          const f = r.funds[s]
          if (!f) return <Missing key={s} symbol={s} t={t} />
          const score = f.grid[(gap + 1000) / 25][(inside + 1000) / 25] / 1e6
          const closing = (1 + gap / 10000) * (1 + inside / 10000)
          const opening = closing * (1 + next / 10000)
          const net = opening * (1 - r.slipBp / 10000) * (1 - r.feeBp / 10000) - 1
          const threshold = (v: number | null) =>
            v === null
              ? t('No cross through −10%', '跌至 −10% 仍未触发')
              : v === 0
                ? t('Below cutoff even flat', '持平也低于持仓线')
                : signed(-v / 10000)
          return (
            <article
              className="stress-fund"
              key={s}
              aria-label={s + t(' custom stress test', ' 自设压力测试')}
            >
              <header>
                <h3>{s}</h3>
                <span>
                  {r.days[0]} · {t('close', '收盘')}
                </span>
              </header>
              <div className="stress-outcome">
                <strong>{pct(score)}</strong>
                <span>
                  {score < 0.5
                    ? t('Cash target', '目标为空仓')
                    : t('Invested target', '目标为持有')}
                </span>
              </div>
              <p>
                {t('Hypothetical close', '假设收盘价')} {amount(f.price * closing)} ·{' '}
                {signed(closing - 1)}
              </p>
              {f.held && score < 0.5 ? (
                <p className="stress-sandbox-sale">
                  {short(r.days[1])} {t('open sale', '开盘卖出')}{' '}
                  <b>{capital === null ? '—' : amount(net * capital)}</b> ({signed(net)})
                </p>
              ) : (
                <p className="stress-sandbox-sale">
                  {f.held
                    ? t('Position stays invested. No sale cost.', '延续持仓，无卖出费用。')
                    : t('No continuing position to sell.', '没有可延续至此时卖出的持仓。')}
                </p>
              )}
              <dl>
                <div>
                  <dt>{t('Gap needed if flat after opening', '开盘后持平，触发所需低开')}</dt>
                  <dd>{threshold(f.thresholds.gap)}</dd>
                </div>
                <div>
                  <dt>{t('Intraday drop needed if opening flat', '平开，触发所需盘中跌幅')}</dt>
                  <dd>{threshold(f.thresholds.intraday)}</dd>
                </div>
              </dl>
            </article>
          )
        })}
      </div>
      <small>
        {t(
          'The two cutoffs scan declines from 0% to 10% in 0.01-point steps, holding the other move at zero. The sliders use 0.25-point steps.',
          '两个阈值将另一段涨跌固定为零，从持平到下跌 10% 逐档测试，每档 0.01 个百分点。滑杆每档 0.25 个百分点。',
        )}
      </small>
    </>
  )
}
function Missing({ symbol, t }: { symbol: SymbolName; t: Text }) {
  return (
    <article className="stress-fund">
      <h3>{symbol}</h3>
      <p>{t('No score recorded at this close.', '本次收盘没有记录到分数。')}</p>
    </article>
  )
}

function Results({ r, t }: { r: StressReport; t: Text }) {
  const [mode, setMode] = useState<'history' | 'custom'>('history'),
    [id, setId] = useState<CaseId>('gap'),
    [active, inspect] = useState(0),
    [position, setPosition] = useState('10000')
  const n = Number(position),
    capital = position.trim() && Number.isFinite(n) && n > 0 && n <= 1e9 ? n : null
  const history = r.history[id]
  return (
    <>
      <div className="stress-controls">
        <div className="stress-switch">
          {(['history', 'custom'] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m === 'history'
                ? t('Replay history', '重放历史')
                : t('Try my own moves', '自设涨跌')}
            </button>
          ))}
        </div>
        <label>
          {t('Position per ETF ($)', '每只 ETF 持仓金额（美元）')}{' '}
          <input
            aria-invalid={capital === null}
            type="number"
            min="0.01"
            max="1000000000"
            step="any"
            value={position}
            onChange={(e) => setPosition(e.target.value)}
          />
        </label>
      </div>
      {capital === null && (
        <p>
          {t(
            'Enter a positive position up to $1 billion to see dollar P&L.',
            '输入大于零且不超过十亿美元的仓位以查看金额。',
          )}
        </p>
      )}
      {mode === 'history' ? (
        <>
          <div className="stress-paths">
            {caseIds.map((k) => (
              <button
                key={k}
                aria-pressed={id === k}
                onClick={() => {
                  setId(k)
                  inspect(0)
                }}
              >
                {t(labels[k][0], labels[k][1])}
                <small>{r.history[k][0]}</small>
              </button>
            ))}
          </div>
          <div className="stress-toolbar">
            <label>
              {t('Inspect a close', '查看某天收盘')}{' '}
              <select value={active} onChange={(e) => inspect(+e.target.value)}>
                {r.days.slice(0, 5).map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <small>
              <span className="stress-legend-mark" aria-hidden="true">
                ●{' '}
              </span>
              {t('First close below 50%', '首次收盘低于 50%')}　
              <span className="stress-legend-mark" aria-hidden="true">
                ▴{' '}
              </span>
              {t('Next-open sale', '次日开盘卖出')}
            </small>
          </div>
          <div className="stress-pair">
            {symbols.map((s) =>
              r.funds[s] ? (
                <HistoryCard
                  key={s}
                  symbol={s}
                  fund={r.funds[s]!}
                  id={id}
                  r={r}
                  t={t}
                  capital={capital}
                  active={active}
                />
              ) : (
                <Missing key={s} symbol={s} t={t} />
              ),
            )}
          </div>
          <small>
            {t('Historical sessions', '历史行情')} {history[0]} — {history[4]} ·{' '}
            {t('Final opening reference', '末次可用开盘')} {history[5]}.
          </small>
        </>
      ) : (
        <Sandbox r={r} t={t} capital={capital} />
      )}
      <details className="stress-method">
        <summary>{t('Prices, costs and source', '价格、费用与数据来源')}</summary>
        <p>
          {t(
            'Both paths start at the recorded close. Each ETF repeats its own historical overnight and intraday returns. The first score below 50% schedules a full paper sale at the following exchange open. P&L starts with shares already owned. Selling costs 1 bp commission and 2 bp slippage.',
            '两组都从已记录收盘出发，各自重放本只 ETF 的真实隔夜与盘中收益。首次收盘低于 50% 后，在下一交易日开盘模拟清仓。盈亏从已持股的起点算起，卖出收取 1 基点手续费和 2 基点滑点。',
          )}
        </p>
        <a href="https://github.com/Chencharl/Trade_bo/blob/main/docs/STRATEGY_ETF_STRESS.md">
          {t('Historical dates and calculation', '历史日期与计算方法')}
        </a>
      </details>
    </>
  )
}
function Snapshot({ pinned, t }: { pinned: boolean; t: Text }) {
  const read = useCallback((signal: AbortSignal) => loadStress(signal, pinned), [pinned])
  const { data, error, retry } = usePublicSnapshot(read, rankStress, pinned ? final : undefined)
  if (!data)
    return (
      <p>
        {error ? (
          <>
            {t('Could not verify this snapshot.', '暂时无法核对此快照。')}{' '}
            <button onClick={retry}>{t('Reload stress data', '重新读取压力测试')}</button>
          </>
        ) : (
          t('Loading paired scores…', '正在读取两组分数…')
        )}
      </p>
    )
  return (
    <>
      {error && (
        <p>
          {t('Refresh failed. Showing the dated snapshot below.', '刷新失败，显示下方日期的快照。')}
        </p>
      )}
      <p className="stress-anchor">
        {t('Starting close', '起点收盘')} <b>{data.asOf}</b> <span>→</span>{' '}
        {t('First simulated session', '首个模拟交易日')} <b>{data.days[0]}</b> ET
      </p>
      <Results r={data} t={t} />
    </>
  )
}
export default function StressStudy({ t }: { t: Text }) {
  const [pinned, setPinned] = useState(
    new URLSearchParams(location.search).get('asof') === '2026-12-04',
  )
  return (
    <section className="stress-study" aria-label={t('Model stress test', '模型压力测试')}>
      <div className="stress-heading">
        <div>
          <h2>{t('What would make the model sell?', '怎么跌，模型才会卖出？')}</h2>
          <p>
            {t(
              'Replay a past sell-off or set the next opening gap yourself. Compare the closing signal with the loss at the following open.',
              '重放一段历史下跌，或自己设定开盘跳空。对照哪个收盘触发减仓，以及等到开盘成交时的盈亏。',
            )}
          </p>
        </div>
        <label>
          {t('Starting point', '测试起点')}{' '}
          <select
            value={pinned ? 'dated' : 'latest'}
            onChange={(e) => setPinned(e.target.value === 'dated')}
          >
            <option value="latest">{t('Latest paired close', '最近一次共同收盘')}</option>
            <option value="dated">2026-12-04</option>
          </select>
        </label>
      </div>
      <a className="stress-entry" href="#lab-open">
        {t('Use actual SPY and VTI opens automatically →', '自动使用 SPY 和 VTI 的实际开盘价 →')}
      </a>
      <Snapshot key={String(pinned)} pinned={pinned} t={t} />
      <small className="stress-foot">
        {t(
          'Hypothetical paper trades. Actual signals and fills are in the ',
          '此处为假设模拟。实际记录见',
        )}
        <a href="#lab-etf-reviews">{t('daily receipts', '每日回执')}</a>.{' '}
        <a href={pinned ? dated : ledgerStress}>{t('Scenario data', '情景数据')}</a>
      </small>
    </section>
  )
}
const ledgerStress = 'https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/stress.json'
