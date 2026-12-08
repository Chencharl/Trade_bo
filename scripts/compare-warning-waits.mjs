// Run the same replay as Strategy Lab from an immutable forward-data Git commit.
import { execFileSync } from 'node:child_process'
import { validIntradayBook } from '../src/lab/intradayData.ts'
import { validMonitor } from '../src/lab/openingMonitorData.ts'
import { validArchive } from '../src/lab/intradayHistory.ts'
import { compareWaits, replayWaits, studyDays, waitStudyVersion } from '../src/lab/warningWaits.ts'

const [ref = 'origin/forward-data', through] = process.argv.slice(2)
if (through && !/^\d{4}-\d{2}-\d{2}$/.test(through)) throw Error('Expected YYYY-MM-DD')
const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const commit = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim()
const read = (file) => JSON.parse(git('show', commit + ':' + file))
const result = { version: waitStudyVersion, commit, through: through ?? null, funds: {} }
for (const symbol of ['SPY', 'VTI']) {
  const fund = symbol.toLowerCase(),
    book = read('intraday-' + fund + '.json'),
    monitor = read('open-' + fund + '.json')
  if (!validIntradayBook(book, symbol) || !validMonitor(monitor, symbol))
    throw Error('Invalid ' + symbol + ' receipts')
  const archives = new Map()
  for (const [day, row] of Object.entries(book.days)) {
    if (!row.historyArchived || (through && day > through)) continue
    const archive = read('intraday/' + fund + '/' + day + '.json')
    if (!validArchive(archive, symbol, day, row, book.modelHash))
      throw Error('Invalid archive for ' + day)
    archives.set(day, replayWaits(archive.batches))
  }
  const days = studyDays(book, monitor, through ?? '9999-12-31', archives)
  result.funds[symbol] = {
    ...compareWaits(days),
    days: days.map((d) => ({
      day: d.day,
      scores: d.tape.scores,
      action: d.close?.action ?? null,
      episodes: d.tape.episodes,
    })),
  }
}
console.log(JSON.stringify(result, null, 2))
