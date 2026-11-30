import { useEffect, useState } from 'react'
import { api, fieldErrors } from '../api'
import { rupees, stampDate, stampDay, stampTime, today } from '../format'
import { useSendOnce } from '../sendOnce'
import type { Doctor } from '../types'
import { SelectField } from './Field'
import { Popup } from './Popup'

/** A bill that carries a consultation and belongs to no visit, as the list of them names it. */
export type LooseBill = {
  id: number
  bill_no: string
  created_at: string
  total: number
  patient: { name: string } | null
  /** The consultation on it, and the doctor it is plainly for when it is a doctor's own. */
  consultation: { name: string; amount: number; doctor: { id: number; name: string | null } | null }
}

type Props = { bill: LooseBill; onClose: () => void; /** Called once the visit is made, so the list is read again. */ onDone: () => void }

/**
 * Makes a consultation that was billed with no visit into a visit to its doctor, on the day it was billed. The bill
 * becomes that visit's bill: the patient is then on the doctor's list for that day and the consultation is counted.
 * The desk says which doctor, unless the consultation is a doctor's own.
 */
export function MakeVisit({ bill, onClose, onDone }: Props) {
  const own = bill.consultation.doctor
  const [doctors, setDoctors] = useState<Doctor[]>([])
  const [doctorId, setDoctorId] = useState(own ? String(own.id) : '')
  const [error, setError] = useState('')
  const [busy, once] = useSendOnce()
  useEffect(() => {
    api.get<Doctor[]>('/doctors').then((res) => setDoctors(res.data)).catch(() => undefined)
  }, [])
  // The bill's own day and time as the hospital's clock had them (the server sends its stamp in world time).
  const day = stampDate(bill.created_at)
  const isToday = stampDay(bill.created_at) === today()
  const who = bill.patient?.name ?? 'the patient'

  const save = () => {
    if (!doctorId) return setError('Choose the doctor the patient saw.')
    setError('')
    void once(() =>
      api
        .post(`/bills/${bill.id}/make-visit`, { doctor_id: Number(doctorId) })
        .then(() => {
          onDone()
          onClose()
        })
        .catch((err) => setError(Object.values(fieldErrors(err))[0] ?? 'The visit was not made. Try again.')),
    )
  }

  return (
    <Popup
      size="slim"
      title="Make it a visit"
      sub={`Bill ${bill.bill_no} · ${who}`}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      busy={busy}
      foot={
        <>
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !doctorId}>
            {busy ? 'Saving…' : 'Make it a visit'}
          </button>
        </>
      }
    >
      <p className="make-visit-what">
        <strong>{bill.consultation.name}</strong> · {rupees(bill.consultation.amount)}, billed on {day} at {stampTime(bill.created_at)} with no visit.
      </p>
      <SelectField
        label="Doctor the patient saw"
        required
        value={doctorId}
        onChange={setDoctorId}
        // A doctor's own consultation is that doctor's visit: there is nothing to choose.
        options={(own ? [{ id: own.id, name: own.name ?? 'This doctor' }] : doctors).map((d) => ({ value: String(d.id), label: d.name }))}
        placeholder="Select doctor"
      />
      <p className="muted small">
        {isToday
          ? `${who} goes on this doctor’s list for today as arrived, with this bill as the visit’s bill.`
          : `A visit to this doctor is made for ${day}, marked as seen, with this bill as its bill.`}{' '}
        The consultation is then counted as this doctor’s, and a free follow-up runs from that day. The bill’s amount and payments do not change.
      </p>
      {error && <div className="form-error">{error}</div>}
    </Popup>
  )
}
