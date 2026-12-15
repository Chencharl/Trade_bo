import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { atOpen, keyless, tencentPrices, rescore } from '../src/lab/tencent'
import { type ForwardReport, type SymbolName } from '../src/lab/forwardLedger'
import {
  validReference,
  comparePrints,
  type Revision,
  type Reread,
  marks,
  type Pair,
} from '../src/lab/revisionData'
import protocol from '../research/etf-minute-forward.json'

const day = '2026-12-15',
  openAt = day + 'T14:30:00Z'
const through = day + 'T14:56:00Z'
const model = readFileSync('public/research/spy-model.json')
function ledger(s: SymbolName) {
  const first = s === 'SPY'
  const event = {
    marketAt: '2026-12-14T14:30:00Z',
    date: '2026-12-14',
    recordedAt: '2026-12-14T14:51:00Z',
    level: 100,
    distribution: 0,
  }
  return {
    protocol: {
      version: s.toLowerCase() + '-forward-1',
      symbol: s,
      firstSignal: first ? '2026-11-30' : '2026-12-03',
      firstOpen: first ? '2026-12-01' : '2026-12-04',
      capital: 10000,
      feeBp: 1,
      slipBp: 2,
      threshold: 0.5,
      baseClose: first ? 728.320007 : 364.51001,
      modelHash: protocol.modelHash,
    },
    events: [
      { ...event, phase: 'open' },
      {
        ...event,
        phase: 'close',
        signal: null,
        nextOpenAt: openAt,
        marketAt: '2026-12-14T21:00:00Z',
      },
      { ...event, phase: 'open', date: day, marketAt: openAt, recordedAt: day + 'T14:50:12Z' },
    ],
    accounts: Object.fromEntries(['model', 'market', 'trend'].map((k) => [k, { ending: 10000 }])),
    fills: [],
    episodes: [],
    nextObservation: day + 'T21:00:00Z',
  } as unknown as ForwardReport
}
function feed(s: SymbolName) {
  const meta = Array<string>(36).fill('')
  meta[2] = s + '.AM'
  meta[35] = 'USD'
  meta[30] = day + ' 09:56:17'
  const data = Array.from(
    { length: 28 },
    (_, i) => '09' + (i + 30) + ' ' + (s === 'SPY' ? 730 : 365) + '.00 ' + i * 10,
  )
  return {
    code: 0,
    data: { ['us' + s]: { data: { date: '20261215', data }, qt: { ['us' + s]: meta } } },
  }
}
const base = {
  version: 'etf-revisions-1',
  day,
  modelHash: protocol.modelHash,
  openAt,
  through,
  afterClose: false,
} as Revision
function series(s: SymbolName): Reread {
  const score = atOpen(ledger(s), s, base, JSON.parse(model.toString()).model)
  const p = s === 'SPY' ? 728 : 364
  const rows = Array.from({ length: 26 }, (_, i): Pair => [
    i + 1,
    p,
    p,
    i >= 20 ? score(p) : null,
    i >= 20 ? score(p) : null,
  ])
  return {
    rows,
    digest: 'd'.repeat(64),
    retrieved: day + 'T15:14:12Z',
    original: marks(rows, 3),
    revised: marks(rows, 4),
  }
}
test('both keyless feeds use completed minute ends, without any authentication or referrer', async (t) => {
  const v = { ...base, funds: { SPY: series('SPY'), VTI: series('VTI') } }
  const now = Date.parse(day + 'T15:35:00Z')
  t.mock.timers.enable({ apis: ['Date'], now })
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    if (input === './research/spy-model.json') return new Response(model)
    if (input.includes('githubusercontent.com'))
      return Response.json(ledger(input.includes('vti.json') ? 'VTI' : 'SPY'))
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.headers, undefined)
    assert.equal(options.redirect, 'error')
    assert.match(
      input,
      /^https:\/\/web\.ifzq\.gtimg\.cn\/appstock\/app\/usMinute\/query\?code=us(SPY|VTI)$/,
    )
    const s = input.slice(-3) as SymbolName
    seen.push(s)
    return Response.json(feed(s))
  })
  const ref = await keyless(v, new AbortController().signal)
  assert.ok(validReference(ref, v))
  assert.deepEqual(seen.sort(), ['SPY', 'VTI'])
  for (const s of ['SPY', 'VTI'] as const) {
    const f = ref.funds[s]
    assert.equal(f.rows[0][2], s === 'SPY' ? 730 : 365)
    assert.equal(f.rows[0][4], null)
    assert.equal(comparePrints(v.funds[s], f).windows, 1)
  }
})
test('no carrying prices over missing or zero-volume trades, bad clocks or a model disagreement', () => {
  const p = feed('SPY')
  const asset = p.data.usSPY
  asset.data.data[2] = '0932 730.00 10'
  asset.data.data.splice(6, 1)
  const m = tencentPrices(p, 'SPY', base)
  assert.deepEqual(
    [0, 2, 6, 7, 27].map((i) => m.has(i)),
    Array(5).fill(false),
  )
  assert.equal(m.get(26), 730)
  asset.qt.usSPY[2] = 'VTI.AM'
  assert.throws(() => tencentPrices(p, 'SPY', base))
  asset.qt.usSPY[2] = 'SPY.AM'
  asset.data.date = '20261214'
  assert.throws(() => tencentPrices(p, 'SPY', base))
  assert.throws(() => rescore(series('SPY'), m, () => 0, '', ''))
})
