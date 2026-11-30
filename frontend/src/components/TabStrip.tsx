import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTopSlot } from '../topSlot'

/**
 * A section's row of tabs under the top bar (the doctor's, the lab's, the front desk's, setup's). When the row is
 * wider than the screen it scrolls sideways, and an arrow at each end that has more tabs says so: a tap or click on it
 * moves the row along (live test 2026-11-30: at 640–700px the last tab, "Medical reps" or "Preferences", looked cut
 * off under a faint fade). The arrows are only for the eye and the pointer: every tab is a link the keyboard reaches,
 * and the row scrolls to it by itself.
 */
export function TabStrip({ label, children, extra }: { label?: string; children: ReactNode; /** Small tools of the page, shown at the row's right end where a wide screen leaves it empty. */ extra?: ReactNode }) {
  const row = useRef<HTMLElement>(null)
  const [more, setMore] = useState({ before: false, after: false })
  // On a computer's screen the row belongs in the top bar, beside the module's name (topSlot.ts).
  const slot = useTopSlot()
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const check = () => {
      const before = el.scrollLeft > 2
      const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
      setMore((was) => (was.before === before && was.after === after ? was : { before, after }))
    }
    check()
    el.addEventListener('scroll', check, { passive: true })
    window.addEventListener('resize', check)
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check)
    watch?.observe(el)
    return () => {
      el.removeEventListener('scroll', check)
      window.removeEventListener('resize', check)
      watch?.disconnect()
    }
  }, [slot])
  const move = (way: 1 | -1) => {
    const el = row.current
    if (!el) return
    const by = way * Math.max(120, el.clientWidth * 0.7)
    if (typeof el.scrollBy === 'function') el.scrollBy({ left: by, behavior: 'smooth' })
    else el.scrollLeft += by
  }
  const strip = (
    <div className="subnav-strip no-print">
      <nav ref={row} className="subnav" aria-label={label}>
        {children}
      </nav>
      {extra && <div className="strip-extra">{extra}</div>}
      {more.before && (
        <button type="button" className="strip-arrow before" aria-hidden="true" tabIndex={-1} title="Earlier tabs" onClick={() => move(-1)}>
          <span>‹</span>
        </button>
      )}
      {more.after && (
        <button type="button" className="strip-arrow after" aria-hidden="true" tabIndex={-1} title="More tabs" onClick={() => move(1)}>
          <span>›</span>
        </button>
      )}
    </div>
  )
  return slot ? createPortal(strip, slot) : strip
}
