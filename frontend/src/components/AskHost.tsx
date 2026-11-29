import { useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import { answered, attachHost, type Asking } from '../questions'
import { TextField } from './Field'
import { Popup } from './Popup'

/**
 * How long a red answer waits after its question opens before a click or tap on it counts. The question opens over the
 * button that asked, and its red answer can lie right where that button was, so the second press of a double click or
 * double tap would otherwise answer it unread.
 */
const HOLD_MS = 800

/**
 * Where the app's questions appear (see questions.ts). Drawn once, at the root of the app, so a question asked from
 * any screen, panel or pop-up opens here, above everything else.
 */
export function AskHost() {
  const [asking, setAsking] = useState<Asking | null>(null)
  useEffect(() => {
    attachHost(setAsking)
    return () => attachHost(null)
  }, [])
  return asking ? <AskWindow key={asking.id} asking={asking} /> : null
}

function AskWindow({ asking }: { asking: Asking }) {
  const [text, setText] = useState(asking.kind === 'text' ? (asking.q.value ?? '') : '')
  const yesButton = useRef<HTMLButtonElement>(null)
  const noButton = useRef<HTMLButtonElement>(null)
  const bodyId = useId()
  const settled = useRef(false)
  // The button that asked keeps the keyboard once the answer is given, as it did with the browser's own box. Noted
  // while the window is first drawn, before the window takes the keyboard for itself.
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))

  const dangerous = asking.kind !== 'tell' && Boolean(asking.q.danger)
  // When the question came on the screen (none yet: it is only now being drawn).
  const openedAt = useRef<number | null>(null)
  useEffect(() => {
    openedAt.current = performance.now()
  }, [])
  /**
   * A mouse click or a tap on the red answer (a click with a count; Enter and Space give none) in the moment after the
   * question opened is the second half of the press that asked: it is not taken, and a press of its own a moment later is.
   */
  const tooSoon = (e: MouseEvent<HTMLButtonElement>) => {
    if (dangerous && e.detail > 0 && (openedAt.current === null || performance.now() - openedAt.current < HOLD_MS)) e.preventDefault()
  }

  const finish = (yes: boolean) => {
    if (settled.current) return
    settled.current = true
    if (asking.kind === 'yes') asking.done(yes)
    else if (asking.kind === 'text') asking.done(yes ? text.trim() : null)
    else asking.done()
    answered(asking)
  }
  const latest = useRef(finish)
  useEffect(() => {
    latest.current = finish
  })

  useEffect(() => {
    // With nothing to type, the keyboard goes to a button. For a step that takes something away (cancelling a bill,
    // a refund, a removal) it goes to the one that goes back, so a key pressed without reading (Enter, Space) changes
    // nothing; for any other step, to the one that goes ahead, as the browser's own box had it.
    if (asking.kind !== 'text') (dangerous ? noButton : yesButton).current?.focus()
    // Escape answers this question and goes no further: a pop-up or side panel underneath stays open.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      latest.current(false)
    }
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      if (before && document.contains(before)) before.focus()
    }
  }, [asking.kind, before, dangerous])

  const q = asking.q
  const ok = asking.kind !== 'text' || text.trim().length >= (asking.q.min ?? 1)
  const yes = asking.kind === 'tell' ? (asking.q.ok ?? 'OK') : asking.q.yes
  const sub = asking.kind === 'tell' ? undefined : asking.q.sub

  return (
    <Popup
      title={q.title}
      sub={sub}
      size="slim"
      noClose
      alert={dangerous}
      describedBy={q.body ? bodyId : undefined}
      onClose={() => finish(false)}
      onSubmit={(e) => {
        e.preventDefault()
        if (ok) finish(true)
      }}
      foot={
        <>
          {asking.kind !== 'tell' && (
            <button ref={noButton} type="button" className="btn ghost" onClick={() => finish(false)}>
              {asking.q.no ?? 'Go back'}
            </button>
          )}
          <button ref={yesButton} type="submit" className={`btn primary${dangerous ? ' danger' : ''}`} disabled={!ok} onClick={tooSoon}>
            {yes}
          </button>
        </>
      }
    >
      {q.body && (
        <div id={bodyId} className="ask-body">
          {q.body}
        </div>
      )}
      {asking.kind === 'text' && (
        <TextField label={asking.q.label} required value={text} onChange={setText} placeholder={asking.q.placeholder} maxLength={500} />
      )}
      {asking.kind === 'text' && !ok && text.trim() !== '' && asking.q.min && (
        <p className="muted small">At least {asking.q.min} letters, please.</p>
      )}
    </Popup>
  )
}
