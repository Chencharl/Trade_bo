import { createContext, useContext, useMemo, useState } from 'react'
import type { Text } from './spyDaily'
import type { SymbolName } from './forwardLedger'
import { funds } from './sessionHealthData'
import { usePublicSnapshot } from './useForwardLedger'
import {
  effects,
  evaluate,
  first,
  loadStress,
  measured,
  outcomes,
  presets,
  thresholds,
  timeET,
  totals,
  wait,
  type Report,
  type Row,
  type Run,
  type Shock,
  type Source,
  type Tape,
} from './priceStressData'
import './price-stress.css'

const fixed = () => true
const rank = () => 1
const cents = (x: number, digits = 1) =>
  (x < 0 ? '−' : x > 0 ? '+' : '') + Math.abs(x).toFixed(digits) + '¢'
const score = (v: number) => (100 * v).toFixed(5) + '%'
const labels = (t: Text) => ({
  early: t('Earlier', '提前'),
  late: t('Later', '推迟'),
  lost: t('Gone', '消失'),
  added: t('New', '新增'),
  same: t('Unchanged', '不变'),
  exit: t('Exit flips', '减仓翻转'),
})
const hm = (v?: number) => (v === undefined ? '—' : timeET(v))
function center(row: Row, s: SymbolName) {
  const a = row[s]
  const changed = [
    ...a.before.filter((m) => !a.after.includes(m)),
    ...a.after.filter((m) => !a.before.includes(m)),
  ]
  return changed.length ? Math.min(...changed) - 2 : (a.changes[0] ?? row.p[s].closest[0])
}
const Clock = createContext<{ left: number; move: (at: number) => void }>({
  left: first,
  move: () => {},
})
function CompareDay({ row, t }: { row: Row; t: Text }) {
  const priority = (s: SymbolName) =>
    row[s].kind !== 'same' ? 3 : row[s].changed ? 2 : row[s].changes.length ? 1 : 0
  const focus = priority('VTI') > priority('SPY') ? 'VTI' : 'SPY'
  const [left, move] = useState(() =>
    Math.max(first, Math.min(row.p.bell - 17, center(row, focus) - 8)),
  )
  return (
    <Clock.Provider value={{ left, move }}>
      <div className="ps-pair">
        {funds.map((s) => (
          <DayFund key={s} s={s} row={row} t={t} />
        ))}
      </div>
    </Clock.Provider>
  )
}
function MinuteStrip({ row, s, t }: { row: Row; s: SymbolName; t: Text }) {
  const f = row.p[s],
    a = row[s]
  const width = 17
  const clamp = (m: number) => Math.max(first, Math.min(row.p.bell - width, m))
  const initial = clamp(center(row, s) - 8)
  const { left, move } = useContext(Clock)
  const cells = Array.from({ length: width }, (_, i) => i + left)
  function lane(title: string, runs: Run[], alerts: number[]) {
    return (
      <div className="ps-lane">
        <span>{title}</span>
        {cells.map((m) => {
          const low = runs.some(([l, r]) => m >= l && m <= r)
          const gap = f.missing.includes(m)
          const confirm = alerts.includes(m)
          const state = gap
            ? t('Gap', '缺测')
            : confirm
              ? t('Confirmed', '确认')
              : low
                ? '< 50%'
                : '≥ 50%'
          return (
            <span
              key={m}
              className={gap ? 'ps-gap' : confirm ? 'ps-hit' : low ? 'ps-low' : ''}
              data-flip={a.changes.includes(m) || undefined}
              title={timeET(m) + ' · ' + state}
            >
              {confirm ? '✓' : gap ? '' : low ? '↓' : '·'}
            </span>
          )
        })}
      </div>
    )
  }
  return (
    <div className="ps-strip">
      <div className="ps-clock">
        <button
          disabled={left === first}
          aria-label={s + t(' earlier minutes', ' 前一段')}
          onClick={() => move(clamp(left - 12))}
        >
          ‹
        </button>
        <div>
          {timeET(left)} <span>{timeET(left + 8)}</span> {timeET(left + 16)}
        </div>
        <button
          disabled={left + width === row.p.bell}
          aria-label={s + t(' later minutes', ' 后一段')}
          onClick={() => move(clamp(left + 12))}
        >
          ›
        </button>
      </div>
      {lane(t('Base', '原始'), f.lows, a.before)}
      {lane(t('Test', '压力'), a.runs, a.after)}
      <div className="ps-jumps">
        <span>{t('Jump to', '定位')}</span>
        <button onClick={() => move(initial)}>{t('Focus', '关键分钟')}</button>
        {a.before[0] !== undefined && (
          <button onClick={() => move(clamp(a.before[0] - 10))}>
            {t('Base ', '原始 ')}
            {timeET(a.before[0])}
          </button>
        )}
        {a.after[0] !== undefined && a.after[0] !== a.before[0] && (
          <button onClick={() => move(clamp(a.after[0] - 10))}>
            {t('Test ', '压力 ')}
            {timeET(a.after[0])}
          </button>
        )}
      </div>
      <details>
        <summary>{t('Every confirmation and flip', '全部确认与翻转时刻')}</summary>
        {[
          { name: t('Base', '原始确认'), v: a.before },
          { name: t('Test', '压力后确认'), v: a.after },
          { name: t('Flipped minutes', '翻转分钟'), v: a.changes },
          { name: t('Gaps', '缺口'), v: f.missing },
        ].map(({ name, v }) => (
          <div className="ps-jumps" key={name}>
            <span>{name}</span>
            {v.length
              ? v.map((m) => (
                  <button key={m} onClick={() => move(clamp(m - 10))}>
                    {timeET(m)}
                  </button>
                ))
              : '—'}
          </div>
        ))}
      </details>
    </div>
  )
}

