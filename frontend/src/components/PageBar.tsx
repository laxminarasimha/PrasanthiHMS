import { useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BarSlot, InBar } from '../barSlot'

// The heading rows on the screen now, in the order they were first drawn (down the page). Only the first is the
// page's bar: a page made of several parts, each with a heading row of its own (IPD setup: beds, services, chart
// times), keeps the others where they are, over their parts.
let seq = 0
let live: number[] = []
const watchers = new Set<() => void>()
const watch = (tell: () => void) => {
  watchers.add(tell)
  return () => void watchers.delete(tell)
}
const firstLive = () => live[0] ?? 0
const told = () => watchers.forEach((tell) => tell())

/**
 * A page's heading row: its name and its tools (a day, a search, filters, the button that adds something). On a
 * computer it is the page's own bar under the top bar, the same on every screen (the owner, 2026-12-03: "bring the
 * uniformity to every screen"), and the card under it is all content. On a phone it stays where it was, as the head of
 * the page's card. A page uses this in place of `<div className="toolbar">` for its first row.
 */
export function PageBar({ children }: { children: ReactNode }) {
  const slot = useContext(BarSlot)
  const [mine] = useState(() => ++seq)
  const first = useSyncExternalStore(watch, firstLive, firstLive)
  useLayoutEffect(() => {
    live = [...live, mine].sort((a, b) => a - b)
    told()
    return () => {
      live = live.filter((one) => one !== mine)
      told()
    }
  }, [mine])
  if (!slot || (first !== 0 && first !== mine)) return <div className="toolbar">{children}</div>
  return createPortal(
    <div className="page-bar toolbar in-bar no-print">
      <InBar.Provider value={true}>{children}</InBar.Provider>
    </div>,
    slot,
  )
}
