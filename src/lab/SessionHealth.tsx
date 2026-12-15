import { useEffect, useState } from 'react'
import { time } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import {
  dates,
  funds,
  plan,
  loadHealth,
  rankHealth,
  isComplete,
  type Review,
  type Statistics,
} from './sessionHealthData'
import type { Text } from './spyDaily'
import Revisions from './Revisions'
import './session-health.css'

const hm = (v: string) => time(v).slice(11, 16)
const stamp = (v: string | null) => (v ? time(v).slice(11, 19) : '—')
const months = (v: string, t: Text) => t('Dec ' + v.slice(8), '12 月 ' + v.slice(8) + ' 日')
const labels = {
  missing: ['Missing quotes', '行情缺口'],
  slow: ['Slow feed', '采集延迟'],
  lateOpen: ['Late opening receipt', '开盘回执迟到'],
  warningGap: ['Missed scores', '评分漏记'],
} as const
function Cell({ s, r, f, t }: { s: string; r: Review; f: Statistics; t: Text }) {
  const coverage = r.expected ? ((100 * f.timely) / r.expected).toFixed(1) + '%' : '—'
  return (
    <div className="sh-fund" role="group" aria-label={s + t(' session quality', ' 全日采集')}>
      <div className="sh-stats">
        <span>
          <strong>{coverage}</strong>
          <small>
            {f.timely} / {r.expected} {t('on time', '及时')}
          </small>
        </span>
        <span>
          <b>{f.median === null ? '—' : f.median + ' / ' + f.p95 + ' s'}</b>
          <small>{t('Delay · median / P95', '延迟 · 中位 / P95')}</small>
        </span>
        <span>
          <b>{r.expected ? (f.gap?.minutes ?? 0) + t(' min', ' 分钟') : '—'}</b>
          <small>{t('Longest gap', '最长漏采')}</small>
        </span>
      </div>
      <svg viewBox="0 0 390 7" preserveAspectRatio="none" aria-hidden="true">
        <rect width={r.expected} height="7" fill="#2f67b7" />
        {f.gaps.map(([x, n]) => (
          <rect key={x} x={x} width={n} height="7" fill="#b64a37" />
        ))}
      </svg>
      <span className="sh-range">
        {f.gap
          ? hm(f.gap.start) + '–' + hm(f.gap.end)
          : r.expected
            ? t('No gaps', '无漏采')
            : t('Awaiting first minute', '等待第一分钟')}
      </span>
      <small>
        {t('Open receipt', '开盘回执')} {stamp(f.receipt)}{' '}
        <span className="sh-scored">
          {t('Scored', '已评分')} {f.receipt ? f.scored + '/' + f.eligible : '—'}
        </span>
      </small>
      {f.flags.length > 0 && (
        <small className="sh-flag">
          {f.flags.map((k) => t(labels[k][0], labels[k][1])).join(' · ')}
        </small>
      )}
    </div>
  )
}

export default function SessionHealth({
  t,
  day,
  choose,
}: {
  t: Text
  day: string
  choose: (d: string) => void
}) {
  const snapshot = usePublicSnapshot(loadHealth, rankHealth, isComplete, 60000)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [])
  const local = time(new Date(now).toISOString())
  const days = snapshot.data?.days ?? {}
  const finals = plan.dates.filter((d) => days[d]?.final)
  const clean = finals.filter((d) => funds.every((s) => !days[d].funds[s].flags.length))
  return (
    <section className="sh" aria-label={t('Full session coverage', '全交易时段覆盖率')}>
      <header>
        <div>
          <span>{t('Phase 1 · Data quality', '第一阶段 · 数据可靠性')}</span>
          <h2>{t('Five sessions from the opening bell', '从开盘起，连续五日验收')}</h2>
        </div>
        <span>
          <b>
            {finals.length} / {plan.dates.length}
          </b>{' '}
          {t('reviewed', '已复盘')}
          {finals.length > 0 && (
            <>
              {' '}
              · {clean.length} {t('without alerts', '天无异常')}
            </>
          )}
        </span>
      </header>
      <p>
        {t(
          '09:30–16:00 ET · 390 minutes per fund. Prices count from the open. Scoring waits for the official receipt.',
          '美东 09:30–16:00，每只 ETF 每天 390 分钟。开盘就采价，正式回执到达后才评分。',
        )}
      </p>
      <div className="sh-key">
        <span>{t('On time', '及时')}</span>
        <span>{t('Missed', '漏采')}</span>
        <span>{t('Pending', '待核')}</span>
      </div>
      <div className="sh-head sh-grid">
        <span>{t('Session', '交易日')}</span>
        <b>SPY</b>
        <b>VTI</b>
      </div>
      {dates.map((d) => {
        const r = days[d]
        const past = local >= d + ' 16:15'
        const late =
          !r?.final &&
          (past || (local >= d + ' 09:42' && (!r || now - Date.parse(r.through) > 12 * 60000)))
        const state = late
          ? t('Update overdue', '更新逾期')
          : r?.final
            ? t('Reviewed', '已复盘')
            : r
              ? t('Through ', '已核至 ') + hm(r.through)
              : local < d + ' 09:30'
                ? t('Scheduled', '未开始')
                : t('Awaiting data', '等待数据')
        return (
          <div
            key={d}
            className={
              'sh-grid sh-row' + (r ? '' : ' sh-future') + (day === d ? ' sh-selected' : '')
            }
          >
            <div className="sh-day">
              {r ? (
                <button type="button" aria-pressed={day === d} onClick={() => choose(d)}>
                  {months(d, t)}
                </button>
              ) : (
                <b>{months(d, t)}</b>
              )}
              {d === plan.baseline && <small>{t('Reference only', '故障对照 · 不计入')}</small>}
              <small className={late ? 'sh-flag' : ''}>{state}</small>
            </div>
            {r
              ? funds.map((s) => <Cell key={s} s={s} r={r} f={r.funds[s]} t={t} />)
              : funds.map((s) => (
                  <span key={s} className="sh-wait">
                    —
                  </span>
                ))}
          </div>
        )
      })}
      {snapshot.error && (
        <button type="button" onClick={snapshot.retry}>
          {t('Reload session quality', '重新读取全日采集记录')}
        </button>
      )}
      {plan.dates.includes(day) && days[day] && <Revisions day={day} key={day} t={t} />}
      <p>
        <a href="#lab-price">
          {t('Replay these price gaps near the 50% cutoff', '用实测价差回放接近 50% 的历史交易日')}{' '}
          ↗
        </a>
      </p>
      <details>
        <summary>{t('How are delays and exceptions measured?', '如何计算延迟和异常？')}</summary>
        <p>
          {t(
            'Each minute has 60 seconds to arrive. Replays never fill a live gap. P95 is the delay at or below which 95% of timely prices arrived. A daily alert flags missing prices or eligible scores, a missing receipt at 10:00 ET, or P95 of at least 30 seconds.',
            '每分钟收盘后 60 秒内收到才算及时，补采不抵消缺口。P95 表示 95% 的及时行情在该延迟内到达。漏采、漏评、10:00 仍无开盘回执或 P95 达 30 秒，均标为异常。',
          )}
        </p>
        <a href="https://github.com/Chencharl/Trade_bo/blob/forward-data/session-health.json">
          {t('View audit data', '查看核查数据')} ↗
        </a>
      </details>
    </section>
  )
}
