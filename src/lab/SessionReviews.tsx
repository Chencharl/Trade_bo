import EquityHistory from './EquityHistory'
import { useCallback, useState } from 'react'
import { Review, dollars } from './LaunchRecap'
import { repo } from './forwardLedger'
import { progress, type Terms } from './launchReport'
import {
  loadIndex,
  loadWeek,
  archiveRoot,
  type Index,
  type Week,
  type WeekEntry,
} from './sessionReports'
import { names, type Text } from './spyDaily'
import { usePublicSnapshot } from './useForwardLedger'

const indexRank = (index: Index) => index.ready
const weekRank = (week: Week) => week.days.reduce((n, day) => n + progress(day), 0)
const immutable = () => true
type View = 'gap' | 'SPY' | 'VTI'
const fields = ['etf', 'position', 'cost', 'net'] as const
type Field = (typeof fields)[number]

function Weekly({
  w,
  date,
  choose,
  t,
}: {
  w: Week
  date: string
  choose: (d: string) => void
  t: Text
}) {
  const [rule, setRule] = useState<'model' | 'trend'>('model')
  const [view, setView] = useState<View>('gap')
  const [sort, setSort] = useState<Field | 'date'>('net')
  const labels = {
    etf: t('ETF move', '行情'),
    position: t('Position', '仓位'),
    cost: t('Costs', '成本'),
    net: t('Net gap', '净差额'),
  }
  const strategy = names(t)
  const rows = w.days.filter((d) => d.difference !== null)
  function contributions(accounts: Record<'model' | 'trend' | 'market', Terms>) {
    const selected = accounts[rule]
    if (view === 'gap') return selected
    const hold = accounts.market
    return {
      etf: selected.etf - hold.etf,
      position: selected.position - hold.position,
      cost: selected.cost - hold.cost,
      net: selected.vsHold,
    }
  }
  const ranked = rows.map((d) => ({
    date: d.tradeDay,
    values: contributions(view === 'gap' ? d.difference! : d.funds[view].close!.accounts),
  }))
  if (sort !== 'date') ranked.sort((a, b) => Math.abs(b.values[sort]) - Math.abs(a.values[sort]))
  const total = w.totals && contributions(w.totals[view])
  return (
    <section className="etf-score weekly-review" aria-labelledby="week-title">
      <div className="etf-head">
        <h3 id="week-title" tabIndex={-1}>
          {t('What drove the week’s gap?', '本周差额来自哪几天？')}
        </h3>
        <span>
          {t('Week of ', '周一 ')}
          {w.week} · {w.commonCloses.length}
          {t(' matched closes', ' 个共同收盘日')}
        </span>
      </div>
      {!total ? (
        <p role="status">
          {t(
            'The weekly total starts with the first date both funds have a closing receipt.',
            '两只 ETF 都收到同一天的收盘回执后，开始累计当周差额。',
          )}
        </p>
      ) : (
        <>
          <div className="review-filters">
            <label>
              {t('Strategy', '策略')}
              <select value={rule} onChange={(e) => setRule(e.target.value as typeof rule)}>
                {(['model', 'trend'] as const).map((k) => (
                  <option key={k} value={k}>
                    {strategy[k]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Compare', '对照')}
              <select value={view} onChange={(e) => setView(e.target.value as View)}>
                <option value="gap">{t('VTI minus SPY', 'VTI 减 SPY')}</option>
                {(['SPY', 'VTI'] as const).map((s) => (
                  <option key={s} value={s}>
                    {s}
                    {t(' vs holding', ' 策略减持有')}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Sort days by', '日期排序')}
              <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
                {(['net', 'etf', 'position', 'cost'] as const).map((k) => (
                  <option key={k} value={k}>
                    {labels[k]}
                    {t(' · largest impact first', ' · 按影响大小')}
                  </option>
                ))}
                <option value="date">{t('Date', '日期顺序')}</option>
              </select>
            </label>
          </div>
          <p className="etf-note">
            {view === 'gap'
              ? t(
                  'Positive dollars mean the VTI account earned more.',
                  '正数表示 VTI 账户多赚了相应金额。',
                )
              : t(
                  'Positive dollars mean the strategy beat holding the same ETF. Both sides share the same ETF move, so the gap comes from position and costs.',
                  '正数表示策略跑赢持有同一只 ETF。两边的基准行情相同，差额来自仓位和成本。',
                )}
          </p>
          <table aria-label={t('Weekly dollar contributions', '每周美元归因')}>
            <thead>
              <tr>
                <th scope="col">{t('Date (ET)', '日期（美东）')}</th>
                {fields.map((k) => (
                  <th key={k} scope="col">
                    {labels[k]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="week-total">
                <th scope="row">{t('Week total', '本周合计')}</th>
                {fields.map((k) => (
                  <td key={k}>{dollars(total[k])}</td>
                ))}
              </tr>
              {ranked.map((row) => (
                <tr key={row.date}>
                  <th scope="row">
                    <a
                      href={'?date=' + row.date + '#lab-etf-reviews'}
                      aria-current={date === row.date ? 'date' : undefined}
                      onClick={(e) => {
                        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
                          e.preventDefault()
                          choose(row.date)
                          document.getElementById('review-date')?.focus()
                        }
                      }}
                    >
                      {row.date.slice(5)}
                    </a>
                  </th>
                  {fields.map((k) => (
                    <td key={k}>{dollars(row.values[k])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  )
}

function WeekReview({
  entry,
  date,
  choose,
  t,
}: {
  entry: WeekEntry
  date: string
  choose: (d: string) => void
  t: Text
}) {
  // A new blob is published whenever another verified receipt arrives in this week.
  const read = useCallback((signal: AbortSignal) => loadWeek(entry, signal), [entry])
  const { data, error, retry } = usePublicSnapshot(read, weekRank, immutable)
  const day = data?.days.find((d) => d.tradeDay === date)
  return (
    <>
      {error && (
        <p role="alert">
          {data
            ? t(
                'Refresh failed. Showing the last verified week.',
                '更新失败，当前显示上次核对的周报。',
              )
            : t('Could not verify this week’s report.', '暂时无法核对此周复盘。')}{' '}
          <button onClick={retry}>{t('Retry', '重试')}</button>
        </p>
      )}
      {day && data ? (
        <>
          <Review r={day} t={t} daily />
          <Weekly w={data} date={date} choose={choose} t={t} />
        </>
      ) : (
        !error && <p role="status">{t('Loading session receipts…', '正在读取交易回执…')}</p>
      )}
    </>
  )
}

export default function SessionReviews({ t }: { t: Text }) {
  const { data, error, retry } = usePublicSnapshot(loadIndex, indexRank)
  const [picked, setPicked] = useState<string | null>(() =>
    new URLSearchParams(location.search).get('date'),
  )
  const known = picked && data?.weeks.some((w) => w.dates.includes(picked))
  const date = (known && picked) || data?.latest
  const entry = data?.weeks.find((w) => date && w.dates.includes(date))
  function choose(d: string) {
    setPicked(d)
    const url = new URL(location.href)
    url.searchParams.set('date', d)
    history.replaceState(null, '', url)
  }
  return (
    <div className="etf-pair launch-recap session-reviews">
      <header className="spy-intro">
        <div className="spy-period">{t('FORWARD TEST · EASTERN TIME', '前向测试 · 美东时间')}</div>
        <h2>{t('SPY / VTI daily review', 'SPY / VTI 每日复盘')}</h2>
        <p>
          {t(
            'Follow yesterday’s signal through today’s open and close. Each simulated account started with $10,000 on December 4, 2026.',
            '从上一交易日的收盘信号，看到今天开盘怎么交易、收盘比持有多赚或少赚多少。各模拟账户在 2026 年 12 月 4 日从 10,000 美元起步。',
          )}
        </p>
      </header>
      {error && (
        <p role="alert">
          {data
            ? t(
                'Archive refresh failed. Showing the last verified dates.',
                '日期列表更新失败，保留上次读取的交易日。',
              )
            : t('The review archive could not be loaded.', '暂时无法读取复盘档案。')}{' '}
          <button onClick={retry}>{t('Retry', '重试')}</button>
        </p>
      )}
      {entry && date && data ? (
        <>
          {data.pathBlob && (
            <EquityHistory
              blob={data.pathBlob}
              t={t}
              review={(day) => {
                choose(day)
                document.getElementById('review-date')?.focus()
              }}
            />
          )}
          <div className="review-filters review-dates">
            <label>
              {t('Week starting', '周一日期')}
              <select
                value={entry.week}
                onChange={(e) => {
                  const week = data.weeks.find((w) => w.week === e.target.value)!
                  choose(
                    week.dates.includes(data.latest)
                      ? data.latest
                      : week.dates[week.dates.length - 1],
                  )
                }}
              >
                {[...data.weeks].reverse().map((w) => (
                  <option key={w.week}>{w.week}</option>
                ))}
              </select>
            </label>
            <label>
              {t('Trading day', '交易日')}
              <select id="review-date" value={date} onChange={(e) => choose(e.target.value)}>
                {entry.dates.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="review-jump"
              onClick={() => {
                const target = document.getElementById('week-title')
                target?.focus()
                target?.scrollIntoView()
              }}
            >
              {t('Weekly breakdown', '查看当周归因')} ↓
            </button>
            {picked && !known && (
              <span role="status">
                {t(
                  'Requested date unavailable. Showing the latest session.',
                  '所选日期尚无记录，当前显示最近交易日。',
                )}
              </span>
            )}
          </div>
          <WeekReview key={entry.week} entry={entry} date={date} t={t} choose={choose} />
          <p className="etf-note">
            <a href={archiveRoot + entry.week + '.json'}>{t('Download week', '下载本周数据')}</a> ·{' '}
            <a href={repo + '/blob/main/docs/STRATEGY_ETF_FORWARD.md#daily-and-weekly-reviews'}>
              {t('Calculation', '计算口径')}
            </a>{' '}
            ·{' '}
            <a href={repo + '/actions/workflows/spy-forward.yml'}>
              {t('Scheduled updates', '定时更新')}
            </a>
          </p>
        </>
      ) : (
        !error && <p role="status">{t('Loading review dates…', '正在读取交易日…')}</p>
      )}
    </div>
  )
}
