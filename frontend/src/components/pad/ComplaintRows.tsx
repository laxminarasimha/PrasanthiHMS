import { useRef, useState, type KeyboardEvent } from 'react'
import { complaintsWith } from '../../complaintList'
import type { OwnComplaint } from '../../types'
import { formatComplaints, noComplaint, parseComplaints, type Complaint } from '../../padText'

type Props = {
  /** The complaints as text, one a line. */
  value: string
  onChange: (value: string) => void
  /** The doctor's own complaints, offered with the hospital's. */
  own?: OwnComplaint[]
  invalid?: boolean
}

const COLUMNS: { key: keyof Complaint; label: string; placeholder: string }[] = [
  { key: 'name', label: 'Complaint', placeholder: 'What the patient reports' },
  { key: 'frequency', label: 'Frequency', placeholder: 'Freq.' },
  { key: 'severity', label: 'Severity', placeholder: 'Severity' },
  { key: 'duration', label: 'Duration', placeholder: '5 days' },
]
/** The usual answers of each box, to press instead of typing. */
const USUAL: Record<string, string[]> = {
  frequency: ['Constant', 'Intermittent', 'Occasional', 'Daily', 'At night', 'After food', 'On exertion'],
  severity: ['Mild', 'Moderate', 'Severe'],
  duration: ['1 day', '2 days', '3 days', '5 days', '1 week', '2 weeks', '1 month', '3 months', '6 months', '1 year'],
}

/**
 * The complaints as a table, as HealthPlix has it (the owner, 2026-12-02): the complaint, how often, how bad and for
 * how long. In the complaint's box the hospital's list of complaints is shown under the row, by system, and narrows
 * as a complaint is typed; in the other boxes their usual answers are shown, and pressing one goes on to the next box
 * (the owner, 2026-12-02: press, not type). There is always one empty row at the foot. Each row is one line of the complaints' text
 * ("Cough × 5 days · Frequency: At night · Severity: Moderate"), so the prescription reads well. A day written with a
 * complaint before the "Since" column was taken away stays in its line.
 */
