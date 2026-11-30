import { Popup } from '../../components/Popup'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useLoadOnChange } from '../../loading'
import { useListCards } from '../../listCards'
import { useFreshness } from '../../freshness'
import { FreshnessNote } from '../../components/FreshnessNote'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api, fieldErrors, type FieldErrors, shownOnScreen } from '../../api'
import { chartsIpd, onWard } from '../../access'
import { useAuth } from '../../auth'
import { SelectField, TextField } from '../../components/Field'
import { PatientPicker } from '../../components/PatientPicker'
import { ADMISSION_STATUS, bedName, clock, longDate, nowLocal, rupees } from '../../format'
import { PatientLink } from '../../components/PatientLink'
import type { AdminEntry, Admission, AdmitAdvice, Bed, ConsentWordingSet, Doctor, Patient, User } from '../../types'
import { IpdWard } from './IpdWard'
import { DoctorLink } from '../../components/DoctorLink'
import { ChoiceChips } from '../../components/ChoiceChips'
import { ReferredBy } from '../../components/ReferredBy'
import { useNotice } from '../../notices'
import { AttendantFields, PaymentChoice } from './AdmissionFields'
import { ask } from '../../questions'
import {
  ADDRESS_NEEDED,
  LANGUAGES,
  NO_ATTENDANT,
  NO_PAY,
  addressMissing,
  attendantFields,
  declarationBody,
  sameAddressAnswer,
  type AttendantValue,
  type PaperLanguage,
  type PayAnswer,
} from './admissionPapers'

const FILTERS = ['admitted', 'discharged', 'lama', 'dama', 'absconded', 'died', 'all']
/** Medico-legal case: asked of every admission, and never taken as "No" when it was not answered. */
const MLC_CHOICES = [
  { value: 'no', label: 'No' },
  { value: 'yes', label: 'Yes' },
]

/** Days the bed has been used so far, counting part of a day as a full day. */
const stayDays = (from: string, to?: string | null) =>
  Math.max(1, Math.ceil(((to ? new Date(to.replace(' ', 'T')) : new Date()).getTime() - new Date(from.replace(' ', 'T')).getTime()) / 86400000))

/** What is owed, or what is held in advance, in a few words. */
const money = (due: number) => (due > 0 ? `${rupees(due)} due` : due < 0 ? `${rupees(-due)} advance` : 'Nothing due')

/** The High fall-risk pill: while the patient is admitted and the stay's latest Morse score is High; never for no score. */
const highFall = (c: Admission | undefined) => Boolean(c && c.status === 'admitted' && c.fall_risk?.band === 'high')

type View = 'beds' | 'list' | 'ward'
/** Where this login's choice of view is remembered: per login, so a computer shared by the desk and a nurse keeps each one's. */
const viewKey = (user: User | null) => `ipd_view:${user?.id ?? 0}`

/**
 * The view the page opens at: one asked for in the address (a To do line opens the Ward view), else the one this login
 * chose last while it is still theirs, else the Ward view for the ward's nurses and the beds for everyone else.
 */
const startView = (user: User | null, asked: string | null): View => {
  const may = (v: string | null): v is View => v === 'beds' || v === 'list' || (v === 'ward' && chartsIpd(user))
  if (may(asked)) return asked
  try {
    const kept = localStorage.getItem(viewKey(user))
    if (may(kept)) return kept
    // The list chosen before the choice was kept per login is still honoured, except for the ward's nurses.
    if (!onWard(user) && localStorage.getItem('ipd_view') === 'list') return 'list'
  } catch {
    // Nothing remembered on this device.
  }
  return onWard(user) ? 'ward' : 'beds'
}

