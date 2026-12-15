import { useCallback, useState, useEffect, useRef } from 'react'
import { loadFundSnapshot, time } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import { funds } from './sessionHealthData'
import { validRevision, validReference, tencentVersion, type Revision } from './revisionData'
import type { Text } from './spyDaily'
import { keyless } from './tencent'
import Prints from './Prints'
import './revisions.css'

const rank = (v: Revision) => Math.min(...funds.map((s) => Date.parse(v.funds[s].retrieved)))
const hm = (x: string) => time(x).slice(11, 16)
export default function Revisions({ day, t }: { day: string; t: Text }) {
  const read = useCallback(
    (signal: AbortSignal) =>
      loadFundSnapshot<Revision>('revisions/' + day + '.json', signal, (r) =>
        validRevision(r, day),
      ),
    [day],
  )
  const { data: v, error, retry } = usePublicSnapshot(read, rank)
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<Revision>()
  const [local, setLocal] = useState<Revision>()
  const [invalid, setInvalid] = useState(false)
  const [paired, setPaired] = useState(false)
  const [loading, setLoading] = useState(false)
  const [attempt, bump] = useState(0)
  useEffect(() => {
    if (!v || file) return
    const controller = new AbortController()
    const signal = controller.signal
    const refresh = async () => {
      setLoading(true)
      try {
        let result: Revision | undefined
        if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
          try {
            const resp = await fetch('/api/etf-tencent/' + day, { signal, cache: 'no-store' })
            if (resp.ok && resp.headers.get('content-type')?.includes('application/json')) {
              const archived = await resp.json()
              if (validReference(archived, v)) result = archived
            }
          } catch {
            /* Try the keyless provider directly. */
          }
        }
        result ??= await keyless(v, signal)
        if (!signal.aborted && validReference(result, v)) setLocal(result)
      } catch {
        /* Keep a previously verified snapshot with its actual cutoff. */
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    void refresh()
    return () => controller.abort()
  }, [v, file, day, attempt])
  const source = file ?? local
  const valid = source && v && validReference(source, v)
  const sip = valid && !paired ? source : undefined
  const isTencent = !source || source.version === tencentVersion
  const provider = isTencent ? t('Tencent', '腾讯自选股') : 'Alpaca SIP'
  const openFile = async (f: File) => {
    try {
      if (!v || f.size > 200000) throw Error()
      const parsed = JSON.parse(await f.text())
      if (!validReference(parsed, v)) throw Error()
      setLoading(false)
      setFile(parsed)
      setPaired(false)
      setInvalid(false)
    } catch {
      setFile(undefined)
      setInvalid(true)
    }
  }
  return (
    <section className="rv" aria-label={t('Price revisions', '价格修订对照')}>
      <h3>{t('Would a different price change the warning?', '换一个价格，减仓预警会改变吗？')}</h3>
      <small>
        {day} ·{' '}
        {v
          ? (v.afterClose ? t('After-close check', '盘后复核') : t('Intraday check', '盘中复核')) +
            t(' · Yahoo through ', ' · Yahoo 核至 ') +
            hm(v.through) +
            ' ET'
          : t('Waiting for comparable prices', '等待可比价格')}
        {valid &&
          source &&
          ' · ' + provider + ' ' + t('through ', '核至 ') + hm(source.through) + ' ET'}
      </small>
      {v && (
        <>
          <div className="rv-source">
            <div>
              <b>
                {sip
                  ? t('Three prices · shared minutes', '三价对照 · 共同分钟')
                  : t('Two Yahoo readings', 'Yahoo 两次采价')}
              </b>
              <small>
                {valid
                  ? file
                    ? t('Local file · ', '本机报告 · ') + provider
                    : t('Tencent · no key required', '腾讯自选股 · 无需密钥')
                  : t(
                      loading
                        ? 'Checking Tencent…'
                        : 'Tencent unavailable. No independent conclusion.',
                      loading ? '正在核对腾讯行情…' : '未载入腾讯行情，暂不能判断独立来源的影响。',
                    )}
              </small>
            </div>
            {!file && (
              <button type="button" disabled={loading} onClick={() => bump((n) => n + 1)}>
                {t('Refresh Tencent', '刷新腾讯行情')}
              </button>
            )}
            <input
              hidden
              ref={input}
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                const f = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (f) void openFile(f)
              }}
            />
            {valid && (
              <button type="button" onClick={() => setPaired(!paired)}>
                {paired ? t('Compare three', '比较三价') : t('Yahoo only', '仅比较 Yahoo')}
              </button>
            )}
            <button type="button" onClick={() => input.current?.click()}>
              {t('Open private report', '打开本机报告')}
            </button>
            {file && (
              <button type="button" onClick={() => setFile(undefined)}>
                {t('Clear', '清除')}
              </button>
            )}
          </div>
          {(invalid || (source && !valid)) && (
            <p role="alert">
              {t(
                'Report rejected. Check the date, model and first readings.',
                '报告不匹配，请核对日期、模型和首次采价。',
              )}
            </p>
          )}
          <div className="rv-grid">
            {funds.map((s) => (
              <Prints key={s} s={s} v={v} t={t} sip={sip} provider={provider} />
            ))}
          </div>
          <p>
            {t(
              '¹ Differences of at least a cent, threshold changes and maximum absolute gaps are relative to the first read. ² Episodes and confirmations use common scored minutes only. Six consecutive closes below 50% span five minutes. Any gap resets every timer.',
              '¹ 以实时首价为准，统计价差达到一美分或判断翻转的分钟数，以及最大绝对价差。² 只在共同有分数的分钟统计跌破段数和确认次数。连续 6 个分钟收盘分数低于 50% 才满 5 分钟，任一来源缺失就重新计时。',
            )}
          </p>
          <p>
            {t(
              'Yahoo is rechecked after at least 15 minutes. Tencent reports rounded minute prices. Intraday scores test a hypothetical close. Only the official close can change the paper order.',
              'Yahoo 至少 15 分钟后复查，腾讯分时价保留至美分。盘中分数模拟此刻收盘的判断，正式收盘信号才决定次日模拟成交。',
            )}{' '}
            <a href="https://github.com/Chencharl/Trade_bo/blob/main/docs/STRATEGY_FORWARD_MINUTE_ALERTS.md#keyless-minute-check">
              {t('Sources & archives', '数据源与归档')} ↗
            </a>
          </p>
        </>
      )}
      {error && (
        <button type="button" onClick={retry}>
          {t('Recheck unavailable · Retry', '暂未取得复查数据 · 重试')}
        </button>
      )}
    </section>
  )
}
