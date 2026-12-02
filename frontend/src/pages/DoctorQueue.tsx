import { DayStepper } from '../components/DayStepper'
import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, fieldErrors, shownOnScreen } from '../api'
import { useAuth } from '../auth'
import { DoctorTabs } from '../components/DoctorTabs'
import { Icon } from '../components/Icon'
import { usePhone } from '../phone'
import { STATUS_LABELS, clock, longDate, today } from '../format'
import type { AppointmentStatus, Doctor, QueueEntry } from '../types'
import { PatientLink } from '../components/PatientLink'
import { useNotice } from '../notices'
import { DoctorLink } from '../components/DoctorLink'
import { FromApp } from '../components/FromApp'
import { dayIn, useKeptInAddress } from '../rangeInAddress'
import { useListCards } from '../listCards'
import { useFreshness } from '../freshness'
import { FreshnessNote } from '../components/FreshnessNote'

/** Minutes since the patient arrived, shown only while they are still waiting. */
const QUEUE_STATUSES: AppointmentStatus[] = ['booked', 'arrived', 'ongoing', 'reviewed']
const STATUS_ICON = { all: 'list', booked: 'calendar', arrived: 'arrived', ongoing: 'doctor', reviewed: 'check', cancelled: 'cross' } as const

function waiting(entry: QueueEntry, now: number, isToday: boolean) {
  // Counted for today only: someone marked arrived on an earlier day and never seen has not waited 300 hours.
  // For everyone who has come and is not yet reviewed (waiting to go in, or in and not finished): the owner's word.
  if (!isToday || (entry.status !== 'arrived' && entry.status !== 'ongoing') || !entry.arrived_at) return null
  const minutes = Math.max(0, Math.round((now - new Date(entry.arrived_at.replace(' ', 'T')).getTime()) / 60000))
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function DoctorQueue() {
  // Narrower than a laptop's list, each patient is a card instead of a squeezed row.
  const [listBox, cards] = useListCards()
  const { user } = useAuth()
  const isDoctor = user?.role === 'doctor'
  // The day, doctor and search open as the address has them, so Back from a visit and a refresh keep the view.
  const [params] = useSearchParams()
  const [date, setDate] = useState(() => dayIn(params) ?? today())
  const [doctorId, setDoctorId] = useState(() => params.get('doctor') ?? '')
  const [doctors, setDoctors] = useState<Doctor[]>([])
  const [queue, setQueue] = useState<QueueEntry[] | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [search, setSearch] = useState(() => params.get('q') ?? '')
  useKeptInAddress({ day: date === today() ? '' : date, doctor: doctorId, q: search })
  const [notice, setNotice] = useState('')
  const [reps, setReps] = useState<string[]>([])

  // How current the queue is, for the day and doctor chosen: a failed load says so over the list.
  const fresh = useFreshness(`${date}|${doctorId}`)
  const { track } = fresh
  const load = useCallback(() => {
    void track(
      api.get<QueueEntry[]>('/doctor/queue', { params: { date, doctor_id: doctorId || undefined }, ...shownOnScreen }).then((res) => {
        setQueue(res.data)
        setNow(Date.now())
      }),
    )
    // Medical representatives who came to meet this doctor and are still waiting.
    if (isDoctor) api.get<{ id: number; rep?: { name: string; company?: { name: string } } }[]>('/reps/waiting').then((res) => setReps(res.data.map((v) => [v.rep?.name, v.rep?.company?.name].filter(Boolean).join(' of ')))).catch(() => undefined)
  }, [date, doctorId, isDoctor, track])

  // Refresh every half minute so new arrivals from the front desk show up on their own.
  useEffect(() => {
    load()
    const timer = setInterval(load, 30000)
    return () => clearInterval(timer)
  }, [load])
  // A notification about an appointment, a report ready or a representative waiting has just reached this device:
  // show it at once. Notices about tasks, leave and the like are not about this list.
  useNotice(['appointment', 'lab', 'rep'], load)

  useEffect(() => {
    if (!isDoctor) api.get<Doctor[]>('/doctors').then((res) => setDoctors(res.data))
  }, [isDoctor])

  // Which statuses are shown: all, or one. And, for those who work the front desk too, the status changed from here.
  const [status, setStatus] = useState<AppointmentStatus | ''>('')
  const phone = usePhone()
  const changeStatus = async (q: QueueEntry, next: AppointmentStatus) => {
    setNotice('')
    try {
      await api.put(`/appointments/${q.id}`, { status: next })
      load()
    } catch (e) {
      setNotice(Object.values(fieldErrors(e))[0] ?? 'The status was not changed.')
    }
  }

  const pending = queue?.filter((q) => q.status !== 'reviewed').length ?? 0
  const done = queue?.filter((q) => q.status === 'reviewed').length ?? 0
  const term = search.trim().toLowerCase()
  const shown = queue?.filter((q) => (!status || q.status === status) && (!term || q.patient.name.toLowerCase().includes(term) || q.patient.uhid.toLowerCase().includes(term) || q.patient.mobile.startsWith(term)))
  const count = (key: AppointmentStatus) => queue?.filter((q) => q.status === key).length ?? 0
  // How the day splits by reason for the visit, e.g. "Consultation 9 · Review 2".
  const purposes = Object.entries(
    (queue ?? []).reduce<Record<string, number>>((all, q) => ({ ...all, [q.service?.name ?? 'No service']: (all[q.service?.name ?? 'No service'] ?? 0) + 1 }), {}),
  )

  const dayPicker = <DayStepper value={date} onChange={setDate} />
  const doctorPicker = !isDoctor && doctors.length > 1 && (
    <select className="narrow" value={doctorId} onChange={(e) => setDoctorId(e.target.value)} aria-label="Doctor">
      <option value="">All doctors</option>
      {doctors.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </select>
  )
  const searchBox = <input className={`search${phone ? '' : ' bar-search'}`} type="search" placeholder="Name, mobile or ID" aria-label="Find in the queue by name, mobile or ID" value={search} onChange={(e) => setSearch(e.target.value)} />
  const chip = (key: AppointmentStatus | '', label: string, n: number) => (
    <button key={key || 'all'} className={`${key ? `st-${key}` : 'st-all'}${status === key ? ' active' : ''}`} onClick={() => setStatus(key)} title={`${label}: ${n}`} aria-label={`${label}: ${n}`} aria-pressed={status === key}>
      {phone ? label : <Icon name={STATUS_ICON[key || 'all']} size={16} />} <span>{n}</span>
    </button>
  )
  const statusChips = (
    <div className={`tabs flush${phone ? '' : ' status-icons'}`} role="group" aria-label="Status of the visit">
      {chip('', 'All', queue?.length ?? 0)}
      {QUEUE_STATUSES.map((key) => chip(key, STATUS_LABELS[key], count(key)))}
    </div>
  )
  const tally = (
    <span className="muted queue-tally">
      Pending: <strong className="loads">{pending}</strong> · Completed: <strong className="loads">{done}</strong>
      {purposes.length > 0 && <small className="block">{purposes.map(([name, n]) => `${name} ${n}`).join(' · ')}</small>}
    </span>
  )

  return (
    <>
    <DoctorTabs />
    {/* The page's own bar under the top bar, as on the front desk: the day, the doctor, the search, the statuses as
        signs with their counts, and how many are pending and done. The card under it is all patients. A new visit
        for someone not booked starts from the top bar's search, so there is no second search here. */}
    {!phone && (
      <div className="page-bar no-print">
        {dayPicker}
        {doctorPicker}
        {searchBox}
        {statusChips}
        {tally}
      </div>
    )}
    <section className="card">
      <h1 className="sr-only">{isDoctor ? 'My patients' : 'Doctor queue'}</h1>
      {phone && (
        <div className="toolbar">
          {dayPicker}
          {doctorPicker}
          {searchBox}
          {statusChips}
          {tally}
        </div>
      )}

      {notice && <p className="form-error">{notice}</p>}
      {reps.length > 0 && date === today() && (
        <p className="reps-waiting">
          <strong>
            {reps.length} medical {reps.length === 1 ? 'representative is' : 'representatives are'} waiting:
          </strong>{' '}
          {reps.join(', ')}. <Link to="/reps">See them, or ask them to come another day</Link>
        </p>
      )}
      <FreshnessNote fresh={fresh} what="the queue" onRetry={load} />
      <div ref={listBox} className={`table-wrap ${cards ? 'as-cards' : 'sticky-head'}`}>
        <table className={isDoctor ? 'queue-table own' : 'queue-table'}>
          <thead>
            <tr>
              <th>Time</th>
              <th>Patient</th>
              {!isDoctor && <th>Doctor</th>}
              <th>Purpose</th>
              <th>Last visit</th>
              <th className="num">Visits</th>
              <th>Waiting</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          {/* A queue loaded for another day or doctor is dimmed while this one loads, and not shown if it fails. */}
          <tbody className={fresh.showingOther ? 'stale' : ''} aria-busy={fresh.showingOther}>
            {(fresh.hideRows ? [] : shown)?.map((q) => (
              <tr key={q.id} className={`static ${q.status === 'booked' ? 'not-here' : ''} ${q.status === 'reviewed' ? 'done' : ''}`}>
                <td className="mono time">
                  {clock(q.scheduled_at)}
                  {q.token_no && <small className="muted block">Token {q.token_no}</small>}
                  {q.is_follow_up && <small className="muted block">Follow-up</small>}
                  <FromApp via={q.booked_via} block />
                </td>
                <td className="fit-wrap who">
                  {/* The name opens the pad too, so a phone needs no sideways scrolling to reach the button. */}
                  <Link className="link" to={`/visits/${q.id}`}>
                    {q.patient.name}
                  </Link>
                  <small className="muted block">
                    <PatientLink id={q.patient.id}>{q.patient.uhid}</PatientLink> · {q.patient.age_label} / {q.patient.gender.charAt(0).toUpperCase()}
                  </small>
                </td>
                {!isDoctor && <td className="wrap doctor"><DoctorLink id={q.doctor.id}>{q.doctor.name}</DoctorLink></td>}
                <td className="wrap purpose" data-label="For">{q.service?.name ?? <span className="none">—</span>}</td>
                <td className="last" data-label="Last visit">{q.last_visit ? longDate(q.last_visit) : 'First visit'}</td>
                <td className="num visits" data-label="Visits">{q.visits}</td>
                <td className="wait" data-label="Waiting">{waiting(q, now, date === today()) ?? <span className="none">—</span>}</td>
                <td className="status">
                  {q.status === 'ongoing' && q.awaiting_reports ? (
                    <>
                      <span className="pill status-arrived">Waiting for lab reports</span>
                      {q.reports === 'ready' && <small className="settled block">Reports ready</small>}
                      {q.reports === 'pending' && <small className="muted block">Reports not ready yet</small>}
                    </>
                  ) : user?.can_front_desk ? (
                    // Changed from here, as at the front desk, by someone who works there too.
                    <select className={`status ${q.status}`} value={q.status} onChange={(e) => void changeStatus(q, e.target.value as AppointmentStatus)} aria-label={`Status for ${q.patient.name}`}>
                      {QUEUE_STATUSES.map((key) => (
                        <option key={key} value={key}>
                          {STATUS_LABELS[key]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className={`pill status-${q.status}`}>{STATUS_LABELS[q.status]}</span>
                  )}
                  {q.vitals_ready && q.status !== 'reviewed' && <small className="settled block">Vitals taken</small>}
                </td>
                <td className="num act">
                  <Link className={q.status === 'reviewed' ? 'btn ghost' : 'btn primary'} to={`/visits/${q.id}`}>
                    {q.status === 'reviewed' ? 'View' : q.consultation ? 'Continue' : 'Visit pad'}
                  </Link>
                </td>
              </tr>
            ))}
            {queue && !fresh.hideRows && queue.length > 0 && shown?.length === 0 && (
              <tr className="empty">
                <td colSpan={isDoctor ? 8 : 9}>
                  No patient matches “{search.trim()}”.{' '}
                  <button type="button" className="link" onClick={() => setSearch('')}>
                    Clear the search
                  </button>
                </td>
              </tr>
            )}
            {queue && !fresh.hideRows && queue.length === 0 && (
              <tr className="empty">
                <td colSpan={isDoctor ? 8 : 9}>No patients for this day yet. Appointments booked at the front desk appear here.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
    </>
  )
}
