import { useCallback } from 'react'
import { loadFundSnapshot, time, type SymbolName } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import { pct, type Text } from './spyDaily'
import type { IntradayClose } from './intradayData'

type Point = [at: string, price: number, score: number | null, receivedAt: string]
type Replay = {
  version: string
  symbol: SymbolName
  day: string
  openAt: string
  closeAt: string
  modelHash: string
  auditHash: string
  seedHash: string
  checkedThrough: string
  openingRecordedAt: string | null
  live: Point[]
  replay: Point[]
  comparison: {
    replayBelow: number
    beforeOpeningBelow: number
    extraFirstAlert: number | null
    earlierCandidateAt: string | null
  }
  closing: Omit<IntradayClose, 'agrees'> | null
}
const prob = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1
const scoreText = (n: number) => (n < 0.5 && pct(n) === '50.00%' ? '<50.00%' : pct(n))
const clock = (s: string) => time(s).slice(11, 19)
const hash = (s: string) => /^[a-f0-9]{64}$/.test(s)
const rank = (r: Replay) =>
  Date.parse(r.checkedThrough) * 4 + Number(!!r.closing) * 2 + Number(!!r.openingRecordedAt)
function valid(r: Replay, s: SymbolName, day: string) {
  try {
    const start = Date.parse(r.openAt),
      end = Date.parse(r.closeAt),
      through = Date.parse(r.checkedThrough)
    if (
      r.version !== 'etf-recovery-replay-1' ||
      r.symbol !== s ||
      r.day !== day ||
      r.openAt.slice(0, 10) !== day ||
      r.closeAt.slice(0, 10) !== day ||
      !(start < end && start <= through && through <= end) ||
      r.modelHash !== '782089554c0bc852fe2727b6e3ca17b006684456633df2f772cac27ce5f0d2ca' ||
      !hash(r.auditHash) ||
      !hash(r.seedHash)
    )
      return false
    const opening = r.openingRecordedAt === null ? null : Date.parse(r.openingRecordedAt)
    if (opening !== null && !(opening >= start)) return false
    for (const [points, recovered] of [
      [r.live, false],
      [r.replay, true],
    ] as const) {
      let last = -Infinity
      for (const [at, price, score, received] of points) {
        const t = Date.parse(at),
          got = Date.parse(received)
        if (!(
          start <= t &&
          t < end &&
          got >= t &&
          Number.isFinite(price) &&
          price > 0 &&
          t >= last
        ))
          return false
        if (recovered) {
          const offset = t - start - 120000
          if (
            t === last ||
            offset < 0 ||
            offset % 300000 !== 0 ||
            Math.min(t + 300000, end) > Math.min(got, through) ||
            (opening === null ? score !== null : !prob(score))
          )
            return false
        } else if (got >= end || got > through || !prob(score)) return false
        last = t
      }
    }
    const lows = r.replay.filter((p) => p[2] !== null && p[2] < 0.5)
    const eligible = lows.filter((p) => opening !== null && Date.parse(p[0]) >= opening)
    const live = r.live.find((p) => p[2] !== null && p[2] < 0.5)
    const c = r.comparison,
      close = r.closing
    return (
      c.replayBelow === lows.length &&
      c.beforeOpeningBelow === lows.length - eligible.length &&
      c.extraFirstAlert === (opening === null ? null : Number(eligible.length > 0 && !live)) &&
      c.earlierCandidateAt ===
        (eligible.length && live && Date.parse(eligible[0][0]) < Date.parse(live[0])
          ? eligible[0][0]
          : null) &&
      (close === null ||
        (Date.parse(close.recordedAt) >= end &&
          (close.action === 'missed'
            ? close.actual === null
            : prob(close.actual) &&
              (close.actual < 0.5 ? ['sell', 'cash'] : ['hold', 'buy']).includes(close.action))))
    )
  } catch {
    return false
  }
}
function useReplay(s: SymbolName, day: string) {
  const read = useCallback(
    (signal: AbortSignal) =>
      loadFundSnapshot<Replay>('replay/' + s.toLowerCase() + '/' + day + '.json', signal, (r) =>
        valid(r, s, day),
      ),
    [s, day],
  )
  return usePublicSnapshot(read, rank, undefined, 60000)
}

