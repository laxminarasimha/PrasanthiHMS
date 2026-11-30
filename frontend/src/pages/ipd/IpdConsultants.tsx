import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, fieldErrors, type FieldErrors } from '../../api'
import { SelectField, TextField } from '../../components/Field'
import { longDate, rupees, today } from '../../format'
import type { Doctor } from '../../types'
import { DoctorLink } from '../../components/DoctorLink'
import { askText } from '../../questions'

type Visit = {
  id: number
  doctor: { id: number; name: string | null }
  visited_on: string
  kind: 'first' | 'later'
  note: string | null
  can_cancel: boolean
  /** Sent only to those who look after consultants' fees. */
  fee?: number
  /** What the patient is charged for the visit, whether that is on the IPD bill, and why it cannot go on it now. */
  charge?: { on_bill: boolean; amount: number; blocked: string | null }
}
/** What the hospital charges a patient for a consultant's visit, and whether it goes on the IPD bill by itself. */
type Charges = { on_bill: boolean; first_charge: number; later_charge: number }

type Props = {
  admissionId: number
  canEdit: boolean
  /** The day of admission. */
  minDate: string
  /** The day of discharge, once discharged. */
  maxDate?: string
  /** Called when a visit's line has gone on or come off the IPD bill, so the case's bill is read again. */
  onBillChanged?: () => void
}

/**
 * The consultants who came to see this inpatient: which doctor and on which day. It is the record the hospital pays
 * its consultants from (the first visit to a patient at one fee, each later day at another). Each visit also puts its
 * charge on the patient's IPD bill, and takes it off again when the visit is taken off. The doctor the patient is
 * admitted under is not listed here: their share comes from the bill.
 */
