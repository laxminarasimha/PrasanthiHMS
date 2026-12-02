import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ask, askText } from '../../questions'
import type { PartText } from '../../types'

type Props = {
  /** The part's name as the pad shows it: "Advice". */
  name: string
  /** The "from last visit" button of the part, when the last visit has something for it. */
  last?: ReactNode
  /** What is written in the part now; a part with only marks (signs, codes) gives a space, so it can be cleared. */
  text: string
  /** Whether there are words to keep for next time. */
  keepable: boolean
  /** Empties the part (its boxes, and any marks that go with them). */
  onClear: () => void
  /** The doctor's kept texts for this part. */
  kept: PartText[]
  /** Puts a kept text in. */
  onUse: (text: string) => void
  /** Keeps what is written under a name, or drops a kept text. Left out where the lists cannot be saved. */
  onKeep?: (name: string) => Promise<unknown>
  onDrop?: (name: string) => Promise<unknown>
}

/**
 * The small tools that go with one part of the visit pad, beside its name: bring it over from the last visit, put in
 * one of the doctor's own kept texts, keep what is written for next time, or clear the part. (As the small icons on
 * each part in HealthPlix; the owner, 2026-12-02.) The menu is a list under a "⋯" button, closed by a press elsewhere.
 */
export function PartTools({ name, last, text, keepable, onClear, kept, onUse, onKeep, onDrop }: Props) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => {
      if (e.target instanceof Node && !box.current?.contains(e.target)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('touchstart', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('touchstart', away)
      document.removeEventListener('keydown', key)
    }
  }, [open])

  const written = text.trim()
  const some = text.length > 0
  const keep = async () => {
    setOpen(false)
    const called = await askText({ title: `Keep this ${name.toLowerCase()} text for next time`, body: written, label: 'Name it', placeholder: 'For example: Diabetic diet', yes: 'Keep it' })
    if (called) await onKeep?.(called).catch(() => undefined)
  }
  const clear = async () => {
    setOpen(false)
    if (await ask({ title: `Clear ${name}?`, body: 'What is written in this part of the visit is removed. Nothing else on the pad changes.', yes: 'Clear it' })) onClear()
  }

  return (
    <div className="pad-side" ref={box}>
      {last}
      <button type="button" className={`link pad-more${kept.length ? ' has' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`Tools for ${name}`} title={`${name}: my kept texts, keep, clear`}>
        ⋯{kept.length > 0 && <small> {kept.length}</small>}
      </button>
      {open && (
        <div className="pad-menu" role="menu" aria-label={`Tools for ${name}`}>
          {kept.length > 0 && <small className="muted pad-menu-name">My kept texts</small>}
          {kept.map((one) => (
            <div key={one.name} className="pad-menu-row">
              <button type="button" role="menuitem" title={one.text} onClick={() => { setOpen(false); onUse(one.text) }}>
                {one.name}
              </button>
              {onDrop && (
                <button type="button" className="link danger" onClick={() => void onDrop(one.name).catch(() => undefined)} aria-label={`Remove the kept text ${one.name}`} title="Remove from my kept texts">
                  ✕
                </button>
              )}
            </div>
          ))}
          {onKeep && (
            <button type="button" role="menuitem" disabled={!keepable} onClick={() => void keep()}>
              Keep what is written, for next time…
            </button>
          )}
          <button type="button" role="menuitem" className="danger" disabled={!some} onClick={() => void clear()}>
            Clear this part
          </button>
        </div>
      )}
    </div>
  )
}
