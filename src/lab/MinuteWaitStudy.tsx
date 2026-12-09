import { useCallback, useState } from 'react'
import { time, type SymbolName } from './forwardLedger'
import { pct, type Text } from './spyDaily'
import { usePublicSnapshot } from './useForwardLedger'
import './minute-wait-study.css'

type Phase = 'history' | 'before' | 'eligible'
type Action = 'hold' | 'sell' | 'cash' | 'buy' | null
type Pair<T> = Record<SymbolName, T>
type Rule = {
  hits: number
  quick: number
  missed: number
  unknown: number
  changeSum: number
  falling: number
  fallSum: number
}
type Total = {
  days: number
  minutes: number
  possible: number
  lowDays: number
  runs: number
  sales: number
  unknownClose: number
  rules: Rule[]
}
type Exits = Partial<Record<Phase, ('warned' | 'missed' | 'unknown')[]>>
type Entry = {
  exits: Exits
  bars: number
  expected: number
  action: Action
  forward: boolean
  lows: Partial<Record<Phase, number>>
  observed: Partial<Record<Phase, number>>
}
type Index = {
  start: string
  end: string
  archiveEnd: string
  recentStart: string
  summary: Pair<Record<Phase, Total>>
  days: Record<string, Pair<Entry>>
}
type Stretch = {
  phase: Phase
  first: number
  last: number
  recovery: number | null
  bounded: boolean
  moves: (number | null)[]
}
type Session = {
  exits: Exits
  openAt: string
  closeAt: string
  receipt: string | null
  source: 'archive' | 'yahoo' | null
  scores: (number | null)[]
  events: Stretch[]
  closeScore: number | null
  action: Action
  split: number
}
type Month = { month: string; days: Record<string, Pair<Session>> }
const symbols = ['SPY', 'VTI'] as const
const phases = ['history', 'before', 'eligible'] as const
const waits = [0, 5, 10, 15]
const rank = () => 0
const final = () => true
async function read<T>(name: string, signal: AbortSignal): Promise<T> {
  const res = await fetch('./research/minute-waits/' + name + '.json', { signal })
  if (!res.ok) throw Error('Study unavailable')
  const data = await res.json()
  if (
    data.version !== 'etf-minute-waits-2' ||
    (name === 'index'
      ? !data.summary?.SPY || !data.summary?.VTI || !data.days
      : data.month !== name || !data.days)
  )
    throw Error('Unexpected study')
  return data
}
const loadIndex = (signal: AbortSignal) => read<Index>('index', signal)
const label = (phase: Phase, t: Text) =>
  phase === 'history'
    ? t('Historical replay', '历史重算')
    : phase === 'before'
      ? t('Before opening receipt', '开盘回执前')
      : t('After opening receipt', '开盘回执后')
const delta = (v: number) => (v > 0 ? '+' : '') + (v * 100).toFixed(3) + '%'
const score = (v: number) => (v < 500000 && pct(v / 1e6) === '50.00%' ? '<50.00%' : pct(v / 1e6))
const minutes = (n: number, t: Text) => (n ? n + t(' min', ' 分钟') : t('Immediate', '立即'))
const stamp = (s: Session, i: number) =>
  time(new Date(Date.parse(s.openAt) + (i + 1) * 60000).toISOString()).slice(11, 16)
