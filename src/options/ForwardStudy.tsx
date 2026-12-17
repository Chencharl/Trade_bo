import { useState } from 'react'
import { ChevronRight, Download } from 'lucide-react'
import {
  type Board,
  type Row,
  type Observation,
  type Breakdown,
  et,
  fmt,
  title,
  status,
} from './logic'
import './forward.css'

const stamp = (at: string) => et(at).slice(0, -3)
const signed = (n: number) => (n < -0.005 ? '−' : n >= 0.005 ? '+' : '') + '$' + fmt(Math.abs(n))
const direction = (x: Observation) => (x.change ?? 0) * (x.side === 'put' ? -1 : 1)
const skip: Record<string, string> = {
  filtered: '合约均未通过',
  noExpiry: '没有合适到期日',
  pending: '正在取链',
  missing: '未采到期权链',
  stale: '行情延迟',
  moved: '标的已离开区间',
  incomplete: '期权链不完整',
  instrument: '标的不符',
}
const factors = [
  ['direction', '标的方向'],
  ['time', '时间损耗'],
  ['iv', 'IV 变化'],
  ['spread', '两端价差'],
  ['residual', '未解释'],
] as const

function instruction(r: Row) {
  if (r.exit) return '复核退出'
  if (r.status === 'review') return !r.chain ? '等报价' : r.chain.eligible ? '复核买入' : '跳过'
  if (r.status === 'chase') return '不追价'
  if (['watch', 'waiting'].includes(r.status)) return '等触发'
  return status[r.status]
}

export function PlanRows({
  b,
  selected,
  choose,
}: {
  b: Board
  selected: string
  choose: (s: string) => void
}) {
  const data = b.forward
  if (!data) return null
  const { coverage: c } = data
  return (
    <section className="op-plans" aria-label="三只 ETF 前向验证">
      <div className="op-flex">
        <h2>
          前向验证 <small>{data.start} 起 · 每 5 分钟</small>
        </h2>
        <small>
          {c ? c.day.slice(5) + ' 收价覆盖 · ' : '首个检查点 09:35 ET · '}
          {b.mac ? (b.preferences.desktop ? 'Mac 提醒已开' : 'Mac 提醒未开') : '站内提醒'}
        </small>
      </div>
      <div className="op-plan-row op-plan-label" aria-hidden="true">
        <span>标的 / 方向</span>
        <span>当前状态</span>
        <span>ETF 收价触发区间</span>
        <span>{b.phase === 'upcoming' ? '预筛合约 · 非买入信号' : '合约 · 待券商核价'}</span>
        <span>参考卖价 / 张</span>
        <span>ETF 失效 / 目标</span>
        <span>收价覆盖</span>
      </div>
      {data.symbols.map((s) => {
        const r = b.funds.find((f) => f.symbol === s)
        if (!r) return null
        const side = r.plan?.side,
          level = side && r.plan?.levels[side]
        const top = r.chain?.eligible ? r.chain.rows[0] : null
        const live = data.signals.filter((x) => x.symbol === s && x.initial && !x.ending)
        const watch = b.preferences.watches[s]
        const ended = data.signals
          .filter((x) => x.symbol === s && x.ending && x.ending.at.slice(0, 10) === b.day)
          .sort((a, b) => b.ending!.at.localeCompare(a.ending!.at))[0]
        return (
          <button
            key={s}
            className="op-plan-row"
            aria-pressed={selected === s}
            onClick={() => choose(s)}
          >
            <span>
              <b>{s}</b> {side ? title(side) : '—'}
            </span>
            <strong>
              {r.exit ? '复核退出' : watch ? '退出跟踪' : instruction(r)}
              {live.length > 0 && <small> · 跟踪 {live.length}</small>}
            </strong>
            <span>
              <small>ETF 触发</small>
              {level
                ? '$' +
                  fmt(Math.min(level.limit, level.trigger)) +
                  ' – ' +
                  fmt(Math.max(level.limit, level.trigger))
                : '—'}
            </span>
            <span>
              <small>{b.phase === 'upcoming' ? '盘前预筛' : '待核价'}</small>
              {top
                ? top.expiry + ' · $' + fmt(top.strike)
                : r.chain?.reason === 'filtered'
                  ? '无合格合约'
                  : r.chain?.reason
                    ? '数据不足'
                    : '—'}
            </span>
            <span>
              <small>参考卖价 / 张</small>
              {top ? '$' + fmt(top.ask * 100) : '—'}
            </span>
            <span>
              <small>失效 / 目标</small>
              {level ? '$' + fmt(level.stop) + ' / ' + fmt(level.target) : '—'}
            </span>
            <span>
              <small>收价覆盖</small>
              {c && c.due ? (c.seen[s] ?? 0) + ' / ' + c.due : '—'}
            </span>
            <ChevronRight size={15} />
            {ended?.initial && ended.ending && (
              <span className="op-ended">
                最近退出条件 · {stamp(ended.ending.at)} ET · {title(ended.side)}{' '}
                {ended.initial.expiry} ${fmt(ended.initial.strike)} · {status[ended.ending.reason]}{' '}
                · {ended.final ? '参考买价 $' + fmt(ended.final.bid) : '报价待核对'}
              </span>
            )}
          </button>
        )
      })}
      <p>
        五分钟收价进入区间后重筛。报价可能延迟，按标准 100 股合约估算，未计费。
        {b.reviewAt ? '本日新计划最晚 ' + stamp(b.reviewAt) + ' ET 复核退出。' : ''}
      </p>
    </section>
  )
}

