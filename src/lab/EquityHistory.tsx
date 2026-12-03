import { useCallback, useState } from 'react'
import { keys, type SymbolName } from './forwardLedger'
import { type CashInterval, type EquityPath, type FundPath, loadPath } from './etfPath'
import { symbols } from './launchReport'
import { dollars } from './LaunchRecap'
import { money, names, pct, type Text } from './spyDaily'
import { usePublicSnapshot } from './useForwardLedger'
import './equity-history.css'

const rates = (p: EquityPath) =>
  symbols.reduce((n, s) => n + p.funds[s].marks.reduce((n, m) => n + 1 + Number(!!m.close), 0), 0)
const immutable = () => true
const colors = { model: '#2652a3', trend: '#08756d', market: '#697789' }
type Mode = 'value' | 'drawdown'
type Choice = { symbol: SymbolName; spell: CashInterval }
const id = ({ symbol, spell }: Choice) => [symbol, spell.rule, spell.start].join('/')
const localRule = (s: CashInterval, t: Text) =>
  s.rule === 'model' ? t('Model', '模型') : t('Trend', '趋势')
const startLabel = (s: CashInterval, t: Text) =>
  s.initial ? t('Started in cash', '初始空仓') : t('Sold', '减仓')
const buyLabel = (s: CashInterval, t: Text) =>
  s.initial ? t('First buy', '首次买入') : t('Bought back', '买回')

function scale(values: number[], mode: Mode) {
  let lo = values[0],
    hi = lo
  for (const v of values) {
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
  }
  if (hi === lo)
    return mode === 'drawdown'
      ? { low: -0.01, high: 0, step: 0.005 }
      : { low: lo - 5, high: hi + 5, step: 5 }
  const span = Math.max(hi - lo, mode === 'value' ? 0.03 : 0.000003)
  const base = 10 ** Math.floor(Math.log10(span / 3))
  const step = ([1, 2, 5, 10].find((x) => x * base >= span / 3) ?? 10) * base
  let low = Math.floor(lo / step) * step
  let high = Math.ceil(hi / step) * step
  if (high <= low) {
    if (mode === 'drawdown') low -= step
    else high += step
  }
  return { low, high, step }
}
function axis(v: number, mode: Mode, step: number) {
  if (mode === 'drawdown')
    return (v * 100).toFixed(Math.min(5, Math.max(0, -Math.floor(Math.log10(step * 100))))) + '%'
  return '$' + v.toLocaleString('en-US', { maximumFractionDigits: step < 1 ? 2 : 0 })
}