function DayFund({ s, t, row }: { s: SymbolName; t: Text; row: Row }) {
  const f = row.p[s],
    a = row[s]
  const offset = a.after[0] - a.before[0]
  const earlyOrLate = a.kind === 'early' || a.kind === 'late'
  const action = (low: boolean) =>
    f.held
      ? low
        ? t('Exit', '减仓')
        : t('Hold', '持有')
      : low
        ? t('Stay in cash', '继续空仓')
        : t('Buy', '买入')
  return (
    <article aria-label={s + t(' day replay', ' 当日回放')}>
      <div className="ps-line">
        <h3>{s}</h3>
        <span>
          {t('Closest minute', '最接近阈值')} {timeET(f.closest[0])} · <b>{score(f.closest[1])}</b>
        </span>
      </div>
      <div className="ps-first">
        <strong>
          {hm(a.before[0])} <span>→</span> {hm(a.after[0])}
        </strong>
        <b className={a.kind === 'same' ? '' : 'ps-change'}>
          {f.missing.length ? t('Has gaps', '数据有缺口') : labels(t)[a.kind]}{' '}
          {!f.missing.length && earlyOrLate && Math.abs(offset) + t(' min', ' 分钟')}
        </b>
      </div>
      <div className="ps-line">
        <span>
          {t('Daily close', '日线收盘')} {score(f.close)}
          {a.testClose !== undefined && ' → ' + score(a.testClose)}
        </span>
        <b className={a.closeFlip ? 'ps-change' : ''}>
          {action(f.close < 0.5)}
          {a.closeFlip === null
            ? t(' · no close test', ' · 未扰动收盘')
            : ' → ' + action(f.close < 0.5 !== a.closeFlip)}
        </b>
      </div>
      <MinuteStrip row={row} t={t} s={s} />
    </article>
  )
}