function Impact({ d }: { d: Breakdown }) {
  const max = Math.max(0.01, ...factors.map(([k]) => Math.abs(d[k])))
  return (
    <div className="op-impact">
      {factors.map(([k, label]) => (
        <div key={k}>
          <span>{label}</span>
          <div aria-hidden="true">
            <i
              style={{
                width: (Math.abs(d[k]) / max) * 50 + '%',
                ...(d[k] < 0 ? { right: '50%' } : { left: '50%' }),
              }}
              className={d[k] < 0 ? 'loss' : ''}
            />
          </div>
          <b>{signed(d[k])}</b>
        </div>
      ))}
      <div className="op-impact-total">
        <strong>报价差</strong>
        <span>退出买价 − 触发卖价</span>
        <b>{signed(d.quoteChange)}</b>
      </div>
    </div>
  )
}
function Receipt({ x, now }: { x: Observation; now: string }) {
  const a = x.initial,
    z = x.final,
    end = x.ending,
    put = x.side === 'put'
  return (
    <div className="op-receipt">
      <p>
        {stamp(x.bar.at)} ET · {x.symbol} ${fmt(x.bar.price)} 触发 · {title(x.side)}{' '}
        {a && a.expiry + ' $' + fmt(a.strike)}
      </p>
      {a ? (
        <>
          <p>
            触发买 / 卖 ${fmt(a.bid)} / ${fmt(a.ask)} · IV {fmt(a.iv * 100)}% · 读取 {et(a.readAt)}{' '}
            ET
          </p>
          <p>
            失效 {put ? '≥' : '≤'} ${fmt(x.levels.stop)}　目标 {put ? '≤' : '≥'} $
            {fmt(x.levels.target)}　最晚 {stamp(x.deadline)} ET
          </p>
          {end ? (
            <>
              <p>
                {stamp(end.at)} ET · {status[end.reason]} ·{' '}
                {end.bar ? 'ETF $' + fmt(end.bar.price) : '缺 ETF 收价'}{' '}
                {x.change !== null &&
                  '（' +
                    fmt(x.change) +
                    '%）· ' +
                    (direction(x) > 0 ? '方向符合' : direction(x) < 0 ? '方向相反' : '持平')}
              </p>
              {end.gaps > 0 && (
                <p className="op-warn">
                  缺 {end.gaps} 个检查点，可能更早退出。此条不计入完整样本。
                </p>
              )}
              {z && x.parts ? (
                <>
                  <p>
                    退出买 / 卖 ${fmt(z.bid)} / ${fmt(z.ask)} · IV {fmt(z.iv * 100)}% · 读取{' '}
                    {et(z.readAt)} ET
                  </p>
                  <Impact d={x.parts} />
                  <small>
                    中价变动 {signed(x.parts.mid)} / 张。按两次链上标的价格、IV
                    与剩余时间重估，模型差异单列。报价无独立时间戳，不代表成交。
                  </small>
                </>
              ) : (
                <p>
                  {end.bar && Date.parse(now) - Date.parse(end.at) < 150000
                    ? '正在核对同一合约退出报价'
                    : '缺可核对的退出报价 · 影响金额未知'}
                </p>
              )}
            </>
          ) : (
            <p>持续跟踪同一份合约。达到退出条件时自动复核。</p>
          )}
        </>
      ) : (
        <>
          <p>{skip[x.reason ?? ''] ?? '期权链暂不可用'} · 未选合约，单独验证标的方向</p>
          {end && (
            <p>
              {stamp(end.at)} ET · {status[end.reason]} ·{' '}
              {x.change !== null
                ? 'ETF ' +
                  fmt(x.change) +
                  '% · ' +
                  (direction(x) > 0 ? '方向符合' : direction(x) < 0 ? '方向相反' : '持平')
                : '缺 ETF 收价'}
              {end.gaps > 0 ? ' · 缺 ' + end.gaps + ' 个检查点' : ''}
            </p>
          )}
        </>
      )}
      {x.snapshot && (
        <a
          href={'/api/options/evidence/' + x.snapshot}
          download={x.symbol + '-' + x.snapshot + '.json'}
        >
          <Download size={14} /> 触发时的期权链与规则
        </a>
      )}
    </div>
  )
}

