import { useCallback, useLayoutEffect, useRef, useState } from 'react'

/** "10:42 AM", as times are written everywhere in the app. */
export const timeOf = (at: number) => {
  const d = new Date(at)
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`
}

/** How current a list on screen is. */
export type Freshness = {
  /** The list on screen was loaded for other choices (another day, another search) than those chosen now. */
  showingOther: boolean
  /** When the list was last brought up to date for the choices chosen now; null before it ever was. */
  updatedAt: number | null
  /** The last load for the choices chosen now failed. */
  failed: boolean
  /** Rows not to be shown: what is on screen was loaded for other choices, and loading the chosen ones failed. */
  hideRows: boolean
}

/**
 * Keeps track of how current a list on screen is, so the screen can say so instead of showing an old list as if it
 * were today's. `key` names the choices the list is loaded for (the day, the search, the filter). Each load goes
 * through `track`:
 *
 *   const fresh = useFreshness(`${date}|${query}`)
 *   const load = useCallback(() => fresh.track(api.get('/lab/orders', { params, ...shownOnScreen }).then((res) => setOrders(res.data))), [...])
 *
 * A load that fails leaves the list as it was: the screen shows it with the time it is from and Try again
 * (FreshnessNote), and the note goes by itself at the next load that works. A list loaded for other choices is
 * dimmed while the chosen ones load, and not shown at all if they fail, so yesterday's list never stands under
 * today's date.
 */
export function useFreshness(key: string) {
  const current = useRef(key)
  useLayoutEffect(() => {
    current.current = key
  }, [key])
  const [state, setState] = useState<{ shownKey: string | null; at: number | null; failedKey: string | null }>({ shownKey: null, at: null, failedKey: null })
  const track = useCallback((load: Promise<unknown>) => {
    const asked = current.current
    return load.then(
      () => setState({ shownKey: asked, at: Date.now(), failedKey: null }),
      () => setState((s) => ({ ...s, failedKey: asked })),
    )
  }, [])
  const showingOther = state.shownKey !== null && state.shownKey !== key
  const failed = state.failedKey === key
  const fresh: Freshness = { showingOther, updatedAt: state.shownKey === key ? state.at : null, failed, hideRows: showingOther && failed }
  return { ...fresh, track }
}
