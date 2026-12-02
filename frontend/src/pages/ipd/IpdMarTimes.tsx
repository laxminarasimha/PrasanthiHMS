import { useEffect, useState, type FormEvent } from 'react'
import { PageBar } from '../../components/PageBar'
import { api, fieldErrors, type FieldErrors } from '../../api'
import { useAuth } from '../../auth'
import { today } from '../../format'
import { useUnsaved } from '../../unsaved'
import { addDays, shortDate, slotWord } from './chartClock'
import type { MedicineTimes, MedicineTimesSave } from './marTypes'

const WORDS: { key: 'od' | 'bd' | 'tds' | 'qid'; label: string; count: number }[] = [
  { key: 'od', label: 'Once a day (OD)', count: 1 },
  { key: 'bd', label: 'Twice a day (BD)', count: 2 },
  { key: 'tds', label: 'Three times a day (TDS)', count: 3 },
  { key: 'qid', label: 'Four times a day (QID)', count: 4 },
]
const PARTS: { key: 'morning' | 'afternoon' | 'night'; label: string }[] = [
  { key: 'morning', label: 'Morning' },
  { key: 'afternoon', label: 'Afternoon' },
  { key: 'night', label: 'Night' },
]
const KEYS = ['od', 'bd', 'tds', 'qid', 'morning', 'afternoon', 'night'] as const

const saveOf = (t: MedicineTimesSave): MedicineTimesSave => ({ od: t.od, bd: t.bd, tds: t.tds, qid: t.qid, morning: t.morning, afternoon: t.afternoon, night: t.night })
const sameAs = (a: MedicineTimesSave, b: MedicineTimesSave) => JSON.stringify(saveOf(a)) === JSON.stringify(saveOf(b))
/** "BD 10 AM, 10 PM · …": the ticks in force, in a line. */
const inWords = (t: MedicineTimesSave) =>
  [...WORDS.map((w) => `${w.key.toUpperCase()} ${t[w.key].map(slotWord).join(', ')}`), ...PARTS.map((p) => `${p.label.toLowerCase()} ${slotWord(t[p.key])}`)].join(' · ')

/**
 * When the medicine chart's words fall due: the chart times OD, BD, TDS and QID take, and the times of the three day
 * parts that "1-0-1" and the like are read by. Each order written with its own ticks keeps them; older orders that
 * follow a word move to new times from the next chart day, and doses already recorded stay where they are.
 */
