import { useEffect, useState } from 'react'
import { time, type SymbolName } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import type { Book } from './ForwardWarnings'
import type { Text } from './spyDaily'
import {
  crosses,
  instrument,
  localReading,
  rankArchive,
  readArchive,
  symbols,
  validPair,
  type Reading,
  type Pair,
} from './scoreBandData'
import './score-bands.css'

const hhmm = (at: string) => time(at).slice(11, 16)
const pct = (v: number) => {
  const rounded = (100 * v).toFixed(3)
  if (v !== 0.5 && rounded === '50.000') return v < 0.5 ? '<50.000%' : '>50.000%'
  return rounded + '%'
}
const span = (v: Pair) => pct(v[0]) + ' – ' + pct(v[1])
const changed = (series: string[][]) => series.some((path) => path.join() !== series[0].join())

function ReviewRows({ row, t }: { row: ReturnType<typeof instrument>; t: Text }) {
  const r = row.review
  if (!r) return null
  const { stress, yahoo, three, close: c } = r
  const bellFlip = c?.bell?.includes(false)
  const action = {
    sell: t('Reduce', '减仓'),
    hold: t('Hold', '持有'),
    buy: t('Buy back', '买回'),
    cash: t('Stay in cash', '保持空仓'),
    missed: t('Missed close', '漏记收盘'),
  }
  const list = (v: string[]) => v.map(hhmm).join(', ') || t('none', '无')
  const status = (paths: string[][] | null) =>
    !paths
      ? t('Insufficient data', '数据不足')
      : changed(paths)
        ? t('Changed', '有变化')
        : t('Unchanged', '无变化')
  return (
    <>
      <dl className="sb-outcome">
        <div>
          <dt>{t('5 min · price test', '5 分钟预警 · 区间测试')}</dt>
          <dd>
            {status(stress)}
            {stress && (
              <small>
                {stress[0].length
                  ? t('Covered minutes · ', '对齐分钟原始确认 · ') + list(stress[0])
                  : t('None on covered minutes', '对齐分钟原始分数未触发')}
              </small>
            )}
          </dd>
        </div>
        <div>
          <dt>{t('5 min · rechecks', '5 分钟预警 · 复核价')}</dt>
          <dd>
            Yahoo {status(yahoo)}
            <small>
              {t('All three readings', '三方')} · {status(three)}
            </small>
          </dd>
        </div>
        <div>
          <dt>{t('Official close', '正式收盘')}</dt>
          <dd>
            {!c ? (
              t('Receipt pending', '等待回执')
            ) : (
              <>
                {action[c.action]} {c.score !== null && pct(c.score)}
                {c.range && (
                  <small>
                    {crosses(c.range)
                      ? t('Decision could flip', '判断可能改变')
                      : t('Stable', '判断稳定')}{' '}
                    · {span(c.range)}
                  </small>
                )}
              </>
            )}
          </dd>
        </div>
      </dl>
      <details>
        <summary>{t('Confirmation times & coverage', '确认时刻与覆盖情况')}</summary>
        <p>
          {r.preview ? t('Same-day replay', '事后回放') : t('Live ranges', '实时区间')}{' '}
          {r.preview ? r.scored : r.covered}/{r.scored} {t('scored minutes', '个评分分钟')}
        </p>
        {r.outside && (
          <p>
            {t('Later scores outside the range', '复核分数超出区间')}
            <br />
            Yahoo {r.outside.yahoo?.join('/') ?? '—'} · {t('Tencent', '腾讯')}{' '}
            {r.outside.third?.join('/') ?? '—'}
          </p>
        )}
        {stress && (
          <p>
            {t('Lower edge', '分数下界')} {list(stress[1])} · {t('Upper edge', '分数上界')}{' '}
            {list(stress[2])}
          </p>
        )}
        {yahoo && (
          <p>
            Yahoo · {r.sample?.count} {t('matched minutes', '个对齐分钟')}
            <br />
            {t('First', '首报')} {list(yahoo[0])} · {t('Revised', '修订')} {list(yahoo[1])}
          </p>
        )}
        {three && (
          <p>
            {r.sample?.matched} {t('minutes in common', '个三方共同分钟')}
            <br />
            {t('First', '首报')} {list(three[0])} · {t('Revised', '修订')} {list(three[1])} ·{' '}
            {t('Tencent', '腾讯')} {list(three[2])}
          </p>
        )}
        {c?.score != null && (
          <p>
            {t('Bell minute vs official close', '末分钟对比正式收盘')} ·{' '}
            {!c.bell
              ? t('First price missing', '首报缺失')
              : bellFlip
                ? t('Different target', '目标仓位不同')
                : c.bell.includes(null)
                  ? t('Incomplete', '对照不全')
                  : t('Same target', '目标仓位一致')}
            {c.bell && (
              <>
                <br />
                {[t('First', '首报'), t('Revised', '修订'), t('Tencent', '腾讯')]
                  .map(
                    (name, i) =>
                      name +
                      ' ' +
                      (c.bell![i] === null
                        ? '—'
                        : c.bell![i]
                          ? t('same', '一致')
                          : t('changed', '改变')),
                  )
                  .join(' · ')}
              </>
            )}
          </p>
        )}
        {c && (
          <p>
            {t('Official receipt', '正式回执')} · {time(c.recordedAt)}
          </p>
        )}
      </details>
    </>
  )
}
function useLocal(day: string, live: boolean) {
  const [points, set] = useState<Partial<Record<SymbolName, Reading>> | null>(null)
  useEffect(() => {
    if (
      !live ||
      new URLSearchParams(location.search).get('local') !== '1' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
    )
      return
    const controller = new AbortController()
    let busy = false
    async function refresh() {
      if (busy) return
      busy = true
      try {
        const latest = await localReading(day, controller.signal)
        if (!controller.signal.aborted) set(latest)
      } catch {
        if (!controller.signal.aborted) set(null)
      } finally {
        busy = false
      }
    }
    void refresh()
    const id = setInterval(refresh, 15000)
    return () => {
      clearInterval(id)
      controller.abort()
    }
  }, [day, live])
  return live ? points : null
}

