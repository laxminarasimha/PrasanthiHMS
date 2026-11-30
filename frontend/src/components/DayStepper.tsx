import { today } from '../format'
import { Icon } from './Icon'

type Props = {
  /** The day shown, as YYYY-MM-DD. */
  value: string
  onChange: (day: string) => void
  /** While the list is being searched across every day, the day cannot be changed. */
  disabled?: boolean
}

const shifted = (day: string, by: number) => {
  // Noon, so a clock change at midnight never lands on the same day twice or skips one.
  const d = new Date(`${day}T12:00:00`)
  d.setDate(d.getDate() + by)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * The day a list is for, with an arrow each side to go a day back or on, and "Today" to come back once another day is
 * shown (the owner, 2026-11-30: stepping through the days one by one is the usual way a desk looks back or ahead).
 * Used wherever a screen shows one day's work: the front desk, the doctor's queue, the lab.
 */
export function DayStepper({ value, onChange, disabled }: Props) {
  return (
    <span className="day-stepper">
      <button type="button" className="icon-btn" disabled={disabled} onClick={() => onChange(shifted(value, -1))} aria-label="The day before" title="The day before">
        <Icon name="back" size={18} />
      </button>
      <input type="date" className="date" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value || today())} aria-label="Day" />
      <button type="button" className="icon-btn" disabled={disabled} onClick={() => onChange(shifted(value, 1))} aria-label="The day after" title="The day after">
        <Icon name="forward" size={18} />
      </button>
      {value !== today() && !disabled && (
        <button type="button" className="btn ghost small-btn" onClick={() => onChange(today())} title="Back to today">
          Today
        </button>
      )}
    </span>
  )
}
