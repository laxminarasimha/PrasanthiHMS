import { ADMISSION_STATUS, bedName, clock, fullName, longDate } from '../../format'
import type { Admission } from '../../types'

const at = (value: string) => `${longDate(value)} ${clock(value)}`

/**
 * Whose sheet it is, at the head of each nursing page of the case sheet: the same block the chart and the medicine
 * record start with, so the pages read alike one after another.
 */
export function CaseSheetMeta({ a }: { a: Admission }) {
  return (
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
        {a.discharged_at ? `${ADMISSION_STATUS[a.status]}: ${at(a.discharged_at)}` : `Still admitted${a.bed ? ` · ${bedName(a.bed)}` : ''}`}
      </div>
    </div>
  )
}
