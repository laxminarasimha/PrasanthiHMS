import { useId } from 'react'

type Props = {
  label: string
  options: readonly { value: string; label: string }[]
  /** The chosen value; '' when nothing is chosen. */
  value: string
  onChange: (value: string) => void
  error?: string
  required?: boolean
  /** Tapping the chosen chip again clears the choice. Off where an answer, once given, is only ever changed. */
  allowClear?: boolean
  className?: string
  disabled?: boolean
}

/**
 * One answer chosen from a few, as chips big enough to tap on a phone. It is never inside a <label>: a click on a
 * label's text would press its first chip, choosing an answer nobody gave. A value saved earlier that is not among
 * the options is still shown, as its own chip.
 */
export function ChoiceChips({ label, options, value, onChange, error, required, allowClear = true, className, disabled }: Props) {
  const id = useId()
  const shown = value && !options.some((o) => o.value === value) ? [...options, { value, label: value }] : options
  return (
    <div className={className ? `field ${className}` : 'field'}>
      <span className="field-label" id={id}>
        {label}
        {required && <span className="req"> *</span>}
      </span>
      <div className="chips choice-chips" role="group" aria-labelledby={id}>
        {shown.map((o) => {
          const on = o.value === value
          return (
            <button
              key={o.value}
              type="button"
              className={`chip ${on ? 'on' : ''}`}
              aria-pressed={on}
              disabled={disabled}
              onClick={() => {
                if (!on) onChange(o.value)
                else if (allowClear) onChange('')
              }}
            >
              {o.label}
            </button>
          )
        })}
      </div>
      {error && <span className="field-error">{error}</span>}
    </div>
  )
}
