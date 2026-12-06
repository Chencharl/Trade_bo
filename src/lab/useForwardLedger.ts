import { useState, useEffect, useCallback } from 'react'
import { loadForwardLedger, type ForwardReport, type SymbolName } from './forwardLedger'

export function usePublicSnapshot<T>(
  read: (signal: AbortSignal) => Promise<T>,
  rank: (data: T) => number,
  isFinal?: (data: T) => boolean,
  intervalMs = 300000,
) {
  const [data, setData] = useState<T | null>(null),
    [error, setError] = useState(false),
    [attempt, retry] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    let loading = false
    let complete = false
    const load = async () => {
      if (loading || complete) return
      loading = true
      try {
        const r = await read(c.signal)
        if (!c.signal.aborted) {
          complete = Boolean(isFinal?.(r))
          setData((previous) => (previous && rank(previous) > rank(r) ? previous : r))
          setError(false)
        }
      } catch {
        if (!c.signal.aborted) setError(true)
      } finally {
        loading = false
      }
    }
    void load()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    const timer = window.setInterval(load, intervalMs)
    return () => {
      c.abort()
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [attempt, read, rank, isFinal, intervalMs])
  return { data, error, retry: () => retry((n) => n + 1) }
}

const eventCount = (r: ForwardReport) => r.events.length
export function useForwardLedger(symbol: SymbolName) {
  const read = useCallback((signal: AbortSignal) => loadForwardLedger(signal, symbol), [symbol])
  return usePublicSnapshot(read, eventCount)
}
