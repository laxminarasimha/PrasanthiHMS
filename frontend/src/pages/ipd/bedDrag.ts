import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent } from 'react'

/**
 * Picking something up on the bed board and letting it go over a bed. With a mouse it is picked up once it has been
 * pulled a few pixels; on a touch screen it is pressed and held for a moment first, so an ordinary swipe still scrolls
 * the page and an ordinary tap still opens the case. While something is carried the page scrolls by itself near the
 * top and bottom edges, Escape puts it back, and the click that ends a drag opens nothing.
 *
 * Built on mouse and touch events, which every phone's Chrome has (the browser's own drag and drop does not work by
 * touch on older Android phones). Nothing here newer than Chrome 73.
 */

export type Point = { x: number; y: number }

/** How far a mouse is pulled before the bed card is picked up, so a slightly shaky click still opens the case. */
const PULL = 6
/** How long a finger rests on a card to pick it up, and how far it may wander meanwhile (more is a scroll). */
export const HOLD_MS = 450
const WANDER = 10
/** How near the top or bottom edge the page starts scrolling by itself, and how fast at most (pixels a frame). */
const EDGE = 64
const MOST = 18

type Pending<T> = { item: T; start: Point; touch: number | null }

type Options<T> = {
  /** Whether anything may be picked up now: the login may change beds, and no change is on its way. */
  enabled: boolean
  /** The place to let go that the element under the pointer stands for, if the carried item may go there. */
  targetAt: (item: T, element: Element | null) => string | null
  /** The item was let go over a place it may go. */
  onDrop: (item: T, target: string) => void
}

/** The part of the window not covered by the top bar or the phone's bottom bar: where the board can be seen. */
function seenBand(): { top: number; bottom: number } {
  const bar = document.querySelector('.topbar')?.getBoundingClientRect()
  const foot = document.querySelector('.bottom-bar')?.getBoundingClientRect()
  return { top: bar && bar.height > 0 ? Math.max(0, bar.bottom) : 0, bottom: foot && foot.height > 0 ? Math.min(window.innerHeight, foot.top) : window.innerHeight }
}

/** How far to scroll this frame for a pointer at y: up near the top, down near the bottom, faster the nearer. */
export function edgeScroll(y: number, band: { top: number; bottom: number }): number {
  if (y < band.top + EDGE) return -Math.min(MOST, Math.ceil((band.top + EDGE - y) / 4))
  if (y > band.bottom - EDGE) return Math.min(MOST, Math.ceil((y - (band.bottom - EDGE)) / 4))
  return 0
}