function ScorePlot({
  r,
  mode,
  bounds,
  t,
}: {
  r: Replay
  mode: 'live' | 'replay'
  bounds: number[]
  t: Text
}) {
  const pts = r[mode].filter((p): p is [string, number, number, string] => p[2] !== null)
  const min = pts.reduce<(typeof pts)[number] | undefined>(
    (a, p) => (!a || p[2] < a[2] ? p : a),
    undefined,
  )
  const start = Date.parse(r.openAt),
    duration = Date.parse(r.closeAt) - start
  const x = (s: string) => 34 + (180 * (Date.parse(s) - start)) / duration
  const y = (n: number) => 8 + (65 * (bounds[1] - n)) / (bounds[1] - bounds[0])
  const label = mode === 'live' ? t('Live scores', '实时分数') : t('Replay scores', '回放分数')
  return (
    <div className={'replay-series ' + mode}>
      <h5>{label}</h5>
      <p>
        {min ? (
          <>
            {t('Low', '最低')} <b>{scoreText(min[2])}</b> · {clock(min[0]).slice(0, 5)} ET
          </>
        ) : (
          t('No scored points', '无已评分采样点')
        )}
      </p>
      <svg
        viewBox="0 0 228 93"
        role="img"
        aria-label={r.symbol + ' ' + label + ' · ' + pts.length + t(' points', ' 个点')}
      >
        <line x1="34" x2="214" y1={y(0.5)} y2={y(0.5)} stroke="#8896a5" strokeDasharray="3 3" />
        <text x="30" y={y(0.5) + 3} textAnchor="end">
          50%
        </text>
        <text x="30" y={y(bounds[1]) + 3} textAnchor="end">
          {Math.round(bounds[1] * 100)}%
        </text>
        {pts.map(([at, , score], i) => (
          <ellipse key={i} cx={x(at)} cy={y(score)} rx={mode === 'replay' ? 0.8 : 0.4} ry="2.1">
            <title>
              {time(at)} · {scoreText(score)}
            </title>
          </ellipse>
        ))}
        <text x="34" y="89">
          {clock(r.openAt).slice(0, 5)}
        </text>
        <text x="214" y="89" textAnchor="end">
          {clock(r.closeAt).slice(0, 5)}
        </text>
      </svg>
      <small>
        {pts.length > 0
          ? pts.filter((p) => p[2] < 0.5).length +
            ' / ' +
            pts.length +
            t(' points below 50%', ' 个评分点低于 50%')
          : t('0 points scored', '已评分 0 点')}
      </small>
    </div>
  )
}

