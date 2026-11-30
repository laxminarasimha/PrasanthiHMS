import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useSearchParams } from 'react-router-dom'
import { monthStart, today } from './format'

const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * The from/to dates of a list or report, kept in the page address (`?from=…&to=…`) instead of only in memory.
 * So refreshing the page keeps the period, and the address can be bookmarked or sent to someone.
 *
 * "This month" is written as `?period=month`, which stays this month when the link is opened later.
 * The screen's usual period is not written at all, so a plain address still means "the usual".
 *
 * `usual` is the period the screen opens on: today alone, or the month so far.
 */
export function useRangeInAddress(usual: 'today' | 'month' = 'today'): [from: string, to: string, setRange: (from: string, to: string) => void] {
  const [params, setParams] = useSearchParams()
  const now = today()

  let from = usual === 'month' ? monthStart() : now
  let to = now
  if (params.get('period') === 'month') from = monthStart()
  else if (params.get('period') === 'today') from = now
  else {
    const f = params.get('from')
    const t = params.get('to')
    if (f && DAY.test(f) && t && DAY.test(t)) {
      // A hand-edited or old address is brought back into what the screens accept.
      to = t > now ? now : t
      from = f > to ? to : f
    }
  }

  const setRange = useCallback(
    (nextFrom: string, nextTo: string) => {
      setParams(
        (old) => {
          const next = new URLSearchParams(old)
          for (const key of ['from', 'to', 'period']) next.delete(key)
          const day = today()
          const period = nextTo !== day ? null : nextFrom === day ? 'today' : nextFrom === monthStart() ? 'month' : null
          if (period === null) {
            next.set('from', nextFrom)
            next.set('to', nextTo)
          } else if (period !== usual) {
            next.set('period', period)
          }
          return next
        },
        { replace: true },
      )
    },
    [setParams, usual],
  )

  return [from, to, setRange]
}

/** One more choice kept in the address beside the dates, such as which tab or which report is showing. */
export function useChoiceInAddress<T extends string>(key: string, usual: T, allowed?: readonly T[]): [T, (value: T) => void] {
  const [params, setParams] = useSearchParams()
  const typed = params.get(key) as T | null
  const value = typed && (!allowed || allowed.includes(typed)) ? typed : usual

  const setValue = useCallback(
    (next: T) => {
      setParams(
        (old) => {
          const kept = new URLSearchParams(old)
          if (next === usual) kept.delete(key)
          else kept.set(key, next)
          return kept
        },
        { replace: true },
      )
    },
    [setParams, key, usual],
  )

  return [value, setValue]
}

/** The day written in an address, if it is one; otherwise null. */
export function dayIn(params: URLSearchParams, key = 'day'): string | null {
  const value = params.get(key)
  return value && DAY.test(value) ? value : null
}

/**
 * A screen's own choices (the day shown, a doctor, a filter, what is typed in its search box) written into its address
 * as they change, so that going into a patient and pressing Back, or refreshing, comes back to the same view. The
 * screen keeps them in its own state as before, so typing stays quick, and reads the address once when it opens.
 * A choice given as an empty string is left out of the address: give the usual value as '' (today's date, all
 * doctors), so a plain address still means "the usual". Anything else in the address is kept.
 */
export function useKeptInAddress(values: Record<string, string>) {
  const [params, setParams] = useSearchParams()
  const next = new URLSearchParams(params)
  for (const key of Object.keys(values)) {
    if (values[key]) next.set(key, values[key])
    else next.delete(key)
  }
  const wanted = next.toString()
  const now = params.toString()
  useEffect(() => {
    // Replaced, not added: Back leaves the screen, as before, instead of stepping through every filter tried.
    if (wanted !== now) setParams(new URLSearchParams(wanted), { replace: true })
  }, [wanted, now, setParams])
}

/**
 * A record named in the address (`?expense=12`), as a To do card sends it: read once when the screen opens, then let
 * go of, so a refresh does not single it out again. Its id, or null.
 */
export function useAskedRecord(key: string): number | null {
  const [params] = useSearchParams()
  const [asked] = useState(() => Number(params.get(key)) || null)
  useKeptInAddress({ [key]: '' })
  return asked
}

/** Brings the element with this id into the middle of the screen once `ready` (the list holding it has come). */
export function useBringIntoView(elementId: string | null, ready: boolean) {
  useEffect(() => {
    if (ready && elementId) document.getElementById(elementId)?.scrollIntoView({ block: 'center' })
  }, [elementId, ready])
}

/**
 * Brings a place on the screen into the middle of it, once: when the screen was opened by a link that named it (a To
 * do row's part=vitals opening the round form) and what it shows has come. Never for a tap on a sub-tab (`named`
 * false), and never again after landing, so a later read or typing does not move the page. Moved by scrollIntoView,
 * never by scroll-margin-top, which older phones do not have. Give the returned ref to the place.
 */
export function useLandOn<T extends HTMLElement>(named: boolean, ready: boolean): RefObject<T | null> {
  const place = useRef<T | null>(null)
  const landed = useRef(false)
  // After every render, so a place drawn a moment after its data still lands; once it has, nothing more is done.
  useEffect(() => {
    const el = place.current
    if (!named || !ready || landed.current || !el) return
    landed.current = true
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' })
  })
  return place
}
