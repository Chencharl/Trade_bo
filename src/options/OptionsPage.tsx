import { useEffect, useRef, useState, useImperativeHandle, type Ref } from 'react'
import { Bell, BellOff, ChevronRight, Layers3, RefreshCw, ArrowUpRight, Info } from 'lucide-react'
import {
  et,
  fmt,
  names,
  noticeText,
  rank,
  status,
  ticket,
  title,
  type Board,
  type OptionRow,
  type Notice,
  type Row,
  type Side,
  type Watch,
} from './logic'
import { PriceChart, Mini } from './PriceChart'
import ChainPanel from './ChainPanel'
import './options.css'
import { PlanRows, ForwardStudy } from './ForwardStudy'

type Update = (body: object) => Promise<boolean>
const endpoint = '/api/options'
const local = location.hostname === '127.0.0.1'
function show(text: string, tag: string) {
  try {
    const n = new Notification('TradeBo · 期权观察', { body: text, tag })
    n.onclick = () => {
      window.focus()
      n.close()
    }
    return true
  } catch {
    return false
  }
}
function browserOn() {
  try {
    return (
      'Notification' in window &&
      Notification.permission === 'granted' &&
      localStorage.getItem('tradebo-option-notify') === 'yes'
    )
  } catch {
    return false
  }
}

function Notifications({
  b,
  update,
  choose,
}: {
  b: Board
  update: Update
  choose: (s: string) => void
}) {
  const [enabled, enable] = useState(browserOn),
    [message, setMessage] = useState('')
  async function toggle() {
    try {
      if (enabled) {
        localStorage.removeItem('tradebo-option-notify')
        enable(false)
        setMessage('')
        return
      }
      if (
        !('Notification' in window) ||
        (await Notification.requestPermission()) !== 'granted' ||
        !show('已开启浏览器通知 · 这是一条测试消息', 'test')
      )
        throw Error()
      localStorage.setItem('tradebo-option-notify', 'yes')
      enable(true)
      setMessage('已发送测试通知，请检查浏览器和系统权限。')
    } catch {
      setMessage('浏览器通知不可用。可在系统设置里允许通知，站内记录仍保留。')
    }
  }
  return (
    <section className="op-inbox" id="op-alerts">
      <div>
        <h2>
          <Bell size={17} /> 提醒中心
        </h2>
        <p>
          标的触发后重筛合约。同一候选每天提醒一次。三只前向标的自动复核退出。历史提醒请以当前页面复核，退出提醒优先。
        </p>
      </div>
      <div className="op-btns">
        <button aria-pressed={enabled} onClick={toggle}>
          {enabled ? '关闭网页通知' : '开启网页通知'}
        </button>
        {b.mac && (
          <button
            aria-pressed={b.preferences.desktop}
            onClick={() => update({ desktop: !b.preferences.desktop })}
          >
            {b.preferences.desktop ? '关闭 Mac 后台通知' : '开启 Mac 后台通知'}
          </button>
        )}
      </div>
      <p>
        网页通知需保留此页。Mac
        后台通知在关页后仍可运行，需电脑唤醒并允许脚本通知。两者同时开启可能重复。
      </p>
      {message && <p role="status">{message}</p>}
      <div className="op-log">
        {b.inbox.length === 0 ? (
          <p>还没有触发记录。开仓条件、退出条件和行情缺口会显示在这里。</p>
        ) : (
          b.inbox.slice(0, 15).map((m) => (
            <button key={m.id} onClick={() => choose(m.symbol)}>
              <time>{et(m.time)} ET</time>
              <span>{noticeText(m)}</span>
              <ChevronRight size={15} />
            </button>
          ))
        )}
      </div>
    </section>
  )
}

