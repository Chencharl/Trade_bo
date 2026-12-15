import { useCallback, useState } from 'react'
import { loadFundSnapshot, time, type SymbolName } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import { funds } from './sessionHealthData'
import { validRevision, revisionStats, changed, flip, type Revision } from './revisionData'
import type { Text } from './spyDaily'
import './revisions.css'

const rank = (v: Revision) => Math.min(...funds.map((s) => Date.parse(v.funds[s].retrieved)))
const hm = (x: string) => time(x).slice(11, 16)
const pct = (v: number | null) =>
  v === null
    ? '—'
    : v < 0.5 && (v * 100).toFixed(3) === '50.000'
      ? '<50.000%'
      : (v * 100).toFixed(3) + '%'
const usd = (v: number | null) => (v === null ? '—' : '$' + v.toFixed(4))

function Comparison({ v, s, t }: { v: Revision; s: SymbolName; t: Text }) {
  const [all, setAll] = useState(false)
  const f = v.funds[s]
  const st = revisionStats(f)
  const minute = (i: number) => hm(new Date(Date.parse(v.openAt) + i * 60000).toISOString())
  const rows = f.rows.filter((r) => all || changed(r) || r[2] === null)
  const priceCount = st.pairs ? st.changed + ' / ' + st.pairs : '—'
  return (
    <article aria-label={s + t(' price recheck', ' 价格复核')}>
      <div className="rv-head">
        <b>{s}</b>
        <small>
          {t('Rechecked', '复查于')} {hm(f.retrieved)} ET
        </small>
      </div>
      <p className={st.flags.length ? 'rv-impact' : ''}>
        {!st.scored ? (
          t('No paired scores yet', '暂无可比较的分数')
        ) : st.flags.length ? (
          <>
            {t('50% decision changed at ', '50% 判断改变于 ')}
            {st.flags.map((r) => minute(r[0])).join(' · ')}
          </>
        ) : (
          t(
            'No threshold flips across ' +
              st.scored +
              (st.scored === 1 ? ' scored minute' : ' scored minutes'),
            st.scored + ' 分钟可比，未改变 50% 判断',
          )
        )}
      </p>
      <div className="rv-line">
        <span>{t('Prices revised / paired', '价格有变化 / 已配对')}</span>
        <b>{priceCount}</b>
      </div>
      <div className="rv-line">
        <span>{t('Largest score change', '最大分数变化')}</span>
        <b>{st.max === null ? '—' : st.max.toFixed(4) + t(' pp', ' 个百分点')}</b>
      </div>
      <div className="rv-line">
        <span>{t('Immediate warnings', '立即预警')}</span>
        <b>{st.scored ? f.original[0].length + ' → ' + f.revised[0].length : '—'}</b>
      </div>
      <div className="rv-line">
        <span>{t('5-minute confirmations', '满 5 分钟确认')}</span>
        <b>{st.scored ? f.original[1].length + ' → ' + f.revised[1].length : '—'}</b>
      </div>
      {st.scored > 0 &&
        [0, 1].map(
          (i) =>
            JSON.stringify(f.original[i]) !== JSON.stringify(f.revised[i]) && (
              <small key={i} className="rv-impact">
                {i === 0 ? t('First lows', '首次跌破') : t('Confirmed', '确认时间')} ·{' '}
                {f.original[i].map(minute).join(', ') || '—'} →{' '}
                {f.revised[i].map(minute).join(', ') || '—'}
              </small>
            ),
        )}
      {f.rows.length > st.pairs && (
        <small>
          {t('No later price', '缺复查价')} · {f.rows.length - st.pairs}
        </small>
      )}
      <details>
        <summary>{t('Inspect minute prices and scores', '逐分钟核对价格和分数')}</summary>
        <label>
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          {t(' Include unchanged prices', ' 包含未变价格')}
        </label>
        <div className="rv-scroll" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th>ET</th>
                <th>{t('First read', '首次采到')}</th>
                <th>{t('Later read', '事后复查')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r[0]} className={flip(r) ? 'rv-impact' : ''}>
                  <th scope="row">
                    {minute(r[0])}
                    {flip(r) && <small>{t('Flipped', '翻转')}</small>}
                  </th>
                  <td>
                    {usd(r[1])}
                    <small>{pct(r[3])}</small>
                  </td>
                  <td>
                    {usd(r[2])}
                    <small>{pct(r[4])}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p>{t('No changes to show.', '没有变化记录。')}</p>}
        </div>
      </details>
    </article>
  )
}

export default function Revisions({ day, t }: { day: string; t: Text }) {
  const read = useCallback(
    (signal: AbortSignal) =>
      loadFundSnapshot<Revision>('revisions/' + day + '.json', signal, (r) =>
        validRevision(r, day),
      ),
    [day],
  )
  const { data: v, error, retry } = usePublicSnapshot(read, rank)
  return (
    <section className="rv" aria-label={t('Price revisions', '价格修订对照')}>
      <h3>{t('Did price revisions change the warning?', '修订价格会改变预警吗？')}</h3>
      <small>
        {day} ·{' '}
        {v
          ? (v.afterClose ? t('After-close check', '盘后复核') : t('Intraday check', '盘中复核')) +
            t(' through ', ' · 核至 ') +
            hm(v.through) +
            ' ET'
          : t('Waiting for comparable prices', '等待可比价格')}
      </small>
      {v && (
        <>
          <div className="rv-grid">
            {funds.map((s) => (
              <Comparison key={s} s={s} v={v} t={t} />
            ))}
          </div>
          <p>
            {t(
              'First reading → same feed at least 15 minutes later. Only matched scores count. A gap resets the timer. Rechecks never change live alerts or simulated orders.',
              '首次采价 → 至少 15 分钟后从同一来源复查。仅比较两次都有分数的分钟，缺一分钟重新计时。复查不会改写预警或模拟成交。',
            )}
          </p>
        </>
      )}
      {error && (
        <button type="button" onClick={retry}>
          {t('Recheck unavailable · Retry', '暂未取得复查数据 · 重试')}
        </button>
      )}
    </section>
  )
}
