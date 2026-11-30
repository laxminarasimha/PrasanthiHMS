import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { api, fieldErrors, type FieldErrors } from '../api'
import { AGE_UNITS, TITLES } from '../format'
import { recentLine, useRecentPatients, type RecentPatient } from '../recentPatients'
import type { Patient } from '../types'
import { Field } from './Field'
import { SameMobile } from './SameMobile'
import { PatientLink } from './PatientLink'

type Props = {
  patient: Patient | null
  onChange: (patient: Patient | null) => void
  error?: string
  /** Offer the patients recently in the hospital before anything is typed: for billing, lab orders and admitting. */
  recent?: boolean
  /** Start at the new patient's details instead of the search: the person is known not to be on file. */
  adding?: boolean
  /** What was typed while looking for them: digits start the mobile number, anything else the name. */
  typed?: string
}

const summary = (p: Patient) => `${p.uhid} · ${p.age_label} / ${p.gender.charAt(0).toUpperCase()} · ${p.mobile}`

/** Finds a registered patient by name, mobile or patient ID, or registers a new one on the spot. */
export function PatientPicker({ patient, onChange, error, recent: offerRecent, adding: startAdding = false, typed = '' }: Props) {
  const [search, setSearch] = useState('')
  const [matches, setMatches] = useState<Patient[]>([])
  const [adding, setAdding] = useState(startAdding)
  const [form, setForm] = useState(() => ({ title: '', name: /^\d+$/.test(typed.trim()) ? '' : typed.trim(), gender: '', age: '', age_unit: 'years', mobile: /^\d+$/.test(typed.trim()) ? typed.trim() : '' }))
  const [errors, setErrors] = useState<FieldErrors>({})

  // The words the matches were found for. An answer to an earlier search is never shown against a later one, and
  // "no match found" is only said once the search for what is in the box now has really come back empty.
  const [foundFor, setFoundFor] = useState('')
  const [at, setAt] = useState(0)
  const { recent, ask } = useRecentPatients()
  useEffect(() => {
    if (offerRecent && !patient) ask()
  }, [offerRecent, patient, ask])
  useEffect(() => {
    const q = search.trim()
    if (q.length < 2) return
    let stale = false
    const timer = setTimeout(() => {
      api
        .get<{ data: Patient[] }>('/patients', { params: { q } })
        .then((res) => {
          if (stale) return
          setMatches(res.data.data.slice(0, 6))
          setFoundFor(q)
          setAt(0)
        })
        .catch(() => undefined)
    }, 250)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [search])

  if (patient) {
    return (
      <div className="chosen">
        <div>
          <strong>
            <PatientLink id={patient.id} bills newTab>
              {patient.name}
            </PatientLink>
          </strong>
          <small className="muted">{summary(patient)}</small>
        </div>
        <button type="button" className="link" onClick={() => onChange(null)}>
          Change
        </button>
      </div>
    )
  }

  const register = async (e: FormEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setErrors({})
    try {
      const res = await api.post<Patient>('/patients', { ...form, title: form.title || null })
      setAdding(false)
      setForm({ title: '', name: '', gender: '', age: '', age_unit: 'years', mobile: '' })
      onChange(res.data)
    } catch (err) {
      setErrors(fieldErrors(err))
    }
  }

  // A phone booking or a rush: only the name and number now, the rest when they arrive.
  const temporary = async () => {
    setErrors({})
    try {
      const res = await api.post<Patient>('/patients/temporary', { name: form.name, mobile: form.mobile })
      setAdding(false)
      onChange(res.data)
    } catch (err) {
      setErrors(fieldErrors(err))
    }
  }

  if (adding) {
    const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }))
    return (
      <div className="quick-patient">
        <div className="row">
          <strong className="grow">New patient</strong>
          <button type="button" className="link" onClick={() => setAdding(false)}>
            Search instead
          </button>
        </div>
        <div className="grid gap-top">
          <Field label="Name" required error={errors.name}>
            <input value={form.name} onChange={(e) => set('name')(e.target.value)} autoFocus />
          </Field>
          <Field label="Mobile" required error={errors.mobile}>
            <input inputMode="numeric" maxLength={10} value={form.mobile} onChange={(e) => set('mobile')(e.target.value)} />
          </Field>
          <SameMobile
            mobile={form.mobile}
            onUse={(p) => {
              setAdding(false)
              onChange(p)
            }}
          />
          <Field label="Gender" required error={errors.gender}>
            <select value={form.gender} onChange={(e) => set('gender')(e.target.value)}>
              <option value="">Select</option>
              <option value="male">Male</option>
              <option value="female">Female</option>
              <option value="other">Other</option>
            </select>
          </Field>
          <Field label="Age" required error={errors.age}>
            <div className="row">
              <input type="number" min={0} max={130} value={form.age} onChange={(e) => set('age')(e.target.value)} />
              <select value={form.age_unit} onChange={(e) => set('age_unit')(e.target.value)} aria-label="Age in">
                {AGE_UNITS.map((u) => (
                  <option key={u.value} value={u.value}>
                    {u.label}
                  </option>
                ))}
              </select>
            </div>
          </Field>
          <Field label="Title" error={errors.title}>
            <select value={form.title} onChange={(e) => set('title')(e.target.value)}>
              <option value="">None</option>
              {TITLES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="row gap-top">
          <span className="muted small grow">Other details can be added later under Patients.</span>
          <button type="button" className="btn ghost" onClick={temporary} title="Book with only the name and mobile number; the rest is filled in when they arrive">
            Add as temporary
          </button>
          <button type="button" className="btn primary" onClick={register}>
            Register
          </button>
        </div>
      </div>
    )
  }

  const ready = search.trim().length >= 2 && foundFor === search.trim()
  // Before anything is typed, the people most likely to be meant: those in the hospital now or in the last few days.
  const offering = Boolean(offerRecent) && search.trim().length < 2
  const shown: (Patient | RecentPatient)[] = ready ? matches : offering ? recent.slice(0, 8) : []
  // The arrow keys walk the matches and Enter takes the highlighted one, as in the other search boxes.
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setAt((i) => Math.min(i + 1, shown.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setAt((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      // Never the form around it: Enter here chooses a patient, or does nothing while the search is still running.
      e.preventDefault()
      const chosen = shown[Math.min(at, shown.length - 1)]
      if (chosen) onChange(chosen)
    }
  }

  return (
    <Field label="Patient" required error={error}>
      <input type="search" autoFocus placeholder="Search by name, mobile or patient ID" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={onKey} />
      {shown.length > 0 && (
        <ul className="picker">
          {offering && <li className="picker-head">Recently in the hospital</li>}
          {shown.map((p, i) => (
            <li key={p.id}>
              <button type="button" className={i === at ? 'on' : ''} onClick={() => onChange(p)} onMouseEnter={() => setAt(i)}>
                <strong>{p.name}</strong>
                <small className="muted">{summary(p)}</small>
                {'recent' in p && (
                  <small className={p.recent.here ? 'recent-why here' : 'recent-why'}>
                    {recentLine(p.recent)}
                  </small>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="link add-medicine"
        onClick={() => {
          // Carry over what was typed: digits are a mobile number, anything else a name.
          const typed = search.trim()
          setForm((f) => ({ ...f, name: /^\d+$/.test(typed) ? '' : typed, mobile: /^\d+$/.test(typed) ? typed : '' }))
          setAdding(true)
        }}
      >
        + Add new patient{ready && shown.length === 0 ? ' (no match found)' : ''}
      </button>
    </Field>
  )
}
