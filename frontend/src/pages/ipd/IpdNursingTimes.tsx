import { useEffect, useId, useState, type FormEvent } from 'react'
import { PageBar } from '../../components/PageBar'
import { api, fieldErrors, type FieldErrors } from '../../api'
import { useAuth } from '../../auth'
import { TextField } from '../../components/Field'
import { useUnsaved } from '../../unsaved'
import { roundClock } from './chartClock'
import type { NursingTimes } from './nursingTypes'

type NumberKey = 'handover_opens_minutes' | 'handover_write_minutes' | 'handover_take_urgent_minutes' | 'vitals_hours' | 'fall_risk_hours' | 'fall_risk_first_hours'

/** The nursing reminders' numbers, each with the range the server takes. */
const NUMBERS: { key: NumberKey; label: string; min: number; max: number }[] = [
  { key: 'handover_opens_minutes', label: 'Handover reminder opens (minutes before)', min: 0, max: 240 },
  { key: 'handover_write_minutes', label: 'Handover note written until (minutes after)', min: 30, max: 360 },
  { key: 'handover_take_urgent_minutes', label: 'A note not taken presses (minutes after)', min: 0, max: 240 },
  { key: 'vitals_hours', label: 'Vitals every (hours)', min: 1, max: 24 },
  { key: 'fall_risk_hours', label: 'Fall-risk score every (hours)', min: 1, max: 168 },
  { key: 'fall_risk_first_hours', label: 'First fall-risk score within (hours of admission)', min: 1, max: 48 },
]

type Draft = { handover_times: string[] } & Record<NumberKey, string>

const draftOf = (t: NursingTimes): Draft => {
  const draft = { handover_times: [...t.handover_times] } as Draft
  for (const n of NUMBERS) draft[n.key] = String(t[n.key])
  return draft
}
const sameAs = (d: Draft, t: NursingTimes) => JSON.stringify(d) === JSON.stringify(draftOf(t))
/** A whole number typed is sent as one; anything else as typed, for the server to say what is wrong with it. */
const numberOf = (typed: string) => (/^\d+$/.test(typed.trim()) ? Number(typed.trim()) : typed)

/**
 * The nursing times: when the nurses hand over (8 AM and 8 PM by the owner's answer), how long before each its reminder
 * opens and how long after it a note is still written for it, when a note not taken presses, and how often the vitals
 * and the fall-risk score fall due. Read by everyone; changed by those who change the medicine times (a doctor or the
 * admin), at once: a note keeps the handover it was marked for, so nothing already marked moves. The fluid day is fixed
 * in this release.
 */
export function IpdNursingTimes() {
  const canChange = Boolean(useAuth().user?.can_approve_ipd)
  const timesLabel = useId()
  const [saved, setSaved] = useState<NursingTimes | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api
      .get<NursingTimes>('/ipd/nursing-times')
      .then((res) => {
        setSaved(res.data)
        setDraft(draftOf(res.data))
      })
      .catch(() => undefined)
  }, [])

  // Times typed and not saved are asked about before the page is left, as any half-filled form is.
  const changed = Boolean(saved && draft && !sameAs(draft, saved))
  useUnsaved(changed, 'The nursing times are not saved yet. Leave without saving them?')

  if (!saved || !draft) return null

  const setTime = (i: number, value: string) => setDraft({ ...draft, handover_times: draft.handover_times.map((t, j) => (j === i ? value : t)) })
  const save = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    setNotice('')
    const body: Record<string, unknown> = { handover_times: draft.handover_times.map((t) => t.trim()) }
    for (const n of NUMBERS) body[n.key] = numberOf(draft[n.key])
    try {
      const res = await api.put<NursingTimes>('/ipd/nursing-times', body)
      setSaved(res.data)
      setDraft(draftOf(res.data))
      setNotice('Saved. The new times apply now; a handover note already marked keeps the handover it was marked for.')
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }

  const named = new Set<string>(['handover_times', ...NUMBERS.map((n) => n.key)])
  const other = Object.entries(errors).find(([key]) => !named.has(key))

  return (
    <form className="card" onSubmit={save} noValidate>
      <PageBar>
        <div className="grow">
          <h1>Nursing times</h1>
          <span className="muted">When the nurses hand over, and how often the vitals and the fall-risk score fall due. To do and the Ward view remind the ward by these.</span>
        </div>
      </PageBar>
      {notice && <p className="notice">{notice}</p>}

      <div className="field">
        <span className="field-label" id={timesLabel}>
          Handover times
        </span>
        <div className="nursing-times-handovers" role="group" aria-labelledby={timesLabel}>
          {draft.handover_times.map((time, i) => (
            <span key={i} className="nursing-time">
              <input type="time" aria-label={`Handover time ${i + 1}`} value={time} disabled={!canChange} onChange={(e) => setTime(i, e.target.value)} aria-invalid={Boolean(errors.handover_times)} />
              {canChange && draft.handover_times.length > 1 && (
                <button type="button" className="btn ghost small-btn" onClick={() => setDraft({ ...draft, handover_times: draft.handover_times.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              )}
            </span>
          ))}
          {canChange && (
            <button type="button" className="btn ghost small-btn" onClick={() => setDraft({ ...draft, handover_times: [...draft.handover_times, ''] })}>
              + Add a handover time
            </button>
          )}
        </div>
        {errors.handover_times && <span className="field-error">{errors.handover_times}</span>}
      </div>
      <p className="muted small">
        The nurse going off duty writes a handover note for each patient; the nurse coming on presses Taken. Its reminder opens {saved.handover_opens_minutes} minutes before each time and stays until {saved.handover_write_minutes} minutes after it; a
        note not taken presses {saved.handover_take_urgent_minutes} minutes after the handover, and is to be taken until the next handover’s reminder opens. Times closer together than a reminder’s whole length are refused.
      </p>

      <div className="nursing-times-grid">
        {NUMBERS.map((n) => (
          <TextField
            key={n.key}
            label={n.label}
            type="number"
            inputMode="numeric"
            min={n.min}
            max={n.max}
            value={draft[n.key]}
            onChange={(value) => setDraft({ ...draft, [n.key]: value })}
            disabled={!canChange}
            error={errors[n.key]}
          />
        ))}
      </div>
      <p className="muted small">
        Vitals are a round with temperature, pulse and breathing rate together; a BP or SpO₂ check alone does not count. The fall-risk score is due at admission, then every {saved.fall_risk_hours} hours, and again after a bed move, a fall
        or an operation, or when a case is reopened. The fluid day runs from {roundClock(saved.fluid_day_starts)} to {roundClock(saved.fluid_day_starts)}: it is fixed in this release.
      </p>

      {other && <p className="form-error">{other[1]}</p>}
      {canChange ? (
        <div className="panel-foot row">
          {changed && (
            <button type="button" className="btn ghost" onClick={() => setDraft(draftOf(saved))}>
              Undo changes
            </button>
          )}
          <button className="btn primary" disabled={saving || !changed}>
            {saving ? 'Saving…' : 'Save nursing times'}
          </button>
        </div>
      ) : (
        <p className="muted small">Only a doctor or the admin can change the nursing times.</p>
      )}
    </form>
  )
}
