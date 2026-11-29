import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { ask } from '../questions'
import { isWork, windowOpen } from '../layers'

type Props = {
  /** A side panel that is one form (a registration, an expense) is a form; any other is an aside. */
  as?: 'aside' | 'form'
  className: string
  onClose: () => void
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void
  noValidate?: boolean
  /** The panel's own element, for a panel that looks inside itself (the next empty result box). */
  panelRef?: RefObject<HTMLElement | null>
  children: ReactNode
}

/** The panels open now, newest last: Escape closes only the newest. */
const open: number[] = []
let made = 0

const Closing = createContext<() => void>(() => undefined)

/**
 * A side panel beside a list: a bill, a registration, a lab order's results, an expense. It behaves as a window over
 * the page does (components/Popup.tsx), though the list beside it stays in use:
 *
 * - opened with a click, the keyboard goes into it, so Tab and a screen reader start at its top (a box in it that
 *   asks for the keyboard keeps it, and a person typing in the list is not interrupted);
 * - Escape closes it while the keyboard is in it (or nowhere in particular), and its Close button (PanelClose)
 *   closes it; once something has been typed into it and not yet sent, both ask first;
 * - on closing, the keyboard goes back to the row or button that opened it.
 *
 * While a window is open over the page, the window has the keyboard and the panel leaves Escape to it.
 */
export function SidePanel({ as = 'aside', className, onClose, onSubmit, noValidate, panelRef, children }: Props) {
  const own = useRef<HTMLElement>(null)
  const box = panelRef ?? own
  const typed = useRef(false)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  // Where the keyboard was when the panel was opened: the row or button pressed, noted before the panel takes it.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  const leave = () => {
    if (!typed.current) return close.current()
    void ask({ title: 'Close without saving?', body: 'What you typed in this panel is lost.', yes: 'Close without saving', no: 'Keep typing', danger: true }).then((yes) => yes && close.current())
  }
  const leaving = useRef(leave)
  useEffect(() => {
    leaving.current = leave
  })

  useEffect(() => {
    const el = box.current
    // Opened with a click or a key, the keyboard goes into the panel; one opened while a box elsewhere is being
    // typed in (a search that found one record) leaves the keyboard where it is.
    const typing = opener instanceof HTMLInputElement || opener instanceof HTMLTextAreaElement || opener instanceof HTMLSelectElement
    if (el && !typing && !el.contains(document.activeElement)) el.focus()
    const me = ++made
    open.push(me)
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || windowOpen() || open[open.length - 1] !== me) return
      // Escape in the list's own search box is the box's: the panel answers only when the keyboard is in it.
      const at = document.activeElement
      if (at && at !== document.body && !(el && el.contains(at))) return
      e.preventDefault()
      leaving.current()
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      open.splice(open.indexOf(me), 1)
      const at = document.activeElement
      if (opener && document.contains(opener) && (!at || at === document.body || (el && el.contains(at)))) opener.focus()
    }
    // The panel's element and opener are its own for as long as it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const common = {
    className,
    tabIndex: -1,
    onInput: (e: FormEvent) => {
      if (isWork(e.target)) typed.current = true
    },
    // Sent: what was typed is no longer only on the screen. A panel stays open after a payment or a saved line.
    onSubmitCapture: () => {
      typed.current = false
    },
  }
  return (
    <Closing.Provider value={leave}>
      {as === 'form' ? (
        <form {...common} ref={box as RefObject<HTMLFormElement>} onSubmit={onSubmit} noValidate={noValidate}>
          {children}
        </form>
      ) : (
        <aside {...common} ref={box}>
          {children}
        </aside>
      )}
    </Closing.Provider>
  )
}

/** The Close button in a side panel's heading: asks first if something typed in the panel would be lost. */
export function PanelClose({ children = 'Close', className = 'btn ghost' }: { children?: ReactNode; className?: string }) {
  const leave = useContext(Closing)
  return (
    <button type="button" className={className} onClick={leave}>
      {children}
    </button>
  )
}
