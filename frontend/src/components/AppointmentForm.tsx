import { useEffect, useState, type FormEvent } from 'react'
import { api, fieldErrors, type FieldErrors } from '../api'
import { useAuth } from '../auth'
import { PAYMENT_MODES, longDate, rupees, today } from '../format'
import type { Appointment, Doctor, Patient, Service } from '../types'
import { SelectField, TextField } from './Field'
import { useBillingPreferences } from './useBillingPreferences'
import { PatientPicker } from './PatientPicker'
import { PatientBrief } from './PatientBrief'
import { Popup } from './Popup'
import { DiscountWhy } from './DiscountWhy'
import { noWhy, whyFields } from './discountFields'
import { offeredTo, usualService } from '../doctorFee'
import { mayDateBack } from '../earlierDay'

type Props = {
  date: string
  /** Set when the form is opened from a calendar slot. */
  time?: string
  doctorId?: string
  status?: 'arrived' | 'booked'
  /** Set when booking for someone already chosen, such as a follow-up. */
  patient?: Appointment['patient']
  doctors: Doctor[]
  services: Service[]
  onClose: () => void
  onBooked: (appointment: Appointment) => void
}

const DURATIONS = [5, 10, 15, 20, 30, 45, 60, 90, 120].map((m) => ({
  value: String(m),
  label: m < 60 ? `${m} mins` : `${m / 60} hr${m > 60 ? 's' : ''}`,
}))
const STATUSES = [
  { value: 'arrived', label: 'Arrived (patient is here)' },
  { value: 'booked', label: 'Booked (coming later)' },
]

const nowTime = () => new Date().toTimeString().slice(0, 5)

/** The server's answer to: would this patient's visit to this doctor on this day be a free follow-up? */
type FollowUpAnswer = { follow_up: boolean; days: number; since: string | null; until: string | null }

/** Shown when a visit booked for later falls outside the doctor's hours: the desk reads why, and may book it anyway. */
export function OutsideHours({ message, checked, onChange }: { message: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="span-2 outside-hours">
      <p>{message}</p>
      <label className="check flush">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        Book at this time anyway, then press Save again
      </label>
    </div>
  )
}

