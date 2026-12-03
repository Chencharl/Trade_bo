import { useState, useEffect } from 'react'
import { loadForwardLedger, type ForwardReport, type SymbolName } from './forwardLedger'

export function useForwardLedger(symbol: SymbolName) {
  const [data, setData] = useState<ForwardReport | null>(null),
    [error, setError] = useState(false),
    [attempt, retry] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    let loading = false
    const load = async () => {
      if (loading) return
      loading = true
      try {
        const r = await loadForwardLedger(c.signal, symbol)
        if (!c.signal.aborted) {
          setData((previous) =>
            previous && previous.events.length > r.events.length ? previous : r,
          )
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
    const timer = window.setInterval(load, 300000)
    return () => {
      c.abort()
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [attempt, symbol])
  return { data, error, retry: () => retry((n) => n + 1) }
}
