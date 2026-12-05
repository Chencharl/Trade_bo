import type { Text } from './spyDaily'
export const ledger =
  'https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/ledger.json'
export type SymbolName = 'SPY' | 'VTI'
export const vtiLedger = ledger.replace('ledger.json', 'vti.json')
export const repo = 'https://github.com/Chencharl/Trade_bo'
export const keys = ['model', 'trend', 'market'] as const
type Key = (typeof keys)[number]
type Timestamp = { date: string; marketAt: string; recordedAt: string; run: string | null }
type Signal = { targets: Record<Key, number>; probability: number }
type Event = Timestamp & { level: number } & (
    | { phase: 'close'; signal: Signal | null; nextOpenAt: string }
    | { phase: 'open'; distribution: number; payable?: string }
  )
export type Close = Extract<Event, { phase: 'close' }>
type Fill = Omit<Timestamp, 'run'> & {
  rule: Key
  side: 'buy' | 'sell' | 'reinvest'
  commission: number
  slippage: number
  fillPrice: number
  shares: number
  notional: number
}
type Account = { ending: number; net: number; fees: number; target: number }
export type Episode = {
  exit: string
  reentry: string | null
  through: string
  days: number
  avoided: number
  missed: number
  windows: Record<Key, { net: number; commission: number; slippage: number }>
}
export type ForwardReport = {
  protocol: {
    version: string
    symbol?: string
    threshold?: number
    firstSignal: string
    firstOpen: string
    reviewThrough: string
    baseClose: number
    capital: number
    feeBp: number
    slipBp: number
    modelHash: string
  }
  activation: null | { recordedAt: string; run: string | null }
  events: Event[]
  nextObservation: string
  accounts: Record<Key, Account>
  fills: Fill[]
  episodes: Episode[]
}
const et = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
export const time = (iso: string) => et.format(new Date(iso)) + ' ET'
export const position = (v: number, t: Text) => (v ? 'SPY' : t('Cash', '现金'))
const branchApi = 'https://api.github.com/repos/Chencharl/Trade_bo/git/ref/heads/forward-data'

async function read(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok) throw new Error('Public data unavailable')
  return response.json()
}

export async function loadSignalSnapshot<T>(
  etf: SymbolName,
  signal: AbortSignal,
  matches: (value: T) => boolean,
): Promise<T> {
  return loadFundSnapshot('signal-' + etf.toLowerCase() + '.json', signal, matches)
}

export async function loadFundSnapshot<T>(
  file: string,
  signal: AbortSignal,
  matches: (value: T) => boolean,
): Promise<T> {
  const url = ledger.replace('ledger.json', file)
  const rev = '?v=' + Math.floor(Date.now() / 60000)
  try {
    const value = await read(url + rev, signal)
    if (matches(value)) return value
  } catch (error) {
    if (signal.aborted) throw error
  }
  const ref = await read(branchApi + rev, signal)
  const sha = ref?.object?.sha
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha))
    throw Error('Missing evidence revision')
  const value = await read(url.replace('/forward-data/', '/' + sha + '/'), signal)
  if (!matches(value)) throw Error('Different closing receipt')
  return value
}

function readableEvent(e: Event) {
  if (
    !e ||
    !Number.isFinite(e.level) ||
    e.level <= 0 ||
    !Number.isFinite(Date.parse(e.marketAt)) ||
    !Number.isFinite(Date.parse(e.recordedAt)) ||
    e.date !== e.marketAt.slice(0, 10)
  )
    return false
  if (e.phase === 'open')
    return (
      Number.isFinite(e.distribution) &&
      e.distribution >= 0 &&
      (!e.distribution ||
        (typeof e.payable === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(e.payable) &&
          e.payable >= e.date))
    )
  if (e.phase !== 'close' || !Number.isFinite(Date.parse(e.nextOpenAt))) return false
  return (
    e.signal === null ||
    Boolean(
      e.signal &&
      Number.isFinite(e.signal.probability) &&
      e.signal.probability >= 0 &&
      e.signal.probability <= 1 &&
      keys.every((k) => [0, 1].includes(e.signal!.targets?.[k])),
    )
  )
}

async function reportAt(url: string, signal: AbortSignal, etf: SymbolName): Promise<ForwardReport> {
  const r = (await read(url, signal)) as ForwardReport
  if (
    r.protocol?.version !== etf.toLowerCase() + '-forward-1' ||
    (etf === 'VTI' &&
      (r.protocol.symbol !== 'VTI' ||
        r.protocol.firstSignal !== '2026-12-03' ||
        r.protocol.firstOpen !== '2026-12-04')) ||
    r.protocol.capital !== 10000 ||
    r.protocol.feeBp !== 1 ||
    r.protocol.slipBp !== 2 ||
    r.protocol.threshold !== 0.5 ||
    r.protocol.modelHash !== '782089554c0bc852fe2727b6e3ca17b006684456633df2f772cac27ce5f0d2ca' ||
    !Number.isFinite(r.protocol.baseClose) ||
    !Number.isFinite(Date.parse(r.nextObservation)) ||
    ![r.events, r.episodes, r.fills].every(Array.isArray) ||
    !r.events.every(readableEvent) ||
    !keys.every((k) => Number.isFinite(r.accounts?.[k]?.ending))
  )
    throw new Error('Invalid public ledger')
  return r
}

export async function loadForwardLedger(
  signal: AbortSignal,
  etf: SymbolName = 'SPY',
): Promise<ForwardReport> {
  const minute = Math.floor(Date.now() / 60000)
  let primary: ForwardReport | undefined
  try {
    const url = etf === 'SPY' ? ledger : vtiLedger
    primary = await reportAt(url + '?v=' + minute, signal, etf)
    if (Date.now() < Date.parse(primary.nextObservation) + 3 * 60000) return primary
  } catch (error) {
    if (signal.aborted) throw error
  }
  try {
    // A branch URL can stay cached after the receipt commit has been published.
    const ref = await read(branchApi + '?v=' + minute, signal)
    const sha = ref?.object?.sha
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha))
      throw new Error('Missing ledger revision')
    const canonical = await reportAt(
      'https://raw.githubusercontent.com/Chencharl/Trade_bo/' +
        sha +
        (etf === 'SPY' ? '/ledger.json' : '/vti.json'),
      signal,
      etf,
    )
    return primary && primary.events.length > canonical.events.length ? primary : canonical
  } catch (error) {
    if (primary && !signal.aborted) return primary
    throw error
  }
}

type Open = Extract<Event, { phase: 'open' }>
export type Opening = { day: string; prior?: Close; open?: Open }

export function openings(r: ForwardReport): Opening[] {
  const days = new Map<string, Opening>()
  for (const e of r.events) {
    const day = e.phase === 'close' ? e.nextOpenAt.slice(0, 10) : e.date
    if (day < r.protocol.firstOpen) continue
    const pair = days.get(day) ?? { day }
    if (e.phase === 'close') pair.prior = e
    else pair.open = e
    days.set(day, pair)
  }
  return Array.from(days.values()).reverse()
}