function Result({
  fund,
  total,
  phase,
  t,
}: {
  fund: SymbolName
  total: Total
  phase: Phase
  t: Text
}) {
  return (
    <article aria-label={fund + t(' wait comparison', ' 等待规则对比')}>
      <header>
        <h3>{fund}</h3>
        <span>
          {total.lowDays.toLocaleString()} / {total.days.toLocaleString()}{' '}
          {t('days below 50%', '个有分钟数据的交易日出现低分')}
        </span>
      </header>
      {phase === 'history' && (
        <p className="wait-reading">
          {t('From 5 to 15 minutes: ', '从 5 分钟等到 15 分钟，')}
          <strong>{total.rules[3].quick - total.rules[1].quick}</strong>{' '}
          {t('more quick dips filtered,', '段快回升被进一步过滤，')}{' '}
          <strong>{total.rules[3].missed - total.rules[1].missed}</strong>{' '}
          {t('more closing exits missed.', '次收盘减仓被额外漏掉。')}
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th>{t('Wait', '等待')}</th>
            <th>{t('Alerts', '确认')}</th>
            <th>{t('Quick dips filtered', '过滤快回升')}</th>
            <th>{t('Closing exits missed', '漏掉收盘减仓')}</th>
            <th>{t('Mean price move', '确认时平均涨跌')}</th>
          </tr>
        </thead>
        <tbody>
          {total.rules.map((r, i) => (
            <tr key={i}>
              <th scope="row">{minutes(waits[i], t)}</th>
              <td>{r.hits}</td>
              <td>{r.quick}</td>
              <td>
                {phase === 'before' ? (
                  '—'
                ) : total.sales === 0 ? (
                  t('No exits', '无减仓')
                ) : (
                  <>
                    {r.missed} / {total.sales - r.unknown}
                    {r.unknown > 0 && (
                      <small>
                        {r.unknown} {t('unknown', '次未能核对')}
                      </small>
                    )}
                  </>
                )}
              </td>
              <td>{r.hits ? delta(r.changeSum / r.hits) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details>
        <summary>{t('When price fell during the wait', '确认时价格继续下跌的情况')}</summary>
        <table>
          <thead>
            <tr>
              <th>{t('Wait', '等待')}</th>
              <th>{t('Lower / confirmed', '下跌 / 确认')}</th>
              <th>{t('Mean when lower', '下跌时的平均变动')}</th>
            </tr>
          </thead>
          <tbody>
            {total.rules.slice(1).map((r, i) => (
              <tr key={i}>
                <th>{minutes(waits[i + 1], t)}</th>
                <td>
                  {r.falling} / {r.hits}
                </td>
                <td>{r.falling ? delta(r.fallSum / r.falling) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <small>
        {total.minutes.toLocaleString()} / {total.possible.toLocaleString()}{' '}
        {t('minute closes observed', '个分钟收盘点有行情')}
        {total.unknownClose > 0 &&
          ' · ' + total.unknownClose + t(' missing close decisions', ' 次收盘决定缺失')}
      </small>
    </article>
  )
}
function SessionView({
  fund,
  s,
  range,
  phase,
  t,
}: {
  fund: SymbolName
  s: Session
  range: [number, number]
  phase: Phase
  t: Text
}) {
  const [selected, pick] = useState<number | null>(null)
  const [expanded, expand] = useState(false)
  const events = s.events.filter((e) => e.phase === phase)
  const action =
    s.action === null
      ? t('Missing decision', '决定缺失')
      : {
          sell: t('Reduce', '减仓'),
          hold: t('Hold', '持有'),
          buy: t('Buy', '买入'),
          cash: t('Stay in cash', '继续空仓'),
        }[s.action]
  const n = s.scores.length
  const x = (i: number) => 40 + (460 * (i + 1)) / n
  const y = (v: number) => 10 + ((range[1] - v) * 87) / (range[1] - range[0])
  const active = events.find((e) => e.first === selected)
  const coverage = s.scores.filter((v) => v !== null).length
  const applicable = s.receipt ? phase !== 'history' : phase === 'history'
  const paths = ['', '', '']
  s.scores.forEach((v, i) => {
    if (v !== null) {
      const k = v < 500000 ? 2 : s.receipt && i < s.split ? 0 : 1
      paths[k] += 'M' + x(i).toFixed(2) + ' ' + y(v).toFixed(2) + 'v1.2'
    }
  })
  return (
    <article aria-label={fund + t(' session detail', ' 交易日明细')}>
      <header>
        <h3>{fund}</h3>
        <span>
          {coverage} / {n} {t('minutes', '分钟')}
        </span>
      </header>
      <p>
        <strong>{action}</strong> ·{' '}
        {s.receipt ? t('Recorded close', '正式收盘') : t('Reconstructed close', '重算收盘')}{' '}
        {s.closeScore === null ? '—' : pct(s.closeScore)}
      </p>
      <svg
        viewBox="0 0 510 124"
        role="img"
        aria-label={fund + t(' minute scores, red below 50%', ' 分钟分数，红色表示低于 50%')}
      >
        {active && (
          <rect
            x={x(active.first) - 1}
            y="5"
            width={Math.max(2, x(active.last) - x(active.first) + 2)}
            height="96"
            fill="#e7d9bb"
          />
        )}
        <line
          x1="40"
          x2="500"
          y1={y(500000)}
          y2={y(500000)}
          stroke="#8192a3"
          strokeDasharray="4 3"
        />
        <text x="37" y={y(500000) + 4} textAnchor="end">
          50%
        </text>
        <text x="37" y={y(range[1]) + 3} textAnchor="end">
          {range[1] / 1e4}%
        </text>
        {s.receipt && s.split > 0 && s.split < n && (
          <line
            x1={x(s.split - 0.5)}
            x2={x(s.split - 0.5)}
            y1="5"
            y2="99"
            stroke="#8798a4"
            strokeDasharray="2 3"
          >
            <title>
              {t('Opening receipt', '开盘回执')} · {time(s.receipt)}
            </title>
          </line>
        )}
        {paths.map((d, i) => (
          <path
            key={i}
            d={d}
            stroke={['#8997a6', '#29587d', '#ac402b'][i]}
            fill="none"
            strokeWidth="1.25"
          />
        ))}
        <text x="40" y="119">
          {stamp(s, -1)}
        </text>
        <text x="500" y="119" textAnchor="end">
          {stamp(s, n - 1)} ET
        </text>
      </svg>
      <small>
        {s.receipt
          ? t('Opening receipt', '开盘回执') + ' · ' + time(s.receipt)
          : t('Historical session · no opening receipt', '历史交易日 · 无前向开盘回执')}
      </small>
      {s.exits[phase] && (
        <p className="wait-verdict">
          {t('Closing exit check', '收盘减仓核对')} ·{' '}
          {s.exits[phase]!.map(
            (out, i) =>
              minutes(waits[i], t) +
              ' ' +
              (out === 'missed'
                ? t('missed', '漏报')
                : out === 'unknown'
                  ? t('unknown', '未知')
                  : t('alerted', '已确认')),
          ).join(' · ')}
        </p>
      )}
      {events.length > 0 ? (
        <table className="wait-events">
          <caption>
            {t(
              'Select a low stretch. Price moves start at its first low.',
              '点选低分区段，查看相对首个低分时的价格变化。',
            )}
          </caption>
          <thead>
            <tr>
              <th>{t('First low', '首个低分')}</th>
              <th>{t('Recovery', '回升')}</th>
              {waits.slice(1).map((w) => (
                <th key={w}>{minutes(w, t)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.first} className={selected === e.first ? 'selected' : ''}>
                <th>
                  <button aria-pressed={selected === e.first} onClick={() => pick(e.first)}>
                    {stamp(s, e.first)}
                  </button>
                </th>
                <td>
                  {e.recovery === null ? null : stamp(s, e.recovery)}
                  {e.bounded && e.recovery !== null && (
                    <small>{minutes(e.recovery - e.first, t)}</small>
                  )}
                </td>
                {e.moves.slice(1).map((v, i) => (
                  <td key={i}>
                    {v !== null && (
                      <>
                        {delta(v)}
                        <small>{stamp(s, e.first + waits[i + 1])}</small>
                      </>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>
          {!coverage
            ? t('Minute prices unavailable.', '当日分钟行情缺失。')
            : !applicable
              ? t('Outside the selected receipt period.', '不属于所选回执时段。')
              : s.receipt &&
                  ((phase === 'eligible' && s.split === n) || (phase === 'before' && s.split === 0))
                ? t('No minutes in this receipt period.', '这个回执时段没有分钟点。')
                : t('No sampled breach in this period.', '该时段有行情的分钟点未见跌破。')}
        </p>
      )}
      <details onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>{t('Minute scores and receipt status', '逐分钟分数及回执状态')}</summary>
        {expanded && (
          <div className="wait-scroll">
            <table>
              <thead>
                <tr>
                  <th>ET</th>
                  <th>{t('Score', '分数')}</th>
                  <th>{t('Period', '时段')}</th>
                </tr>
              </thead>
              <tbody>
                {s.scores.map((v, i) => (
                  <tr key={i}>
                    <th scope="row">{stamp(s, i)}</th>
                    <td>{v === null ? '' : score(v)}</td>
                    <td>
                      {label(s.receipt ? (i < s.split ? 'before' : 'eligible') : 'history', t)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </article>
  )
}
function Day({ day, phase, t }: { day: string; phase: Phase; t: Text }) {
  const month = day.slice(0, 7),
    load = useCallback((signal: AbortSignal) => read<Month>(month, signal), [month])
  const { data, error, retry } = usePublicSnapshot(load, rank, final)
  if (!data)
    return (
      <p>
        {error ? (
          <button onClick={retry}>{t('Reload minute data', '重载分钟数据')}</button>
        ) : (
          t('Loading minutes…', '正在读取分钟数据…')
        )}
      </p>
    )
  const pair = data.days[day]
  if (!pair) return <p>{t('Date unavailable', '日期不可用')}</p>
  const vs = [...pair.SPY.scores, ...pair.VTI.scores].filter((v): v is number => v !== null)
  const range: [number, number] = [
    Math.max(0, Math.floor((Math.min(500000, ...vs) - 10000) / 50000) * 50000),
    Math.min(1e6, Math.ceil((Math.max(500000, ...vs) + 10000) / 50000) * 50000),
  ]
  return (
    <div className="wait-pair">
      {symbols.map((fund) => (
        <SessionView key={fund + day + phase} {...{ fund, s: pair[fund], range, phase, t }} />
      ))}
    </div>
  )
}
function Study({ data, t }: { data: Index; t: Text }) {
  const query = new URLSearchParams(location.search)
  const [phase, setPhase] = useState<Phase>(
    () => phases.find((p) => p === query.get('period')) ?? 'history',
  )
  const [filter, setFilter] = useState(() => (query.has('minute') ? 'all' : 'both'))
  const [chosen, choose] = useState(() => query.get('minute') ?? '')
  const days = Object.keys(data.days).reverse()
  const dates = days.filter((d) => {
    const pair = data.days[d],
      has = (s: SymbolName) => Object.hasOwn(pair[s].lows, phase)
    if (!symbols.some(has)) return false
    if (filter === 'both') return symbols.every((s) => (pair[s].lows[phase] ?? 0) > 0)
    if (filter === 'either') return symbols.some((s) => (pair[s].lows[phase] ?? 0) > 0)
    if (filter.startsWith('miss-')) {
      const i = Number(filter.slice(5))
      return symbols.some((s) => pair[s].exits[phase]?.[i] === 'missed')
    }
    if (filter === 'sale') return symbols.some((s) => has(s) && pair[s].action === 'sell')
    return true
  })
  const day = dates.includes(chosen) ? chosen : dates[0]
  const covered = days.filter((d) => symbols.every((s) => data.days[d][s].bars > 0)).length
  const both = days.filter((d) =>
    symbols.every((s) => Object.values(data.days[d][s].lows).some((v) => v > 0)),
  ).length
  return (
    <section className="minute-research" aria-label={t('Minute warning study', '分钟预警研究')}>
      <div className="wait-mast">
        <h2>{t('How long should a warning last?', '跌破 50% 后，要等多久？')}</h2>
        <p>
          {data.start} — {data.end} · {covered.toLocaleString()}{' '}
          {t('paired sessions with prices', '个交易日有两组行情')} · {both}{' '}
          {t('days both funds fell below 50%', '天两组都出现低于 50% 的分钟收盘分数')}
        </p>
      </div>
      <a href="#lab-open">
        {t('Follow the two frozen forward rules →', '跟踪已固定的两条前向规则 →')}
      </a>
      <div className="wait-periods" role="group" aria-label={t('Evidence period', '证据时段')}>
        {phases.map((p) => (
          <button
            key={p}
            aria-pressed={p === phase}
            onClick={() => {
              setPhase(p)
              setFilter(p === 'history' ? 'both' : 'all')
              choose('')
            }}
          >
            {label(p, t)}
          </button>
        ))}
      </div>
      <p className="wait-note">
        {phase === 'history'
          ? t(
              'Closing exits here are reconstructed from daily prices. A sale requires a change from holding to cash.',
              '本栏用日线重算收盘决定。从持有转为空仓，才算一次减仓。',
            )
          : phase === 'before'
            ? t(
                'The opening receipt had not arrived. These counts show what the model would have seen in hindsight.',
                '当时开盘回执尚未到达。这一栏只衡量事后回看能看到多少低分。',
              )
            : t(
                'Timing starts with the first minute close at or after the recorded opening receipt. Closing exits use the published paper ledger.',
                '从开盘回执到达后的首个分钟收盘点计时。减仓以已发布的正式收盘决定为准。',
              )}
      </p>
      <div className="wait-pair">
        {symbols.map((fund) => (
          <Result key={fund} {...{ fund, total: data.summary[fund][phase], phase, t }} />
        ))}
      </div>
      <p className="wait-note">
        {t(
          'Filtered dips recovered at or before the wait expired. Price change is measured from the first low close to confirmation. Positive values mean the ETF rose.',
          '“过滤快回升”指等待期内已回到 50% 的完整区段。价格变动从首个低分到确认时计算，正值表示上涨。',
        )}
      </p>
      <div className="wait-controls">
        <h3>{t('Inspect a session', '按日核对')}</h3>
        <label>
          {t('Show', '筛选')}{' '}
          <select
            aria-label={t('Show', '筛选')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            {[
              ['both', t('Both ETFs below 50%', '两组均跌破')],
              ['either', t('Either ETF below 50%', '任一组跌破')],
              ['sale', t('Closing exit', '收盘减仓')],
              ...(phase === 'before'
                ? []
                : waits
                    .slice(1)
                    .map((w, i) => [
                      'miss-' + (i + 1),
                      minutes(w, t) + t(' missed exit', '漏报减仓'),
                    ])),
              ['all', t('All sessions', '全部交易日')],
            ].map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Session (ET)', '交易日（美东）')}{' '}
          <select
            aria-label={t('Session (ET)', '交易日（美东）')}
            value={day ?? ''}
            disabled={!day}
            onChange={(e) => choose(e.target.value)}
          >
            {!day && <option value="">—</option>}
            {dates.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        {day && (
          <a href={'?minute=' + day + '&period=' + phase + '#lab-minute'}>
            {t('Session link', '本日链接')}
          </a>
        )}
      </div>
      {day ? (
        <Day key={day.slice(0, 7)} {...{ day, phase, t }} />
      ) : (
        <p>{t('No matching dates in this period.', '所选时段没有符合条件的日期。')}</p>
      )}
      <details className="wait-method">
        <summary>{t('Coverage and counting rules', '数据覆盖与计数口径')}</summary>
        <p>
          {t(
            'Exchange sessions include early closes. Missing bars are blank and restart the timer. An exit with a gap and no qualifying alert is unassessable. Intraday confirmations end before the closing bell.',
            '按交易所日历计入提前收盘日。缺行情留空并重启计时。有减仓但因缺口无法判断是否提醒的日期单列为未知。正点收盘后不再计盘中提醒。',
          )}
        </p>
        <p>
          {t('Archive through', '历史分钟档案截至')} {data.archiveEnd} ·{' '}
          {t('Recent minute feed from', '近期分钟行情始于')} {data.recentStart} ·{' '}
          {days.length - covered}{' '}
          {t('whole sessions without paired prices', '个交易日整日缺少两组行情')}。
        </p>
        <a href="https://github.com/Chencharl/Trade_bo/blob/main/docs/STRATEGY_MINUTE_WAITS.md">
          {t('Sources, formulas and reproduction', '来源、公式与复算')}
        </a>
      </details>
    </section>
  )
}
export default function MinuteWaitStudy({ t }: { t: Text }) {
  const { data, error, retry } = usePublicSnapshot(loadIndex, rank, final)
  if (!data)
    return (
      <p>
        {error ? (
          <button onClick={retry}>{t('Reload warning study', '重载预警研究')}</button>
        ) : (
          t('Loading warning study…', '正在读取预警研究…')
        )}
      </p>
    )
  return <Study data={data} t={t} />
}
