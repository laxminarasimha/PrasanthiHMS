import { ChoiceChips } from '../../components/ChoiceChips'
import { clock } from '../../format'
import { inputValue, stamp } from './chartClock'
import { IO_COLUMNS, type IoColumn, type RoundDraftLine, type RoundFieldsProps, type RoundTimeProps } from './nursingTypes'
import { FLACC, flaccTotal, NRS_SCORES, painWords } from './painScales'
import { blankLine, flaccPoints, IO_FORM, lineError, READING_PAIRS } from './roundForm'

const SCALES = [
  { value: 'nrs', label: '0 to 10' },
  { value: 'flacc', label: 'FLACC' },
]
const NRS = NRS_SCORES.map((n) => ({ value: String(n), label: String(n) }))
const POINTS = ['0', '1', '2'].map((p) => ({ value: p, label: p }))

/**
 * A round's figures as they are typed: the readings two to a row in the booklet's order, the pain on the scale
 * offered first (the one last used on the stay, else the age's; either may be chosen for one score), and each column
 * of intake and output on its own row, its usual kind already chosen and "+ another" for a second drain. Nothing is
 * filled in: an empty box sends nothing, and Nil is its own chip. No time box here: the form that holds these draws
 * RoundTime. A nursing note draws the same, without intake and output.
 */
export function RoundFields({ value, onChange, errors, prefix = '', show, painScale, disabled }: RoundFieldsProps) {
  const error = (key: string) => errors[`${prefix}${key}`]
  const lines = (column: IoColumn): RoundDraftLine[] => value.io[column] ?? [blankLine(column)]
  const setLines = (column: IoColumn, next: RoundDraftLine[]) => onChange({ ...value, io: { ...value.io, [column]: next } })
  const setLine = (column: IoColumn, at: number, line: RoundDraftLine) => setLines(column, lines(column).map((l, i) => (i === at ? line : l)))
  const scale = value.pain_scale || painScale || ''
  const total = scale === 'flacc' ? flaccTotal(value.pain_detail) : null

  return (
    <div className="round-fields">
      <div className="round-boxes">
        {READING_PAIRS.map((pair) => (
          <div key={pair[0].key} className="round-pair">
            {pair.map(({ key, label, unit, decimal }) => (
              <label key={key} className="round-box">
                <span className="field-label">
                  {label} <small>{unit}</small>
                </span>
                <input
                  type="number"
                  inputMode={decimal ? 'decimal' : 'numeric'}
                  step={decimal ? '0.1' : '1'}
                  value={value[key]}
                  disabled={disabled}
                  aria-invalid={Boolean(error(key))}
                  onChange={(e) => onChange({ ...value, [key]: e.target.value })}
                />
                {error(key) && <span className="field-error">{error(key)}</span>}
              </label>
            ))}
          </div>
        ))}
      </div>

      {show.pain && (
        <div className="round-pain">
          <ChoiceChips label="Pain scale" options={SCALES} value={scale} onChange={(next) => onChange({ ...value, pain_scale: next === 'flacc' ? 'flacc' : next === 'nrs' ? 'nrs' : '' })} allowClear={false} disabled={disabled} error={error('pain_scale')} />
          {scale === 'nrs' && (
            <div className="round-nrs">
              <ChoiceChips label="Pain score" options={NRS} value={value.pain_score} onChange={(next) => onChange({ ...value, pain_scale: 'nrs', pain_score: next })} disabled={disabled} error={error('pain_score')} />
              {value.pain_score !== '' && <p className="round-pain-word">{painWords('nrs', Number(value.pain_score))}</p>}
            </div>
          )}
          {scale === 'flacc' && (
            <div className="round-flacc">
              {FLACC.map(({ key, label, words }) => {
                const chosen = value.pain_detail[key]
                return (
                  <div key={key} className="round-flacc-item">
                    <ChoiceChips
                      label={label}
                      options={POINTS}
                      value={chosen === undefined ? '' : String(chosen)}
                      onChange={(next) => {
                        const points = flaccPoints(next)
                        const detail = { ...value.pain_detail }
                        if (points === undefined) delete detail[key]
                        else detail[key] = points
                        onChange({ ...value, pain_scale: 'flacc', pain_detail: detail })
                      }}
                      disabled={disabled}
                      error={error(`pain_detail.${key}`)}
                    />
                    <small className="round-hint">{words.map((w, points) => `${points} ${w}`).join(' · ')}</small>
                  </div>
                )
              })}
              <p className="round-pain-word">{total === null ? 'Choose all five for the FLACC total.' : `FLACC total ${total}`}</p>
              {error('pain_score') && <span className="field-error">{error('pain_score')}</span>}
            </div>
          )}
          {error('pain_detail') && <span className="field-error">{error('pain_detail')}</span>}
        </div>
      )}

      {show.io && (
        <div className="round-io">
          {IO_COLUMNS.map((column) => {
            const form = IO_FORM[column]
            const columnLines = lines(column)
            return (
              <fieldset key={column} className="round-io-col" disabled={disabled}>
                <legend>
                  {form.label} <small>ml · {form.direction === 'in' ? 'intake' : 'output'}</small>
                </legend>
                {columnLines.map((line, at) => {
                  const amountError = lineError(errors, value, column, at, 'amount_ml', prefix)
                  const kindError = lineError(errors, value, column, at, 'kind', prefix)
                  return (
                    <div key={at} className="round-line">
                      <label className="round-amount">
                        <span className="field-label">{columnLines.length > 1 ? `${form.label} ${at + 1}` : form.label} (ml)</span>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={10000}
                          step="1"
                          value={line.nil ? '' : line.amount_ml}
                          placeholder={line.nil ? 'Nil' : ''}
                          disabled={disabled || line.nil === true}
                          aria-invalid={Boolean(amountError)}
                          onChange={(e) => setLine(column, at, { ...line, amount_ml: e.target.value })}
                        />
                      </label>
                      {form.kinds.length > 1 && <ChoiceChips label="What" className="round-kinds" options={form.kinds} value={line.kind} onChange={(kind) => setLine(column, at, { ...line, kind })} allowClear={form.usual === ''} disabled={disabled} error={kindError} />}
                      {form.nil && (
                        <button type="button" className={`chip round-nil ${line.nil ? 'on' : ''}`} aria-pressed={line.nil === true} disabled={disabled} onClick={() => setLine(column, at, { ...line, nil: !line.nil, amount_ml: '' })}>
                          Nil (none passed)
                        </button>
                      )}
                      {columnLines.length > 1 && (
                        <button type="button" className="link round-drop" disabled={disabled} onClick={() => setLines(column, columnLines.filter((_, i) => i !== at))}>
                          Take this line off
                        </button>
                      )}
                      {amountError && <span className="field-error">{amountError}</span>}
                    </div>
                  )
                })}
                <button type="button" className="link round-another" disabled={disabled} onClick={() => setLines(column, [...columnLines, blankLine(column)])}>
                  {form.another}
                </button>
              </fieldset>
            )
          })}
          {error('fluids') && <span className="field-error">{error('fluids')}</span>}
        </div>
      )}
    </div>
  )
}

