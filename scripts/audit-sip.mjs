// Use the UI's exact comparison in the five-session review. Never read credentials.
import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { validRevision, validSip, comparePrints } from '../src/lab/revisionData.ts'
import { plan, funds } from '../src/lab/sessionHealthData.ts'

const day = process.argv[2]
if (!plan.dates.includes(day)) throw Error('Choose a session in the fixed five-day study.')
const path = join(
  homedir(),
  'Library/Application Support/TradeBo/minute-service/state/comparisons',
  'TradeBo-SIP-' + day + '.json',
)
const commit = execFileSync('git', ['rev-parse', 'origin/forward-data'], {
  encoding: 'utf8',
}).trim()
const v = JSON.parse(
  execFileSync('git', ['show', commit + ':revisions/' + day + '.json'], { encoding: 'utf8' }),
)
if (!validRevision(v, day)) throw Error('Invalid public recheck.')
const sip = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
if (sip && !validSip(sip, v))
  throw Error('Private recheck does not match the published first readings.')
const output = {
  day,
  commit,
  sourceOrder: sip ? ['first', 'reread', 'sip'] : ['first', 'reread'],
  through: v.through,
  sipThrough: sip?.through ?? null,
  afterClose: v.afterClose,
  sipAfterClose: sip?.afterClose ?? null,
  funds: {},
}
const hm = (m) => new Date((570 + m) * 60000).toISOString().slice(11, 16)
for (const symbol of funds) {
  const summary = comparePrints(v.funds[symbol], sip?.funds[symbol])
  const { paired, scored, windows, paths } = summary
  output.funds[symbol] = {
    paired,
    scored,
    windows,
    bySource: paths.map((p, i) => ({
      differentPrices: paired && i ? p.prices : null,
      changedJudgmentsET: scored && i ? p.changes.map(hm) : null,
      firstLowET: scored ? p.low.map(hm) : null,
      confirmedET: windows ? p.five.map(hm) : null,
    })),
  }
}
console.log(JSON.stringify(output, null, 2))
