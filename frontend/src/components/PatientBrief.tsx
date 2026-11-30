import { useEffect, useState } from 'react'
import { api } from '../api'
import { STATUS_LABELS, clock, longDate, rupees, today } from '../format'
import type { AppointmentStatus } from '../types'
import { Icon } from './Icon'

type Who = { id: number; name: string | null }
type Visit = { id: number; at: string; doctor: Who; status: AppointmentStatus; is_follow_up: boolean; service?: string | null }
export type Brief = {
  date: string
  /** How many days after a consultation a visit to the same doctor is a follow-up, and not charged. */
  days: number
  /** The doctors with whom a visit on this day is such a follow-up, each with the consultation it follows. */
  reviews: { doctor: Who; since: string; until: string }[]
  /** The doctor's "come back on" from the last visit, when the patient has not been seen since. */
  asked_back: { doctor: Who; on: string; advised_on: string } | null
  on_day: Visit[]
  last_visits: Visit[]
  /** How many visits the patient came for before this day. */
  visits: number
  stay: { ipd_no: string; doctor: Who; status: string; admitted_on: string; discharged_on: string | null; follow_up_on: string | null } | null
  outstanding: number
  deposit_balance: number
}

type Props = {
  patientId: number
  /** The day the visit would be on. */
  date: string
  /** In the booking form: the doctor chosen now, and the way to choose the doctor of a review in one press. */
  doctorId?: string
  onPickDoctor?: (doctorId: string) => void
  /** The words on that button before the doctor's name: "Choose" in the form, "Book with" where the form is still to open. */
  pickWord?: string
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86400000)
/** "today", "3 days ago", "in 2 days": a date as seen from the day of the visit. */
const fromDay = (date: string, day: string) => {
  const n = daysBetween(day, date)
  if (n === 0) return day === today() ? 'today' : 'that day'
  return n < 0 ? `${-n} ${n === -1 ? 'day' : 'days'} ago` : `in ${n} ${n === 1 ? 'day' : 'days'}`
}

/**
 * The patient at a glance, for the desk giving them an appointment: whether a visit now is a review (a free follow-up)
 * and with which doctor, whether a doctor asked them to come back, whether they are already on the day's list, when
 * they last came, and the money due or held. Shown under the chosen patient, before a doctor is picked.
 */
export function PatientBrief({ patientId, date, doctorId, onPickDoctor, pickWord = 'Choose' }: Props) {
  const key = `${patientId}|${date}`
  const [got, setGot] = useState<{ key: string; brief: Brief | null } | null>(null)
  useEffect(() => {
    let live = true
    api
      .get<Brief>(`/patients/${patientId}/brief`, { params: { date } })
      // An answer that is not a brief (a server a release behind, say) is "not known", never a broken window.
      .then((res) => live && setGot({ key, brief: res.data && Array.isArray(res.data.last_visits) && Array.isArray(res.data.reviews) && Array.isArray(res.data.on_day) ? res.data : null }))
      .catch(() => live && setGot({ key, brief: null }))
    return () => {
      live = false
    }
  }, [patientId, date, key])

  if (got?.key !== key) return <p className="patient-brief muted">Looking up earlier visits…</p>
  const b = got.brief
  // Not knowing is said: the desk then asks the patient, as before.
  if (!b) return <p className="patient-brief muted">Earlier visits could not be loaded. Ask the patient when they last came.</p>

  const last = b.last_visits[0]
  return (
    <div className="patient-brief" aria-label="This patient at a glance">
      {b.on_day.map((v) => (
        <p key={v.id} className="brief-line warn">
          <Icon name="list" />
          <span>
            <strong>Already on {b.date === today() ? 'today’s' : 'this day’s'} list:</strong> {clock(v.at)} · {v.doctor.name} · {STATUS_LABELS[v.status]}
            {v.is_follow_up ? ' · follow-up' : ''}
          </span>
        </p>
      ))}

      {b.reviews.map((r) => (
        <p key={r.doctor.id} className="brief-line review">
          <Icon name="comeBack" />
          <span>
            <strong>Review (follow-up) with {r.doctor.name}: no charge.</strong> Consultation on {longDate(r.since)}; a visit up to {longDate(r.until)} is a follow-up.
          </span>
          {onPickDoctor &&
            (String(r.doctor.id) === doctorId ? (
              <span className="pill ok">Chosen</span>
            ) : (
              <button type="button" className="btn ghost small-btn" onClick={() => onPickDoctor(String(r.doctor.id))}>
                {pickWord} {r.doctor.name}
              </button>
            ))}
        </p>
      ))}

      {b.asked_back && (
        <p className="brief-line">
          <Icon name="doctor" />
          <span>
            {b.asked_back.doctor.name} asked them to come back on <strong>{longDate(b.asked_back.on)}</strong> ({fromDay(b.asked_back.on, b.date)}).
          </span>
        </p>
      )}

      {b.stay && (
        <p className="brief-line">
          <Icon name="bed" />
          <span>
            {b.stay.discharged_on ? `In hospital ${longDate(b.stay.admitted_on)} to ${longDate(b.stay.discharged_on)}` : `Admitted on ${longDate(b.stay.admitted_on)}, still in hospital`} · {b.stay.doctor.name} · <span className="mono">{b.stay.ipd_no}</span>
            {b.stay.follow_up_on && (
              <>
                . To come back on <strong>{longDate(b.stay.follow_up_on)}</strong> ({fromDay(b.stay.follow_up_on, b.date)}).
              </>
            )}
          </span>
        </p>
      )}

      {b.reviews.length === 0 && (
        <p className="brief-line">
          <Icon name="pulse" />
          <span>
            {last ? (
              <>
                <strong>A new consultation.</strong> Last came on {longDate(last.at)} ({fromDay(last.at, b.date)}), to {last.doctor.name}
                {b.days > 0 ? `: more than the ${b.days} days of a free follow-up, or another doctor.` : '.'}
              </>
            ) : (
              <strong>First visit: no earlier visit here.</strong>
            )}
          </span>
        </p>
      )}

      {b.last_visits.length > 0 && (
        <div className="brief-visits">
          <small className="muted">
            Last visits{b.visits > b.last_visits.length ? ` (${b.visits} in all)` : ''}
          </small>
          <ul>
            {b.last_visits.map((v) => (
              <li key={v.id}>
                <span>{longDate(v.at)}</span>
                <span>{v.doctor.name}</span>
                <span className="muted">{v.is_follow_up ? 'Follow-up' : (v.service ?? 'Visit')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(b.outstanding > 0 || b.deposit_balance > 0) && (
        <p className="brief-line money">
          <Icon name="paper" />
          <span>
            {b.outstanding > 0 && (
              <>
                <strong className="due">{rupees(b.outstanding)} due</strong> on their bills
              </>
            )}
            {b.outstanding > 0 && b.deposit_balance > 0 && ' · '}
            {b.deposit_balance > 0 && (
              <>
                Advance held <strong className="settled">{rupees(b.deposit_balance)}</strong>
              </>
            )}
          </span>
        </p>
      )}
    </div>
  )
}