function FundChart({
  symbol,
  fund,
  dates,
  mode,
  range,
  selected,
  choose,
  t,
}: {
  symbol: SymbolName
  fund: FundPath
  dates: string[]
  mode: Mode
  range: ReturnType<typeof scale>
  selected: string
  choose: (c: Choice) => void
  t: Text
}) {
  const { low, high, step } = range
  const left = 70,
    right = 426,
    top = 13,
    bottom = 136
  const firstSlot = dates[0] === '' ? 0 : -0.5
  const dayWidth = (right - left) / Math.max(dates.length - 1 - firstSlot, 1)
  const x = (slot: number) => left + (slot - firstSlot) * dayWidth
  const hitWidth = Math.min(22, dayWidth)
  const y = (v: number) => bottom - ((bottom - top) * (v - low)) / (high - low)
  const positions = new Map(dates.map((d, i) => [d, i]))
  const marks = new Map(fund.marks.map((m) => [m.date, m.close]))
  const start = mode === 'value' ? 10000 : 0
  const ticks = Array.from(
    { length: Math.round((high - low) / step) + 1 },
    (_, i) => low + i * step,
  )
  const latest = fund.marks.at(-1)
  const lastClose = latest?.close ? latest.date : fund.marks.at(-2)?.date
  const active = fund.spells.find((spell) => id({ symbol, spell }) === selected)
  const firstDay = dates[0],
    lastDay = dates[dates.length - 1]
  const shade = active && active.start <= lastDay && active.through >= firstDay
  function phaseX(day: string, phase: 'open' | 'close') {
    const i = positions.get(day)
    if (i === undefined) return day < firstDay ? left : right
    return x(phase === 'open' ? i - 0.5 : i)
  }
  const events = fund.spells
    .flatMap((spell) => [
      { d: spell.start, kind: spell.initial ? 'initial' : 'sell', spell },
      ...(spell.buy ? [{ d: spell.buy, kind: 'buy', spell }] : []),
    ])
    .filter((e) => positions.has(e.d))
  return (
    <figure className="path-figure">
      <figcaption>
        <b>{symbol}</b>
        <span>
          {lastClose
            ? t('Last close ', '最近收盘 ') + lastClose
            : t('Awaiting first close', '等待首个收盘')}
        </span>
      </figcaption>
      <svg
        viewBox="0 0 446 229"
        role="group"
        aria-label={
          symbol +
          ' ' +
          (mode === 'value' ? t('equity chart', '净值图') : t('drawdown chart', '回撤图'))
        }
      >
        {shade && (
          <rect
            className="spell-window"
            x={phaseX(active.start, 'open')}
            y={top}
            width={Math.max(2, phaseX(active.through, active.phase) - phaseX(active.start, 'open'))}
            height={bottom - top}
          />
        )}
        {ticks.map((v, i) => (
          <g key={i} aria-hidden="true">
            <line x1={left} x2={right} y1={y(v)} y2={y(v)} className="path-grid" />
            <text x={left - 7} y={y(v) + 4} textAnchor="end">
              {axis(v, mode, step)}
            </text>
          </g>
        ))}
        {(['market', 'trend', 'model'] as const).map((k) => {
          const points = dates.flatMap((d, i) => {
            const v = d === '' ? start : marks.get(d)?.[mode][k]
            return v === undefined ? [] : [[x(i), y(v)]]
          })
          const end = points[points.length - 1]
          return (
            <g key={k} aria-hidden="true">
              <polyline
                fill="none"
                stroke={colors[k]}
                strokeWidth={k === 'market' ? 2.7 : 2}
                strokeDasharray={k === 'trend' ? '7 4' : k === 'market' ? '2 4' : undefined}
                points={points.map((p) => p.join(',')).join(' ')}
              />
              {end && <circle cx={end[0]} cy={end[1]} r={2.6} fill={colors[k]} />}
            </g>
          )
        })}
        {[0, dates.length - 1]
          .filter((v, i, a) => a.indexOf(v) === i)
          .map((i) => (
            <text key={i} x={x(i)} y={157} textAnchor={i === 0 ? 'start' : 'end'}>
              {dates[i] || t('Start', '起点')}
            </text>
          ))}
        {(['model', 'trend'] as const).map((k, i) => (
          <g key={k}>
            <text x={left - 7} y={184 + i * 27} textAnchor="end">
              {k === 'model' ? t('Model', '模型') : t('Trend', '趋势')}
            </text>
            <line x1={left} x2={right} y1={180 + i * 27} y2={180 + i * 27} className="path-grid" />
          </g>
        ))}
        {events.map(({ d, spell, kind }) => {
          const action = kind === 'buy' ? buyLabel(spell, t) : startLabel(spell, t)
          const label = [symbol, localRule(spell, t), action, d].join(' ')
          const pick = () => choose({ symbol, spell })
          const isSelected = selected === id({ symbol, spell })
          return (
            <g
              key={spell.rule + d}
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              aria-label={label}
              className="path-marker"
              transform={
                'translate(' + phaseX(d, 'open') + ',' + (spell.rule === 'model' ? 180 : 207) + ')'
              }
              onClick={pick}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  pick()
                }
              }}
            >
              <title>{label}</title>
              <rect
                x={-hitWidth / 2}
                y="-11"
                width={hitWidth}
                height="22"
                rx="4"
                fill="transparent"
              />
              {kind === 'initial' ? (
                <circle
                  pointerEvents="none"
                  r="4.5"
                  fill="white"
                  stroke={colors[spell.rule]}
                  strokeWidth="2"
                />
              ) : (
                <path
                  pointerEvents="none"
                  d={kind === 'buy' ? 'M0 -7 L6 4 H-6 Z' : 'M0 7 L6 -4 H-6 Z'}
                  fill={colors[spell.rule]}
                />
              )}
            </g>
          )
        })}
      </svg>
    </figure>
  )
}

