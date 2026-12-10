import { useEffect } from 'react'
import { refreshLiquidGlass, startLiquidGlass } from './liquidGlass.ts'

/** Mount at the app root; the watcher is shared and its cleanup is StrictMode-safe. */
export function useLiquidGlass(): void {
  useEffect(() => {
    const stop = startLiquidGlass()
    const observer = new MutationObserver(refreshLiquidGlass)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-scheme'] })
    return () => { observer.disconnect(); stop() }
  }, [])
}
