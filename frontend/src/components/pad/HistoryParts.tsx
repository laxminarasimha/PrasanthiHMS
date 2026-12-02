import { useState } from 'react'
import { PAST, addSaying, formatHeaded, parseHeaded, promptFor } from '../../padText'

type Props = {
  /** The history as text, a heading a line. */
  value: string
  onChange: (value: string) => void
  /** What each complaint of this visit is called: each has its own line of history. */
  complaints: string[]
}

/** The usual entries of each part of the past history, to press. */
const USUAL: Record<string, string[]> = {
  'Past illnesses': ['Diabetes', 'Hypertension', 'Asthma', 'Thyroid disorder', 'Heart disease', 'Tuberculosis', 'Epilepsy', 'Kidney disease', 'Nothing significant'],
  'Past surgeries': ['Appendicectomy', 'Caesarean section', 'Hernia repair', 'Cholecystectomy', 'Hysterectomy', 'Cataract surgery', 'None'],
  'Personal history': ['Smoker', 'Non-smoker', 'Alcohol', 'No alcohol', 'Tobacco chewing', 'Mixed diet', 'Vegetarian', 'Sleep normal', 'Bowel and bladder regular'],
  'Family history': ['Diabetes', 'Hypertension', 'Heart disease', 'Cancer', 'Tuberculosis', 'Nothing significant'],
}

/**
 * The history, in the two parts a doctor takes it in (the owner, 2026-12-02). First the history of the present
 * illness: a line for each complaint of this visit, with what to ask about it and the usual answers to press. Then the
 * past history, as small boxes: illnesses, surgeries, personal and family history. All of it is the one history text,
 * a heading a line, so it prints and is brought over from an earlier visit as before; anything written before these
 * boxes is kept under "Other history".
 */
export function HistoryParts({ value, onChange, complaints }: Props) {
  // A complaint named twice has one line; one named as a past heading would be taken for it, so it is left out.
  const mine = complaints.filter((name, i) => complaints.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === i && !PAST.some((p) => p.toLowerCase() === name.toLowerCase()))
  const headings = [...mine, ...PAST]
  const { known, rest } = parseHeaded(value, headings)
  const [at, setAt] = useState('')
  const write = (heading: string, text: string) => onChange(formatHeaded(headings, { ...known, [heading]: text }, rest))
  const sayings = (heading: string, list: string[]) =>
    at === heading && (
      <div className="chips pad-sayings">
        {list
          .filter((saying) => !(known[heading] ?? '').toLowerCase().includes(saying.toLowerCase()))
          .map((saying) => (
            // Pressed on mouse-down, so the box keeps the cursor.
            <button key={saying} type="button" className="chip" onMouseDown={(e) => (e.preventDefault(), write(heading, addSaying(known[heading] ?? '', saying)))}>
              {saying}
            </button>
          ))}
      </div>
    )

  return (
    <div className="history-parts">
      <h4>Of the present illness</h4>
      {mine.length === 0 && <p className="muted small">Write a complaint above: a line to describe each one comes here, with what to ask about it.</p>}
      {mine.map((name) => {
        const prompt = promptFor(name)
        return (
          <div className="hpi-row" key={name}>
            <label>
              <span className="hpi-name">{name}</span>
              <input value={known[name] ?? ''} placeholder={prompt.ask} onFocus={() => setAt(name)} onChange={(e) => write(name, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} aria-label={`About ${name}`} autoComplete="off" />
            </label>
            {at === name && <small className="muted hpi-ask">Ask: {prompt.ask}</small>}
            {sayings(name, prompt.say)}
          </div>
        )
      })}

      <h4>Past history</h4>
      <div className="past-boxes">
        {PAST.map((heading) => (
          <div className="past-box" key={heading}>
            <label>
              <span className="field-label">{heading}</span>
              <input value={known[heading] ?? ''} placeholder={heading === 'Personal history' ? 'Smoking, alcohol, diet, sleep' : 'None known'} onFocus={() => setAt(heading)} onChange={(e) => write(heading, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} autoComplete="off" />
            </label>
          </div>
        ))}
      </div>
      {PAST.map((heading) => (
        <div key={heading}>{sayings(heading, USUAL[heading])}</div>
      ))}
      {rest.trim() !== '' && (
        <label className="field">
          <span className="field-label">Other history</span>
          <textarea rows={2} value={rest} onFocus={() => setAt('')} onChange={(e) => onChange(formatHeaded(headings, known, e.target.value))} />
        </label>
      )}
    </div>
  )
}