export function HistoryChart({
  path,
  t,
  review,
}: {
  path: EquityPath
  t: Text
  review: (d: string) => void
}) {
  const [mode, setMode] = useState<Mode>('value')
  const [limit, setLimit] = useState(0)
  const [picked, setPicked] = useState('')
  const allDates = Array.from(
    new Set(symbols.flatMap((s) => path.funds[s].marks.map((m) => m.date))),
  ).sort()
  const dates = ['', ...allDates]
  const visible = limit && limit < allDates.length ? dates.slice(-limit) : dates
  const values: number[] =
    mode === 'drawdown' || visible[0] === '' ? [mode === 'value' ? path.capital : 0] : []
  const choices = symbols
    .flatMap((symbol) => path.funds[symbol].spells.map((spell) => ({ symbol, spell })))
    .sort((a, b) => b.spell.start.localeCompare(a.spell.start))
  for (const symbol of symbols)
    for (const m of path.funds[symbol].marks) {
      if (m.date >= visible[0] && m.close) for (const k of keys) values.push(m.close[mode][k])
    }
  const range = scale(values.length ? values : [path.capital], mode)
  const selected = choices.find((c) => id(c) === picked) ?? choices[0]
  const s = selected?.spell
  function pick(c: Choice) {
    setPicked(id(c))
    if (c.spell.start < visible[0]) setLimit(0)
  }
  const labels = { ...names(t), market: t('Buy & hold', '一直持有') }
  return (
    <section className="etf-score equity-history" aria-labelledby="equity-history-title">
      <div className="etf-head">
        <h3 id="equity-history-title">
          {t('Growth of $10,000 and drawdown', '一万美元的净值与回撤')}
        </h3>
        {allDates.length > 0 && (
          <div className="path-switch">
            <button aria-pressed={mode === 'value'} onClick={() => setMode('value')}>
              {t('Account value', '累计净值')}
            </button>
            <button aria-pressed={mode === 'drawdown'} onClick={() => setMode('drawdown')}>
              {t('Drawdown', '回撤')}
            </button>
          </div>
        )}
      </div>
      {!allDates.length ? (
        <p className="etf-note">
          {t(
            'SPY and VTI start at the December 4, 2026 open. Their first points appear after a closing receipt.',
            'SPY 和 VTI 从 2026 年 12 月 4 日开盘起步，收到收盘回执后绘制首个收盘点。',
          )}{' '}
          <a href="https://github.com/Chencharl/Trade_bo/blob/main/docs/etf-path-example.png">
            {t('See a generated example', '查看模拟行情示例')}
          </a>
        </p>
      ) : (
        <>
          <div className="path-key">
            {keys.map((k) => (
              <span key={k}>
                <i
                  style={{
                    borderTopColor: colors[k],
                    borderTopStyle: k === 'model' ? 'solid' : k === 'trend' ? 'dashed' : 'dotted',
                  }}
                />
                {labels[k]}
              </span>
            ))}
            {allDates.length > 20 && (
              <select
                aria-label={t('Chart range', '图表范围')}
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
              >
                <option value={0}>{t('All sessions', '全部交易日')}</option>
                <option value={20}>{t('Last 20 sessions', '最近 20 个交易日')}</option>
              </select>
            )}
          </div>
          <div className="path-pair">
            {symbols.map((symbol) => (
              <FundChart
                key={symbol}
                symbol={symbol}
                fund={path.funds[symbol]}
                dates={visible}
                mode={mode}
                range={range}
                selected={selected ? id(selected) : ''}
                choose={pick}
                t={t}
              />
            ))}
          </div>
          <p className="etf-note">
            {t(
              'Closing values · open trades in Eastern time. ▼ Sold   ▲ Bought   ○ Started in cash.',
              '曲线取收盘值，标记取美东开盘成交。▼ 减仓　▲ 买入　○ 初始空仓。',
            )}
          </p>
          {s && selected ? (
            <div className="spell-detail">
              <label>
                {t('Cash interval', '空仓区间')}{' '}
                <select
                  aria-label={t('Cash interval', '空仓区间')}
                  value={id(selected)}
                  onChange={(e) => pick(choices.find((c) => id(c) === e.target.value)!)}
                >
                  {choices.map((c) => (
                    <option value={id(c)} key={id(c)}>
                      {c.symbol} · {localRule(c.spell, t)} · {c.spell.start}
                    </option>
                  ))}
                </select>
              </label>
              <div aria-live="polite">
                <p className="spell-dates">
                  {startLabel(s, t)} {s.start} →{' '}
                  {s.buy ? buyLabel(s, t) : t('Still in cash through', '仍空仓，截至')} {s.through}{' '}
                  {s.phase === 'open' ? t('open', '开盘') : t('close', '收盘')} ET
                </p>
                <dl className="spell-numbers">
                  <div>
                    <dt>{t('Declines avoided', '避开的下跌')}</dt>
                    <dd>{money(s.avoided)}</dd>
                  </div>
                  <div>
                    <dt>{t('Gains missed', '错过的上涨')}</dt>
                    <dd>{money(s.missed)}</dd>
                  </div>
                  <div>
                    <dt>{t('Strategy costs', '策略交易成本')}</dt>
                    <dd>{money(s.commission + s.slippage)}</dd>
                  </div>
                  <div>
                    <dt>{t('Net vs holding ', '扣费后相对持有 ') + selected.symbol}</dt>
                    <dd>{dollars(s.net)}</dd>
                  </div>
                </dl>
                <p className="etf-note">
                  {t('Commission', '手续费')} {money(s.commission)} · {t('Slippage', '滑点')}{' '}
                  {money(s.slippage)} · {t('Costs paid by holding', '持有账户的成本')}{' '}
                  {money(s.holdCosts)}
                </p>
              </div>
              <div className="path-links">
                {[s.start, s.buy]
                  .filter((d): d is string => d !== null)
                  .map((d) => (
                    <button key={d} onClick={() => review(d)}>
                      {d} {t('receipts', '当日回执')} ↘
                    </button>
                  ))}
              </div>
            </div>
          ) : (
            <p className="etf-note">
              {t('No cash intervals recorded yet.', '目前还没有空仓区间。')}
            </p>
          )}
          <details className="path-data">
            <summary>{t('Closing values by date', '查看逐日收盘值')}</summary>
            <div>
              {symbols.map((symbol) => (
                <table key={symbol}>
                  <caption>
                    {symbol} ·{' '}
                    {mode === 'value' ? t('Account value', '累计净值') : t('Drawdown', '回撤')}
                  </caption>
                  <thead>
                    <tr>
                      <th>{t('Date (ET)', '交易日（美东）')}</th>
                      {keys.map((k) => (
                        <th key={k}>{labels[k]}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {path.funds[symbol].marks
                      .filter((m) => m.close && m.date >= visible[0])
                      .map((m) => (
                        <tr key={m.date}>
                          <th scope="row">{m.date}</th>
                          {keys.map((k) => (
                            <td key={k}>
                              {mode === 'value'
                                ? money(m.close!.value[k])
                                : pct(m.close!.drawdown[k])}
                            </td>
                          ))}
                        </tr>
                      ))}
                  </tbody>
                </table>
              ))}
            </div>
          </details>
        </>
      )}
    </section>
  )
}
export default function EquityHistory({
  blob,
  t,
  review,
}: {
  blob: string
  t: Text
  review: (d: string) => void
}) {
  const read = useCallback((abort: AbortSignal) => loadPath(blob, abort), [blob])
  const { data, error, retry } = usePublicSnapshot(read, rates, immutable)
  return (
    <>
      {error && (
        <p role="alert">
          {data
            ? t(
                'Chart refresh failed. Showing the previous chart.',
                '曲线更新失败，显示上次读取的结果。',
              )
            : t('Could not verify the account history.', '暂时无法核对净值历史。')}{' '}
          <button onClick={retry}>{t('Retry chart', '重新读取曲线')}</button>
        </p>
      )}
      {data ? (
        <HistoryChart path={data} t={t} review={review} />
      ) : (
        !error && <p className="etf-note">{t('Loading account history…', '正在读取净值历史…')}</p>
      )}
    </>
  )
}
