import { useCallback, useState, useEffect, useRef } from 'react'
import { loadFundSnapshot, time } from './forwardLedger'
import { usePublicSnapshot } from './useForwardLedger'
import { funds } from './sessionHealthData'
import { validRevision, validSip, type Revision } from './revisionData'
import type { Text } from './spyDaily'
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
  useEffect(() => {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return
    const controller = new AbortController()
    const sync = async () => {
      try {
        const res = await fetch('/api/etf-sip/' + day, {
          signal: controller.signal,
          cache: 'no-store',
        })
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const value = await res.json()
          if (!controller.signal.aborted) setLocal(value)
        }
      } catch {
        /* The two Yahoo readings remain available offline. */
      }
    }
    void sync()
    const timer = setInterval(sync, 300000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [day])
  const source = file ?? local
  const valid = source && v && validSip(source, v)
  const sip = valid && !paired ? source : undefined
  const openFile = async (f: File) => {
    try {
      if (!v || f.size > 200000) throw Error()
      const parsed = JSON.parse(await f.text())
      if (!validSip(parsed, v)) throw Error()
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
        {valid && source && ' · Alpaca SIP ' + t('through ', '核至 ') + hm(source.through) + ' ET'}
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
                  ? t('Local SIP file · delayed', '本机 SIP 报告 · 延迟行情')
                  : t(
                      'Alpaca SIP unavailable. No independent conclusion.',
                      '未载入 Alpaca SIP，暂不能判断独立来源的影响。',
                    )}
              </small>
            </div>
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
              <Prints key={s} s={s} v={v} t={t} sip={sip} />
            ))}
          </div>
          <p>
            {t(
              '¹ Changes and maximum absolute price gaps are relative to the first read. ² Episodes and confirmations use common scored minutes only. Six consecutive closes below 50% span five minutes. Any gap resets every timer.',
              '¹ 以实时首价为准，统计价格不同或判断翻转的分钟数，以及最大绝对价差。² 只在共同有分数的分钟统计跌破段数和确认次数。连续 6 个分钟收盘分数低于 50% 才满 5 分钟，任一来源缺失就重新计时。',
            )}
          </p>
          <p>
            {t(
              'Yahoo is rechecked after at least 15 minutes. Delayed SIP prices stay on this device. Intraday scores test a hypothetical close. Only the official close can change the paper order.',
              'Yahoo 至少 15 分钟后复查，SIP 延迟价只在本机使用。盘中分数模拟此刻收盘的判断，正式收盘信号才决定次日模拟成交。',
            )}{' '}
            <a href="https://github.com/Chencharl/Trade_bo/blob/main/docs/STRATEGY_FORWARD_MINUTE_ALERTS.md#private-sip-check">
              {t('Connect Alpaca', '接入 Alpaca')} ↗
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