function Study({ r, t }: { r: Report; t: Text }) {
  const [initial] = useState(() => {
    const params = new URLSearchParams(location.search)
    const k = params.get('shock') ?? ''
    const tick = Number(k)
    const validTick = k !== '' && Number.isInteger(tick) && Math.abs(tick) <= r.limit * 10
    const preset = presets.find((x) => x === k) ?? 'y'
    const day = params.get('priceDay') ?? ''
    return {
      day: Object.hasOwn(r.days, day) ? day : '',
      tick: validTick ? tick : -10,
      preset,
      validTick,
    }
  })
  const [source, setSource] = useState<Source>(initial.preset.startsWith('t') ? 't' : 'y')
  const [mode, setMode] = useState<'path' | 'p95' | 'max' | 'grid'>(
    initial.validTick
      ? 'grid'
      : measured(initial.preset)
        ? 'path'
        : initial.preset.includes('max')
          ? 'max'
          : 'p95',
  )
  const [sign, setSign] = useState<'+' | '-'>(initial.preset.endsWith('+') ? '+' : '-')
  const [tick, setTick] = useState(initial.tick)
  const [picked, pick] = useState(initial.day)
  const [filter, setFilter] = useState('all')
  const key: Shock = mode === 'grid' ? tick : mode === 'path' ? source : `${source}${mode}${sign}`
  const rows = useMemo(() => evaluate(r.days, key), [r, key])
  const limits = useMemo(
    () => ({ SPY: thresholds(r.days, 'SPY'), VTI: thresholds(r.days, 'VTI') }),
    [r],
  )
  const full = rows.filter((row) => row.full)
  const near = (f: Tape) => [f.closest[1], f.close].some((v) => v >= r.near[0] && v <= r.near[1])
  const selected = rows.filter((row) => {
    if (filter === 'all') return true
    if (filter === 'gaps') return !row.full
    if (filter === 'both') return funds.every((s) => near(row.p[s]))
    if (filter === 'SPY' || filter === 'VTI') return near(row.p[filter])
    if (filter === 'exit') return funds.some((s) => row.p[s].held && row[s].closeFlip)
    return (
      row.full &&
      funds.some((s) =>
        filter === 'any'
          ? row[s].changed
          : filter === 'flip'
            ? row[s].changes.length > 0
            : row[s].kind === filter,
      )
    )
  })
  const important = (row: Row) =>
    Math.max(
      ...funds.map((s) => {
        const st = row[s]
        if (st.closeFlip && row.p[s].held) return 1000
        if (!row.full) return -1
        if (st.kind === 'lost' || st.kind === 'added') return 500
        if (st.kind !== 'same') return 10 + Math.abs(st.after[0] - st.before[0])
        return st.changed ? 2 : st.changes.length ? 1 : 0
      }),
    )
  const row =
    selected.find((x) => x.day === picked) ??
    selected.slice().sort((a, b) => important(b) - important(a))[0]
  const title = labels(t)
  const modes = [
    ['path', t('Minute by minute', '逐分钟重放')],
    ['p95', t('P95 gap', '95 分位价差')],
    ['max', t('Largest gap', '最大价差')],
    ['grid', t('Custom', '自定义')],
  ] as const
  const showExample = (day: string, tick: number) => {
    setFilter('all')
    pick(day)
    setMode('grid')
    setTick(tick)
  }
  return (
    <section className="ps" aria-label={t('Price sensitivity study', '价差压力测试')}>
      <header className="ps-intro">
        <div className="spy-period">
          {r.start} – {r.end} · {t('Historical replay', '历史回放')}
        </div>
        <h2>{t('How many cents change a warning?', '相差几美分，预警就会变？')}</h2>
        <p>
          {t(
            `On ${rows.length} of ${r.screened.toLocaleString('en-US')} days, at least one fund scored 49.5–50.5%. Both had uninterrupted minutes on ${full.length} of those days.`,
            `${r.screened} 个交易日中，有 ${rows.length} 天至少一只 ETF 的分数落在 49.5%–50.5%。其中 ${full.length} 天两只 ETF 的分钟数据都完整。`,
          )}
        </p>
      </header>
      <div className="ps-sheet">
        <div className="ps-controls">
          <div role="group" aria-label={t('Price error', '价格误差')}>
            {modes.map(([k, label]) => (
              <button
                key={k}
                aria-pressed={mode === k}
                onClick={() => {
                  setFilter('all')
                  setMode(k)
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {mode !== 'grid' && (
            <select
              aria-label={t('Gap source', '价差来源')}
              value={source}
              onChange={(e) => {
                setFilter('all')
                setSource(e.target.value as Source)
              }}
            >
              <option value="y">{t('Yahoo reread', 'Yahoo 盘后修订')}</option>
              <option value="t">{t('Tencent vs Yahoo', '腾讯对照 Yahoo')}</option>
            </select>
          )}
          {(mode === 'p95' || mode === 'max') && (
            <select
              value={sign}
              aria-label={t('Price direction', '偏差方向')}
              onChange={(e) => {
                setFilter('all')
                setSign(e.target.value === '+' ? '+' : '-')
              }}
            >
              <option value="-">{t('Price too low', '持续偏低')}</option>
              <option value="+">{t('Price too high', '持续偏高')}</option>
            </select>
          )}
          {mode === 'grid' && (
            <label className="ps-slider">
              <input
                aria-label={t('Price offset in cents', '价差（美分）')}
                type="range"
                min={-r.limit}
                max={r.limit}
                step={0.1}
                value={tick / 10}
                onChange={(e) => {
                  setTick(Math.round(10 * Number(e.target.value)))
                  setFilter('all')
                }}
              />
              <b>{cents(tick / 10)}</b>
            </label>
          )}
        </div>
        <p className="ps-note">
          {measured(key)
            ? t(
                'Replay the Dec 15 gap at the same minute each day. Choose a fixed offset to test the daily close.',
                '把 12 月 15 日实际价差按美东同一分钟叠加，保留正负方向。切换固定偏差可测试收盘减仓。',
              )
            : t(
                'Apply one fixed offset to every minute and, separately, to the daily close. Only a held position can generate an exit.',
                '每分钟施加相同偏差，并单独扰动日线收盘价。只有当天持仓才计入减仓翻转。',
              )}
        </p>
        <div className="ps-pair" aria-live="polite">
          {funds.map((s) => {
            const stats = totals(rows, s),
              g = r.gaps[s][source]
            return (
              <article key={s} aria-label={s + t(' results', ' 汇总')}>
                <div className="ps-line">
                  <h3>{s}</h3>
                  <span>
                    {mode === 'path'
                      ? `P95 ${g.p95.toFixed(2)}¢  ·  ${t('Max', '最大')} ${g.max.toFixed(2)}¢`
                      : mode === 'grid'
                        ? cents(tick / 10)
                        : cents(g[mode] * (sign === '+' ? 1 : -1), 2)}
                  </span>
                </div>
                <div className="ps-stat">
                  <strong>
                    {stats.n - stats.counts.same}
                    <small> / {stats.n}</small>
                  </strong>
                  <span>
                    {t('days with a change to the first 5-minute alert', '天的首次五分钟确认有变')}
                  </span>
                </div>
                <div className="ps-counts">
                  {outcomes.map((k) => (
                    <span key={k}>
                      {title[k]}
                      <b>{stats.counts[k]}</b>
                    </span>
                  ))}
                </div>
                <div className="ps-line">
                  <span>{t('Any confirmation changed', '任一次确认有变')}</span>
                  <b>
                    {stats.any} {t('days', '天')}
                  </b>
                </div>
                <div className="ps-line">
                  <span>{t('50% flips', '跨过 50%')}</span>
                  <b>
                    {stats.flips} {t('min on', '分钟 ·')} {stats.flipDays} {t('days', '天')}
                  </b>
                </div>
                <div className="ps-line">
                  <span>{t('Exit decision changed', '收盘减仓翻转')}</span>
                  <b>
                    {stats.exits === null
                      ? t('No closing gap', '无可比收盘价差')
                      : stats.exits + ' / ' + stats.held + t(' held days', ' 个持仓日')}
                  </b>
                </div>
              </article>
            )
          })}
        </div>
      </div>
      <section className="ps-limits">
        <div className="ps-line">
          <h3>
            {t(
              'Smallest fixed gaps that changed an exit or first alert',
              '改变收盘减仓或首次预警的最小偏差',
            )}
          </h3>
          <span>
            {t(
              '±20¢ in 0.1¢ steps · Select an example',
              '±20 美分内逐档测试，每档 0.1 美分 · 点选案例',
            )}
          </span>
        </div>
        <div className="ps-matrix">
          <span />
          {effects.map((k) => (
            <span key={k}>{title[k]}</span>
          ))}
          {funds.map((s) => (
            <div key={s}>
              <b>{s}</b>
              {effects.map((k) => {
                const example = limits[s][k]
                return example ? (
                  <button
                    key={k}
                    aria-label={
                      s + ' ' + title[k] + ' ' + cents(example.tick / 10) + ' ' + example.day
                    }
                    aria-pressed={
                      mode === 'grid' && tick === example.tick && row?.day === example.day
                    }
                    onClick={() => showExample(example.day, example.tick)}
                  >
                    {cents(example.tick / 10)}
                  </button>
                ) : (
                  <span key={k}>—</span>
                )
              })}
            </div>
          ))}
        </div>
      </section>
      <section className="ps-sheet">
        <div className="ps-controls ps-picker">
          <h3>{t('First 5-minute alert · ET', '首次五分钟确认 · 美东时间')}</h3>
          <select
            aria-label={t('Filter sessions', '筛选日期')}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value)
              pick('')
            }}
          >
            <option value="all">{t('All dates', '全部日期')}</option>
            {funds.map((s) => (
              <option key={s} value={s}>
                {s} {t('near 50%', '接近 50%')} · {rows.filter((x) => near(x.p[s])).length}
              </option>
            ))}
            <option value="both">
              {t('Both near 50%', '两者均接近 50%')} ·{' '}
              {rows.filter((x) => funds.every((s) => near(x.p[s]))).length}
            </option>
            {outcomes.map((k) => (
              <option key={k} value={k}>
                {title[k]}
              </option>
            ))}
            <option value="any">{t('Any confirmation changed', '任一次确认改变')}</option>
            <option value="flip">{t('Minute flips', '盘中翻转')}</option>
            {!measured(key) && <option value="exit">{title.exit}</option>}
            <option value="gaps">{t('Incomplete dates', '有缺口的日期')}</option>
          </select>
          {row && (
            <a
              className="ps-link"
              href={'?priceDay=' + row.day + '&shock=' + encodeURIComponent(key) + '#lab-price'}
            >
              {t('Permalink', '案例链接')} ↗
            </a>
          )}
          {!!row && (
            <select
              aria-label={t('Historical session', '历史交易日')}
              value={row.day}
              onChange={(e) => pick(e.target.value)}
            >
              {selected.map((x) => (
                <option key={x.day} value={x.day}>
                  {x.day}
                  {!x.full ? t(' · gaps', ' · 有缺口') : ''}
                </option>
              ))}
            </select>
          )}
        </div>
        {row ? (
          <>
            <p className="ps-note">
              {!row.full && (
                <b>
                  {t(
                    'Incomplete day. Only observed runs shown, excluded from timing totals. ',
                    '此日有缺口，仅显示已观测片段，不计入预警汇总。',
                  )}
                </b>
              )}{' '}
              {t(
                'Base → test. Each cell is a minute. Six consecutive lows confirm once.',
                '原始 → 压力后。每格一分钟，连续六次低于 50% 才确认。',
              )}{' '}
              <span>
                {t(
                  '↓ Below 50%　· At or above　✓ Confirmed　Outline = flip　Blank = gap',
                  '↓ 低于 50%　· 达到或高于　✓ 确认　描边为翻转　空白为缺口',
                )}
              </span>
            </p>
            <CompareDay key={row.day + '-' + key} row={row} t={t} />
          </>
        ) : (
          <p className="ps-note">
            {t('No sessions match this filter.', '本情景下没有符合条件的日期。')}
          </p>
        )}
      </section>
      <footer>
        <p>
          {t(
            `Gaps measured on ${r.day} across 369 shared minutes per fund. Each day starts at ${timeET(first)} ET and ends before the bell. Missing data restart the ${wait}-minute clock. A price difference alone does not establish which source was correct.`,
            `价差取自 ${r.day} 每只 ETF 的 369 个共同评分分钟。每天从美东 ${timeET(first)} 开始，收盘前停止。漏一分钟就重新计时。价差本身无法证明哪一方报价有误。`,
          )}
        </p>
        <a href="#lab-open">{t('Five-session check', '五日验收')}</a> ·{' '}
        <a href="https://github.com/Chencharl/Trade_bo/blob/main/docs/STRATEGY_PRICE_STRESS.md">
          {t('Methods and limitations', '方法和局限')}
        </a>{' '}
        ·{' '}
        <a href="./research/price-stress.json" download>
          {t('Download results', '下载计算结果')}
        </a>
      </footer>
    </section>
  )
}

export default function PriceStress({ t }: { t: Text }) {
  const { data, error, retry } = usePublicSnapshot(loadStress, rank, fixed)
  if (!data)
    return error ? (
      <button onClick={retry}>{t('Retry price sensitivity study', '重新加载价差压力测试')}</button>
    ) : (
      <p role="status">{t('Loading price sensitivity…', '正在载入价差压力测试…')}</p>
    )
  return <Study t={t} r={data} />
}
