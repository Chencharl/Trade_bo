import { useState } from 'react'
import { fmt, type Plan, type Watch } from './logic'

export function Mini({ plan }: { plan: Plan }) {
  const ys = plan.series.slice(-20).map((r) => r[4]),
    min = Math.min(...ys),
    max = Math.max(...ys)
  return (
    <svg className="op-mini" viewBox="0 0 66 26" aria-hidden>
      <polyline
        points={ys
          .map((v, i) => [2 + i * 3.25, 23 - (20 * (v - min)) / (max - min || 1)].join(','))
          .join(' ')}
        stroke={ys.at(-1)! >= ys[0] ? '#147566' : '#b65139'}
        fill="none"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function PriceChart({ plan: p, watch }: { plan: Plan; watch?: Watch }) {
  const [i, point] = useState<number | null>(null)
  const bars = p.series,
    candle = bars[i ?? bars.length - 1]
  const [date, o, h, l, c] = candle
  const level = p.side ? p.levels[p.side] : null
  const marks: [string, number, string][] = watch
    ? [
        ['失效', watch.stop, '#b34b35'],
        ['目标', watch.target, '#137063'],
      ]
    : level
      ? [
          ['触发', level.trigger, '#3459c9'],
          ['失效', level.stop, '#b34b35'],
          ['目标', level.target, '#137063'],
        ]
      : []
  const top = Math.max(...bars.map((v) => v[2])),
    low = Math.min(...bars.map((v) => v[3]))
  const visible = marks.filter((m) => m[1] <= top + p.atr * 3 && m[1] >= low - p.atr * 3)
  const max = Math.max(top, ...visible.map((m) => m[1])) + p.atr * 0.5,
    min = Math.min(low, ...visible.map((m) => m[1])) - p.atr * 0.5
  const y = (n: number) => 12 + (204 * (max - n)) / (max - min || 1)
  const labels = visible
    .map(([name, value, color]) => ({ name, value, color, where: y(value) }))
    .sort((a, b) => a.where - b.where)
  labels.forEach((v, i) => {
    if (i) v.where = Math.max(labels[i - 1].where + 22, v.where)
  })
  if (labels.length && labels.at(-1)!.where > 221) {
    const delta = labels.at(-1)!.where - 221
    labels.forEach((v) => (v.where -= delta))
  }
  const x = (idx: number) => 11 + idx * 12
  return (
    <div className="op-chart">
      <div className="op-ohlc">
        <b>{date.slice(5)}</b>
        <span>开 {fmt(o)}</span>
        <span>高 {fmt(h)}</span>
        <span>低 {fmt(l)}</span>
        <span>收 {fmt(c)}</span>
      </div>
      <svg
        viewBox="0 0 714 254"
        role="img"
        tabIndex={0}
        aria-label="50 个交易日日线图，可用左右键查看价格"
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault()
            point(Math.max(0, Math.min(49, (i ?? 49) + (e.key === 'ArrowLeft' ? -1 : 1))))
          }
          if (e.key === 'Escape') point(null)
        }}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          point(
            Math.max(
              0,
              Math.min(49, Math.round((((e.clientX - rect.left) * 714) / rect.width - 11) / 12)),
            ),
          )
        }}
        onPointerLeave={() => point(null)}
        onBlur={() => point(null)}
      >
        {[0, 1, 2, 3, 4].map((k) => {
          const value = max - ((max - min) * k) / 4
          return (
            <g key={k}>
              <line x1="1" x2="608" y1={y(value)} y2={y(value)} stroke="#e6ecf3" />
              {!labels.some((v) => Math.abs(v.where - y(value)) < 19) && (
                <text x="704" y={y(value) + 5} textAnchor="end" fill="#64758f">
                  {fmt(value)}
                </text>
              )}
            </g>
          )
        })}
        {i != null && (
          <line x1={x(i)} x2={x(i)} y1="3" y2="222" stroke="#9aaac1" strokeDasharray="4 3" />
        )}
        {bars.map(([dt, a, b, d, e], j) => {
          const color = e >= a ? '#208374' : '#bd6047'
          return (
            <g key={dt}>
              <line x1={x(j)} x2={x(j)} y1={y(b)} y2={y(d)} stroke={color} strokeWidth={1.25} />
              <rect
                x={x(j) - 3.6}
                width="7.2"
                y={Math.min(y(a), y(e))}
                height={Math.max(1.5, Math.abs(y(a) - y(e)))}
                fill={color}
              />
              {[1, 13, 25, 37, 48].includes(j) && (
                <text x={x(j)} y="246" textAnchor="middle" fill="#60738e">
                  {dt.slice(5)}
                </text>
              )}
            </g>
          )
        })}
        {labels.map((v) => (
          <g key={v.name}>
            <path
              d={'M0 ' + y(v.value) + ' H600 L615 ' + v.where}
              stroke={v.color}
              strokeDasharray="4 4"
              fill="none"
            />
            <rect x="615" width="98" height="20" rx="3" y={v.where - 10} fill={v.color} />
            <text x="664" y={v.where + 4.5} fill="white" textAnchor="middle">
              {v.name} {fmt(v.value)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}
