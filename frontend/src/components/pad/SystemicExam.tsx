import { useRef, useState } from 'react'
import { NAD, SYSTEMS, SYSTEM_NAMES, formatHeaded, parseHeaded } from '../../padText'

type Props = {
  /** The examination as text, a system a line ("CVS: S1 S2 heard"). */
  value: string
  onChange: (value: string) => void
}

/**
 * The systemic examination a system at a time, as HealthPlix has it (the owner, 2026-12-02): a system is added with
 * its button, or all six at once, and "No abnormality in any" writes NAD in every system not yet written. Kept as the
 * one text of findings, a system a line; findings written before, under no system, stay as "Other findings".
 */
export function SystemicExam({ value, onChange }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const headings = [...SYSTEMS]
  const { known, rest } = parseHeaded(value, headings)
  // Systems opened here and not yet written in: a row with nothing in it is not part of the text.
  const [opened, setOpened] = useState<string[]>([])
  const shown = headings.filter((system) => (known[system] ?? '') !== '' || opened.includes(system))
  const write = (system: string, text: string) => {
    if (!opened.includes(system)) setOpened((list) => [...list, system])
    onChange(formatHeaded(headings, { ...known, [system]: text }, rest))
  }
  const open = (systems: string[]) => {
    setOpened((list) => [...list, ...systems.filter((system) => !list.includes(system))])
    window.setTimeout(() => box.current?.querySelector<HTMLInputElement>(`[data-system="${systems[0]}"]`)?.focus(), 0)
  }
  const waiting = headings.filter((system) => !shown.includes(system))

  return (
    <div className="systemic" ref={box}>
      {shown.map((system) => (
        <div className="system-row" key={system}>
          <label>
            <span className="system-name" title={SYSTEM_NAMES[system]}>
              {system}
            </span>
            <input data-system={system} value={known[system] ?? ''} placeholder={`${SYSTEM_NAMES[system]}: findings`} onChange={(e) => write(system, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} aria-label={`${SYSTEM_NAMES[system]} examination`} autoComplete="off" />
          </label>
          <button type="button" className="chip" onClick={() => write(system, NAD)} title="No abnormality detected" aria-label={`${SYSTEM_NAMES[system]}: no abnormality detected`}>
            NAD
          </button>
          <button
            type="button"
            className="link danger"
            onClick={() => {
              setOpened((list) => list.filter((one) => one !== system))
              onChange(formatHeaded(headings, { ...known, [system]: '' }, rest))
            }}
            aria-label={`Remove ${SYSTEM_NAMES[system]}`}
            title="Remove"
          >
            ✕
          </button>
        </div>
      ))}
      <div className="chips system-add">
        {waiting.map((system) => (
          <button key={system} type="button" className="chip" onClick={() => open([system])} title={SYSTEM_NAMES[system]}>
            + {system}
          </button>
        ))}
        {waiting.length > 1 && (
          <button type="button" className="chip" onClick={() => open(waiting)}>
            + All systems
          </button>
        )}
        {headings.some((system) => !(known[system] ?? '').trim()) && (
          <button
            type="button"
            className="chip all-nad"
            title="Writes NAD (no abnormality detected) in every system that has nothing written. What you have written is not changed."
            onClick={() => {
              setOpened([...headings])
              onChange(formatHeaded(headings, Object.fromEntries(headings.map((system) => [system, (known[system] ?? '').trim() || NAD])), rest))
            }}
          >
            ✓ No abnormality in any
          </button>
        )}
      </div>
      {rest.trim() !== '' && (
        <label className="field">
          <span className="field-label">Other findings</span>
          <textarea rows={2} value={rest} onChange={(e) => onChange(formatHeaded(headings, known, e.target.value))} />
        </label>
      )}
    </div>
  )
}
