import { offeredTo, usualService } from '../doctorFee'
import { MoneyByMode } from './MoneyByMode'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Popup } from './Popup'
import { api, fieldErrors, type FieldErrors } from '../api'
import { useAuth } from '../auth'
import { STATUS_LABELS, longDate, rupees, today } from '../format'
import type { Appointment, AppointmentStatus, Attachment, DaySummary, Doctor, Service, Visit } from '../types'
import { SelectField, TextField } from './Field'
import { OutsideHours } from './AppointmentForm'
import { usePartLoading } from '../loading'
import { FromApp } from './FromApp'
import { ask } from '../questions'

const Head = ({ title, sub, onClose }: { title: string; sub?: string; onClose: () => void }) => (
  <div className="panel-head">
    <div>
      <h2>{title}</h2>
      {sub && <span className="muted">{sub}</span>}
    </div>
    <button type="button" className="btn ghost" onClick={onClose}>
      Close
    </button>
  </div>
)

const VITALS = [
  ['weight_kg', 'Weight (kg)'], ['height_cm', 'Height (cm)'], ['bp_systolic', 'BP systolic'], ['bp_diastolic', 'BP diastolic'],
  ['pulse', 'Pulse (/min)'], ['temperature_f', 'Temp (°F)'], ['spo2', 'SpO₂ (%)'], ['resp_rate', 'Resp. rate (/min)'],
] as const

/** Vitals taken at the desk before the patient goes in; the doctor sees them on the visit pad. */
export function VitalsPanel({ appointment, onClose }: { appointment: Appointment; onClose: () => void }) {
  const [form, setForm] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<FieldErrors>({})
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    api.get<Visit>(`/appointments/${appointment.id}/consultation`).then((res) => {
      const c = res.data.consultation as Record<string, unknown> | null
      setForm(Object.fromEntries(VITALS.map(([key]) => [key, c?.[key] == null ? '' : String(c[key])])))
    })
  }, [appointment.id])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setErrors({})
    try {
      await api.put(`/appointments/${appointment.id}/vitals`, Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === '' ? null : v])))
      setSaved(true)
    } catch (err) {
      setSaved(false)
      setErrors(fieldErrors(err))
    }
  }

  // A pop-up: the vitals are typed with the whole attention on them, and the day list behind keeps its full width.
  return (
    <Popup
      title="Vitals"
      sub={`${appointment.patient.name} · ${appointment.patient.uhid}`}
      onClose={onClose}
      onSubmit={save}
      foot={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            {saved ? 'Done' : 'Cancel'}
          </button>
          <button className="btn primary">Save vitals</button>
        </>
      }
    >
      {saved && <p className="notice">Vitals saved. The doctor will see them on the visit pad.</p>}
      <div className="grid three">
        {VITALS.map(([key, label]) => (
          <TextField key={key} label={label} type="number" step="any" value={form[key] ?? ''} onChange={(v) => { setSaved(false); setForm((f) => ({ ...f, [key]: v })) }} error={errors[key]} />
        ))}
      </div>
    </Popup>
  )
}

