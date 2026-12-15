import { useState } from 'react'
import { time, type SymbolName } from './forwardLedger'
import { comparePrints, type Print, type Revision } from './revisionData'
import type { Text } from './spyDaily'

const usd = (p: number | null) => (p === null ? '—' : '$' + p.toFixed(4))
const pct = (p: number | null) =>
  p === null
    ? '—'
    : p < 0.5 && (100 * p).toFixed(3) === '50.000'
      ? '<50.000%'
      : (100 * p).toFixed(3) + '%'
const hm = (s: string) => time(s).slice(11, 16)

export default function Prints({
  v,
  s,
  sip,
  provider,
  t,
}: {
  v: Revision
  s: SymbolName
  provider: string
  sip?: Revision
  t: Text
}) {
  const [all, setAll] = useState(false)
  const [selected, select] = useState<number>()
  const data = comparePrints(v.funds[s], sip?.funds[s])
  const { rows, scored, paths, flips, shifted, windows } = data
  const differingStarts = paths.some((p) => JSON.stringify(p.low) !== JSON.stringify(paths[0].low))
  const minute = (i: number) => hm(new Date(Date.parse(v.openAt) + i * 60000).toISOString())
  const focus = rows.find((r) => r[0] === selected) ?? data.focus
  const labels = [t('First read', '实时首价'), t('Recheck', '事后复查'), provider]
  const value = (r: Print, i: number) => (
    <>
      <span>{usd(r[i + 1])}</span>
      <small className={r[i + 4] !== null && r[i + 4]! < 0.5 ? 'rv-impact' : ''}>
        {pct(r[i + 4])}
      </small>
    </>
  )
  return (
    <article aria-label={s + t(' source comparison', ' 行情源对照')}>
      <div className="rv-head">
        <b>{s}</b>
        <small>
          {t('Comparable scores', '可比分数')} {scored} / {rows.filter((r) => r[4] !== null).length}
        </small>
      </div>
      <p className={flips.size ? 'rv-impact' : ''}>
        {!scored
          ? t('No comparable scores yet', '暂无共同评分分钟')
          : flips.size
            ? t('50% decision changed at ', '50% 判断改变于 ') +
              [...flips]
                .sort((a, b) => a - b)
                .map(minute)
                .join(' · ')
            : t(
                'No threshold flips across ' +
                  scored +
                  (scored === 1 ? ' scored minute' : ' scored minutes'),
                scored + ' 分钟可比，未改变 50% 判断',
              )}
      </p>
      <div className="rv-picker">
        <label>
          {t('Minute close', '分钟结束')} · ET{' '}
          <select
            aria-label={s + ' ' + t('minute', '分钟')}
            disabled={!focus}
            value={focus?.[0] ?? ''}
            onChange={(e) => select(Number(e.target.value))}
          >
            {rows.map(([m]) => (
              <option key={m} value={m}>
                {minute(m)}
                {shifted.has(m) ? ' · ' + t('5 min', '5 分钟') : flips.has(m) ? ' · 50%' : ''}
              </option>
            ))}
          </select>
        </label>
        {selected !== undefined && (
          <button onClick={() => select(undefined)}>{t('Reset', '重置')}</button>
        )}
      </div>
      <table className="rv-summary">
        <thead>
          <tr>
            <th scope="col">{t('Source', '来源')}</th>
            {labels.map((label) => (
              <th scope="col" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">
              {t('Price', '价格')}
              <small>{t('Score', '分数')}</small>
            </th>
            {labels.map((label, i) => (
              <td key={label}>{focus ? value(focus, i) : '—'}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">{t('Reduce if close?', '此刻收盘减仓？')}</th>
            {labels.map((label, i) => {
              const score = focus?.[4 + i]
              return (
                <td key={label} className={score != null && score < 0.5 ? 'rv-impact' : ''}>
                  {score == null ? '—' : score < 0.5 ? t('Yes', '是') : t('No', '否')}
                </td>
              )
            })}
          </tr>
          <tr>
            <th scope="row">{t('Gap ≥ 1¢¹', '价差 ≥ 1 美分¹')}</th>
            {labels.map((label, i) => (
              <td key={label}>{i && paths[i] && data.paired ? paths[i].centGaps : '—'}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">{t('Max gap¹', '最大价差¹')}</th>
            {labels.map((label, i) => (
              <td key={label}>{i ? usd(paths[i]?.max ?? null) : '—'}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">{t('Threshold flips¹', '判断翻转¹')}</th>
            {labels.map((label, i) => (
              <td key={label}>{i && paths[i] && scored ? paths[i].changes.length : '—'}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">{t('Low spells²', '跌破段数²')}</th>
            {labels.map((label, i) => (
              <td key={label}>{scored && paths[i] ? paths[i].low.length : '—'}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">{t('5 min²', '满 5 分钟²')}</th>
            {labels.map((label, i) => (
              <td key={label}>{windows && paths[i] ? paths[i].five.length : '—'}</td>
            ))}
          </tr>
        </tbody>
      </table>
      <div className={'rv-confirm' + (shifted.size ? ' rv-impact' : '')}>
        <b>
          {!windows
            ? t('No continuous five-minute window', '还没有完整的五分钟窗口')
            : shifted.size
              ? t('5-minute warning times differ', '5 分钟预警时间不同')
              : paths[0].five.length
                ? t('Same confirmations', '确认时间一致')
                : t('No confirmed warnings', '可比区间内均未确认预警')}
        </b>
        {!!(windows && paths.some((p) => p.five.length)) &&
          paths.map((p, i) => (
            <small key={i}>
              {labels[i]} · {p.five.map(minute).join(', ') || '—'}
            </small>
          ))}
      </div>
      <small>
        {t('Matched prices', '共同价格')} {data.paired}/{rows.length} ·{' '}
        {t('5 min windows', '完整 5 分钟窗口')} {windows}
      </small>
      {rows.some((r) => r[2] === null) && (
        <small>
          {t('No later price', '缺复查价')} · {rows.filter((r) => r[2] === null).length}
        </small>
      )}
      {sip && rows.some((r) => r[3] === null) && (
        <small>
          {t('No match', '缺匹配价') + ' · ' + provider} ·{' '}
          {rows.filter((r) => r[3] === null).length}
        </small>
      )}
      <details>
        <summary>{t('Inspect minute prices and scores', '逐分钟核对价格和分数')}</summary>
        {paths.map((p, i) => (
          <small className="rv-audit" key={i}>
            {labels[i]} · {t('Fetched', '采集')}{' '}
            {i === 0 ? t('live', '实时') : time((i === 1 ? v : sip!).funds[s].retrieved)}{' '}
            {i > 0 &&
              p.maxScore != null &&
              ' · ' +
                t('Max score gap ', '最大分差 ') +
                p.maxScore.toFixed(4) +
                t(' pp', ' 个百分点')}
            {differingStarts &&
              ' · ' + t('First lows ', '首次跌破 ') + (p.low.map(minute).join(', ') || '—')}
          </small>
        ))}
        <label>
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          {t(' Include unchanged prices', ' 包含未变价格')}
        </label>
        <div className="rv-scroll" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">ET</th>
                {labels.map((l) => (
                  <th key={l} scope="col">
                    {l}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows
                .filter(
                  (r) =>
                    all ||
                    shifted.has(r[0]) ||
                    flips.has(r[0]) ||
                    r[1] !== r[2] ||
                    (sip && r[1] !== r[3]),
                )
                .map((r) => (
                  <tr
                    key={r[0]}
                    className={flips.has(r[0]) || shifted.has(r[0]) ? 'rv-impact' : ''}
                  >
                    <th scope="row">
                      {minute(r[0])}
                      {flips.has(r[0]) && <small>{t('Flip', '翻转')}</small>}
                      {shifted.has(r[0]) && <small>{t('5 min', '5 分钟')}</small>}
                    </th>
                    {labels.map((l, i) => (
                      <td key={l}>{value(r, i)}</td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </article>
  )
}