export function useBedDrag<T>({ enabled, targetAt, onDrop }: Options<T>) {
  const [carried, setCarried] = useState<T | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [byTouch, setByTouch] = useState(false)
  const [board, setBoard] = useState<HTMLElement | null>(null)

  // The latest of everything the listeners need, so they never act on an older drawing of the board.
  const latest = useRef({ enabled, targetAt, onDrop })
  useEffect(() => {
    latest.current = { enabled, targetAt, onDrop }
  })

  const pending = useRef<Pending<T> | null>(null)
  const dragging = useRef<T | null>(null)
  const point = useRef<Point>({ x: 0, y: 0 })
  const holdTimer = useRef<number | null>(null)
  const frame = useRef<number | null>(null)
  const swallowClick = useRef(false)
  const ghost = useRef<HTMLElement | null>(null)
  const stopListening = useRef<(() => void) | null>(null)

  /**
   * Puts the floating label beside the pointer, or centred above the finger, where it hides nothing being aimed at;
   * always whole on the screen, however near an edge the finger is.
   */
  const place = useCallback(() => {
    const el = ghost.current
    if (!el) return
    const touch = pending.current?.touch !== null && pending.current?.touch !== undefined
    const { x, y } = point.current
    const w = el.offsetWidth
    const h = el.offsetHeight
    const left = Math.max(8, Math.min(touch ? x - w / 2 : x + 14, window.innerWidth - w - 8))
    const top = Math.max(8, Math.min(touch ? y - h - 40 : y + 16, window.innerHeight - h - 8))
    el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
  }, [])

  /** The floating label, attached by the board: placed at once, so it never shows for a moment in a corner. */
  const ghostRef = useCallback(
    (el: HTMLElement | null) => {
      ghost.current = el
      place()
    },
    [place],
  )

  /**
   * The board itself, attached by the board. While patients may be picked up it listens to every finger's moves in a way
   * that may stop the page scrolling, before any press begins: an older phone's browser decides at the start of a touch
   * whether its moves can be held, so a listener added only once the press has begun can come too late.
   */
  const boardRef = useCallback((el: HTMLElement | null) => setBoard(el), [])
  useEffect(() => {
    if (!board || !enabled) return
    const hold = (e: TouchEvent) => {
      if (dragging.current !== null && e.cancelable) e.preventDefault()
    }
    const options = { passive: false } as AddEventListenerOptions
    board.addEventListener('touchmove', hold, options)
    return () => board.removeEventListener('touchmove', hold, options)
  }, [board, enabled])

  const aim = useCallback(() => {
    const item = dragging.current
    if (item === null) return
    const { x, y } = point.current
    setOver(latest.current.targetAt(item, document.elementFromPoint(x, y)))
  }, [])

  /** What is carried is put back: the label goes, the cards look as before, the page stops scrolling by itself. */
  const putBack = useCallback(() => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current)
    holdTimer.current = null
    if (frame.current !== null) window.cancelAnimationFrame(frame.current)
    frame.current = null
    const was = dragging.current !== null
    pending.current = null
    dragging.current = null
    document.body.classList.remove('bed-dragging')
    setCarried(null)
    setOver(null)
    return was
  }, [])

  /** The press is over: nothing is carried, and nothing more is listened to. */
  const end = useCallback(() => {
    stopListening.current?.()
    stopListening.current = null
    return putBack()
  }, [putBack])

  /** The click the browser makes of the press that has just ended opens nothing. */
  const swallowNextClick = useCallback(() => {
    swallowClick.current = true
    window.setTimeout(() => {
      swallowClick.current = false
    }, 0)
  }, [])

  const begin = useCallback(
    (item: T) => {
      dragging.current = item
      document.body.classList.add('bed-dragging')
      setCarried(item)
      setByTouch(pending.current?.touch !== null && pending.current?.touch !== undefined)
      place()
      aim()
      // The page scrolls by itself while the pointer rests near an edge, and the bed under it is looked at again.
      const scrollNearEdges = () => {
        frame.current = null
        if (dragging.current === null) return
        const step = edgeScroll(point.current.y, seenBand())
        if (step !== 0) {
          window.scrollBy(0, step)
          aim()
        }
        frame.current = window.requestAnimationFrame(scrollNearEdges)
      }
      frame.current = window.requestAnimationFrame(scrollNearEdges)
    },
    [aim, place],
  )

  /** Let go: dropped where it may go, or put back. Either way the click that follows opens nothing. */
  const letGo = useCallback(() => {
    const item = dragging.current
    let target: string | null = null
    if (item !== null) {
      const { x, y } = point.current
      target = latest.current.targetAt(item, document.elementFromPoint(x, y))
    }
    if (end()) swallowNextClick()
    if (item !== null && target !== null) latest.current.onDrop(item, target)
  }, [end, swallowNextClick])

  // Leaving the board while holding something lets go of it, and of every listener.
  useEffect(
    () => () => {
      end()
    },
    [end],
  )
  // Nothing more may be picked up (a change is on its way): anything held is put back.
  useEffect(() => {
    if (!enabled && (pending.current || dragging.current)) end()
  }, [enabled, end])

  /**
   * Listeners while a press lasts. A mouse is followed over the whole window, so it may leave the card it started on. A
   * finger is followed on the very element it touched, where the browser keeps sending its moves even if that card is
   * redrawn away (the board read again while the patient is held).
   */
  const listen = useCallback(
    (touched: EventTarget | null) => {
      const touch = touched !== null
      // Put back with Escape while still pressed: the release that follows opens nothing either.
      let putBackPressed = false
      const moveTo = (x: number, y: number) => {
        point.current = { x, y }
        const p = pending.current
        if (dragging.current === null && p) {
          const far = Math.abs(x - p.start.x) + Math.abs(y - p.start.y)
          if (touch) {
            // Moved before the hold was over: the finger is scrolling the page, which is left to do so.
            if (far > WANDER) end()
            return
          }
          if (far >= PULL) begin(p.item)
          return
        }
        if (dragging.current !== null) {
          place()
          aim()
        }
      }
      const onMouseMove = (e: MouseEvent) => {
        moveTo(e.clientX, e.clientY)
        if (dragging.current !== null) e.preventDefault()
      }
      const onMouseUp = () => {
        if (dragging.current !== null) return letGo()
        const swallow = putBackPressed
        end()
        if (swallow) swallowNextClick()
      }
      const ours = (e: TouchEvent) => {
        const id = pending.current?.touch
        for (let i = 0; i < e.changedTouches.length; i++) if (e.changedTouches[i].identifier === id) return e.changedTouches[i]
        return null
      }
      const onTouchMove = (e: TouchEvent) => {
        const t = ours(e)
        if (!t) return
        if (dragging.current === null) {
          // The browser has already taken this touch for scrolling the page: nobody is picked up from it.
          if (!e.cancelable) {
            end()
            return
          }
        } else if (e.cancelable) {
          // While a patient is carried the finger moves them, not the page.
          e.preventDefault()
        }
        moveTo(t.clientX, t.clientY)
      }
      const onTouchEnd = (e: TouchEvent) => {
        if (!ours(e) && !putBackPressed) return
        const t = ours(e)
        if (dragging.current !== null || putBackPressed) {
          // No tap is made of the finger lifting: the case under it does not open.
          if (e.cancelable) e.preventDefault()
          if (dragging.current !== null && t) {
            point.current = { x: t.clientX, y: t.clientY }
            return letGo()
          }
        }
        end()
      }
      const onTouchCancel = () => end()
      // The page scrolled while a finger was still resting: it is a scroll, not a press to pick up.
      const onScroll = () => {
        if (dragging.current === null && pending.current) end()
      }
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && dragging.current !== null) {
          e.preventDefault()
          putBack()
          putBackPressed = true
        }
      }
      // A long press on a phone would otherwise open the browser's own menu or start selecting words.
      const onMenu = (e: Event) => {
        if (pending.current || dragging.current !== null) e.preventDefault()
      }
      const onBlur = () => end()

      const passive = { passive: false } as AddEventListenerOptions
      const quiet = { passive: true } as AddEventListenerOptions
      if (touched) {
        touched.addEventListener('touchmove', onTouchMove as EventListener, passive)
        touched.addEventListener('touchend', onTouchEnd as EventListener, passive)
        touched.addEventListener('touchcancel', onTouchCancel)
        window.addEventListener('scroll', onScroll, quiet)
      } else {
        window.addEventListener('mousemove', onMouseMove)
        window.addEventListener('mouseup', onMouseUp)
      }
      window.addEventListener('keydown', onKey)
      window.addEventListener('contextmenu', onMenu)
      window.addEventListener('blur', onBlur)
      stopListening.current = () => {
        if (touched) {
          touched.removeEventListener('touchmove', onTouchMove as EventListener, passive)
          touched.removeEventListener('touchend', onTouchEnd as EventListener, passive)
          touched.removeEventListener('touchcancel', onTouchCancel)
          window.removeEventListener('scroll', onScroll, quiet)
        } else {
          window.removeEventListener('mousemove', onMouseMove)
          window.removeEventListener('mouseup', onMouseUp)
        }
        window.removeEventListener('keydown', onKey)
        window.removeEventListener('contextmenu', onMenu)
        window.removeEventListener('blur', onBlur)
      }
    },
    [aim, begin, end, letGo, place, putBack, swallowNextClick],
  )

  /** What a card that can be picked up is given: the start of a press by mouse and by finger. */
  const handle = useCallback(
    (item: T) => ({
      onMouseDown: (e: ReactMouseEvent) => {
        if (!latest.current.enabled || e.button !== 0 || pending.current || dragging.current !== null || stopListening.current) return
        // A touch screen also sends a mouse press after a tap; the touch has already been dealt with.
        if (swallowClick.current) return
        point.current = { x: e.clientX, y: e.clientY }
        pending.current = { item, start: { x: e.clientX, y: e.clientY }, touch: null }
        listen(null)
      },
      onTouchStart: (e: ReactTouchEvent) => {
        if (!latest.current.enabled || e.touches.length !== 1 || pending.current || dragging.current !== null || stopListening.current) return
        const t = e.touches[0]
        point.current = { x: t.clientX, y: t.clientY }
        pending.current = { item, start: { x: t.clientX, y: t.clientY }, touch: t.identifier }
        listen(e.target)
        holdTimer.current = window.setTimeout(() => {
          holdTimer.current = null
          const p = pending.current
          if (!p || dragging.current !== null) return
          // A short buzz where the phone can, to say the patient is picked up.
          try {
            if (typeof navigator.vibrate === 'function') navigator.vibrate(15)
          } catch {
            // No buzz on this phone.
          }
          begin(p.item)
        }, HOLD_MS)
      },
    }),
    [begin, listen],
  )

  /** Put on the board: the click that ends a drag (or follows a touch drag) opens nothing. */
  const onClickCapture = useCallback((e: ReactMouseEvent) => {
    if (!swallowClick.current) return
    e.preventDefault()
    e.stopPropagation()
    swallowClick.current = false
  }, [])

  return { carried, over, byTouch, handle, boardRef, ghostRef, onClickCapture }
}