/** Reports and papers the patient brings: scanned or photographed and kept with their record. */
export function AttachmentsPanel({ patient, appointmentId, onClose }: { patient: { id: number; name: string; uhid: string }; appointmentId?: number; onClose?: () => void }) {
  const { user } = useAuth()
  const [list, setList] = useState<Attachment[]>([])
  // Until the list has come, "none yet" is not known to be true.
  const loading = usePartLoading()
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(today())
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api.get<Attachment[]>(`/patients/${patient.id}/attachments`).then((res) => setList(res.data))
  }, [patient.id])
  useEffect(load, [load])

  const upload = async (e: FormEvent) => {
    e.preventDefault()
    if (!file) return
    setBusy(true)
    setError('')
    const body = new FormData()
    body.append('title', title)
    body.append('document_date', date)
    body.append('file', file)
    if (appointmentId) body.append('appointment_id', String(appointmentId))
    try {
      await api.post(`/patients/${patient.id}/attachments`, body)
      setTitle('')
      setFile(null)
      ;(e.target as HTMLFormElement).reset()
      load()
    } catch (err) {
      setError(Object.values(fieldErrors(err))[0])
    } finally {
      setBusy(false)
    }
  }

  // Files are private, so they are fetched with the signed-in session and opened from memory.
  const view = async (a: Attachment) => {
    const res = await api.get<Blob>(`/attachments/${a.id}/download`, { responseType: 'blob' })
    window.open(URL.createObjectURL(res.data), '_blank')
  }

  const body = (
    <>
      <ul className="history">
        {list.map((a) => (
          <li key={a.id}>
            <span>
              <button type="button" className="link" onClick={() => view(a)}>
                {a.title}
              </button>
              <small className="muted">
                {' '}
                {longDate(a.document_date)} · {(a.size / 1024).toFixed(0)} KB{a.uploader ? ` · ${a.uploader.name}` : ''}
              </small>
            </span>
            {user?.can_front_desk && (
              <button type="button" className="link danger" onClick={async () => (await ask({ title: `Remove “${a.title}”?`, sub: `${patient.name} · ${patient.uhid}`, body: 'The file is taken off the patient’s record. Use this only for a file added by mistake.', yes: 'Remove the file', no: 'Keep it', danger: true })) && api.delete(`/attachments/${a.id}`).then(load)}>
                Remove
              </button>
            )}
          </li>
        ))}
        {list.length === 0 && <li className="muted">{loading ? 'Loading the attachments…' : 'No attachments yet.'}</li>}
      </ul>
      {user?.can_front_desk && (
        <form onSubmit={upload} className="gap-top">
          <div className="grid">
            <TextField label="Title" required placeholder="Old ECG, discharge summary…" value={title} onChange={setTitle} />
            <TextField label="Document date" required type="date" value={date} onChange={setDate} />
            <label className="field span-2">
              <span className="field-label">File (PDF or image, up to 10 MB) *</span>
              <input type="file" accept=".pdf,image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
          </div>
          {error && <p className="form-error">{error}</p>}
          <div className="panel-foot">
            <button className="btn primary" disabled={busy || !file || !title.trim()}>
              {busy ? 'Uploading…' : 'Add attachment'}
            </button>
          </div>
        </form>
      )}
    </>
  )

  if (!onClose) return body

  return (
    <aside className="card panel">
      <Head title="Attachments" sub={`${patient.name} · ${patient.uhid}`} onClose={onClose} />
      {body}
    </aside>
  )
}

/** Change the doctor, time, service or status of a visit already booked. */
export function EditAppointmentPanel({ appointment, doctors, services, onClose, onSaved }: { appointment: Appointment; doctors: Doctor[]; services: Service[]; onClose: () => void; onSaved: () => void }) {
  const [doctorId, setDoctorId] = useState(String(appointment.doctor.id))
  const [serviceId, setServiceId] = useState(appointment.service ? String(appointment.service.id) : '')
  const [day, setDay] = useState(appointment.scheduled_at.slice(0, 10))
  const [time, setTime] = useState(appointment.scheduled_at.slice(11, 16))
  const [status, setStatus] = useState<string>(appointment.status)
  const [notes, setNotes] = useState(appointment.notes ?? '')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [anyway, setAnyway] = useState(false)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api.put(`/appointments/${appointment.id}`, { doctor_id: doctorId, service_id: serviceId || null, scheduled_at: `${day} ${time}`, status, notes: notes || null, ...(anyway ? { outside_hours: true } : {}) })
      onSaved()
    } catch (err) {
      setErrors(fieldErrors(err))
    }
  }

  return (
    <Popup
      title="Edit appointment"
      sub={
        <>
          {appointment.patient.name} · token {appointment.token_no ?? '—'} <FromApp via={appointment.booked_via} />
        </>
      }
      onClose={onClose}
      onSubmit={save}
      foot={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary">Save changes</button>
        </>
      }
    >
      <div className="grid">
        <SelectField
          label="Doctor"
          required
          value={doctorId}
          onChange={(v) => {
            setDoctorId(v)
            setAnyway(false)
            // One doctor's own service does not go with another doctor: the visit takes the new doctor's.
            if (!offeredTo(services, v).some((s) => String(s.id) === serviceId)) setServiceId(String(usualService(services, v)?.id ?? ''))
          }}
          options={doctors.map((d) => ({ value: String(d.id), label: d.name }))}
          error={errors.doctor_id}
        />
        <SelectField label="Service" value={serviceId} onChange={setServiceId} options={[...offeredTo(services, doctorId), ...services.filter((s) => String(s.id) === serviceId && !offeredTo(services, doctorId).includes(s))].map((s) => ({ value: String(s.id), label: s.name }))} placeholder="None" error={errors.service_id} />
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
        <SelectField label="Status" value={status} onChange={setStatus} options={(Object.keys(STATUS_LABELS) as AppointmentStatus[]).map((s) => ({ value: s, label: STATUS_LABELS[s] }))} />
        <TextField label="Notes" value={notes} onChange={setNotes} />
      </div>
      {/* The patient app shows the note of every visit still to come, however it was booked and whoever typed it. */}
      <p className="muted small">This note shows in the patient app, to the patient and to any family member who has added them there.</p>
      <p className="muted small">Changing the service here does not change a bill already made; edit the bill for that.</p>
      {errors._ && <p className="form-error">{errors._}</p>}
    </Popup>
  )
}

