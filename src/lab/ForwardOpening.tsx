import { useState } from 'react'
import { keys, openings, repo, time, type ForwardReport } from './forwardLedger'
import { money, names, signedPercent, type Text } from './spyDaily'

export default function ForwardOpening({ r, t }: { r: ForwardReport; t: Text }) {
  const [selected, setSelected] = useState('')
  const pairs = openings(r)
  const pair = pairs.find((p) => p.day === selected) ?? pairs[0]
  if (!pair) return null
  const { day, prior, open } = pair
  const price = open && (open.level * r.protocol.baseClose) / 100
  const gap = open && prior && open.level / prior.level - 1
  const labels = names(t)
  const titles = [
    t('Account', '账户'),
    t('Opening instruction', '开盘指令'),
    t('Simulated fill', '模拟成交'),
    t('Commission', '手续费'),
    t('Slippage', '滑点'),
  ]
  const missed = prior?.signal === null
  return (
    <section className="fw-section fw-execution" aria-labelledby="fw-open-title">
      <div className="fw-heading">
        <h2 id="fw-open-title">{t('Opening review', '开盘执行明细')}</h2>
        <label>
          {t('Opening session', '开盘交易日')}{' '}
          <select value={day} onChange={(event) => setSelected(event.target.value)}>
            {pairs.map((p) => (
              <option value={p.day} key={p.day}>
                {p.day}
                {!p.open ? t(' · Pending', ' · 待开盘价') : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className={'fw-decision' + (missed ? ' fw-miss' : '')}>
        {prior ? (
          <>
            <b>{prior.date}</b>{' '}
            {missed
              ? t(
                  'close signal missed. Both active accounts carry their prior positions.',
                  '收盘信号漏记。模型与趋势账户延续原仓位。',
                )
              : t(
                  'close signal recorded for this open.',
                  '收盘信号已按时记录，用于本次开盘。',
                )}{' '}
            {t('Logged', '记录于')}{' '}
            {prior.run ? (
              <a href={repo + '/actions/runs/' + prior.run}>{time(prior.recordedAt)}</a>
            ) : (
              time(prior.recordedAt)
            )}
          </>
        ) : (
          t('There is no prior close receipt for this opening.', '本次开盘没有对应的前一收盘记录。')
        )}
      </p>
      <div className="fw-market">
        {open && price !== undefined ? (
          <>
            <span>
              {t('SPY open', 'SPY 开盘价')} <b>{money(price)}</b>
              {gap !== undefined && (
                <>
                  {' '}
                  · {signedPercent(gap)} {t('from prior close', '较前收盘')}
                </>
              )}
            </span>
            <small>
              {t('Opening print recorded', '开盘价实际记录于')}{' '}
              {open.run ? (
                <a href={repo + '/actions/runs/' + open.run}>{time(open.recordedAt)}</a>
              ) : (
                time(open.recordedAt)
              )}
            </small>
          </>
        ) : (
          prior && (
            <>
              <span>
                {t('Scheduled open', '计划开盘时间')} <b>{time(prior.nextOpenAt)}</b>
              </span>
              <small>
                {t(
                  'Fills and costs appear after the opening print arrives.',
                  '取得开盘价后列出成交与费用。',
                )}
              </small>
            </>
          )
        )}
      </div>
      <div className="fw-scroll">
        <table>
          <thead>
            <tr>
              {titles.map((s) => (
                <th scope="col" key={s}>
                  {s}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => {
              const history = r.fills.filter((f) => f.rule === k && f.date < day)
              const last = history.at(-1)
              const held = Boolean(last && last.side !== 'sell')
              const target = k === 'market' ? 1 : prior?.signal?.targets[k]
              const instruction =
                target === undefined
                  ? held
                    ? t('Carry SPY', '延续持股')
                    : t('Carry cash', '延续现金')
                  : target
                    ? held
                      ? t('Keep SPY', '继续持股')
                      : t('Buy SPY', '买入 SPY')
                    : held
                      ? t('Sell SPY', '卖出 SPY')
                      : t('Keep cash', '保持现金')
              const fills = r.fills.filter((f) => f.rule === k && f.date === day)
              return (
                <tr key={k}>
                  <th scope="row">{labels[k]}</th>
                  <td data-label={titles[1]}>{instruction}</td>
                  <td data-label={titles[2]}>
                    {!open
                      ? t('Awaiting print', '等待开盘价')
                      : fills.length
                        ? fills.map((f, i) => (
                            <span key={i}>
                              {f.side === 'reinvest' ? t('Reinvest · ', '股息再投资 · ') : ''}
                              {f.shares.toFixed(4)} {t('shares at', '股 ×')} {money(f.fillPrice)}
                            </span>
                          ))
                        : t('No trade', '无成交')}
                  </td>
                  <td data-label={titles[3]}>
                    {open ? money(fills.reduce((n, f) => n + f.commission, 0)) : '—'}
                  </td>
                  <td data-label={titles[4]}>
                    {open ? money(fills.reduce((n, f) => n + f.slippage, 0)) : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