export function ComplaintRows({ value, onChange, own, invalid }: Props) {
  const COMPLAINTS = complaintsWith(own)
  const SYSTEMS = COMPLAINTS.map((c) => c.system).filter((system, i, all) => all.indexOf(system) === i)
  const box = useRef<HTMLDivElement>(null)
  const written = parseComplaints(value)
  const rows = written.length === 0 || written[written.length - 1].name.trim() ? [...written, noComplaint()] : written
  const focus = (row: number, col: number) => window.setTimeout(() => box.current?.querySelector<HTMLInputElement>(`[data-cell="${row}-${col}"]`)?.focus(), 0)
  const set = (row: number, key: keyof Complaint, text: string) => onChange(formatComplaints(rows.map((c, i) => (i === row ? { ...c, [key]: text } : c))))
  // The box the cursor is in: what can be pressed for it is shown under its row.
  const [at, setAt] = useState<{ row: number; col: number } | null>(null)
  // On a phone: the system whose complaints are shown.
  const [system, setSystem] = useState('')
  /** A pressed answer is written and the cursor goes on: to the next box, or from the last box to the next complaint. */
  const press = (row: number, col: number, text: string) => {
    set(row, COLUMNS[col].key, text)
    if (col < COLUMNS.length - 1) focus(row, col + 1)
    else focus(row + 1, 0)
  }
  const key = (row: number, col: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      // Enter never sends the pad: it goes along the row, then to the next complaint.
      e.preventDefault()
      if (col < COLUMNS.length - 1) focus(row, col + 1)
      else if (rows[row].name.trim()) focus(row + 1, 0)
    } else if (e.key === 'Backspace' && col === 0 && row > 0 && Object.values(rows[row]).every((v) => v === '')) {
      e.preventDefault()
      onChange(formatComplaints(rows.filter((_, i) => i !== row)))
      focus(row - 1, 0)
    }
  }

  return (
    <div className="pad-table complaints" ref={box} role="table" aria-label="Complaints" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setAt(null)}>
      <div className="pad-table-head" role="row">
        <span aria-hidden="true" />
        {COLUMNS.map((col) => (
          <span key={col.key} role="columnheader">
            {col.label}
          </span>
        ))}
        <span aria-hidden="true" />
      </div>
      {rows.map((c, i) => {
        const typed = c.name.trim().toLowerCase()
        // In the complaint's box: the whole list by system while nothing is typed, then those that match what is.
        const matching = typed ? COMPLAINTS.filter((one) => one.name.toLowerCase().includes(typed) && one.name.toLowerCase() !== typed).slice(0, 14) : []
        return (
        <div className="pad-table-group" key={i}>
        <div className="pad-table-row" role="row">
          <span className="pad-line-no" aria-hidden="true">
            {i + 1}.
          </span>
          {COLUMNS.map((col, n) => (
            <input
              key={col.key}
              data-cell={`${i}-${n}`}
              value={c[col.key]}
              placeholder={col.placeholder}
              onFocus={() => setAt({ row: i, col: n })}
              onChange={(e) => set(i, col.key, e.target.value)}
              onKeyDown={(e) => key(i, n, e)}
              aria-label={n === 0 ? `Complaint ${i + 1}` : `${col.label} of complaint ${i + 1}`}
              aria-invalid={(n === 0 && invalid) || undefined}
              autoComplete="off"
            />
          ))}
          <button type="button" className="link danger" disabled={i >= written.length} onClick={() => onChange(formatComplaints(rows.filter((_, r) => r !== i)))} aria-label={`Remove complaint ${i + 1}`} title="Remove">
            ✕
          </button>
        </div>
        {at?.row === i && at.col > 0 && (
          <div className="rx-quick pad-quick" role="group" aria-label={`${COLUMNS[at.col].label} of complaint ${i + 1}`}>
            <span className="muted">{COLUMNS[at.col].label}:</span>
            {USUAL[COLUMNS[at.col].key].map((choice) => (
              // Pressed on mouse-down, so the box keeps the cursor until the next box takes it.
              <button key={choice} type="button" className={c[COLUMNS[at.col].key] === choice ? 'on' : ''} onMouseDown={(e) => (e.preventDefault(), press(i, at.col, choice))}>
                {choice}
              </button>
            ))}
          </div>
        )}
        {at?.row === i && at.col === 0 && typed !== '' && matching.length > 0 && (
          <div className="rx-quick pad-quick" role="group" aria-label={`Complaints like ${c.name}`}>
            {matching.map((one) => (
              <button key={one.name} type="button" title={one.system} onMouseDown={(e) => (e.preventDefault(), press(i, 0, one.name))}>
                {one.name}
              </button>
            ))}
          </div>
        )}
        {at?.row === i && at.col === 0 && typed === '' && (
          <div className="complaint-list wide" role="group" aria-label="Complaints by system">
            {SYSTEMS.map((system) => (
              <div className="rx-quick pad-quick" key={system}>
                <span className="muted">{system}</span>
                {COMPLAINTS.filter((one) => one.system === system).map((one) => (
                  <button key={one.name} type="button" onMouseDown={(e) => (e.preventDefault(), press(i, 0, one.name))}>
                    {one.name}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
        {/* On a phone the whole list would fill the screen: the systems first, then the complaints of the one pressed. */}
        {at?.row === i && at.col === 0 && typed === '' && (
          <div className="complaint-list narrow" role="group" aria-label="Complaints, a system at a time">
            <div className="rx-quick pad-quick">
              {SYSTEMS.map((one) => (
                <button key={one} type="button" className={system === one ? 'on' : ''} onMouseDown={(e) => (e.preventDefault(), setSystem(system === one ? '' : one))}>
                  {one}
                </button>
              ))}
            </div>
            {system && (
              <div className="rx-quick pad-quick of-system">
                {COMPLAINTS.filter((one) => one.system === system).map((one) => (
                  <button key={one.name} type="button" onMouseDown={(e) => (e.preventDefault(), press(i, 0, one.name))}>
                    {one.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        </div>
        )
      })}
    </div>
  )
}