export function ForwardStudy({ b, symbol }: { b: Board; symbol: string }) {
  const [index, setIndex] = useState<string>(''),
    [limit, setLimit] = useState(6)
  const data = b.forward
  if (!data?.symbols.includes(symbol)) return null
  const all = data.signals.filter((x) => x.symbol === symbol)
  const valid = all.filter((x) => x.parts && x.ending?.gaps === 0)
  const active = all.filter((x) => x.initial && !x.ending)
  const byBar = [...new Map(all.map((x) => [x.bar.at, x])).values()]
  const observed = byBar.filter((x) => x.change !== null && x.ending?.gaps === 0)
  const triggers = byBar.length
  const key = (x: Observation) => x.bar.at + '-' + x.id
  const latest = [...all].sort((a, b) =>
    (b.ending?.seenAt ?? b.bar.at).localeCompare(a.ending?.seenAt ?? a.bar.at),
  )
  const selected = latest.find((x) => key(x) === index) ?? latest[0]
  return (
    <section className="op-study" aria-label="触发与退出复盘">
      <div className="op-flex">
        <h2>触发与退出复盘</h2>
        <small>
          {triggers} 次触发　{active.length} 跟踪中　{valid.length} 完整
        </small>
      </div>
      {!all.length ? (
        <p>还没有记录。触发后自动存链并跟踪退出，无需填表。缺采时段无法判断。</p>
      ) : (
        <>
          {observed.length > 0 && (
            <p>
              标的方向符合 {observed.filter((x) => direction(x) > 0).length} / {observed.length}{' '}
              次，含未选合约的触发。
              {valid.length > 0 &&
                '退出买价高于触发卖价 ' +
                  valid.filter((x) => x.parts!.quoteChange > 0).length +
                  ' / ' +
                  valid.length +
                  ' 份。'}
              相邻信号可能重叠。
            </p>
          )}
          {valid.length > 1 && (
            <details className="op-means">
              <summary>完整合约平均影响 · 每张美元</summary>
              <Impact
                d={
                  Object.fromEntries(
                    Object.keys(valid[0].parts!).map((k) => [
                      k,
                      valid.reduce((sum, r) => sum + r.parts![k as keyof Breakdown], 0) /
                        valid.length,
                    ]),
                  ) as Breakdown
                }
              />
            </details>
          )}
          <div className="op-picks">
            {latest.slice(0, limit).map((x) => (
              <button
                key={key(x)}
                aria-pressed={key(x) === key(selected)}
                onClick={() => setIndex(key(x))}
              >
                <span>{stamp(x.bar.at)}</span>
                <span>
                  {x.initial
                    ? title(x.side) + ' $' + fmt(x.initial.strike)
                    : (skip[x.reason ?? ''] ?? '缺数据')}
                </span>
                <span>{x.ending ? status[x.ending.reason] : x.initial ? '跟踪中' : '—'}</span>
                <b>{x.parts ? signed(x.parts.quoteChange) : '—'}</b>
              </button>
            ))}
          </div>
          {limit < latest.length && (
            <button onClick={() => setLimit((n) => n + 12)}>更多记录</button>
          )}
          <Receipt x={selected} now={b.now} />
        </>
      )}
    </section>
  )
}