function Values({ r, t }: { r: Replay; t: Text }) {
  const times = new Map<number, { live: Point[]; replay: Point[] }>()
  for (const mode of ['live', 'replay'] as const)
    for (const p of r[mode]) {
      const at = Date.parse(p[0]),
        values = times.get(at) ?? { live: [], replay: [] }
      values[mode].push(p)
      times.set(at, values)
    }
  return (
    <details>
      <summary>{t('Inspect sampled scores', '核对逐点分数')}</summary>
      <div className="replay-values">
        <table>
          <thead>
            <tr>
              <th>ET</th>
              <th>{t('Live', '实时')}</th>
              <th>{t('Replay', '回放')}</th>
            </tr>
          </thead>
          <tbody>
            {[...times]
              .sort(([a], [b]) => a - b)
              .map(([at, values]) => (
                <tr key={at}>
                  <th scope="row">{clock(new Date(at).toISOString())}</th>
                  {(['live', 'replay'] as const).map((mode) => (
                    <td key={mode}>
                      {values[mode].map(([at, price, score, received], i) => (
                        <div key={i}>
                          {score === null ? '—' : scoreText(score)} · ${price.toFixed(2)}
                          <small>
                            {t('Received', '取得于')} {time(received)}
                          </small>
                          {mode === 'replay' &&
                            r.openingRecordedAt &&
                            Date.parse(at) < Date.parse(r.openingRecordedAt) && (
                              <small>{t('Before opening receipt', '当时尚无开盘回执')}</small>
                            )}
                        </div>
                      ))}
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function Fund({ r, t, bounds }: { r: Replay; t: Text; bounds: number[] }) {
  const close = r.closing,
    m = r.comparison
  const actions = {
    hold: t('Held', '持有'),
    cash: t('Stayed in cash', '继续空仓'),
    buy: t('Scheduled buy', '决定买回'),
    sell: t('Scheduled sale', '决定减仓'),
    missed: t('Receipt missed', '收盘信号漏记'),
  }
  const early = r.replay.filter(
    (p) => r.openingRecordedAt && Date.parse(p[0]) < Date.parse(r.openingRecordedAt),
  ).length
  return (
    <>
      <div className="replay-plots">
        {(['live', 'replay'] as const).map((mode) => (
          <ScorePlot key={mode} {...{ r, mode, t, bounds }} />
        ))}
      </div>
      <p className="replay-outcome">
        <strong>
          {t('Possible extra first alerts', '可能额外漏掉的首次提醒')} · {m.extraFirstAlert ?? '—'}
        </strong>
        <br />
        {t('Official close', '正式收盘')} ·{' '}
        {close ? (
          <>
            {actions[close.action]} {close.actual !== null && scoreText(close.actual)}{' '}
            <small>
              {t('Recorded', '记录于')} {time(close.recordedAt)}
            </small>
          </>
        ) : (
          t('Awaiting receipt', '等待回执')
        )}
      </p>
      {early > 0 && (
        <small>
          {t('Before the opening receipt', '开盘回执到达前')} · {early} / {r.replay.length}{' '}
          {t('replay points', '个回放点')} · {m.beforeOpeningBelow} {t('below 50%', '个低于 50%')}
        </small>
      )}
      {r.openingRecordedAt === null && (
        <small>
          {t('Replay scores await the verified opening.', '等待核验开盘价后才能回算。')}
        </small>
      )}
      {m.earlierCandidateAt && (
        <small>
          {t('Possible earlier warning', '可能更早提醒于')} {time(m.earlierCandidateAt)}
        </small>
      )}
      <Values r={r} t={t} />
    </>
  )
}

export default function RecoveryReplay({ day, t }: { day: string; t: Text }) {
  const spy = useReplay('SPY', day),
    vti = useReplay('VTI', day)
  const scores = [
    0.5,
    ...[spy.data, vti.data].flatMap((r) =>
      r ? [...r.live, ...r.replay].flatMap((p) => (p[2] === null ? [] : [p[2]])) : [],
    ),
  ]
  const bounds = [
    Math.max(0, Math.floor((Math.min(...scores) - 0.03) * 10) / 10),
    Math.min(1, Math.ceil((Math.max(...scores) + 0.03) * 10) / 10),
  ]
  return (
    <section
      className="sampling recovery-replay"
      aria-label={t('Recovered-price replay', '补采价回放')}
    >
      <div className="sampling-title">
        <h3>{t('Recovered-price replay', '补采价回放')}</h3>
        <span>{day} · ET</span>
      </div>
      <p>
        {t(
          'Each dot is one sampled score. The gaps have no readings.',
          '每个点是一笔评分，两点之间的分数未知。',
        )}
      </p>
      <div className="replay-funds">
        {[spy, vti].map((v, i) => (
          <article key={i} aria-label={(i ? 'VTI' : 'SPY') + t(' replay', ' 回放')}>
            <h4>{i ? 'VTI' : 'SPY'}</h4>
            {v.data && <Fund r={v.data} t={t} bounds={bounds} />}
            {v.error ? (
              <small>
                {t('Replay receipt unavailable.', '回放回执暂未读到。')}{' '}
                <button onClick={v.retry}>{t('Reload replay', '重载回放')}</button>
              </small>
            ) : (
              !v.data && <small>{t('Loading replay…', '正在读取回放…')}</small>
            )}
          </article>
        ))}
      </div>
      <small>
        {t(
          'Each ETF can alert once per session. An extra alert requires a replay score below 50% after the opening receipt and no recorded live breach that day.',
          '每只 ETF 每天只发一次首次提醒。开盘回执到达后有回放点低于 50%，且当天没有实时跌破记录，才计一次可能漏报。',
        )}
      </small>
    </section>
  )
}