export function AppointmentForm({ patient: startPatient, date, time: startTime, doctorId: startDoctor, status: startStatus, doctors, services, onClose, onBooked }: Props) {
  const { user } = useAuth()
  const [patient, setPatient] = useState<Patient | null>((startPatient as Patient | undefined) ?? null)
  const [doctorId, setDoctorId] = useState(startDoctor || (doctors.length === 1 ? String(doctors[0].id) : ''))
  // The doctor's own consultation is put in with the doctor; the desk may still choose another service.
  const [serviceId, setServiceId] = useState(() => String(usualService(services, doctorId)?.id ?? ''))
  const [day, setDay] = useState(date)
  const [time, setTime] = useState(startTime ?? nowTime())
  // A doctor with their own slot length gets visits of that length unless the desk picks another.
  const [chosenDuration, setDuration] = useState<string | null>(null)
  const duration = chosenDuration ?? String(doctors.find((d) => String(d.id) === doctorId)?.slot_minutes ?? 15)
  const [status, setStatus] = useState<string>(startStatus ?? 'arrived')
  const [notes, setNotes] = useState('')
  const [skipBilling, setSkipBilling] = useState(false)
  const [price, setPrice] = useState(() => String(usualService(services, doctorId)?.price ?? ''))
  const [quantity, setQuantity] = useState('1')
  const [discount, setDiscount] = useState('')
  const [paid, setPaid] = useState('')
  const prefs = useBillingPreferences()
  // The hospital's usual mode until the desk picks another.
  const [chosenMode, setMode] = useState<string | null>(null)
  const mode = chosenMode ?? prefs.default_payment_mode
  const payLater = prefs.pay_timing === 'after'
  const [errors, setErrors] = useState<FieldErrors>({})
  const [saving, setSaving] = useState(false)
  const [why, setWhy] = useState(noWhy)
  // Set once the desk has read that the time is outside the doctor's hours and chosen to book it anyway.
  const [anyway, setAnyway] = useState(false)

  // Offer the chosen doctor's own services, then those open to every doctor.
  const offered = offeredTo(services, doctorId)
  const service = services.find((s) => String(s.id) === serviceId)
  // A follow-up or a consultation: the desk only books the visit, and the days since the patient's last consultation
  // with this doctor decide. Asked again whenever the patient, the doctor or the day changes.
  const followKey = patient && doctorId && day ? `${patient.id}|${doctorId}|${day}` : ''
  const [followAnswer, setFollowAnswer] = useState<{ key: string; answer: FollowUpAnswer | null } | null>(null)
  useEffect(() => {
    if (!followKey) return
    let live = true
    const [patientId, doctor, date] = followKey.split('|')
    api
      .get<FollowUpAnswer>('/appointments/follow-up', { params: { patient_id: patientId, doctor_id: doctor, date } })
      .then((res) => live && setFollowAnswer({ key: followKey, answer: res.data }))
      .catch(() => live && setFollowAnswer({ key: followKey, answer: null }))
    return () => {
      live = false
    }
  }, [followKey])
  const asking = Boolean(followKey) && followAnswer?.key !== followKey
  const follow = followAnswer?.key === followKey && followAnswer.answer?.follow_up ? followAnswer.answer : null
  // Ticked by the desk for this patient, doctor and day only: a new complaint that is charged as a consultation.
  const [chargeFor, setChargeFor] = useState('')
  const free = Boolean(follow) && chargeFor !== followKey
  const net = service ? Math.max(0, Number(price || 0) * Number(quantity || 1) - Number(discount || 0)) : 0
  const netWithTax = Math.round(net * (1 + (service?.gst_percent ?? 0) / 100) * 100) / 100
  const billing = Boolean(service) && !skipBilling && !free
  // A visit entered for a day already gone was missed then: the server dates its bill and its money on that day,
  // for a person allowed to enter for earlier days. From anyone else the bill is today's, as before.
  const missed = Boolean(day) && day < today() && mayDateBack(user)

  const chooseService = (value: string) => {
    setServiceId(value)
    setPrice(String(services.find((s) => String(s.id) === value)?.price ?? ''))
    setQuantity('1')
    setDiscount('')
    setPaid('')
  }

  /** The doctor is chosen, from the list or from the patient's review line above it. */
  const chooseDoctor = (value: string) => {
    setDoctorId(value)
    setAnyway(false)
    // Each doctor has their own fee: the bill takes it as soon as the doctor is chosen.
    chooseService(String(usualService(services, value)?.id ?? ''))
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!patient) {
      setErrors({ patient_id: 'Choose a patient first.' })
      return
    }
    setSaving(true)
    setErrors({})
    try {
      const res = await api.post<Appointment>('/appointments', {
        patient_id: patient.id,
        doctor_id: doctorId || null,
        service_id: serviceId || null,
        scheduled_at: `${day} ${time}`,
        duration_minutes: duration,
        status,
        notes: notes || null,
        skip_billing: skipBilling,
        ...(free ? { follow_up: true } : {}),
        ...(anyway ? { outside_hours: true } : {}),
        ...(billing ? { unit_price: price || 0, quantity: quantity || 1, discount: discount || 0 } : {}),
        ...(billing && Number(discount) > 0 ? whyFields(why) : {}),
        ...(billing && Number(paid) > 0 ? { paid, payment_mode: mode } : {}),
      })
      onBooked(res.data)
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Popup
      title="New appointment"
      size="wide"
      onClose={onClose}
      onSubmit={submit}
      foot={
        <button className="btn primary" disabled={saving || asking}>
          {saving ? 'Saving…' : free ? 'Save follow-up' : 'Save appointment'}
        </button>
      }
    >

      <PatientPicker patient={patient} onChange={setPatient} error={errors.patient_id} />
      {/* Who this is to the hospital, before a doctor is picked: a review or a new consultation, the last visits, dues. */}
      {patient && day && <PatientBrief patientId={patient.id} date={day} doctorId={doctorId} onPickDoctor={chooseDoctor} />}

      <div className="grid gap-top">
        <SelectField
          label="Doctor"
          required
          value={doctorId}
          onChange={chooseDoctor}
          options={doctors.map((d) => ({ value: String(d.id), label: d.name }))}
          placeholder="Select doctor"
          error={errors.doctor_id}
        />
        <SelectField
          label="Service"
          value={serviceId}
          onChange={chooseService}
          // The doctor is chosen in the box beside this one, and only their own consultations are offered: no need to name them again.
          options={offered.map((s) => ({ value: String(s.id), label: `${s.name} — ₹${s.price}` }))}
          placeholder="Choose service"
          error={errors.service_id}
        />
        {/* A doctor's fee comes with the doctor. Where none is set yet, the desk is told why it must choose. */}
        {doctorId && !offered.some((s) => s.doctor_id) && (
          <p className="muted small span-2 no-fee-note">This doctor has no consultation fee of their own yet, so the service is chosen from the hospital’s list. The fee is set on the doctor’s staff page.</p>
        )}
        <SelectField label="Status" value={status} onChange={setStatus} options={STATUSES} />
        <SelectField label="Duration" value={duration} onChange={setDuration} options={DURATIONS} />
        <TextField
          label="Date"
          required
          type="date"
          value={day}
          onChange={(v) => {
            setDay(v)
            setAnyway(false)
          }}
          error={errors.scheduled_at}
        />
        <TextField
          label="Time"
          required
          type="time"
          value={time}
          onChange={(v) => {
            setTime(v)
            setAnyway(false)
          }}
        />
        {errors.outside_hours && <OutsideHours message={errors.outside_hours} checked={anyway} onChange={setAnyway} />}
        <div className="span-2">
          <TextField label="Notes (optional)" value={notes} onChange={setNotes} error={errors.notes} />
          <p className="muted small">This note shows in the patient app, to the patient and to any family member who has added them there.</p>
        </div>
      </div>

      {follow && patient && (
        <div className="follow-up-note">
          <strong>Follow-up visit: no charge</strong>
          <p>
            {patient.name} had a consultation with this doctor on {longDate(follow.since ?? day)}. A visit up to {longDate(follow.until ?? day)} ({follow.days} days) is a follow-up and is not charged.
          </p>
          <label className="check flush">
            <input type="checkbox" checked={!free} onChange={(e) => setChargeFor(e.target.checked ? followKey : '')} />
            Charge a consultation anyway
          </label>
        </div>
      )}
      {errors.follow_up && <p className="form-error">{errors.follow_up}</p>}

      {service && !free && (
        <div className="bill-box">
          <label className="check flush">
            <input type="checkbox" checked={skipBilling} onChange={(e) => setSkipBilling(e.target.checked)} />
            Skip billing for this visit
          </label>
          {!skipBilling && (
            <>
              <div className="grid three gap-top">
                <TextField label="Unit price (₹)" type="number" min={0} step="0.01" value={price} onChange={setPrice} error={errors.unit_price} disabled={!user?.can_change_price} title={user?.can_change_price ? undefined : 'You are not allowed to change the price'} />
                <TextField label="Qty" type="number" min={1} value={quantity} onChange={setQuantity} error={errors.quantity} />
                <TextField label="Discount (₹)" type="number" min={0} step="0.01" value={discount} onChange={setDiscount} error={errors.discount} />
              </div>
              {Number(discount) > 0 && <DiscountWhy id="booking-why" value={why} onChange={setWhy} />}
              {(errors.discount_reason || errors.discount_allowed_by) && <p className="form-error">{errors.discount_reason ?? errors.discount_allowed_by}</p>}
              <p className="net">
                {service.gst_percent > 0 && <span className="muted">Tax {service.gst_percent}% · </span>}
                Net price <strong>{rupees(netWithTax)}</strong>
              </p>
              {payLater && !missed && <p className="muted small">The bill is made now and paid after the consultation. Enter an amount only if the patient pays now.</p>}
              {missed && (
                <div className="earlier-day on">
                  <p>
                    <strong>This visit is of {longDate(day)}, so its bill will be dated that day, not today.</strong> Enter an amount below only if the money was taken that day. Money
                    taken today is collected from the bill after saving. If that day’s accounts are closed, an admin has to reopen the day first.
                  </p>
                </div>
              )}
              <div className="grid">
                <TextField label={missed ? `Paid on ${longDate(day)} (₹)` : 'Paid now (₹)'} type="number" min={0} step="0.01" placeholder="0" value={paid} onChange={setPaid} error={errors.paid} />
                <SelectField label="Payment mode" value={mode} onChange={setMode} options={PAYMENT_MODES} error={errors.payment_mode} />
              </div>
              {!payLater && !missed && (
                <button type="button" className="link add-medicine" onClick={() => setPaid(String(netWithTax))}>
                  Paid in full ({rupees(netWithTax)})
                </button>
              )}
            </>
          )}
        </div>
      )}

      {errors._ && <p className="form-error">{errors._}</p>}
    </Popup>
  )
}
