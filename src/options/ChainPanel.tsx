import { et, fmt, title, type Board, type Row, type OptionRow } from './logic'

const pct = (n: number) => fmt(100 * n) + '%'
const reject: Record<string, string> = {
  volume: '成交量不足或未知',
  oi: '持仓量不足或未知',
  spread: '价差过宽',
  trade: '近期成交不足',
  delta: '方向敏感度不符',
  theta: '时间损耗过高',
  thin: '缺少可比 IV',
  iv: '相对 IV 偏高',
}
const errors: Record<string, string> = {
  unavailable: '未读到期权链',
  incomplete: '部分到期日数据缺失',
  instrument: '标的资料不匹配',
  stale: '行情延迟或标的价格不一致',
  moved: '链上标的已离开观察区间',
  noExpiry: '没有 30–60 天到期的合约',
}
function compare(a: OptionRow, b: OptionRow | undefined) {
  if (!b) return '只有这一份通过筛选。'
  const band = (x: OptionRow) => Math.abs(x.delta) >= 0.45 && Math.abs(x.delta) <= 0.55
  if (band(a) !== band(b)) return '优先选择 |Delta| 在 0.45–0.55 的合约。'
  if (pct(a.spread) !== pct(b.spread)) return '同档中价差最窄，下一份为 ' + pct(b.spread) + '。'
  return '同档先比较未取整的价差，再比较每日损耗率和 Delta。'
}
export default function ChainPanel({
  row,
  b,
  copy,
}: {
  row: Row
  b: Board
  copy: (v: OptionRow) => void
}) {
  const c = row.chain,
    side = row.plan?.side
  if (
    !side ||
    !row.plan ||
    b.preferences.watches[row.symbol] ||
    b.preferences.muted.includes(row.symbol)
  )
    return null
  if (!c)
    return b.phase === 'upcoming' || row.status === 'review' ? (
      <p className="op-chain-pending">等待期权链更新 · 暂无可核对的合约</p>
    ) : null
  const preview = c.mode === 'preview',
    first = c.rows[0],
    chosen = first && !c.reason && c.eligible > 0
  const l = row.plan.levels[side],
    put = side === 'put'
  return (
    <section className="op-chain" aria-label="期权链筛选">
      <div className="op-flex op-chain-key">
        <b>{preview ? '盘前预筛 · 尚未触发' : '触发后重筛 · 待券商核价'}</b>
        <small>
          {c.reason && c.reason !== 'filtered'
            ? '暂不选合约'
            : c.expiries.length +
              ' 个到期日 · ' +
              c.count +
              ' 份 ' +
              title(side) +
              ' · ' +
              c.eligible +
              ' 份通过'}
        </small>
      </div>
      {chosen ? (
        <>
          <div className="op-flex">
            <h2>
              {first.expiry}　${fmt(first.strike)} {title(side)} <small>{first.dte} 天</small>
            </h2>
            <button onClick={() => copy(first)}>带入核价表 ↓</button>
          </div>
          <div className="op-chain-stats">
            <div>
              买 / 卖价
              <b>
                ${fmt(first.bid)} / {fmt(first.ask)}
              </b>
              <small>价差 {pct(first.spread)}</small>
            </div>
            <div>
              Delta 估算<b>{first.delta.toFixed(3)}</b>
              <small>
                标的{put ? '跌' : '涨'} $1 ≈ +${fmt(100 * Math.abs(first.delta))}/张
              </small>
            </div>
            <div>
              Theta 估算<b>−${fmt(-100 * first.theta)} / 天</b>
              <small>每张 · 中价的 {pct(first.decay)}</small>
            </div>
            <div>
              隐含波动率 IV<b>{pct(first.iv)}</b>
              <small>同期中位 {first.ivMedian === null ? '—' : pct(first.ivMedian)}</small>
            </div>
          </div>
          <p>
            成交 {first.volume} 张，持仓 {first.oi} 张。{compare(first, c.rows[1])}按卖价一张约 $
            {fmt(first.ask * 100)}，未计费。
            {preview ? '触发时重新取链，候选可能改变。' : '先核对最新买卖价和风险预算。'}
          </p>
          <p className="op-chain-exit">
            <b>若持有，复核卖出平仓</b>　{row.symbol} 五分钟收价 {put ? '≥' : '≤'} ${fmt(l.stop)}{' '}
            失效，{put ? '≤' : '≥'} ${fmt(l.target)} 达标。最晚{' '}
            {b.reviewAt ? et(b.reviewAt).slice(0, -3) + ' ET' : b.horizon[4] + ' 收盘前 30 分钟'}{' '}
            或距到期 14 天，以较早者为准。
            {b.forward?.symbols.includes(row.symbol) ? '触发选中后自动复核。' : '需另存退出提醒。'}
          </p>
        </>
      ) : (
        <>
          <h2>
            跳过 ·{' '}
            {c.reason === 'filtered' ? '没有合格合约' : (errors[c.reason ?? ''] ?? '数据不足')}
          </h2>
          {c.reason === 'filtered' && (
            <p>
              {!first
                ? '缺少有效的近平值双边报价或合约资料。'
                : first.spread > 0.1000000001
                  ? '有效近平值合约中最窄价差仍为 ' + pct(first.spread) + '，超过 10% 上限。'
                  : '下方按到期日列出未通过的合约，最多显示三份。'}
              {preview ? '触发后会重新检查。' : ''}
            </p>
          )}
        </>
      )}
      {!!first && (
        <details open={!chosen}>
          <summary>
            {chosen ? '比较候选与最近成交' : '查看未通过原因'} · 显示 {c.rows.length} 份
          </summary>
          {c.rows.map((x) => (
            <div key={x.occ} className="op-chain-line">
              <b>
                {x.expiry}　${fmt(x.strike)} {title(side)}
              </b>
              <span>
                买卖 ${fmt(x.bid)} / {fmt(x.ask)} · 价差 {pct(x.spread)}
              </span>
              <span>
                成交 {x.volume ?? '—'} · 持仓 {x.oi ?? '—'}
              </span>
              <small>
                Δ {x.delta.toFixed(3)}　Θ −${fmt(-x.theta * 100)}/张/天　IV {pct(x.iv)}
              </small>
              <small>最近成交 {x.lastTrade ? et(x.lastTrade) + ' ET' : '未知'}</small>
              {x.issues.length > 0 && <strong>{x.issues.map((v) => reject[v]).join(' · ')}</strong>}
            </div>
          ))}
        </details>
      )}
      <small>
        Yahoo Finance · 读取 {et(c.readAt)} ET
        {first ? ' · 首行标的 $' + fmt(first.spot) + '（' + et(first.spotAt) + ' ET）' : ''}
        。买卖报价无时间戳，可能延迟。{first ? '最近成交时间不代表报价时间。' : ''}
      </small>
    </section>
  )
}
