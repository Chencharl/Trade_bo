import spy from '../../research/spy-forward-seed.json'
import vti from '../../research/vti-forward-seed.json'
import protocol from '../../research/etf-minute-forward.json'
import { loadForwardLedger, time, type SymbolName, type ForwardReport } from './forwardLedger'
import { marks, type Pair, type Reread, type Revision, tencentVersion } from './revisionData'
import { funds } from './sessionHealthData'

type Model = { mean: number[]; scale: number[]; weights: number[][][]; bias: number[][] }
type Feed = {
  code: number
  data: Record<string, { data: { date: string; data: string[] }; qt: Record<string, string[]> }>
}
const hash = async (data: ArrayBuffer) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')

export function tencentPrices(body: Feed, s: SymbolName, v: Revision) {
  const key = 'us' + s,
    f = body.data[key],
    meta = f.qt[key]
  if (
    body.code !== 0 ||
    meta[2] !== s + '.AM' ||
    meta[35] !== 'USD' ||
    f.data.date !== v.day.replaceAll('-', '') ||
    !meta[30].startsWith(v.day + ' ') ||
    Number(meta[30].slice(11, 13)) > 23 ||
    Number(meta[30].slice(14, 16)) > 59 ||
    Number(meta[30].slice(17)) > 59 ||
    !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(meta[30])
  )
    throw Error('Source mismatch')
  const limit = (Date.parse(v.through) - Date.parse(v.openAt)) / 60000
  const result = new Map<number, number>()
  let prev = -1,
    volume = -1
  for (const line of f.data.data) {
    const parsed = /^(\d\d)(\d\d) (\d+(?:\.\d+)?) (\d+)$/.exec(line)
    if (!parsed) throw Error('Invalid minute')
    const [, hh, mm, price, total] = parsed
    const slot = Number(hh) * 60 + Number(mm) - 570,
      n = Number(total),
      p = Number(price)
    if (
      Number(mm) >= 60 ||
      slot <= prev ||
      slot > 390 ||
      !Number.isSafeInteger(n) ||
      n < volume ||
      !Number.isFinite(p) ||
      p <= 0
    )
      throw Error('Invalid price or volume')
    if (
      slot > 0 &&
      slot <= limit &&
      hh + ':' + mm <= meta[30].slice(11, 16) &&
      slot === prev + 1 &&
      volume >= 0 &&
      n > volume
    )
      result.set(slot, p)
    prev = slot
    volume = n
  }
  if (!result.size) throw Error('No completed minute')
  return result
}

// Reproduce scripts/etf_intraday.py::model_at_open without shipping credentials or new market data.
export function atOpen(ledger: ForwardReport, s: SymbolName, v: Revision, model: Model) {
  const seed = s === 'SPY' ? spy : vti
  const events = ledger.events
  const i = events.findIndex((e) => e.date === v.day && e.phase === 'open')
  const opening = events[i],
    prior = events[i - 1]
  if (
    i < 1 ||
    ledger.protocol.version !== s.toLowerCase() + '-forward-1' ||
    ledger.protocol.modelHash !== protocol.modelHash ||
    ledger.protocol.baseClose !== seed.anchor ||
    opening.phase !== 'open' ||
    prior.phase !== 'close' ||
    prior.nextOpenAt !== opening.marketAt ||
    Date.parse(opening.marketAt) !== Date.parse(v.openAt)
  )
    throw Error('No verified open')
  let last = Number(seed.history[0][1])
  const index = [1]
  const push = (close: number, div: number) => {
    index.push(index.at(-1)! * (1 + ((close + div) / last - 1)))
    last = close
  }
  for (const [, level] of seed.history.slice(1)) push(Number(level), 0)
  for (let j = 0; j < i; j += 2) {
    const a = events[j],
      b = events[j + 1]
    if (a.phase !== 'open' || b.phase !== 'close' || a.date !== b.date || b.date >= v.day)
      throw Error('Invalid opening history')
    push(b.level, a.distribution)
  }
  const op = Number(((opening.level * seed.anchor) / 100).toFixed(6))
  const gap = opening.level / prior.level - 1,
    div = opening.distribution / prior.level
  const history = index.slice(-20).map((x, j) => x / index[index.length - 21 + j] - 1)
  return (price: number) => {
    const r = price / op - 1,
      total = (1 + gap) * (1 + r) - 1 + div
    const recent = [...history, total],
      avg = recent.reduce((a, b) => a + b, 0) / 21
    const vol = Math.sqrt(recent.reduce((a, b) => a + (b - avg) ** 2, 0) / 20)
    const x = [
      ...[1, 5, 21, 63, 126].map((n) => (index.at(-1)! * (1 + total)) / index.at(-n)! - 1),
      vol,
      gap + div,
      r,
    ]
    let z = x.map((a, k) => (a - model.mean[k]) / model.scale[k])
    for (const [layer, w] of model.weights.entries()) {
      z = model.bias[layer].map((bias, col) => {
        const y = z.reduce((sum, val, k) => sum + val * w[k][col], 0) + bias
        return layer < 2 ? Math.max(y, 0) : y
      })
    }
    return 1 / (1 + Math.exp(-Math.max(-700, Math.min(700, z[0]))))
  }
}
export function rescore(
  f: Reread,
  prices: Map<number, number>,
  score: (p: number) => number,
  retrieved: string,
  digest: string,
): Reread {
  const rows = f.rows.map(([m, p, , x]): Pair => {
    const price = prices.get(m) ?? null
    if (x !== null && !(Math.abs(score(p) - x) <= 1e-12)) throw Error('Cannot reproduce live score')
    const y = x === null || price === null ? null : price === p ? x : score(price)
    return [m, p, price, x, y]
  })
  return { rows, retrieved, digest, original: marks(rows, 3), revised: marks(rows, 4) }
}
async function bytes(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(14000)]),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
  })
  if (!response.ok) throw Error('Source unavailable')
  const raw = await response.arrayBuffer()
  if (raw.byteLength > 131072) throw Error('Unexpected payload')
  return { payload: JSON.parse(new TextDecoder().decode(raw)), digest: await hash(raw) }
}
export async function keyless(v: Revision, signal: AbortSignal): Promise<Revision> {
  if (time(new Date().toISOString()).slice(0, 10) !== v.day) throw Error('Open an archived report')
  const { payload, digest } = await bytes('./research/spy-model.json', signal)
  if (digest !== protocol.modelHash) throw Error('Wrong model')
  const [SPY, VTI] = await Promise.all(
    funds.map(async (s) => {
      const ledger = await loadForwardLedger(signal, s)
      const score = atOpen(ledger, s, v, payload.model)
      const data = await bytes(
        'https://web.ifzq.gtimg.cn/appstock/app/usMinute/query?code=us' + s,
        signal,
      )
      return rescore(
        v.funds[s],
        tencentPrices(data.payload, s, v),
        score,
        new Date().toISOString(),
        data.digest,
      )
    }),
  )
  return { ...v, version: tencentVersion, funds: { SPY, VTI } }
}
