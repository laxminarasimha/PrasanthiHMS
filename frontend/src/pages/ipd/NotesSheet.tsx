import { ADMISSION_STATUS, clock, fullName, longDate } from '../../format'
import type { Admission, AdmissionNote } from '../../types'
import { NOTE_DETAILS, NOTE_KINDS } from './noteWords'

const at = (value: string) => `${longDate(value)} ${clock(value)}`

/**
 * The notes of a stay on paper, for the case sheet: whose they are, then each day's clinical, nursing and operation
 * notes, oldest first, each with its time, kind and author, its boxes and its words. A note is never cut across pages.
 * When the case sheet prints the nurse notes too (`nursingApart`), the nursing notes print there, with their
 * handovers, and are left out here, so no note prints twice.
 */
export function NotesBody({ a, notes, nursingApart = false }: { a: Admission; notes: AdmissionNote[]; nursingApart?: boolean }) {
  const oldestFirst = [...notes].filter((n) => !nursingApart || n.kind !== 'nursing').sort((x, y) => x.noted_at.localeCompare(y.noted_at) || x.id - y.id)
  const days = [...new Set(oldestFirst.map((n) => n.noted_at.slice(0, 10)))]

  return (
    <>
      <div className="receipt-meta">
        <div>
          <strong>{fullName(a.patient)}</strong>
          <br />
          {a.patient.age_label} / {a.patient.gender.charAt(0).toUpperCase()} · Patient ID: {a.patient.uhid}
          <br />
          Doctor: {a.doctor.name}
        </div>
        <div className="right">
          IPD no: <strong>{a.ipd_no}</strong>
          <br />
          Admitted: {at(a.admitted_at)}
          <br />
          {a.discharged_at ? `${ADMISSION_STATUS[a.status]}: ${at(a.discharged_at)}` : 'Still admitted'}
        </div>
      </div>

      {nursingApart && <p>Nursing notes and handovers: see the nurse notes.</p>}
      {days.length === 0 && <p>No notes written on these days.</p>}
      {days.map((day) => (
        <section key={day}>
          <h3>{longDate(day)}</h3>
          {oldestFirst
            .filter((n) => n.noted_at.slice(0, 10) === day)
            .map((n) => {
              const filled = NOTE_DETAILS[n.kind].filter((d) => n.details?.[d.key])
              return (
                <div key={n.id} className="print-note">
                  <p>
                    <strong>{clock(n.noted_at)}</strong> · {NOTE_KINDS.find((k) => k.key === n.kind)?.tag ?? n.kind} · {n.author?.name ?? 'Unknown'}
                  </p>
                  {filled.length > 0 && <p className="note-details">{filled.map((d) => `${d.label}: ${n.details?.[d.key]}`).join(' · ')}</p>}
                  {n.body && <p className="report-text">{n.body}</p>}
                </div>
              )
            })}
        </section>
      ))}
    </>
  )
}