export default function ScoreBands({
  book,
  day,
  now,
  t,
}: {
  book: Book | null
  day: string
  now: number
  t: Text
}) {
  const archive = usePublicSnapshot(readArchive, rankArchive, undefined, 120000)
  const review = archive.data?.days[day]
  const today = time(new Date(now).toISOString()).slice(0, 10)
  const closed = !!(
    review ||
    book?.finished ||
    (book && Date.parse(book.closeAt) <= now) ||
    today > day
  )
  const local = useLocal(day, !closed && today === day)
  const rows = symbols.map((s) => instrument(s, day, book, review?.funds[s], local?.[s]))
  const values = rows.flatMap(({ reading: v }) =>
    v ? (v.pair && validPair(v.pair, v.score) ? v.pair : [v.score]) : [],
  )
  const low = Math.min(0.5, ...values),
    high = Math.max(0.5, ...values)
  const pad = Math.max(0.0001, (high - low) * 0.11)
  const pos = (x: number) => (100 * (x - low + pad)) / (high - low + 2 * pad)
  const preview = rows.some((r) => r.review?.preview)
  return (
    <section className="score-bands" aria-label={t('Signal stability', '信号稳定性')}>
      <header>
        <h2>{t('Can a price difference change the signal?', '几美分会改变减仓判断吗？')}</h2>
        <span>{day} · ET</span>
      </header>
      <p>
        {preview
          ? t(
              'First day · Ranges use this day’s later prices. No live range alerts were possible.',
              '首日回放 · 区间用了当天收盘后的复核价，当时未发送区间提醒。',
            )
          : closed
            ? t(
                'Last scored minute and official close are shown separately.',
                '最后一个评分分钟与正式收盘分别列出。',
              )
            : t(
                'Latest scored minute · Local feed updates each minute. Public batches usually arrive every five minutes.',
                '最新评分分钟 · 本机每分钟更新，公开页面通常每五分钟更新。',
              )}
      </p>
      <div className="sb-pair">
        {rows.map((row) => {
          const { reading: v, s, direct, review: r, crossings } = row
          const band = v?.pair && validPair(v.pair, v.score) ? v.pair : null
          const p = v?.profile
          const sensitive = band && crosses(band)
          const stale = v && !closed && now - Date.parse(v.at) > (direct ? 2 : 7) * 60000
          const distance = band
            ? Math.min(Math.abs(band[0] - 0.5), Math.abs(band[1] - 0.5)) * 100
            : 0
          const nearest = distance > 0 && distance < 0.0005 ? '<0.001' : distance.toFixed(3)
          const recent = crossings.at(-1)
          const issue = recent && book?.notices[s + '|band|' + recent]
          return (
            <article key={s} aria-label={s} className={sensitive ? 'sb-sensitive' : ''}>
              <header>
                <h3>{s}</h3>
                <span>
                  {v && (
                    <>
                      {stale
                        ? t('Stale', '已过期')
                        : closed
                          ? t('Last score', '末笔评分')
                          : direct
                            ? t('Local', '本机')
                            : t('Published', '公开批次')}{' '}
                      · {hhmm(v.at)} ET
                    </>
                  )}
                </span>
              </header>
              {v ? (
                <>
                  <div className="sb-value">
                    <strong>{pct(v.score)}</strong>
                    <b>
                      {!band
                        ? t('Range unavailable', '区间缺失')
                        : sensitive
                          ? t('Could flip at 50%', '跨过 50% · 不稳定')
                          : band[0] >= 0.5
                            ? t('Stable · invested', '稳定 · 持股')
                            : t('Stable · cash', '稳定 · 空仓')}
                    </b>
                  </div>
                  <div className="sb-range">
                    {band ? span(band) : '—'} {p && <span> · ±{(100 * p.radius).toFixed(2)}¢</span>}
                  </div>
                  <div className="sb-rail" aria-hidden="true">
                    <i style={{ left: pos(0.5) + '%' }}>50%</i>
                    {band && (
                      <span
                        style={{
                          left: pos(band[0]) + '%',
                          width: pos(band[1]) - pos(band[0]) + '%',
                        }}
                      />
                    )}
                    <b style={{ left: pos(v.score) + '%' }} />
                  </div>
                  <div className="sb-space">
                    {!band
                      ? t('No verified range for this minute.', '该分钟没有可核验区间。')
                      : sensitive
                        ? t('Both position targets are possible.', '价格误差可能改变目标仓位。')
                        : band[0] === 0.5
                          ? t('Lower edge equals 50%', '下界正好是 50%')
                          : band[0] >= 0.5
                            ? t('Lower edge above 50% by ', '下界比 50% 高 ') +
                              nearest +
                              t(' pp', ' 个百分点')
                            : t('Upper edge below 50% by ', '上界比 50% 低 ') +
                              nearest +
                              t(' pp', ' 个百分点')}
                  </div>
                  {p && (
                    <small>
                      {p.dates.length}/5 {t('sessions', '天')} · {p.count}{' '}
                      {t('Yahoo pairs', '对 Yahoo 报价')} · {p.matched}{' '}
                      {t('Tencent matches', '个腾讯对照')}
                    </small>
                  )}
                  {recent && (
                    <details className="sb-events">
                      <summary>
                        {t('Crossings', '跨线时段')} {crossings.length} · {hhmm(recent)} ET ·{' '}
                        {issue ? t('Alert sent', '已提醒') : t('Delivery unverified', '待核对送达')}
                      </summary>
                      {crossings.map((at) => {
                        const notice = book?.notices[s + '|band|' + at]
                        return (
                          <p key={at}>
                            {hhmm(at)} ET ·{' '}
                            {notice ? (
                              <a
                                href={
                                  'https://github.com/Chencharl/Trade_bo/issues/' + notice.number
                                }
                              >
                                {t('GitHub alert', 'GitHub 提醒')} #{notice.number}
                              </a>
                            ) : (
                              t('No receipt', '暂无回执')
                            )}
                          </p>
                        )
                      })}
                    </details>
                  )}
                  {r && !r.preview && !recent && r.covered > 0 && (
                    <small>{t('No crossings in covered minutes', '有区间的分钟均未跨线')}</small>
                  )}
                </>
              ) : (
                <p>
                  {closed
                    ? t('No verified minute score available.', '暂无可核验的分钟分数。')
                    : t(
                        'Waiting for the opening receipt and a timely minute close.',
                        '等待开盘回执和按时到达的分钟收盘价。',
                      )}
                </p>
              )}
              <ReviewRows row={row} t={t} />
            </article>
          )
        })}
      </div>
      {closed && !review && (
        <p>
          {archive.error
            ? t('Review unavailable.', '复核记录暂不可用。')
            : t('After-close review pending.', '等待盘后复核。')}
        </p>
      )}
      <details className="sb-method">
        <summary>{t('How the range and alerts work', '区间与提醒怎么算')}</summary>
        <p>
          {t(
            'Each ETF uses the largest daily 95th percentile of absolute price gaps from earlier reviewed sessions in the five-day test. We vary only the last price and rescore. The range measures price sensitivity, not forecast accuracy.',
            '每只 ETF 单独取五日测试中此前各日已复核的绝对价差第 95 百分位数，取其中最大值。只改变最后一笔价格重算分数。区间衡量报价敏感性，不能代表预测准确率。',
          )}
        </p>
        <p>
          {t(
            'A range that reaches both sides of the rule triggers one GitHub alert per continuous run. Below 50% means cash. Exactly 50% means invested. The five-minute rule still needs six consecutive low closes. Gaps reset the clock. Only the official close sets the next paper order.',
            '区间同时包含低于 50% 和不低于 50% 的分数时，每个连续时段提醒一次。低于 50% 为空仓，等于或高于 50% 为持股。五分钟预警仍需连续六次低分，漏采重新计时。只有正式收盘决定次日模拟交易。',
          )}
        </p>
        <p>
          {t(
            'After the close we compare confirmation times on matching minutes. The two range edges are stress scenarios. The official decision is tested separately at the recorded close.',
            '收盘后按共同分钟比较预警确认时间。上下界是压力测试情景。正式判断单独用收盘回执复核。',
          )}
        </p>
      </details>
    </section>
  )
}
