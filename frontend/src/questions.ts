import type { ReactNode } from 'react'

/**
 * Questions the app asks before a step it should not take by accident: "Cancel this bill?", "Why?", "You may not do
 * that." They open in the app's own small window (components/AskHost.tsx) instead of the browser's grey box, which on
 * the live site begins "hms.prasanthihospitals.com says", cannot show who or what the step is about, and takes any
 * reason typed into it without looking at it.
 *
 *   if (!(await ask({ title: 'Cancel bill B00012?', body: 'Its charges stay on the case.', yes: 'Cancel the bill', danger: true }))) return
 *   const reason = await askText({ title: 'Cancel this payment?', label: 'Why', yes: 'Cancel the payment', danger: true })
 *   if (reason === null) return
 */

export type Question = {
  /** The question itself, short: "Cancel bill B00012?" */
  title: ReactNode
  /** Who or what it is about, under the title: a patient, a bill, an amount. */
  sub?: ReactNode
  /** What happens if the answer is yes, in a sentence or two. A line break in a text starts a new line. */
  body?: ReactNode
  /** The words on the button that goes ahead: what it does ("Cancel the bill"), never just "OK". */
  yes: string
  /** The words on the button that goes back. */
  no?: string
  /**
   * A step that takes something away, gives money back or cannot be undone: its button is red, and the box opens with
   * the keyboard on the button that goes back, so Enter pressed without reading changes nothing.
   */
  danger?: boolean
}

export type TextQuestion = Question & {
  /** The label over the box: "Why is it being cancelled?" */
  label: string
  /** What the box starts with, for a name being changed. */
  value?: string
  placeholder?: string
  /** The fewest letters taken, spaces at the ends left out. Without it, anything but an empty box. */
  min?: number
}

export type Notice = {
  title: ReactNode
  body?: ReactNode
  /** The words on the one button. */
  ok?: string
}

/** One question on its way to the person, and what to do with the answer. */
export type Asking =
  | { id: number; kind: 'yes'; q: Question; done: (answer: boolean) => void }
  | { id: number; kind: 'text'; q: TextQuestion; done: (answer: string | null) => void }
  | { id: number; kind: 'tell'; q: Notice; done: () => void }

let count = 0
const waiting: Asking[] = []
let shown: Asking | null = null
let host: ((asking: Asking | null) => void) | null = null

/** The window that shows the questions says it is there (and, with null, that it has gone). */
export function attachHost(show: ((asking: Asking | null) => void) | null) {
  host = show
  show?.(shown)
}

/** The question on screen has been answered: the next one, if two came at once, takes its place. */
export function answered(asking: Asking) {
  if (shown?.id !== asking.id) return
  shown = waiting.shift() ?? null
  host?.(shown)
}

/** Plain words for the browser's own box, used only if the app's window is somehow not on the page. */
const plain = (...parts: ReactNode[]) => parts.filter((p) => typeof p === 'string' || typeof p === 'number').join('\n\n')

/** The answer that does nothing: no, no words, or (for a notice) simply done. */
function decline(asking: Asking) {
  if (asking.kind === 'yes') asking.done(false)
  else if (asking.kind === 'text') asking.done(null)
  else asking.done()
}

function put(asking: Asking) {
  // The browser's box stopped the page, so a quick second click on "Remove" could not ask again. Here it could, and
  // two yeses would remove twice: the same question asked while it is already open is answered no at once.
  const same = typeof asking.q.title === 'string' && [shown, ...waiting].some((other) => other?.kind === asking.kind && other.q.title === asking.q.title)
  if (same) return decline(asking)
  if (shown) waiting.push(asking)
  else {
    shown = asking
    host?.(shown)
  }
}

/** Asks a yes-or-no question; true if the person chose to go ahead. */
export function ask(q: Question): Promise<boolean> {
  if (!host) return Promise.resolve(window.confirm(plain(q.title, q.sub, q.body)))
  return new Promise((resolve) => put({ id: ++count, kind: 'yes', q, done: resolve }))
}

/** Asks for a few words, such as a reason; the words (trimmed), or null if the person went back. */
export function askText(q: TextQuestion): Promise<string | null> {
  if (!host) {
    const typed = window.prompt(plain(q.title, q.sub, q.body, q.label), q.value)?.trim() ?? null
    return Promise.resolve(typed && typed.length >= (q.min ?? 1) ? typed : null)
  }
  return new Promise((resolve) => put({ id: ++count, kind: 'text', q, done: resolve }))
}

/** Says something the person must read, such as why a step is not allowed; done once they have closed it. */
export function tell(q: Notice): Promise<void> {
  if (!host) {
    window.alert(plain(q.title, q.body))
    return Promise.resolve()
  }
  return new Promise((resolve) => put({ id: ++count, kind: 'tell', q, done: resolve }))
}
