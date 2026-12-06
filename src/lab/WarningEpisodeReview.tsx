import { time } from './forwardLedger'
import { pct, type Text } from './spyDaily'
import type { WarningEpisode } from './warningEpisodes'

const et = (at: number) => time(new Date(at).toISOString()).slice(11, 19)
const price = (n: number) => '$' + n.toFixed(2)
const signed = (n: number) => (n > 0 ? '+' : '') + pct(n)
function elapsed(ms: number, t: Text) {
  const sec = Math.round(ms / 1000)
  if (sec < 60) return sec + t(' s', ' 秒')
  const rest = sec % 60
  return Math.floor(sec / 60) + t(' min', ' 分') + (rest ? ' ' + rest + t(' s', ' 秒') : '')
}

type Props = {
  episodes: WarningEpisode[]
  selected?: WarningEpisode
  choose: (index: number) => void
  hasScores: boolean
  closeKnown: boolean
  t: Text
}
export default function WarningEpisodeReview({
  episodes,
  selected,
  choose,
  hasScores,
  closeKnown,
  t,
}: Props) {
  const titles = [
    t('Start (ET)', '开始（美东）'),
    t('Recovery (ET)', '回升（美东）'),
    t('Time to recover', '回升用时'),
    t('Price change', '区间涨跌'),
    t('Largest fall', '最多下跌'),
  ]
  return (
    <section className="episode-review" aria-label={t('Warning episodes', '逐段预警复盘')}>
      <h5>
        {t('Warning episodes', '逐段预警复盘')}
        {episodes.length > 0 && <span> · {episodes.length}</span>}
      </h5>
      {episodes.length === 0 ? (
        <p className="episode-empty">
          {hasScores
            ? t('No score below 50% in the saved samples.', '已保存的分数均未低于 50%。')
            : t('No scored intraday samples available.', '暂无可复盘的盘中分数。')}
        </p>
      ) : (
        <>
          <div className="episode-grid episode-head" aria-hidden="true">
            {titles.map((label) => (
              <span key={label}>{label}</span>
            ))}
          </div>
          <ol>
            {episodes.map((e) => {
              const recovery =
                e.recoveryAt !== null
                  ? et(e.recoveryAt)
                  : e.endsAtClose
                    ? t('Below at close', '收盘仍低')
                    : closeKnown
                      ? t('Unverified', '未核实')
                      : t('Pending', '待回升')
              const duration = e.duration === null ? '' : elapsed(e.duration, t)
              const values = [
                et(e.start.at),
                recovery,
                duration,
                e.net === null ? '—' : signed(e.net),
                pct(e.drop),
              ]
              return (
                <li key={e.index}>
                  <button
                    className="episode-grid"
                    type="button"
                    aria-pressed={e.index === selected?.index}
                    onClick={() => choose(e.index)}
                    aria-label={values
                      .map((v, i) => titles[i] + ' ' + (v || t('unknown', '未知')))
                      .join(', ')}
                  >
                    {values.map((v, i) => (
                      <span
                        key={titles[i]}
                        data-column={['start', 'recovery', 'duration', 'net', 'drop'][i]}
                      >
                        <small aria-hidden="true">{titles[i]}</small>
                        <span className="episode-value">{v}</span>
                      </span>
                    ))}
                  </button>
                </li>
              )
            })}
          </ol>
          {selected && (
            <div className="episode-detail" aria-live="polite">
              <div>
                <strong>{t('Start', '起点')}</strong> {price(selected.start.price)} ·{' '}
                <strong>{t('Sampled low', '观测最低')}</strong> {price(selected.low.price)} (
                {et(selected.low.at)} ET) · {t('Fall from start', '较起点下跌')}{' '}
                {price(selected.start.price - selected.low.price)}
              </div>
              <div>
                <strong>
                  {selected.endsAtClose
                    ? t('Official close', '正式收盘')
                    : selected.recoveryAt !== null
                      ? t('At recovery', '回升时')
                      : t('Last sample', '末次采样')}
                </strong>{' '}
                {selected.endPrice !== null ? price(selected.endPrice) : '—'} ({et(selected.endAt)}{' '}
                ET)
              </div>
              {selected.gap && (
                <small>
                  {t(
                    'Sampling gap. Recovery duration is unknown.',
                    '中间有采样空档，回升用时留空。',
                  )}
                </small>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
