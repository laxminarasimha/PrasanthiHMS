import { useCallback, useLayoutEffect, useRef, useState } from 'react'

/**
 * Whether a box that scrolls sideways has more to its left or its right just now, and a way to move it along: for the
 * arrows and edge shadows that say so (the calendar's doctors, on a screen that cannot show them all). Read again when
 * the box is scrolled, changes size, or its contents do.
 *
 *   const { box, before, after, move } = useSideways()
 *   <div ref={box} className="…scrolls…">…</div>
 *   {after && <button onClick={() => move(1)}>›</button>}
 */
export function useSideways() {
  // The box itself: kept for watching it (it may come and go), and for moving it from a button.
  const [el, setEl] = useState<HTMLElement | null>(null)
  const boxNow = useRef<HTMLElement | null>(null)
  const box = useCallback((node: HTMLElement | null) => {
    boxNow.current = node
    setEl(node)
  }, [])
  const [more, setMore] = useState({ before: false, after: false })
  useLayoutEffect(() => {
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
    if (el.firstElementChild) watch?.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', check)
      window.removeEventListener('resize', check)
      watch?.disconnect()
    }
  }, [el])
  /** Moves the box one way by so many pixels (most of its width unless said). */
  const move = useCallback((way: 1 | -1, by?: number) => {
    const node = boxNow.current
    if (!node) return
    const left = way * (by ?? Math.max(120, node.clientWidth * 0.7))
    if (typeof node.scrollBy === 'function') node.scrollBy({ left, behavior: 'smooth' })
    else node.scrollLeft += left
  }, [])
  return { box, before: more.before, after: more.after, move }
}
