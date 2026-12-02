import { useRef, type KeyboardEvent } from 'react'
import { formatComplaints, noComplaint, parseComplaints, type Complaint } from '../../padText'

type Props = {
  /** The complaints as text, one a line. */
  value: string
  onChange: (value: string) => void
  /** Complaints this doctor has written before, offered while one is typed. */
  known?: string[]
  invalid?: boolean
}

const FREQUENCIES = ['Constant', 'Intermittent', 'Occasional', 'Daily', 'At night', 'After food', 'On exertion']
const SEVERITIES = ['Mild', 'Moderate', 'Severe']
const COLUMNS: { key: keyof Complaint; label: string; placeholder: string; list?: string; type?: string }[] = [
  { key: 'name', label: 'Complaint', placeholder: 'What the patient reports', list: 'pad-complaints-known' },
  { key: 'frequency', label: 'Frequency', placeholder: 'How often', list: 'pad-complaint-frequency' },
  { key: 'severity', label: 'Severity', placeholder: 'How bad', list: 'pad-complaint-severity' },
  { key: 'duration', label: 'Duration', placeholder: 'e.g. 5 days' },
  { key: 'since', label: 'Since', placeholder: '', type: 'date' },
]

/**
 * The complaints as a table, as HealthPlix has it (the owner, 2026-12-02): the complaint, how often, how bad, for how
 * long and since which day. There is always one empty row at the foot. Each row is one line of the complaints' text
 * ("Cough × 5 days · Frequency: At night · Severity: Moderate · Since: 27 Nov 2026"), so the prescription reads well.
 */
export function ComplaintRows({ value, onChange, known = [], invalid }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const written = parseComplaints(value)
  const rows = written.length === 0 || written[written.length - 1].name.trim() ? [...written, noComplaint()] : written
  const focus = (row: number, col: number) => window.setTimeout(() => box.current?.querySelector<HTMLInputElement>(`[data-cell="${row}-${col}"]`)?.focus(), 0)
  const set = (row: number, key: keyof Complaint, text: string) => onChange(formatComplaints(rows.map((c, i) => (i === row ? { ...c, [key]: text } : c))))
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
    <div className="pad-table complaints" ref={box} role="table" aria-label="Complaints">
      <div className="pad-table-head" role="row">
        <span aria-hidden="true" />
        {COLUMNS.map((col) => (
          <span key={col.key} role="columnheader">
            {col.label}
          </span>
        ))}
        <span aria-hidden="true" />
      </div>
      {rows.map((c, i) => (
        <div className="pad-table-row" role="row" key={i}>
          <span className="pad-line-no" aria-hidden="true">
            {i + 1}.
          </span>
          {COLUMNS.map((col, n) => (
            <input
              key={col.key}
              data-cell={`${i}-${n}`}
              type={col.type ?? 'text'}
              list={col.list}
              // A day written some other way than a date (older notes) is shown as it was written.
              {...(col.type === 'date' && c.since && !/^\d{4}-\d{2}-\d{2}$/.test(c.since) ? { type: 'text' } : {})}
              value={c[col.key]}
              placeholder={col.placeholder}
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
      ))}
      <datalist id="pad-complaints-known">
        {known.map((text) => (
          <option key={text} value={text} />
        ))}
      </datalist>
      <datalist id="pad-complaint-frequency">
        {FREQUENCIES.map((text) => (
          <option key={text} value={text} />
        ))}
      </datalist>
      <datalist id="pad-complaint-severity">
        {SEVERITIES.map((text) => (
          <option key={text} value={text} />
        ))}
      </datalist>
    </div>
  )
}