/**
 * When the round was taken: "Now" (the server stamps it at save, never the phone), in the first hour of a fluid day
 * "8:00 AM (closes the day ending now)", or "Taken at another time…" with its box. Nothing is chosen for the nurse but
 * Now.
 */
export function RoundTime({ value, onChange, error, closesDayAt }: RoundTimeProps) {
  const other = !value.now && value.at !== closesDayAt
  return (
    <div className="round-time field">
      <span className="field-label">Time</span>
      <div className="chips choice-chips" role="group" aria-label="When it was taken">
        <button type="button" className={`chip ${value.now ? 'on' : ''}`} aria-pressed={value.now} onClick={() => onChange({ now: true })}>
          Now
        </button>
        {closesDayAt && (
          <button type="button" className={`chip ${!value.now && value.at === closesDayAt ? 'on' : ''}`} aria-pressed={!value.now && value.at === closesDayAt} onClick={() => onChange({ now: false, at: closesDayAt })}>
            {clock(closesDayAt)} (closes the day ending now)
          </button>
        )}
        <button type="button" className={`chip ${other ? 'on' : ''}`} aria-pressed={other} onClick={() => onChange({ now: false, at: '' })}>
          Taken at another time…
        </button>
      </div>
      {other && (
        <label className="round-at">
          <span className="field-label">Time it was taken</span>
          <input type="datetime-local" value={inputValue(value.now ? '' : value.at)} aria-invalid={Boolean(error)} onChange={(e) => onChange({ now: false, at: stamp(e.target.value) })} />
        </label>
      )}
      {error && <span className="field-error">{error}</span>}
    </div>
  )
}
