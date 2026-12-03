import { keys, type SymbolName } from './forwardLedger'
import { symbols, validDay, type Recap, type Terms } from './launchReport'

type Rule = (typeof keys)[number]
type Accounts = Record<Rule, Terms>
export type WeekEntry = { week: string; blob: string; dates: string[] }
export type Index = {
  version: string
  weeks: WeekEntry[]
  latest: string
  ready: number
  pathBlob?: string
}
export type Week = {
  version: string
  week: string
  days: Recap[]
  commonCloses: string[]
  totals: Record<'gap' | SymbolName, Accounts> | null
}

const api = 'https://api.github.com/repos/Chencharl/Trade_bo/'
export const archiveRoot =
  'https://raw.githubusercontent.com/Chencharl/Trade_bo/forward-data/reviews/'
const dateKey = /^\d{4}-\d\d-\d\d$/
const ordered = (dates: string[]) =>
  dates.every((d, i) => dateKey.test(d) && (!i || d > dates[i - 1]))
function validIndex(index: Index) {
  return (
    index?.version === 'etf-review-index-1' &&
    (index.pathBlob === undefined || /^[0-9a-f]{40}$/.test(index.pathBlob)) &&
    Number.isSafeInteger(index.ready) &&
    index.ready >= 0 &&
    Array.isArray(index.weeks) &&
    ordered(index.weeks.map((w) => w.week)) &&
    index.weeks.every(
      (w) =>
        /^[0-9a-f]{40}$/.test(w.blob) &&
        Array.isArray(w.dates) &&
        w.dates.length > 0 &&
        ordered(w.dates) &&
        w.dates.every((d) => d >= w.week && Date.parse(d) - Date.parse(w.week) < 7 * 86400000),
    ) &&
    index.weeks.some((w) => w.dates.includes(index.latest))
  )
}

function validWeek(w: Week, entry: WeekEntry) {
  if (
    w?.version !== 'etf-week-1' ||
    w.week !== entry.week ||
    w.days.length !== entry.dates.length ||
    !w.days.every(
      (d, i) =>
        d.version === 'etf-session-1' &&
        d.capital === 10000 &&
        d.tradeDay === entry.dates[i] &&
        dateKey.test(d.signalDay) &&
        d.signalDay < d.tradeDay &&
        validDay(d) &&
        symbols.every(
          (s) =>
            !d.funds[s].open ||
            keys.every((k) => {
              const o = d.funds[s].open!.orders[k]
              return (
                Number.isFinite(o.heldShares) &&
                o.heldShares! >= 0 &&
                (o.shares ? ['buy', 'sell', 'reinvest'].includes(o.side!) : o.side === null)
              )
            }),
        ),
    )
  )
    return false
  const closed = w.days.filter((d) => d.difference).map((d) => d.tradeDay)
  if (JSON.stringify(closed) !== JSON.stringify(w.commonCloses)) return false
  if (!closed.length) return w.totals === null
  return (['gap', ...symbols] as const).every((view) =>
    keys.every((k) => {
      const v = w.totals?.[view]?.[k]
      return v && [v.etf, v.position, v.cost, v.net, v.vsHold].every(Number.isFinite)
    }),
  )
}

async function read<T>(urls: string[], signal: AbortSignal, decode: (text: string) => Promise<T>) {
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/vnd.github.raw+json' },
      })
      if (response.ok) return await decode(await response.text())
    } catch (error) {
      if (signal.aborted) throw error
    }
  }
  throw Error('Review unavailable')
}
export function loadIndex(signal: AbortSignal): Promise<Index> {
  const v = Math.floor(Date.now() / 60000)
  return read(
    [
      api + 'contents/reviews/index.json?ref=forward-data&v=' + v,
      archiveRoot + 'index.json?v=' + v,
    ],
    signal,
    async (text) => {
      const index = JSON.parse(text)
      if (!validIndex(index)) throw Error('Invalid review index')
      return index
    },
  )
}
export function readArchiveBlob<T>(
  blob: string,
  file: string,
  signal: AbortSignal,
  valid: (data: T) => boolean,
): Promise<T> {
  return read(
    [api + 'git/blobs/' + blob, archiveRoot + file + '?v=' + blob],
    signal,
    async (text) => {
      let data = JSON.parse(text)
      if (data.encoding === 'base64') {
        text = new TextDecoder().decode(Uint8Array.from(atob(data.content), (c) => c.charCodeAt(0)))
        data = JSON.parse(text)
      }
      const enc = new TextEncoder()
      const bytes = enc.encode(text)
      const header = enc.encode('blob ' + bytes.length + '\0')
      const object = new Uint8Array(header.length + bytes.length)
      object.set(header)
      object.set(bytes, header.length)
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', object))
      if (
        Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('') !== blob ||
        !valid(data)
      )
        throw Error('File differs from archive index')
      return data
    },
  )
}

export function loadWeek(entry: WeekEntry, signal: AbortSignal): Promise<Week> {
  return readArchiveBlob<Week>(entry.blob, entry.week + '.json', signal, (w) => validWeek(w, entry))
}
