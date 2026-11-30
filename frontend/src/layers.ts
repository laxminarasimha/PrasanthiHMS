/**
 * What lies over the page: the windows open now (components/Popup.tsx), newest last. Escape and Tab belong to the
 * newest window; side panels (sidePanel.ts) and the page leave the keyboard alone while any window is open.
 */
export const windows: number[] = []
let made = 0
export const nextLayer = () => ++made

/** Whether a window is open over the page. */
export const windowOpen = () => windows.length > 0

/**
 * Whether a key or a keystroke in this element is work that would be lost on closing: words in a form, not the
 * letters in a search box used to find something.
 */
export const isWork = (target: EventTarget | null) => !(target instanceof HTMLInputElement && target.type === 'search')

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'

/**
 * Keeps Tab inside a window: from its last control to its first, and Shift+Tab the other way round, so the keyboard
 * never wanders to the page behind it. True if it moved the keyboard itself.
 */
export function keepTabIn(box: HTMLElement, e: KeyboardEvent): boolean {
  const all = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE))
  const reachable = all.filter((el) => !el.closest('[hidden]') && !el.closest('details:not([open]) > :not(summary)'))
  // Only what is drawn on the screen; a page without layout (a test) has nothing drawn, and keeps them all.
  const drawn = reachable.filter((el) => el.getClientRects().length > 0)
  const items = drawn.length ? drawn : reachable
  const at = document.activeElement
  const inside = at instanceof Node && box.contains(at) && at !== box
  if (items.length === 0) {
    e.preventDefault()
    box.focus()
    return true
  }
  const first = items[0]
  const last = items[items.length - 1]
  if (e.shiftKey ? !inside || at === first : !inside || at === last) {
    e.preventDefault()
    ;(e.shiftKey ? last : first).focus()
    return true
  }
  return false
}

/**
 * While a window is open, the page behind it is out of reach: screen readers do not read it, nothing in it can be
 * clicked or reached with the keyboard, and it does not scroll. (Browsers too old for "inert" still have the dark cover over the page, which
 * takes the clicks, and Tab kept inside the window.)
 */
export function pageBehind(covered: boolean) {
  const page = document.getElementById('root')
  if (!page) return
  // The page behind does not scroll either, so it stays still under the window (it used to move with the wheel or a
  // finger on the dark cover). The room the page's scroll bar took is kept, so nothing behind shifts sideways.
  const whole = document.documentElement
  if (covered) {
    page.setAttribute('aria-hidden', 'true')
    page.setAttribute('inert', '')
    const bar = window.innerWidth - whole.clientWidth
    whole.style.setProperty('--scroll-bar', bar > 0 && bar < 40 ? `${bar}px` : '0px')
    whole.classList.add('window-open')
  } else {
    page.removeAttribute('aria-hidden')
    page.removeAttribute('inert')
    whole.classList.remove('window-open')
    whole.style.removeProperty('--scroll-bar')
  }
}

/** The event a part of a window sends up when it has saved what was typed in it: the window then closes without asking. */
export const SAVED = 'hms:saved'

/** Says, from inside a window, that what was typed there is saved (a bill's new lines, a payment, a patient's details). */
export function saved(from: Element | null | undefined) {
  from?.dispatchEvent(new CustomEvent(SAVED, { bubbles: true }))
}