function WatchLine({ w, reason, update }: { w: Watch; reason: string | null; update: Update }) {
  return (
    <div className="op-watch">
      <b>
        {title(w.side)} · ${fmt(w.strike)} · {w.expiry}
      </b>
      <strong>
        {reason === 'expired'
          ? status.expired
          : reason
            ? status[reason] + '，请复核卖出平仓'
            : '跟踪退出条件'}
      </strong>
      <p>
        失效 ${fmt(w.stop)}　目标 ${fmt(w.target)}　时间复核 {w.reviewDay} 收盘前 30 分钟，或剩余 14
        天，以较早者为准。
      </p>
      <button onClick={() => update({ remove: w.symbol })}>移除退出提醒</button>
    </div>
  )
}

type LoadContract = (v: OptionRow) => void
function Contract({
  r,
  b,
  update,
  load,
}: {
  r: Row
  b: Board
  update: Update
  load: Ref<LoadContract>
}) {
  const [side, setSide] = useState<Side>(r.plan?.side ?? 'call')
  const [values, change] = useState<Record<string, string>>({ fee: '0' })
  const [alert, showAlert] = useState(false)
  const [warn, say] = useState('')
  const form = useRef<HTMLElement>(null)
  useImperativeHandle(load, () => (row: OptionRow) => {
    if (!r.plan?.side) return
    setSide(r.plan.side)
    change({
      fee: values.fee,
      budget: values.budget ?? '',
      expiry: row.expiry,
      strike: fmt(row.strike),
    })
    showAlert(false)
    say('')
    const parent = form.current?.closest('details')
    if (parent) parent.open = true
    form.current?.scrollIntoView({ block: 'center' })
    form.current?.querySelector<HTMLInputElement>('input[name=bid]')?.focus({ preventScroll: true })
  })
  const watch = b.preferences.watches[r.symbol]
  const ref = r.plan?.levels[side]
  const model = ticket(
    side,
    b.day,
    values.expiry ?? '',
    +values.strike,
    +values.bid,
    +values.ask,
    +values.budget,
    +values.fee,
  )
  const field = (k: string, name: string, placeholder = '', type = 'number') => (
    <label>
      {name}
      <input
        name={k}
        type={type}
        inputMode={type === 'number' ? 'decimal' : undefined}
        step={type === 'number' ? '0.01' : undefined}
        min={type === 'date' ? b.day : '0'}
        placeholder={placeholder}
        value={values[k] ?? ''}
        onChange={(e) => {
          change({ ...values, [k]: e.target.value })
          say('')
        }}
      />
    </label>
  )
  const start = () => {
    change({ ...values, stop: ref ? fmt(ref.stop) : '', target: ref ? fmt(ref.target) : '' })
    showAlert(true)
  }
  async function save() {
    if (
      !values.expiry ||
      !(+values.strike > 0) ||
      !(+values.stop > 0) ||
      !(+values.target > 0) ||
      (+values.target - +values.stop) * (side === 'call' ? 1 : -1) <= 0
    ) {
      say('请填写行权价、到期日及有效的失效位和目标位。')
      return
    }
    const success = await update({
      watch: {
        symbol: r.symbol,
        day: b.day,
        side,
        expiry: values.expiry,
        strike: +values.strike,
        stop: +values.stop,
        target: +values.target,
      },
    })
    if (success) {
      showAlert(false)
      say('')
    }
  }
  return (
    <section className="op-contract" ref={form}>
      <div className="op-flex">
        <h2>{r.symbol} 合约复核</h2>
        <div className="op-switch">
          {(['call', 'put'] as Side[]).map((k) => (
            <button
              key={k}
              aria-pressed={side === k}
              onClick={() => {
                if (side !== k) {
                  setSide(k)
                  change({ fee: values.fee })
                  showAlert(false)
                  say('')
                }
              }}
            >
              {title(k)}
            </button>
          ))}
        </div>
      </div>
      <p>请填券商当前买卖价，仅核算标准 100 股合约。此处手动核价不会更改期权链筛选结果。</p>
      <div className="op-fields">
        {field('expiry', '到期日', '', 'date')}
        {field('strike', '行权价 $')}
        {field('bid', '买价 Bid $')}
        {field('ask', '卖价 Ask $')}
        {field('budget', '单笔风险预算 $')}
        {field('fee', '每张开仓费 $')}
      </div>
      {model && values.fee !== '' ? (
        <>
          <div className="op-levels">
            <div>
              剩余天数<b>{model.dte} 天</b>
            </div>
            <div>
              一张支出<b>${fmt(model.cost)}</b>
            </div>
            <div>
              买卖价差<b>{fmt(model.spread * 100)}%</b>
            </div>
            <div>
              到期平衡点<b>{model.breakEven > 0 ? '$' + model.breakEven.toFixed(4) : '—'}</b>
            </div>
          </div>
          <p className="op-result">
            {model.reasons.length
              ? model.reasons.join(' · ')
              : '手填价差、天数和预算符合要求。仍需复核真实合约及流动性、波动率和事件风险。'}{' '}
            {r.plan?.side !== side
              ? '当前日线不支持这个方向。'
              : r.status !== 'review'
                ? '标的开仓条件尚未确认。'
                : ''}
          </p>
        </>
      ) : (
        <p className="op-blank">
          待核价 · 填完报价和预算后显示一张支出、价差及到期盈亏平衡点。买价须大于零且不高于卖价。
        </p>
      )}
      <small>
        按卖价买入，可能损失全部权利金及开仓费。未计平仓费、行权成本和税费。到期实值合约可能自动行权，请提前核对券商规则。
      </small>
      {!watch && !alert && (
        <button className="op-action" onClick={start}>
          <Bell size={15} /> 设置卖出平仓提醒
        </button>
      )}
      {alert && !watch && (
        <div className="op-edit">
          <b>{title(side)} · 仅跟踪退出条件</b>
          <p>
            核对上方到期日、行权价，按实际计划填写 ETF
            价格。保存后暂停该标的的开仓提醒，不记录任何成交。
          </p>
          <div className="op-fields">
            {field('stop', '失效位 $')}
            {field('target', '目标位 $')}
          </div>
          <p>最晚 {b.horizon[4]} 收盘前 30 分钟复核。剩余 14 天以内会提前提醒。</p>
          <div className="op-btns">
            <button className="op-action" onClick={save}>
              保存退出提醒
            </button>
            <button onClick={() => showAlert(false)}>取消</button>
          </div>
          {warn && <p role="alert">{warn}</p>}
        </div>
      )}
    </section>
  )
}