export function IpdMarTimes() {
  const canChange = Boolean(useAuth().user?.can_approve_ipd)
  const [saved, setSaved] = useState<MedicineTimes | null>(null)
  const [times, setTimes] = useState<MedicineTimesSave | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api
      .get<MedicineTimes>('/ipd/medicine-times')
      .then((res) => {
        setSaved(res.data)
        setTimes(saveOf(res.data))
      })
      .catch(() => undefined)
  }, [])

  // Times ticked and not saved are asked about before the page is left, as any half-filled form is.
  const changed = Boolean(saved && times && !sameAs(times, saved))
  useUnsaved(changed, 'The medicine chart times are not saved yet. Leave without saving them?')

  if (!saved || !times) return null

  // The next chart day by this computer's date: the server answers with the day itself once saved.
  const from = saved.from ?? addDays(today(), 1)
  const toggle = (key: 'od' | 'bd' | 'tds' | 'qid', column: string) => {
    const on = times[key].indexOf(column) !== -1
    setTimes({ ...times, [key]: on ? times[key].filter((c) => c !== column) : saved.columns.filter((c) => c === column || times[key].indexOf(c) !== -1) })
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    setNotice('')
    try {
      const res = await api.put<MedicineTimes>('/ipd/medicine-times', saveOf(times))
      setSaved(res.data)
      setTimes(saveOf(res.data))
      setNotice(`Saved. Older orders that follow these words move to the new times from ${shortDate(res.data.from ?? from)}.`)
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }

  const follows = (key: keyof MedicineTimesSave) => (saved.follows?.[key] ?? []).join(', ')
  const firstOther = Object.entries(errors).find(([key]) => (KEYS as readonly string[]).indexOf(key) === -1)

  return (
    <form className="card" onSubmit={save} noValidate>
      <PageBar>
        <div className="grow">
          <h1>Medicine chart times</h1>
          <span className="muted">The chart times each word on an order follows. A doctor ticking times on an order sets that order’s own times instead.</span>
        </div>
      </PageBar>
      {notice && <p className="notice">{notice}</p>}
      <p className="muted small">
        The chart’s columns are {saved.columns.map(slotWord).join(', ')} and the as-needed column. A dose is due from {saved.due_before_minutes} minutes before its time and overdue {saved.late_after_minutes} minutes after it; a STAT is overdue{' '}
        {saved.stat_late_after_minutes} minutes after it is written.
      </p>
      {saved.before && saved.from && (
        <p className="notice warn">
          Until {shortDate(saved.from)} older orders keep the times in force before the last change: {inWords(saved.before)}.
        </p>
      )}

      <div className="mar-times">
        {WORDS.map((w) => (
          <div key={w.key} className="mar-times-row">
            <div>
              <strong>{w.label}</strong>
              {follows(w.key) && <small className="muted block">Followed by {follows(w.key)}</small>}
            </div>
            <div className="chips choice-chips" role="group" aria-label={`${w.label}: ${w.count} time${w.count === 1 ? '' : 's'}`}>
              {saved.columns.map((c) => {
                const on = times[w.key].indexOf(c) !== -1
                return (
                  <button key={c} type="button" className={`chip ${on ? 'on' : ''}`} aria-pressed={on} disabled={!canChange} onClick={() => toggle(w.key, c)}>
                    {slotWord(c)}
                  </button>
                )
              })}
            </div>
            <small className={times[w.key].length === w.count ? 'muted' : 'field-error'}>
              {errors[w.key] ?? (times[w.key].length === w.count ? `${w.count} time${w.count === 1 ? '' : 's'}` : `Tick ${w.count} time${w.count === 1 ? '' : 's'}`)}
            </small>
          </div>
        ))}
        {PARTS.map((p) => (
          <div key={p.key} className="mar-times-row">
            <div>
              <strong>{p.label}</strong>
              {follows(p.key) && <small className="muted block">Followed by {follows(p.key)}</small>}
            </div>
            <div className="chips choice-chips" role="group" aria-label={`${p.label}: one time`}>
              {saved.columns.map((c) => {
                const on = times[p.key] === c
                return (
                  <button key={c} type="button" className={`chip ${on ? 'on' : ''}`} aria-pressed={on} disabled={!canChange} onClick={() => setTimes({ ...times, [p.key]: c })}>
                    {slotWord(c)}
                  </button>
                )
              })}
            </div>
            <small className={errors[p.key] ? 'field-error' : 'muted'}>{errors[p.key] ?? ''}</small>
          </div>
        ))}
      </div>

      <p className="muted small">
        Older orders that follow these words move to the new times from {shortDate(from)}; orders written with their own times keep them, and doses already recorded stay where they are. {saved.older_running} running medicine
        {saved.older_running === 1 ? ' follows' : 's follow'} these words now.
      </p>
      {firstOther && <p className="form-error">{firstOther[1]}</p>}
      {canChange ? (
        <div className="panel-foot row">
          {changed && (
            <button type="button" className="btn ghost" onClick={() => setTimes(saveOf(saved))}>
              Undo changes
            </button>
          )}
          <button className="btn primary" disabled={saving || !changed}>
            {saving ? 'Saving…' : 'Save chart times'}
          </button>
        </div>
      ) : (
        <p className="muted small">Only a doctor can change when medicines fall due.</p>
      )}
    </form>
  )
}