export function Ipd() {
  // Narrower than a laptop's list (a phone, a tablet), each case is a card instead of a squeezed row.
  const [listBox, cards] = useListCards()
  const navigate = useNavigate()
  const { user } = useAuth()
  const [status, setStatus] = useState('admitted')
  const [query, setQuery] = useState('')
  const [cases, setCases] = useState<Admission[] | null>(null)
  // Coming from a patient's page with "admit", the admit form opens for that patient straight away.
  const location = useLocation()
  const asked = location.state as { admit?: Patient } | null
  const [admitting, setAdmitting] = useState(Boolean(asked?.admit))
  const [beds, setBeds] = useState<Bed[]>([])
  const [doctors, setDoctors] = useState<Doctor[]>([])
  const [patient, setPatient] = useState<Patient | null>(asked?.admit ?? null)
  const [payers, setPayers] = useState<AdminEntry[]>([])
  const [payerId, setPayerId] = useState('')
  const [form, setForm] = useState({ doctor_id: '', bed_id: '', admitted_at: nowLocal(), reason: '', department: '', referred_by: '' })
  const [dayCare, setDayCare] = useState(false)
  // The patient's whole record, read when they are chosen: their allergies and who referred them are not in the picker's list.
  const [record, setRecord] = useState<Patient | null>(null)
  const [attendant, setAttendant] = useState<AttendantValue>(NO_ATTENDANT)
  const [pay, setPay] = useState<PayAnswer>(NO_PAY)
  const [language, setLanguage] = useState<PaperLanguage>('en')
  const [mlc, setMlc] = useState<'' | 'yes' | 'no'>('')
  const [departments, setDepartments] = useState<string[]>([])
  // Telugu is offered for the declaration only once the hospital has entered its own Telugu wording.
  const [teluguReady, setTeluguReady] = useState(false)
  // Admission a doctor advised at an OPD visit, and the one being acted on in the admit form.
  const [advised, setAdvised] = useState<AdmitAdvice[]>([])
  const [advice, setAdvice] = useState<AdmitAdvice | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [saving, setSaving] = useState(false)

  const [params, setParams] = useSearchParams()
  const [view, setView] = useState<View>(() => startView(user, params.get('view')))
  const searchBox = useRef<HTMLInputElement>(null)
  // The Ward view goes with the people admitted now, as the board does; a search or another filter shows the list.
  const wardShown = view === 'ward' && status === 'admitted' && query.trim() === ''

  // How current the list of cases is, for the status and search chosen: a failed load says so over the list.
  const fresh = useFreshness(`${status}|${query.trim()}`)
  const { track } = fresh
  const load = useCallback(() => {
    // The Ward view asks for its own short list; the cases, the beds and the money are not read while it shows.
    if (wardShown) return
    void track(api.get<Admission[]>('/ipd/admissions', { params: { status, q: query.trim() || undefined }, ...shownOnScreen }).then((res) => setCases(res.data)))
    api.get<Bed[]>('/ipd/beds').then((res) => setBeds(res.data))
    api.get<AdmitAdvice[]>('/ipd/advised').then((res) => setAdvised(res.data)).catch(() => setAdvised([]))
  }, [status, query, wardShown, track])

  // At once when the screen opens; after a short pause when a search or filter changes.
  useLoadOnChange(load)
  // A patient admitted under this doctor at another desk shows on the open board straight away.
  useNotice(['admitted'], load)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')
      if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        searchBox.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const choose = (next: View) => {
    setView(next)
    // A view asked for in the address gives way to the one chosen, so going back or refreshing keeps the choice. The
    // Ward view's choice of beds goes with it.
    if (params.has('view') || params.has('show'))
      setParams(
        (old) => {
          const kept = new URLSearchParams(old)
          kept.delete('view')
          kept.delete('show')
          return kept
        },
        { replace: true },
      )
    try {
      localStorage.setItem(viewKey(user), next)
    } catch {
      // The choice simply is not remembered.
    }
  }

  /** The lists the admit form chooses from. */
  const loadChoices = useCallback(() => {
    api.get<Bed[]>('/ipd/beds').then((res) => setBeds(res.data))
    api.get<AdminEntry[]>('/admin-lists/payer').then((res) => setPayers(res.data))
    api.get<Doctor[]>('/doctors').then((res) => {
      setDoctors(res.data)
      if (res.data.length === 1) setForm((f) => ({ ...f, doctor_id: String(res.data[0].id) }))
    })
    api.get<AdminEntry[]>('/admin-lists/department').then((res) => setDepartments(res.data.map((d) => d.name))).catch(() => setDepartments([]))
    api.get<ConsentWordingSet>('/consent-wording').then((res) => setTeluguReady(Boolean(res.data.declaration?.te_ready))).catch(() => setTeluguReady(false))
  }, [])

  // The chosen patient's own record. An answer about someone chosen earlier is dropped.
  const patientId = patient?.id
  useEffect(() => {
    if (!patientId) return
    let live = true
    api
      .get<Patient>(`/patients/${patientId}`)
      .then((res) => live && setRecord(res.data))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [patientId])
  const chosen = record && patient && record.id === patient.id ? record : null

  useEffect(() => {
    if (!asked?.admit) return
    loadChoices()
    // Asked once: a refresh or coming back does not open the form again.
    navigate(location.pathname, { replace: true, state: null })
  }, [asked, loadChoices, navigate, location.pathname])

  /** Opens the admit form: empty, for a free bed, or filled from a doctor's advice. */
  const startAdmitting = (bedId = '', from: AdmitAdvice | null = null) => {
    loadChoices()
    setPatient(from?.patient ?? null)
    setAdvice(from)
    setErrors({})
    setForm((f) => ({ ...f, admitted_at: nowLocal(), bed_id: bedId, reason: from?.reason ?? '', department: '', referred_by: '', ...(from?.doctor ? { doctor_id: String(from.doctor.id) } : {}) }))
    setAttendant(NO_ATTENDANT)
    setPay(NO_PAY)
    setLanguage('en')
    setMlc('')
    setAdmitting(true)
  }

  const notComing = async (a: AdmitAdvice) => {
    if (!(await ask({ title: `${a.patient.name} is not coming in for admission?`, body: 'This takes them off the list of patients to admit. The doctor’s note stays on the visit.', yes: 'Take them off the list', no: 'Keep them on it', danger: true }))) return
    await api.put(`/ipd/advised/${a.id}/not-coming`)
    load()
  }

  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }))
  const freeBeds = beds.filter((b) => b.is_active && !b.current_admission)

  const admit = async (e: FormEvent) => {
    e.preventDefault()
    if (!patient) {
      setErrors({ patient_id: 'Choose a patient first.' })
      return
    }
    // Asked here before anything is sent, in the server's own words: nothing left unanswered is ever taken as "No".
    const missing: FieldErrors = {}
    if (!mlc) missing.is_mlc = 'Say whether this is a medico-legal case (MLC).'
    if (pay.payment === 'insurance' && !pay.name.trim()) missing['declaration.insurer'] = 'Name the insurance company or TPA, as on the policy.'
    if (pay.payment === 'company' && !pay.name.trim()) missing['declaration.company'] = 'Name the company the patient is on credit with.'
    // Unticked with nothing written would be saved as neither the patient's address nor one of their own.
    if (addressMissing(attendant)) missing.attendant_address = ADDRESS_NEEDED
    if (Object.keys(missing).length > 0) {
      setErrors(missing)
      return
    }
    setSaving(true)
    setErrors({})
    const stay = attendantFields(attendant)
    try {
      const res = await api.post<Admission>('/ipd/admissions', {
        patient_id: patient.id,
        doctor_id: form.doctor_id || null,
        bed_id: form.bed_id || null,
        admitted_at: form.admitted_at.replace('T', ' '),
        reason: form.reason.trim() || null,
        is_day_care: dayCare,
        payer_id: payerId || null,
        attendant_name: stay.attendant_name || null,
        attendant_phone: stay.attendant_phone || null,
        attendant_relation: stay.attendant_relation || null,
        // Nothing while "Lives at the patient's address" is ticked: the patient's own address is printed for them.
        attendant_address: stay.attendant_address || null,
        // The tick itself, so the pages know it was asked: null only when no attendant is named.
        attendant_same_address: sameAddressAnswer(attendant),
        // Left empty, the department is the doctor's own; it is never copied in.
        department: form.department.trim() || null,
        referred_by: form.referred_by.trim() || null,
        is_mlc: mlc === 'yes',
        declaration: declarationBody(pay, language),
        // Only while the form is still for the patient the advice was about.
        consultation_id: advice && advice.patient.id === patient.id ? advice.id : null,
      })
      // A new case opens at its bill, for nurses as for the desk: the deposit is usually taken next.
      navigate(`/ipd/${res.data.id}?tab=bill`)
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }

  const doctor = doctors.find((d) => String(d.id) === form.doctor_id)
  const departmentChoices = [...new Set([...departments, ...doctors.map((d) => d.department ?? '')].filter((d) => d.trim() !== ''))]
  const patientAddress = chosen ? [chosen.address, chosen.city, chosen.pincode].filter(Boolean).join(', ') : ''
  const referral = chosen?.referred_by?.trim() ?? ''

  const dueTotal = cases?.reduce((sum, c) => sum + Math.max(0, c.due), 0) ?? 0
  const advanceTotal = cases?.reduce((sum, c) => sum + Math.max(0, -c.due), 0) ?? 0
  const inUse = beds.filter((b) => b.is_active || b.current_admission)
  const occupied = inUse.filter((b) => b.current_admission).length
  // The board is the wards as they stand now, so it only goes with the list of people still admitted.
  const board = status === 'admitted' && view === 'beds' && query.trim() === ''
  const byId = new Map((cases ?? []).map((c) => [c.id, c]))
  const wards = [...new Set(inUse.map((b) => b.ward))]
  const noBed = status === 'admitted' ? (cases ?? []).filter((c) => !c.bed) : []

  return (
    <div className="split">
      <section className="card">
        <div className="toolbar">
          <h1>IPD cases</h1>
          <input ref={searchBox} className="search" type="search" placeholder="Patient, mobile, ID or IPD no." title="Press / to come back to this box." value={query} onChange={(e) => setQuery(e.target.value)} />
          <button className="btn primary" onClick={() => startAdmitting()}>
            + Admit patient
          </button>
        </div>
        <div className="toolbar minor">
          <Link className="btn" to="/ipd/reports">
            Reports
          </Link>
          {user?.can_manage_setup && (
            <Link className="btn" to="/ipd/setup">
              Beds, services &amp; templates
            </Link>
          )}
        </div>

        <div className="desk-filters">
          <div className="tabs flush" role="group" aria-label="Which cases to show">
            {FILTERS.map((f) => (
              <button key={f} className={status === f ? 'active' : ''} onClick={() => setStatus(f)}>
                {f === 'all' ? 'All' : ADMISSION_STATUS[f]}
                {status === f && cases && <span>{cases.length}</span>}
              </button>
            ))}
          </div>
          {status === 'admitted' && query.trim() === '' && (
            <div className="tabs flush view-switch" role="group" aria-label="How to show the admitted patients">
              <button className={view === 'beds' ? 'active' : ''} onClick={() => choose('beds')}>
                Beds
              </button>
              <button className={view === 'list' ? 'active' : ''} onClick={() => choose('list')}>
                List
              </button>
              {chartsIpd(user) && (
                <button className={view === 'ward' ? 'active' : ''} onClick={() => choose('ward')} title="What is due on every bed">
                  Ward
                </button>
              )}
            </div>
          )}
        </div>

        {status === 'admitted' && query.trim() === '' && !wardShown && advised.length > 0 && (
          <div className="ipd-advised">
            <h3>
              Advised admission <small className="muted">by a doctor at an OPD visit, not admitted yet</small>
            </h3>
            <ul>
              {advised.map((a) => (
                <li key={a.id}>
                  <div className="grow">
                    <strong>
                      <PatientLink id={a.patient.id}>{a.patient.name}</PatientLink>
                    </strong>{' '}
                    <small className="muted">
                      {a.patient.uhid} · {a.patient.age_label} / {a.patient.gender.charAt(0).toUpperCase()}
                      {a.patient.mobile ? ` · ${a.patient.mobile}` : ''}
                    </small>
                    <small className="block">
                      {a.reason || 'No reason written'}
                      <span className="muted">
                        {' '}
                        · {a.doctor ? <DoctorLink id={a.doctor.id}>{a.doctor.name}</DoctorLink> : 'Doctor'} · {longDate(a.advised_at)} {clock(a.advised_at)}
                      </span>
                    </small>
                  </div>
                  {user?.can_ipd && (
                    <>
                      <button className="btn primary small-btn" onClick={() => startAdmitting('', a)}>
                        Admit
                      </button>
                      <button className="btn ghost small-btn" onClick={() => notComing(a)}>
                        Not coming
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {status === 'admitted' && query.trim() === '' && !wardShown && (
          <div className="tiles small ipd-stats">
            <div className="tile">
              <span>Admitted now</span>
              <strong>{cases?.length ?? '—'}</strong>
            </div>
            <div className="tile">
              <span>Beds free</span>
              <strong>
                {inUse.length - occupied} <small className="muted">of {inUse.length}</small>
              </strong>
            </div>
            <div className="tile">
              <span>Due from admitted patients</span>
              <strong className={dueTotal > 0 ? 'due' : ''}>{rupees(dueTotal)}</strong>
            </div>
            <div className="tile">
              <span>Advance held</span>
              <strong>{rupees(advanceTotal)}</strong>
            </div>
          </div>
        )}

        {wardShown ? (
          <IpdWard />
        ) : board ? (
          <div className="bed-board">
            {wards.map((ward) => {
              const wardBeds = inUse.filter((b) => b.ward === ward)
              const taken = wardBeds.filter((b) => b.current_admission).length
              return (
                <section key={ward}>
                  <h3>
                    {ward} <small className="muted">{taken} of {wardBeds.length} occupied</small>
                  </h3>
                  <div className="beds">
                    {wardBeds.map((b) => {
                      const stay = b.current_admission
                      const c = stay ? byId.get(stay.id) : undefined
                      return stay ? (
                        <button key={b.id} className="bed taken" onClick={() => navigate(`/ipd/${stay.id}`)} title={`Open ${stay.ipd_no}`}>
                          <span className="bed-no">
                            {bedName(b, false)} <small>Day {stayDays(stay.admitted_at)}</small>
                          </span>
                          <strong>{stay.patient.name}</strong>
                          <small className="muted">
                            {stay.ipd_no}
                            {c ? ` · ${c.patient.age_label} / ${c.patient.gender.charAt(0).toUpperCase()}` : ''}
                          </small>
                          {c && <small className="muted">{c.doctor.name}</small>}
                          {c?.is_mlc && <small className="pill warn">MLC</small>}
                          {highFall(c) && <small className="pill off">High fall risk</small>}
                          {c && <small className={c.due > 0 ? 'due' : 'settled'}>{money(c.due)}</small>}
                        </button>
                      ) : (
                        <button key={b.id} className="bed free" onClick={() => startAdmitting(String(b.id))} title={`Admit a patient to bed ${b.bed_no}`}>
                          <span className="bed-no">{bedName(b, false)}</span>
                          <strong>Free</strong>
                          {b.daily_charge > 0 && <small className="muted">{rupees(b.daily_charge)} a day</small>}
                          <small className="admit-here">+ Admit here</small>
                        </button>
                      )
                    })}
                  </div>
                </section>
              )
            })}
            {noBed.length > 0 && (
              <section>
                <h3>
                  No bed assigned <small className="muted">{noBed.length} admitted</small>
                </h3>
                <div className="beds">
                  {noBed.map((c) => (
                    <button key={c.id} className="bed taken" onClick={() => navigate(`/ipd/${c.id}`)}>
                      <span className="bed-no">
                        No bed <small>Day {stayDays(c.admitted_at)}</small>
                      </span>
                      <strong>{c.patient.name}</strong>
                      <small className="muted">
                        {c.ipd_no} · {c.patient.age_label} / {c.patient.gender.charAt(0).toUpperCase()}
                      </small>
                      <small className="muted">{c.doctor.name}</small>
                      {c.is_mlc && <small className="pill warn">MLC</small>}
                      {highFall(c) && <small className="pill off">High fall risk</small>}
                      <small className={c.due > 0 ? 'due' : 'settled'}>{money(c.due)}</small>
                    </button>
                  ))}
                </div>
              </section>
            )}
            {inUse.length === 0 && noBed.length === 0 && <p className="muted when-loaded">No beds are set up yet. Add them under Beds, services &amp; templates.</p>}
          </div>
        ) : (
          <>
          <FreshnessNote fresh={fresh} what="the list of cases" onRetry={load} />
          <div ref={listBox} className={`table-wrap ${cards ? 'as-cards' : 'sticky-head'}`}>
            <table className="fit-table ipd-table">
              <thead>
                <tr>
                  <th>IPD no.</th>
                  <th>Patient</th>
                  <th>Bed</th>
                  <th>Doctor</th>
                  <th>Stay</th>
                  <th className="num">Billed</th>
                  <th className="num">Due</th>
                  <th>Status</th>
                </tr>
              </thead>
              {/* A list loaded for another status or search is dimmed while this one loads, and not shown if it fails. */}
              <tbody className={fresh.showingOther ? 'stale' : ''} aria-busy={fresh.showingOther}>
                {(fresh.hideRows ? [] : cases)?.map((c) => (
                  <tr key={c.id} className={c.status === 'admitted' ? '' : 'done'} onClick={() => navigate(`/ipd/${c.id}`)}>
                    <td className="mono ipdno">
                      <strong>{c.ipd_no}</strong>
                    </td>
                    <td className="fit-wrap who">
                      <strong>{c.patient.name}</strong>
                      <small className="muted block">
                        {c.patient.uhid} · {c.patient.age_label} / {c.patient.gender.charAt(0).toUpperCase()}
                      </small>
                    </td>
                    <td className="wrap bed-cell" data-label="Bed">
                      {c.bed ? bedName(c.bed) : '—'}
                      {c.is_day_care && <small className="muted block">Day care</small>}
                    </td>
                    <td className="wrap doctor" data-label="Doctor">
                      <DoctorLink id={c.doctor.id}>{c.doctor.name}</DoctorLink>
                      {c.payer && <small className="muted block">{c.payer.name}</small>}
                    </td>
                    <td className="wrap stay" data-label="Stay">
                      {longDate(c.admitted_at)} <span className="muted">{clock(c.admitted_at)}</span>
                      <small className="muted block">
                        {c.discharged_at ? `to ${longDate(c.discharged_at)} · ` : 'Day '}
                        {stayDays(c.admitted_at, c.discharged_at)}
                        {c.discharged_at ? ` day${stayDays(c.admitted_at, c.discharged_at) === 1 ? '' : 's'}` : ''}
                      </small>
                    </td>
                    <td className="num bill" data-label="Billed">
                      {rupees(c.net)}
                      <small className="muted block">{rupees(c.paid)} paid</small>
                    </td>
                    <td className={`num due-cell ${c.due > 0 ? 'due' : ''}`} data-label="Due">{c.due < 0 ? `${rupees(-c.due)} advance` : rupees(c.due)}</td>
                    <td className="status">
                      <span className={`pill ${c.status === 'admitted' ? 'status-ongoing' : c.status === 'discharged' ? 'ok' : 'off'}`}>{ADMISSION_STATUS[c.status]}</span>
                      {c.is_mlc && (
                        <>
                          {' '}
                          <span className="pill warn">MLC</span>
                        </>
                      )}
                      {highFall(c) && (
                        <>
                          {' '}
                          <span className="pill off">High fall risk</span>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {cases && !fresh.hideRows && cases.length === 0 && (
                  <tr className="empty">
                    <td colSpan={8}>
                      {/* Nothing matching what was typed is not the same as nobody admitted. */}
                      {query.trim() ? (
                        <>
                          No case matches “{query.trim()}”.{' '}
                          <button type="button" className="link" onClick={() => setQuery('')}>
                            Clear the search
                          </button>
                        </>
                      ) : status === 'admitted' ? (
                        'No patients are admitted right now.'
                      ) : (
                        'No cases found.'
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>

      {admitting && (
        <Popup title={'Admit patient'} size="wide" onClose={() => setAdmitting(false)} onSubmit={admit}>
          <PatientPicker patient={patient} onChange={setPatient} error={errors.patient_id} recent />
          {chosen?.allergies && (
            <div className="case-alerts">
              <span className="pill off">Allergies: {chosen.allergies}</span>
            </div>
          )}
          {advice && patient?.id === advice.patient.id && (
            <p className="muted gap-top">
              Advised by {advice.doctor?.name ?? 'the doctor'} at the OPD visit of {longDate(advice.advised_at)}. The case will remember that visit.
            </p>
          )}
          <div className="grid gap-top">
            <SelectField label="Doctor" required value={form.doctor_id} onChange={set('doctor_id')} options={doctors.map((d) => ({ value: String(d.id), label: d.name }))} placeholder="Select doctor" error={errors.doctor_id} />
            <SelectField
              label="Bed"
              value={form.bed_id}
              onChange={set('bed_id')}
              options={freeBeds.map((b) => {
                const rate = dayCare && b.day_care_charge != null ? b.day_care_charge : b.daily_charge
                return { value: String(b.id), label: `${bedName(b)}${rate ? ` (₹${rate}/day${dayCare && b.day_care_charge != null ? ', day care' : ''})` : ''}` }
              })}
              placeholder={freeBeds.length ? 'Assign later' : 'No free beds'}
              error={errors.bed_id}
            />
            <label className="check span-2 two-line">
              <input type="checkbox" checked={dayCare} onChange={(e) => setDayCare(e.target.checked)} />
              <span>
                Day care
                <small className="muted block">A same-day stay in a ward bed. Beds with a day-care rate are charged at that rate.</small>
              </span>
            </label>
            <div className="span-2">
              <TextField label="Admission date and time" required type="datetime-local" value={form.admitted_at} onChange={set('admitted_at')} error={errors.admitted_at} />
            </div>
            <div className="span-2">
              <TextField label="Reason for admission" value={form.reason} onChange={set('reason')} error={errors.reason} />
            </div>
            <TextField
              label="Department"
              maxLength={255}
              list="admit-departments"
              placeholder={doctor?.department ? `${doctor.department} (the doctor’s)` : 'Optional'}
              value={form.department}
              onChange={set('department')}
              error={errors.department}
            />
            <datalist id="admit-departments">
              {departmentChoices.map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
            <ReferredBy value={form.referred_by} onChange={set('referred_by')} error={errors.referred_by} />
            {referral && referral !== form.referred_by.trim() && (
              <p className="span-2 grid-note">
                <button type="button" className="link" onClick={() => set('referred_by')(referral)}>
                  From the patient’s record: {referral} · Use
                </button>
              </p>
            )}

            <h3 className="span-2">Attendant</h3>
            <AttendantFields value={attendant} onChange={setAttendant} patientAddress={patientAddress} errors={errors} />

            <h3 className="span-2">Payment</h3>
            <PaymentChoice value={pay} onChange={setPay} payers={payers} errors={errors} prefix="declaration." billTo={{ payerId, onUse: setPayerId }} />
            {teluguReady && pay.payment && (
              <ChoiceChips className="span-2" label="Language of the declaration" options={LANGUAGES} value={language} onChange={(v) => setLanguage(v === 'te' ? 'te' : 'en')} allowClear={false} error={errors['declaration.language']} />
            )}
            {payers.length > 0 && (
              <div className="span-2">
                <SelectField label="Bill to be settled by" value={payerId} onChange={setPayerId} options={payers.map((p) => ({ value: String(p.id), label: p.name }))} placeholder="The patient" error={errors.payer_id} />
              </div>
            )}

            <ChoiceChips className="span-2" label="Medico-legal case (MLC)" required options={MLC_CHOICES} value={mlc} onChange={(v) => setMlc(v === 'yes' ? 'yes' : v === 'no' ? 'no' : '')} allowClear={false} error={errors.is_mlc} />
          </div>
          {/* Beside the button as well as under its box: on a phone the box may be scrolled out of sight. */}
          {(errors._ || Object.keys(errors).length > 0) && <p className="form-error">{errors._ || Object.values(errors)[0]}</p>}
          <div className="panel-foot">
            <button className="btn primary" disabled={saving}>
              {saving ? 'Admitting…' : 'Admit'}
            </button>
          </div>
        </Popup>
      )}
    </div>
  )
}