export function IpdConsultants({ admissionId, canEdit, minDate, maxDate, onBillChanged }: Props) {
  const [visits, setVisits] = useState<Visit[] | null>(null)
  const [charges, setCharges] = useState<Charges | null>(null)
  const [under, setUnder] = useState<number | null>(null)
  const [doctors, setDoctors] = useState<Doctor[]>([])
  const last = maxDate && maxDate < today() ? maxDate : today()
  const [form, setForm] = useState({ doctor_id: '', visited_on: last, note: '' })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(() => {
    api.get<{ admitted_under: number; visits: Visit[]; charges?: Charges }>(`/ipd/admissions/${admissionId}/consultant-visits`).then((res) => {
      setVisits(res.data.visits)
      setUnder(res.data.admitted_under)
      setCharges(res.data.charges ?? null)
    })
  }, [admissionId])
  useEffect(load, [load])
  useEffect(() => {
    api.get<Doctor[]>('/doctors').then((res) => setDoctors(res.data))
  }, [])

  const add = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    setNotice('')
    try {
      const res = await api.post<Visit>(`/ipd/admissions/${admissionId}/consultant-visits`, { doctor_id: form.doctor_id, visited_on: form.visited_on, note: form.note || null })
      const charge = res.data.charge
      // What happened to the patient's bill is said with it: put on, or why not.
      const onBill = !charge ? '' : charge.on_bill ? ` ${rupees(charge.amount)} put on the IPD bill.` : charge.blocked ? ` Not put on the IPD bill: ${charge.blocked}.` : ''
      setNotice(`Written down: ${res.data.doctor.name}, ${longDate(res.data.visited_on)} (${res.data.kind === 'first' ? 'first visit' : 'later visit'}).${onBill}`)
      setForm((f) => ({ ...f, note: '' }))
      load()
      onBillChanged?.()
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }
  const takeOff = async (v: Visit) => {
    const body = `It stays on record, marked as taken off, and is not paid.${v.charge?.on_bill ? ` Its ${rupees(v.charge.amount)} comes off the patient’s IPD bill.` : ''}`
    const reason = await askText({ title: `Take off ${v.doctor.name}’s visit on ${longDate(v.visited_on)}?`, body, label: 'Why is it being taken off?', yes: 'Take the visit off', no: 'Keep it', danger: true, min: 3 })
    if (reason === null) return
    setErrors({})
    try {
      await api.post(`/consultant-visits/${v.id}/cancel`, { reason })
      setNotice(v.charge?.on_bill ? `The visit was taken off, and its ${rupees(v.charge.amount)} came off the IPD bill.` : 'The visit was taken off.')
      load()
      onBillChanged?.()
    } catch (err) {
      setNotice('')
      setErrors({ _: Object.values(fieldErrors(err))[0] ?? 'That did not save. Try again.' })
    }
  }
  /** A visit that is not on the patient's bill (written before visits were charged, or taken off the bill by hand) is put on it. */
  const putOnBill = async (v: Visit) => {
    setErrors({})
    try {
      const res = await api.post<Visit>(`/consultant-visits/${v.id}/bill`)
      setNotice(`${rupees(res.data.charge?.amount ?? v.charge?.amount ?? 0)} put on the IPD bill for ${v.doctor.name}’s visit on ${longDate(v.visited_on)}.`)
      load()
      onBillChanged?.()
    } catch (err) {
      setNotice('')
      setErrors({ _: Object.values(fieldErrors(err))[0] ?? 'That did not save. Try again.' })
    }
  }
  const showFee = visits?.some((v) => v.fee !== undefined)
  const showCharge = visits?.some((v) => v.charge !== undefined)

  return (
    <div className="ipd-consultants">
      <p className="muted small">
        Write down each consultant who comes to see this patient, once for a day. The hospital pays its consultants from this record. The doctor the patient is admitted under is not entered here.
        {charges && (
          <>
            {' '}
            {charges.on_bill ? (
              <>
                Each visit also goes on the patient’s IPD bill by itself: <strong>{rupees(charges.first_charge)}</strong> for a consultant’s first visit to this patient, <strong>{rupees(charges.later_charge)}</strong> for each later day.
              </>
            ) : (
              <>A visit goes on the patient’s IPD bill only when “Put on the bill” is pressed.</>
            )}
          </>
        )}
      </p>
      {notice && <p className="notice">{notice}</p>}
      {canEdit && (
        <form className="row wrap ipd-consultant-form" onSubmit={add} noValidate>
          <SelectField label="Consultant" required value={form.doctor_id} onChange={(v) => setForm((f) => ({ ...f, doctor_id: v }))} options={doctors.filter((d) => d.id !== under).map((d) => ({ value: String(d.id), label: d.name }))} placeholder="Choose the doctor who came" error={errors.doctor_id} />
          <TextField label="Day" required type="date" min={minDate} max={last} value={form.visited_on} onChange={(v) => setForm((f) => ({ ...f, visited_on: v }))} error={errors.visited_on} />
          <TextField label="Note (optional)" value={form.note} onChange={(v) => setForm((f) => ({ ...f, note: v }))} placeholder="What they were called for" error={errors.note} />
          <button className="btn primary" disabled={saving || !form.doctor_id || !form.visited_on}>
            {saving ? 'Saving…' : 'Write down the visit'}
          </button>
        </form>
      )}
      {errors._ && <p className="form-error">{errors._}</p>}
      <div className="table-wrap gap-top">
        <table>
          <thead>
            <tr>
              <th>Day</th>
              <th>Consultant</th>
              <th>Visit</th>
              {showCharge && <th>On the patient’s bill</th>}
              {showFee && <th className="num">Fee to the consultant</th>}
              <th>Note</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {visits?.map((v) => (
              <tr key={v.id} className="static">
                <td>{longDate(v.visited_on)}</td>
                <td>
                  <strong>
                    <DoctorLink id={v.doctor.id}>{v.doctor.name}</DoctorLink>
                  </strong>
                </td>
                <td>
                  <span className={`pill ${v.kind === 'first' ? 'status-ongoing' : 'status-booked'}`}>{v.kind === 'first' ? 'First visit' : 'Later visit'}</span>
                </td>
                {showCharge && (
                  <td className="visit-charge">
                    {v.charge?.on_bill ? (
                      <span className="pill ok" title="This visit’s line is on the patient’s IPD bill">
                        {rupees(v.charge.amount)} on the bill
                      </span>
                    ) : v.charge ? (
                      <>
                        <span className="pill off">Not on the bill</span>
                        {v.charge.blocked ? (
                          <small className="muted block">{v.charge.blocked.charAt(0).toUpperCase() + v.charge.blocked.slice(1)}.</small>
                        ) : (
                          canEdit &&
                          v.charge.amount > 0 && (
                            <button type="button" className="btn ghost small-btn" onClick={() => void putOnBill(v)} title={`Put ${rupees(v.charge.amount)} on the IPD bill for this visit`}>
                              Put {rupees(v.charge.amount)} on the bill
                            </button>
                          )
                        )}
                      </>
                    ) : (
                      ''
                    )}
                  </td>
                )}
                {showFee && <td className="num">{v.fee !== undefined ? rupees(v.fee) : ''}</td>}
                <td className="wrap">{v.note ?? ''}</td>
                <td className="num">
                  {v.can_cancel && (
                    <button type="button" className="link danger" onClick={() => void takeOff(v)}>
                      Take off
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {visits && visits.length === 0 && (
              <tr className="empty">
                <td colSpan={5 + (showFee ? 1 : 0) + (showCharge ? 1 : 0)}>No consultant's visit has been written down for this patient.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
