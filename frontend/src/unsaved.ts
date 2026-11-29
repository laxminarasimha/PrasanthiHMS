import { useEffect } from 'react'
import { ask } from './questions'

/**
 * Work typed but not yet saved, such as a doctor's visit notes or a half-made pharmacy bill. A screen says so
 * with useUnsaved (or setUnsaved); anything that would take the person away asks first, through leaveThen.
 *
 * Three ways of leaving are covered here for every screen at once: closing or reloading the tab (the browser's own
 * "leave site?"), clicking any link inside the app, and the browser's Back and Forward buttons (both asked in the app's
 * own box). A screen that swaps what it shows without changing the address (tabs, another row) goes through
 * leaveThen() itself.
 */
let warning: string | null = null
/** The screens with work not saved, each saying so again whenever the address moves (see useUnsaved). */
const onScreen = new Set<() => void>()

export function setUnsaved(message: string | null) {
  warning = message
}

/** Says, for as long as `dirty` is true, that leaving this screen would lose something. */
export function useUnsaved(dirty: boolean, message: string) {
  useEffect(() => {
    if (!dirty) return
    const say = () => {
      warning = message
    }
    say()
    // "Leave without saving" lets go of the warning, then moves. A move that leaves this screen and what was typed on
    // the page (a notice or link to the screen already shown, its address written another way) says it again, so the
    // next way out still asks. A screen that is left goes from the page, and its warning with it.
    onScreen.add(say)
    return () => {
      onScreen.delete(say)
      if (warning === message) warning = null
    }
  }, [dirty, message])
}

/** The same, for a screen that would rather place it in its markup than call the hook. Draws nothing. */
export function UnsavedGuard({ on, message }: { on: boolean; message: string }) {
  useUnsaved(on, message)
  return null
}

/** The question for the app's own box: the line saying what would be lost, then "Leave without saving it?" as its title. */
function question(message: string) {
  const split = message.lastIndexOf('. ')
  return split > 0 ? { title: message.slice(split + 2), body: message.slice(0, split + 1) } : { title: message }
}

/**
 * Goes ahead with `action` (a tab, a panel, another page) if nothing typed would be lost; otherwise asks first, in the
 * app's own box, and goes ahead only if the person chooses to leave. What was typed is then let go.
 */
export function leaveThen(action: () => void) {
  if (!warning) return action()
  void ask({ ...question(warning), yes: 'Leave without saving', no: 'Stay here', danger: true }).then((leave) => {
    if (!leave) return
    warning = null
    action()
  })
}

/**
 * The same question answered at once, in the browser's own box, for a screen that still needs a yes or no on the spot
 * (the IPD notes' Cancel, until it moves to leaveThen). True if there is nothing to lose, or the person agrees to lose it.
 */
export function canLeave(): boolean {
  if (!warning) return true
  if (window.confirm(warning)) {
    warning = null
    return true
  }
  return false
}

// Closing the tab or reloading the page: the browser shows its own "leave site?" question.
window.addEventListener('beforeunload', (e) => {
  if (warning) e.preventDefault()
})

// A link to another page of the app, clicked anywhere: stopped on the way down, before the link itself acts, and
// followed for real once the person chooses to leave (the warning is gone by then, so it goes straight through).
document.addEventListener(
  'click',
  (e) => {
    if (!warning || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const link = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    // A print page opening in its own tab, or a file being saved, takes nobody away from this screen.
    if (!link || link.target === '_blank' || link.hasAttribute('download') || link.origin !== window.location.origin) return
    if (link.pathname === window.location.pathname && link.search === window.location.search) return
    e.preventDefault()
    e.stopPropagation()
    leaveThen(() => {
      // A link that has gone from the page meanwhile (a menu that closed) is followed by loading its address.
      if (document.contains(link)) link.click()
      else window.location.assign(link.href)
    })
  },
  true,
)

// The browser's Back and Forward buttons. The router numbers each page in the history as it goes (state.idx), so when
// the person chooses to stay, the history is stepped back to the page they were on. This listener is added before the
// router's own, so the router never hears of a move that was refused, nor of the step that undoes it.
let here: number | null = typeof window.history.state?.idx === 'number' ? window.history.state.idx : null
let undoing = false
/** The address moved (a link, a tab or filter kept in the address, Back or Forward that went ahead). */
const remember = () => {
  if (typeof window.history.state?.idx === 'number') here = window.history.state.idx
  onScreen.forEach((say) => say())
}
for (const method of ['pushState', 'replaceState'] as const) {
  const original = window.history[method].bind(window.history)
  window.history[method] = (...args: Parameters<History['pushState']>) => {
    original(...args)
    remember()
  }
}
window.addEventListener('popstate', (e) => {
  if (undoing) {
    undoing = false
    e.stopImmediatePropagation()
    return
  }
  const to = typeof window.history.state?.idx === 'number' ? (window.history.state.idx as number) : null
  if (warning && here !== null && to !== null && to !== here) {
    // Stepped back to where the person was, then asked; on "leave" the same step is taken again, and this time the
    // router hears of it.
    e.stopImmediatePropagation()
    const from = here
    undoing = true
    window.history.go(from - to)
    leaveThen(() => window.history.go(to - from))
    return
  }
  remember()
})