/** The day in numbers: money by department, and appointments by doctor. */
export function SummaryPanel({ date, onClose }: { date: string; onClose: () => void }) {
  const [data, setData] = useState<DaySummary | null>(null)

  useEffect(() => {
    api.get<DaySummary>('/front-desk/summary', { params: { date } }).then((res) => setData(res.data))
  }, [date])

  const rows: [keyof DaySummary['bills'], string][] = [['all', 'All'], ['appointment', 'Appointments'], ['lab', 'Lab'], ['other', 'Other']]

  return (
    // Read as a whole and then closed: a window over the day list, which keeps its full width behind it.
    <Popup title="Summary of the day" sub={longDate(date)} size="wide" onClose={onClose}>
      {!data && <p className="loading">Loading the summary…</p>}
      {data && (
        <>
          <h3>Bills</h3>
          <table className="compact">
            <thead>
              <tr>
                <th />
                <th className="num">Billed</th>
                <th className="num">Collected</th>
                <th className="num">Refunded</th>
                <th className="num">Bills</th>
                <th className="num">Outstanding</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([key, label]) => (
                <tr key={key} className="static">
                  <td>
                    <strong>{label}</strong>
                  </td>
                  <td className="num">{rupees(data.bills[key].billed)}</td>
                  <td className="num">{rupees(data.bills[key].collected)}</td>
                  <td className="num">{rupees(data.bills[key].refunded)}</td>
                  <td className="num">{data.bills[key].orders}</td>
                  <td className={`num ${data.bills[key].outstanding > 0 ? 'due' : ''}`}>{rupees(data.bills[key].outstanding)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <MoneyByMode amounts={data.received} title="Money received, by how it was paid" note="On bills and as deposits, less refunds." />
          <h3>Appointments</h3>
          <table className="compact">
            <thead>
              <tr>
                <th>Doctor</th>
                <th className="num">Total</th>
                <th className="num">Booked</th>
                <th className="num">Arrived</th>
                <th className="num">On-going</th>
                <th className="num">Reviewed</th>
              </tr>
            </thead>
            <tbody>
              {data.appointments.map((a) => (
                <tr key={a.doctor} className="static">
                  <td>{a.doctor}</td>
                  <td className="num">{a.total}</td>
                  <td className="num">{a.booked}</td>
                  <td className="num">{a.arrived}</td>
                  <td className="num">{a.ongoing}</td>
                  <td className="num">{a.reviewed}</td>
                </tr>
              ))}
              {data.appointments.length === 0 && (
                <tr className="empty">
                  <td colSpan={6}>No appointments on this day.</td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="muted small">Bills are counted on the day they were made; money on the day it was received.</p>
        </>
      )}
    </Popup>
  )
}
