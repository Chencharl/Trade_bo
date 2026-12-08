import { sessionPath, type Batch, type Reading } from './intradayHistory'
import { intradayStart, type IntradayBook, type IntradayClose } from './intradayData'
import type { Monitor } from './openingMonitorData'

export const waitStudyVersion = 'etf-warning-waits-1'
export const waits = [0, 5, 10, 15] as const
type Confirmation = Pick<Reading, 'at' | 'price' | 'pollAt' | 'pollPrice'>
export type WaitEpisode = {
  start: Confirmation
  recovery: number | null
  interrupted: boolean
  hits: (Confirmation | null)[]
}
export type WaitTape = {
  scores: number
  samples: number
  latest: number | null
  episodes: WaitEpisode[]
}
export type WaitDay = { day: string; tape: WaitTape; close: IntradayClose | null }

export function replayWaits(batches: Batch[]): WaitTape {
  const path = sessionPath(batches)
  const episodes: WaitEpisode[] = []
  for (let i = 0; i < path.crossings.length; i += 2) {
    const first = path.crossings[i],
      recovery = path.crossings[i + 1]
    const hits: (Confirmation | null)[] = waits.map(() => null)
    let since: number | null = null,
      next = 0
    for (let j = first.index; j < (recovery?.index ?? path.readings.length); j++) {
      const point = path.readings[j]
      if (point.split || point.score === null) since = null
      if (point.score === null) continue
      since ??= point.at
      // Only recorded low samples can confirm. A recovery at the deadline
      // belongs to the following crossing and cannot finish this timer.
      while (next < waits.length && point.at - since >= waits[next] * 60000) {
        hits[next++] = point
      }
    }
    episodes.push({
      start: first.point,
      recovery: recovery?.point.at ?? null,
      interrupted: recovery?.uncertain ?? path.broken,
      hits,
    })
  }
  return {
    scores: path.readings.filter((r) => r.score !== null).length,
    samples: path.readings.length,
    latest: path.readings.at(-1)?.at ?? null,
    episodes,
  }
}

export const isQuick = (e: WaitEpisode, i: number) =>
  !e.hits[i] && !e.interrupted && e.recovery !== null && e.recovery - e.start.at <= waits[i] * 60000

export function studyDays(
  book: IntradayBook,
  monitor: Monitor,
  through: string,
  archives: ReadonlyMap<string, WaitTape>,
): WaitDay[] {
  if (book.symbol !== monitor.symbol || book.modelHash !== monitor.modelHash)
    throw Error('Different source receipts')
  const dates = [...new Set([...Object.keys(book.days), ...Object.keys(monitor.days)])].sort()
  const days: WaitDay[] = []
  for (const day of dates) {
    if (day < intradayStart || day > through) continue
    const r = book.days[day],
      m = monitor.days[day]
    if (!r && !m?.opening && !m?.closing) continue
    if (
      r &&
      m &&
      (Date.parse(r.openAt) !== Date.parse(m.openAt) ||
        Date.parse(r.closeAt) !== Date.parse(m.closeAt))
    )
      throw Error('Session clock mismatch')
    let tape = r?.historyArchived ? archives.get(day) : replayWaits(r?.batches ?? [])
    if (!tape) throw Error('Missing archived session')
    const close = m?.closing ?? r?.closing ?? null
    const last = tape.episodes.at(-1)
    if (r && last && last.recovery === null && tape.latest !== null && close?.actual != null) {
      // The official close can settle a recovery retrospectively. Only a
      // pre-close quote could have triggered a notification during the session.
      const bell = Date.parse(r.closeAt)
      const settled = {
        ...last,
        recovery: close.actual >= 0.5 ? bell : null,
        interrupted: last.interrupted || bell - tape.latest > 60000,
      }
      tape = { ...tape, episodes: [...tape.episodes.slice(0, -1), settled] }
    }
    days.push({ day, tape, close })
  }
  return days
}

export function compareWaits(days: WaitDay[]) {
  const withScores = days.filter((d) => d.tape.scores > 0)
  const sales = days.filter((d) => d.close?.action === 'sell')
  const assessedSales = sales.filter((d) => d.tape.scores > 0)
  const episodes = days.flatMap((d) => d.tape.episodes)
  const rows = waits.map((minutes, i) => {
    let confirmed = 0,
      quick = 0,
      returnSum = 0,
      dollarSum = 0,
      unconfirmedGap = 0
    for (const e of episodes) {
      const hit = e.hits[i]
      if (hit) {
        confirmed++
        returnSum += hit.price / e.start.price - 1
        dollarSum += hit.price - e.start.price
      } else if (isQuick(e, i)) quick++
      else if (e.interrupted) unconfirmedGap++
    }
    const missed = assessedSales.filter((d) => !d.tape.episodes.some((e) => e.hits[i])).length
    return {
      minutes,
      confirmed,
      quick,
      unconfirmedGap,
      missed,
      meanReturn: confirmed ? returnSum / confirmed : null,
      meanDollars: confirmed ? dollarSum / confirmed : null,
    }
  })
  return {
    rows,
    episodes: episodes.length,
    scoredDays: withScores.length,
    noScores: days.length - withScores.length,
    scores: days.reduce((sum, d) => sum + d.tape.scores, 0),
    closed: days.filter((d) => d.close && d.close.action !== 'missed').length,
    missingCloses: days.filter((d) => d.close?.action === 'missed').length,
    pending: days.filter((d) => !d.close).length,
    sales: sales.length,
    assessedSales: assessedSales.length,
  }
}
