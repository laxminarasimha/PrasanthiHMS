import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ask } from '../questions'
import { SAVED, isWork, keepTabIn, nextLayer, pageBehind, windows } from '../layers'

type Props = {
  title: ReactNode
  /** A line under the title: who or what this is about. */
  sub?: ReactNode
  onClose: () => void
  /** Given, the window is a form and Enter sends it. */
  onSubmit?: (e: FormEvent) => void
  /** "slim" for a short form (a reason, a date), "wide" for a long one or one with a list in it. */
  size?: 'slim' | 'wide'
  /** A name for a window with a look of its own, such as the patient's window with its band of tabs ("patient-window"). */
  kind?: string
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
  /**
   * A save sent from this window is on its way: Close, Escape and a click outside do nothing until it has answered, so
   * its answer (or the reason it did not go) is seen in this window, and nothing typed is lost meanwhile.
   */
  busy?: boolean
  /**
   * Work in the window that is not saved yet, as the window itself knows it (a half-written order, ticks as well as
   * words): Escape, Close and a click outside then ask or nudge as they do for typing, also after a Save that was
   * refused, which sends nothing.
   */
  unsaved?: boolean
}

/**
 * A window over the page, for a step on one thing that needs the person's whole attention: a reason, a payment, a
 * short form, a day's bills. It opens where the eye already is, the page behind stays as it was, and Escape or a
 * click outside closes it. Once something has been typed into it and not yet sent, a click outside no longer does
 * (the window gives a small nudge instead), and Escape or its Close button asks first, so a stray click or key
 * cannot lose the typing; a Cancel button in its foot is a plain answer and closes at once. Letters typed in a search
 * box are not typing that would be lost. A window can also say itself that it holds work not saved (`unsaved`), and
 * that a save is on its way (`busy`), when nothing at all closes it until the answer has come.
 *
 * While it is open the keyboard stays in it (Tab goes round its own buttons and boxes), the page behind cannot be
 * clicked or read out, and on closing the keyboard goes back to the button that opened it.
 *
 * A longer piece of work done beside a list (a bill, a registration) stays in a side panel (sidePanel.ts).
 */
export function Popup({ title, sub, onClose, onSubmit, size, kind, children, foot, actions, focus, noClose, alert, describedBy, busy, unsaved }: Props) {
  const box = useRef<HTMLDivElement & HTMLFormElement>(null)
  const titleId = useId()
  const typed = useRef(false)
  const pressedOutside = useRef(false)
  const [nudge, setNudge] = useState(false)
  // The latest close, without re-running the opening below each time the page draws (that would pull the cursor back).
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  const whereFirst = useRef(focus)
  // The button that opened the window, noted while the window is first drawn, before the window takes the keyboard.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  // Closing, once something typed would be lost, asks first. While a save is on its way, nothing closes the window.
  const leave = () => {
    if (busy) return
    if (!typed.current && !unsaved) return close.current()
    void ask({ title: 'Close without saving?', body: 'What you typed in this window is lost.', yes: 'Close without saving', no: 'Keep typing', danger: true }).then((yes) => yes && close.current())
  }
  const leaving = useRef(leave)
  useEffect(() => {
    leaving.current = leave
  })
  useEffect(() => {
    // Once, on opening: into the first box to type in, or the window itself, so the keyboard is where the work is.
    // A box inside that already took the keyboard for itself (a form whose Name field asks for it) keeps it.
    if (!box.current?.contains(document.activeElement)) {
      const first = whereFirst.current === 'window' ? null : box.current?.querySelector<HTMLElement>('input:not([type=hidden]):not([disabled]), select, textarea')
      ;(first ?? box.current)?.focus()
    }
    const me = nextLayer()
    if (windows.length === 0) pageBehind(true)
    windows.push(me)
    const el = box.current
    const key = (e: KeyboardEvent) => {
      if (windows[windows.length - 1] !== me) return
      if (e.key === 'Tab' && el) keepTabIn(el, e)
      // Escape is quick to press without thinking: with something typed, it asks before the typing is lost.
      if (e.key === 'Escape') leaving.current()
    }
    window.addEventListener('keydown', key)
    // A part inside the window (a bill's new lines, a payment) says when it has saved: nothing typed is at risk then.
    const kept = () => {
      typed.current = false
    }
    el?.addEventListener(SAVED, kept)
    return () => {
      window.removeEventListener('keydown', key)
      el?.removeEventListener(SAVED, kept)
      windows.splice(windows.indexOf(me), 1)
      if (windows.length === 0) pageBehind(false)
      // The keyboard goes back where it was, unless it has already moved on somewhere else on the page.
      const at = document.activeElement
      if (opener && document.contains(opener) && (!at || at === document.body || (el && el.contains(at)))) opener.focus()
    }
  }, [opener])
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
          <button type="button" className="btn ghost" onClick={leave} disabled={busy} aria-label="Close">
            Close
          </button>
        )}
      </div>
      {children}
      {foot && <div className="panel-foot row end wrap">{foot}</div>}
    </>
  )
  const cls = `modal popup ${size ?? ''}${kind ? ` ${kind}` : ''}${nudge ? ' nudge' : ''}`
  const common = {
    className: cls,
    role: alert ? 'alertdialog' : 'dialog',
    'aria-modal': true,
    'aria-labelledby': titleId,
    'aria-describedby': describedBy,
    tabIndex: -1,
    ref: box,
    onInput: (e: FormEvent) => {
      // Typing in a smaller window opened from inside this one (a line's discount) belongs to that window, not this.
      if (isWork(e.target) && (!(e.target instanceof Node) || !box.current || box.current.contains(e.target))) typed.current = true
    },
  } as const
  // Drawn at the end of the page, not inside whatever opened it: a pop-up opened from within a form (an invoice being
  // typed) is then never part of that form, and its own submit stops here instead of saving the form behind it.
  return createPortal(
    <div
      className="modal-back"
      // A click outside counts once it is over: pressed and let go on the dark cover. Closing on the press itself let
      // the rest of a tap land on whatever lay under the cover (a filter, a tab of the bottom bar), so the page behind
      // changed as the window closed. A press that starts inside the window and ends outside (selecting words) is not
      // a click outside either.
      onMouseDown={(e) => {
        pressedOutside.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        const outside = pressedOutside.current && e.target === e.currentTarget
        pressedOutside.current = false
        if (!outside || busy) return
        if (typed.current || unsaved) setNudge(true)
        else onClose()
      }}
    >
      {onSubmit ? (
        <form
          {...common}
          noValidate
          onSubmit={(e) => {
            e.stopPropagation()
            // Sent: what was typed is no longer only on the screen. (A window that stays open after it is sent, such
            // as a day's bills after a payment, then closes without asking.)
            typed.current = false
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