function Detail({ row: r, b, update }: { row: Row; b: Board; update: Update }) {
  const load = useRef<LoadContract>(null)
  const p = r.plan,
    w = b.preferences.watches[r.symbol],
    muted = b.preferences.muted.includes(r.symbol)
  const side = p?.side,
    level = p && side ? p.levels[side] : null
  const current = r.bar?.price ?? p?.close
  const bias = side === 'call' ? '上' : '下'
  return (
    <article className="op-detail" id="op-detail">
      <div className="op-flex">
        <div className="op-name">
          <h2>{r.symbol}</h2>
          <span>{names[r.symbol]}</span>
          {current != null && <b>${fmt(current)}</b>}
        </div>
        {!w && (
          <button
            className="op-mute"
            aria-pressed={!muted}
            onClick={() => update({ symbol: r.symbol, muted: !muted })}
          >
            {muted ? <BellOff size={14} /> : <Bell size={14} />}
            {muted ? '恢复站内跟踪' : '站内跟踪中'}
          </button>
        )}
      </div>
      <p className="op-meta">
        {r.bar
          ? '5 分钟收价 · ' + et(r.bar.at) + ' ET · 收到 ' + et(r.bar.received).slice(-8)
          : p
            ? b.asOf + ' 日线收价 · 快照 ' + et(p.loaded) + ' ET'
            : '暂无可核对价格'}{' '}
        · Yahoo Finance
      </p>
      {w && <WatchLine w={w} reason={r.exit} update={update} />}
      {p ? (
        <>
          {!w && (
            <div className={'op-thesis ' + r.status}>
              <strong>
                {!side
                  ? '方向不一致，暂时观望'
                  : r.status === 'review'
                    ? '标的已触发 · 复核 ' + title(side) + ' 合约'
                    : r.status === 'chase'
                      ? '已超出观察区间，不追价'
                      : title(side) + ' 观察 · 等待向' + bias + '突破'}
              </strong>
              <span>
                {level
                  ? '5 分钟收价观察区间 $' +
                    fmt(Math.min(level.trigger, level.limit)) +
                    ' – $' +
                    fmt(Math.max(level.trigger, level.limit)) +
                    '。'
                  : '收盘价、20 日与 50 日均线尚未同向排列。'}
                {level &&
                  current &&
                  ['waiting', 'watch'].includes(r.status) &&
                  '距触发还需' +
                    (side === 'put' ? '下跌 ' : '上涨 ') +
                    fmt(Math.abs(level.trigger / current - 1) * 100) +
                    '%。'}
              </span>
            </div>
          )}
          {['missing', 'unavailable', 'pending', 'settling'].includes(r.status) && (
            <p className="op-warn">{status[r.status]} · 暂停价格判断</p>
          )}
          <ChainPanel row={r} b={b} copy={(v) => load.current?.(v)} />
          <ForwardStudy key={r.symbol} b={b} symbol={r.symbol} />
          <PriceChart plan={p} watch={w} />
          <div className="op-facts">
            <span>50 日日线</span>
            <span>MA20　{fmt(p.ma20)}</span>
            <span>MA50　{fmt(p.ma50)}</span>
            <span>ATR14　{fmt(p.atr)}</span>
          </div>
          {level && side && !w && (
            <>
              <div className="op-levels">
                {[
                  ['触发位', level.trigger],
                  ['追价边界', level.limit],
                  ['失效位', level.stop],
                  ['目标位', level.target],
                ].map(([key, value]) => (
                  <div key={key}>
                    {key}
                    <b>${fmt(+value)}</b>
                  </div>
                ))}
              </div>
              <p className="op-explain">
                以上均为 ETF 价格。若持有 {title(side)}，5 分钟收价
                {side === 'call' ? '跌至失效位或升至目标位' : '升至失效位或跌至目标位'}
                时复核卖出平仓。
                {b.forward?.symbols.includes(r.symbol)
                  ? '前向样本自动跟踪。'
                  : '需单独保存退出提醒。'}
              </p>
            </>
          )}
        </>
      ) : (
        <>
          <p className="op-warn">没有连续 50 个交易日的有效数据，暂停开仓判断。</p>
          <ForwardStudy key={r.symbol} b={b} symbol={r.symbol} />
        </>
      )}
      <details className="op-optional" key={r.symbol + b.day}>
        <summary>可选 · 手动核价与自定义退出提醒</summary>
        <Contract load={load} r={r} b={b} update={update} />
      </details>
    </article>
  )
}

