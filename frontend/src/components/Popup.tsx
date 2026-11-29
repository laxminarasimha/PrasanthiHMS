import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ask } from '../questions'

type Props = {
  title: ReactNode
  /** A line under the title: who or what this is about. */
  sub?: ReactNode
  onClose: () => void
  /** Given, the window is a form and Enter sends it. */
  onSubmit?: (e: FormEvent) => void
  /** "slim" for a short form (a reason, a date), "wide" for a long one or one with a list in it. */
  size?: 'slim' | 'wide'
  children: ReactNode
  /** The buttons along the foot. */
  foot?: ReactNode
  /** Buttons in the heading, beside Close: for a window that is mostly read, such as a day's bills (Add, Print all). */
  actions?: ReactNode
  /**
   * Where the keyboard goes on opening: the first box to type in (the usual), or the window itself, for a window read
   * from the top whose first box is at the foot (a payment under a list of bills), so the window opens at its top.
   */
  focus?: 'first' | 'window'
  /** No Close button at the top, for a question whose foot already has a button that goes back. */
  noClose?: boolean
  /**
   * A warning before a step that takes something away (the app's question box): read out at once by a screen reader
   * as an alert, with the words given by `describedBy` read with its title.
   */
  alert?: boolean
  /** The id of the words that say what the window is about, read out with its title. */
  describedBy?: string
}

/** The windows open now, oldest first: Escape closes only the newest, the one on top. */
const stack: number[] = []
let opened = 0

/**
 * A window over the page, for a step on one thing that needs the person's whole attention: a reason, a payment, a
 * short form, a day's bills. It opens where the eye already is, the page behind stays as it was, and Escape or a
 * click outside closes it. Once something has been typed into it, a click outside no longer does (the window gives a
 * small nudge instead) and Escape asks first, so a stray click or key cannot lose the typing; its Close button still
 * closes at once. A longer piece of work done beside a list (a bill, a registration) stays in a side panel.
 */
export function Popup({ title, sub, onClose, onSubmit, size, children, foot, actions, focus, noClose, alert, describedBy }: Props) {
  const box = useRef<HTMLDivElement & HTMLFormElement>(null)
  const titleId = useId()
  const typed = useRef(false)
  const [nudge, setNudge] = useState(false)
  // The latest close, without re-running the opening below each time the page draws (that would pull the cursor back).
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  const whereFirst = useRef(focus)
  useEffect(() => {
    // Once, on opening: into the first box to type in, or the window itself, so the keyboard is where the work is.
    // A box inside that already took the keyboard for itself (a form whose Name field asks for it) keeps it.
    if (!box.current?.contains(document.activeElement)) {
      const first = whereFirst.current === 'window' ? null : box.current?.querySelector<HTMLElement>('input:not([type=hidden]):not([disabled]), select, textarea')
      ;(first ?? box.current)?.focus()
    }
    const me = ++opened
    stack.push(me)
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || stack[stack.length - 1] !== me) return
      // Escape is quick to press without thinking: with something typed, it asks before the typing is lost.
      if (!typed.current) return close.current()
      void ask({ title: 'Close without saving?', body: 'What you typed in this window is lost.', yes: 'Close without saving', no: 'Keep typing', danger: true }).then((yes) => yes && close.current())
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      stack.splice(stack.indexOf(me), 1)
    }
  }, [])
  useEffect(() => {
    if (!nudge) return
    const timer = window.setTimeout(() => setNudge(false), 400)
    return () => window.clearTimeout(timer)
  }, [nudge])

  const inner = (
    <>
      <div className={`panel-head${actions ? ' with-actions' : ''}`}>
        <div>
          <h2 id={titleId}>{title}</h2>
          {sub && <span className="muted">{sub}</span>}
        </div>
        {actions && <div className="popup-actions">{actions}</div>}
        {!noClose && (
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Close">
            Close
          </button>
        )}
      </div>
      {children}
      {foot && <div className="panel-foot row end wrap">{foot}</div>}
    </>
  )
  const cls = `modal popup ${size ?? ''}${nudge ? ' nudge' : ''}`
  const common = {
    className: cls,
    role: alert ? 'alertdialog' : 'dialog',
    'aria-modal': true,
    'aria-labelledby': titleId,
    'aria-describedby': describedBy,
    tabIndex: -1,
    ref: box,
    onInput: () => {
      typed.current = true
    },
  } as const
  // Drawn at the end of the page, not inside whatever opened it: a pop-up opened from within a form (an invoice being
  // typed) is then never part of that form, and its own submit stops here instead of saving the form behind it.
  return createPortal(
    <div
      className="modal-back"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (typed.current) setNudge(true)
        else onClose()
      }}
    >
      {onSubmit ? (
        <form
          {...common}
          noValidate
          onSubmit={(e) => {
            e.stopPropagation()
            onSubmit(e)
          }}
        >
          {inner}
        </form>
      ) : (
        <div {...common}>{inner}</div>
      )}
    </div>,
    document.body,
  )
}
