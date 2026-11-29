import { useEffect, useRef, useState } from 'react'
import { answered, attachHost, type Asking } from '../questions'
import { TextField } from './Field'
import { Popup } from './Popup'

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
  const settled = useRef(false)
  // The button that asked keeps the keyboard once the answer is given, as it did with the browser's own box. Noted
  // while the window is first drawn, before the window takes the keyboard for itself.
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))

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
    // With nothing to type, Enter goes ahead, as it did before.
    if (asking.kind !== 'text') yesButton.current?.focus()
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
  }, [asking.kind, before])

  const q = asking.q
  const ok = asking.kind !== 'text' || text.trim().length >= (asking.q.min ?? 1)
  const danger = asking.kind !== 'tell' && asking.q.danger
  const yes = asking.kind === 'tell' ? (asking.q.ok ?? 'OK') : asking.q.yes
  const sub = asking.kind === 'tell' ? undefined : asking.q.sub

  return (
    <Popup
      title={q.title}
      sub={sub}
      size="slim"
      noClose
      onClose={() => finish(false)}
      onSubmit={(e) => {
        e.preventDefault()
        if (ok) finish(true)
      }}
      foot={
        <>
          {asking.kind !== 'tell' && (
            <button type="button" className="btn ghost" onClick={() => finish(false)}>
              {asking.q.no ?? 'Go back'}
            </button>
          )}
          <button ref={yesButton} type="submit" className={`btn primary${danger ? ' danger' : ''}`} disabled={!ok}>
            {yes}
          </button>
        </>
      }
    >
      {q.body && <div className="ask-body">{q.body}</div>}
      {asking.kind === 'text' && (
        <TextField label={asking.q.label} required value={text} onChange={setText} placeholder={asking.q.placeholder} maxLength={500} />
      )}
      {asking.kind === 'text' && !ok && text.trim() !== '' && asking.q.min && (
        <p className="muted small">At least {asking.q.min} letters, please.</p>
      )}
    </Popup>
  )
}