export default function OptionsPage() {
  const [board, set] = useState<Board>(),
    [selected, select] = useState(''),
    [fault, error] = useState(''),
    [down, offline] = useState(false),
    [toast, announce] = useState<Notice>()
  const seen = useRef<number | null>(null),
    request = useRef(0)
  async function read() {
    if (!local) return
    const id = ++request.current
    try {
      const result = await fetch(endpoint, {
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(6000),
      })
      const b: Board = await result.json()
      if (
        !result.ok ||
        b.version !== 'etf-option-watch-1' ||
        Math.abs(Date.now() - Date.parse(b.now)) > 30000
      )
        throw Error()
      if (id !== request.current) return
      const next = b.inbox.filter((n) => seen.current !== null && n.id > seen.current)
      if (next.length) {
        announce(next[0])
        if (browserOn())
          for (const e of next)
            if (Date.now() - Date.parse(e.time) < 90000) show(noticeText(e), 'tradebo-' + e.id)
      }
      seen.current = b.inbox[0]?.id ?? 0
      set(b)
      select((k) => k || [...b.funds].sort((x, y) => rank(x, b) - rank(y, b))[0].symbol)
      offline(false)
    } catch {
      if (id === request.current) offline(true)
    }
  }
  useEffect(() => {
    const old = document.title
    document.title = 'TradeBo · 期权波段计划'
    read()
    const timer = setInterval(read, 12000)
    document.addEventListener('visibilitychange', read)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
      document.title = old
    }
  }, [])
  async function update(payload: object) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-TradeBo': 'plan' },
        credentials: 'omit',
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(6000),
      })
      if (!res.ok) throw Error()
      error('')
      await read()
      return true
    } catch {
      error('保存失败，请检查交易日期、到期日、价格及本机服务状态。')
      return false
    }
  }
  function choose(s: string) {
    select(s)
    document.getElementById('op-detail')?.scrollIntoView({ block: 'start' })
  }
  const b = board,
    r = b?.funds.find((f) => f.symbol === selected)
  const paused =
    down || b?.failed || !!(b?.lastTick && Date.parse(b.now) - Date.parse(b.lastTick) > 75000)
  return (
    <div lang="zh-CN" className="atlas-app op">
      <header>
        <div>
          <a href="#lab" className="op-logo">
            <Layers3 size={26} />
            tradebo <span>/</span> 期权
          </a>
          <nav>
            <a href="#lab">
              Strategy Lab <ArrowUpRight size={15} />
            </a>
            <button onClick={() => document.getElementById('op-alerts')?.scrollIntoView()}>
              <Bell size={16} /> 提醒中心 {b?.inbox.filter((n) => n.day === b.day).length || ''}
            </button>
          </nav>
        </div>
      </header>
      <main>
        {!local ? (
          <div className="op-load">
            <h1>期权波段计划</h1>
            <p>计划和提醒只保存在自己的电脑上。请使用本机服务打开。</p>
            <a href="http://127.0.0.1:8786/#lab-options" rel="noreferrer">
              打开本机计划页 ↗
            </a>
          </div>
        ) : paused ? (
          <div className="op-load" role="alert">
            <h2>行情服务已断开，暂停判断</h2>
            <button onClick={read}>重新连接</button>
          </div>
        ) : !b || !r ? (
          <p role="status">正在读取本机计划…</p>
        ) : (
          <>
            <section className="op-heading">
              <div>
                <h1>期权波段计划</h1>
                <p>
                  {b.day} 美东交易日　·　
                  {b.phase === 'open'
                    ? '盘中监测'
                    : b.phase === 'settling'
                      ? '收盘核对中'
                      : '盘前计划'}
                  　·　只提醒，不下单
                </p>
              </div>
              <div className="op-time">
                <span>
                  {b.funds.filter((f) => f.plan).length} / {b.funds.length} 日线已核对
                </span>
                <button aria-label="刷新计划" onClick={read}>
                  <RefreshCw size={14} />
                  {et(b.now).slice(-8)} ET
                </button>
              </div>
            </section>
            {fault && (
              <p role="alert" className="op-warn">
                {fault}
              </p>
            )}
            {toast && toast.day === b.day && Date.parse(b.now) - Date.parse(toast.time) < 90000 && (
              <div role="status" className="op-toast">
                <button onClick={() => choose(toast.symbol)}>{noticeText(toast)}</button>
                <button onClick={() => announce(undefined)}>关闭</button>
              </div>
            )}
            <PlanRows b={b} selected={r.symbol} choose={choose} />
            <div className="op-layout">
              <aside>
                <div className="op-aside-title">
                  <b>观察列表</b>
                  <span>日涨跌 · 20 日走势</span>
                </div>
                <div className="op-tickers">
                  {[...b.funds]
                    .sort((x, y) => rank(x, b) - rank(y, b))
                    .map((f) => {
                      const w = b.preferences.watches[f.symbol],
                        p = f.plan
                      return (
                        <button
                          aria-pressed={selected === f.symbol}
                          key={f.symbol}
                          onClick={() => choose(f.symbol)}
                        >
                          <span>
                            <b>{f.symbol}</b>
                            <small>{names[f.symbol]}</small>
                          </span>
                          {p ? <Mini plan={p} /> : <span>—</span>}
                          <span>
                            <strong className={(p?.change ?? 0) >= 0 ? 'up' : 'down'}>
                              {p ? (p.change > 0 ? '+' : '') + fmt(p.change) + '%' : '—'}
                            </strong>
                            <small>
                              {f.exit
                                ? status[f.exit]
                                : w
                                  ? '退出跟踪'
                                  : p?.side
                                    ? title(p.side) +
                                      ' · ' +
                                      (f.chain
                                        ? f.chain.eligible
                                          ? (f.chain.mode === 'preview' ? '预筛 ' : '候选 ') +
                                            f.chain.eligible +
                                            ' 份'
                                          : f.chain.reason === 'filtered'
                                            ? '无合格'
                                            : '待核对'
                                        : status[f.status])
                                    : status[f.status]}
                            </small>
                          </span>
                        </button>
                      )
                    })}
                </div>
                <div className="op-foot">
                  日涨跌取 {b.asOf} 收盘数据。盘中每 5 分钟检查一次，开盘后第一个检查点为 09:35 ET。
                </div>
              </aside>
              <Detail row={r} b={b} update={update} />
            </div>
            <Notifications b={b} update={update} choose={choose} />
            <details className="op-method">
              <summary>
                <Info size={16} /> 观察规则与数据限制
              </summary>
              <p>
                上一交易日收盘价高于 20 日均线、20 日均线高于 50 日均线时观察 Call，反向排列时观察
                Put。触发位在近五日高低点外一美分。以 14
                日平均真实波幅为单位，突破后半个波幅内复核，反向一个波幅失效，同向两个波幅为目标。这些是待验证的研究规则。
              </p>
              <p>
                合约筛选只看距计划日 30–60 天、行权价距标的 5% 以内的标准合约。要求价差不超过中价的
                10%，成交量至少 10 张，持仓量至少 100 张，当日有成交，盘中最近成交不超过 20
                分钟。盘前按上个交易日复核。IV 不超过同方向、同到期日有效样本中位数的 1.25 倍，至少
                3 份样本。
              </p>
              <p>
                Delta 表示标的涨 1 美元时期权每股价格的近似变化。筛选绝对值 0.40–0.65，优先
                0.45–0.55，同档先看价差，再看每日时间损耗占中价的比例，上限 3%。Delta 和 Theta 以
                Yahoo 的 IV、零利率和零分红的欧式模型估算，未计提前行权，可能与券商不同。
              </p>
              <p>
                前向验证独立记录 XLE、XLF 和 IWM
                的每根符合条件的五分钟线。同一根线的同一候选只跟踪一次。静音只关闭提醒。归因按六种顺序重估标的、剩余时间和波动率，再取平均。两端各计半个价差。交易费和真实成交结果未知。
              </p>
              <p>
                5 分钟线在结束后 90
                秒内收到才纳入。仅在常规交易时段、收盘前监测，不判断两次采样之间的穿越。日线按本机首次读取时间固定，可能与既有前向账本的价格有差异。标的方向正确仍可能因时间价值损耗、波动率变化和价差导致期权亏损。
                <a
                  href="https://www.finra.org/investors/investing/investment-products/options"
                  target="_blank"
                  rel="noreferrer"
                >
                  期权风险说明 ↗
                </a>
              </p>
            </details>
          </>
        )}
      </main>
    </div>
  )
}
