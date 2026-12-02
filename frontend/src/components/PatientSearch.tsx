import { useEffect, useRef, useState } from 'react'
import { DoctorCard } from './DoctorCard'
import { useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api'
import { fullName } from '../format'
import { recentLine, useRecentPatients, type RecentPatient } from '../recentPatients'
import type { Patient } from '../types'
import { leaveThen } from '../unsaved'
import { useFittingPrompt } from '../fittingWords'
import { useAuth } from '../auth'
import { deskAsk } from '../deskAsk'
import { Popup } from './Popup'

/** Something other than a patient that the top search found: a bill, order or IPD number, a medicine, a doctor, staff or a rep. */
type Found = { kind: string; label: string; detail: string | null; to?: string; new_tab?: boolean; doctor_id?: number }

const KIND_LABEL: Record<string, string> = {
  bill: 'Bill', pharmacy_bill: 'Pharmacy', lab_order: 'Lab', ipd: 'IPD', medicine: 'Medicine', doctor: 'Doctor', staff: 'Staff', rep: 'Rep',
}

/**
 * Finds any patient by name, mobile or patient ID. In the top bar it also finds a bill, lab order or IPD number
 * typed as printed, and a medicine, doctor, member of staff or medical rep by name, for those whose work opens them. Before anything is typed it offers the patients who are in
 * the hospital or were here in the last few days. In the top bar it opens the patient's page, except on the
 * pharmacy counter, where the chosen patient is put on the bill being made; a screen can pass onPick to do
 * something else with the chosen patient.
 */
/** What the top bar's search box says, longest first: the first that fits the box is shown. */
const TOP_BAR_PROMPTS = ['Patient, bill, medicine…', 'Patient, bill…', 'Search', 'Find'] as const
/** The same on the front desk's screens, where the box finds patients only. */
const DESK_PROMPTS = ['Find a patient: name, mobile or ID', 'Find a patient…', 'Patient…', 'Find'] as const

export function PatientSearch({ onPick, placeholder, className = 'patient-search' }: { onPick?: (p: Patient) => void; placeholder?: string; className?: string }) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const { user } = useAuth()
  // On the pharmacy's billing screen the search is for whom the bill is for.
  const billing = !onPick && pathname === '/pharmacy'
  // The front desk's own screens: there a found patient is served, not read about. Its day list keeps its day and filters.
  const onDesk = !onPick && !billing && (pathname === '/front-desk' || pathname.startsWith('/front-desk/'))
  const atDesk = onDesk && Boolean(user?.can_front_desk)
  const desk = pathname === '/front-desk' ? { pathname, search } : '/front-desk'
  // On the doctor's screens (the patients' pages are among them) a found patient is not opened at once: a small window
  // asks whether to see them now, in the visit pad, or to read their patient card. Looking people up must never make
  // visits by itself (the owner, 2026-12-02). That holds for anyone who may write in the pad, the owner as admin too.
  const isDoctor = user?.role === 'doctor'
  const onDoctorPages = pathname === '/doctor' || pathname.startsWith('/doctor/') || pathname.startsWith('/visits/')
  const onPatientPages = pathname === '/patients' || pathname.startsWith('/patients/')
  const inChamber = !onPick && !billing && Boolean(user?.can_consult) && (onDoctorPages || onPatientPages)
  // The patient found, while it is asked what to open for them; `starting` while their visit is on its way.
  const [chosen, setChosen] = useState<Patient | null>(null)
  const [starting, setStarting] = useState(false)
  const [trouble, setTrouble] = useState('')
  // Someone who is not the doctor, and a patient not here for one doctor today: which doctor is asked.
  const [whichDoctor, setWhichDoctor] = useState<{ patientId: number; name: string; doctors: { id: number; name: string }[] | null } | null>(null)
  /** Opens today's visit for this patient, starting one if the front desk has not booked it. */
  const see = (patientId: number, name: string, doctorId?: number) => {
    // The queue of one doctor, open in the address: the visit is with that doctor.
    const asked = doctorId ?? (!isDoctor && pathname === '/doctor' ? Number(new URLSearchParams(search).get('doctor')) || undefined : undefined)
    return api
      .post<{ id: number }>('/doctor/visits', { patient_id: patientId, ...(asked ? { doctor_id: asked } : {}) })
      .then((res) => {
        setWhichDoctor(null)
        leaveThen(() => navigate(`/visits/${res.data.id}`))
      })
      .catch((e) => {
        const answer = (e as { response?: { status?: number; data?: { message?: string; errors?: Record<string, string[]> } } }).response
        if (!isDoctor && !asked && answer?.status === 422 && answer.data?.errors?.doctor_id) {
          setWhichDoctor({ patientId, name, doctors: null })
          return api
            .get<{ id: number; name: string }[]>('/doctors')
            .then((res) => setWhichDoctor((w) => (w && w.patientId === patientId ? { ...w, doctors: res.data } : w)))
            .catch(() => {
              setWhichDoctor(null)
              setTrouble('The doctors could not be listed. Try again.')
            })
        }
        setWhichDoctor(null)
        setTrouble(answer?.data?.message ?? 'The visit could not be started. Try again.')
      })
  }
  /** Someone not on file, seen by name alone: the front desk completes their details when it bills them. */
  const seeUnregistered = () => {
    const name = term
    setQuery('')
    setOpen(false)
    setTrouble('')
    void api
      .post<Patient>('/patients/temporary', { name })
      .then((res) => see(res.data.id, name))
      .catch(() => setTrouble('This person could not be added. Try again, or ask the front desk to register them.'))
  }
  // Anyone who works the desk can add the person from the top bar's search, on any screen.
  const mayAdd = !onPick && !billing && Boolean(user?.can_front_desk)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ query: string; patients: Patient[] } | null>(null)
  // The other things found (bills, lab orders, medicines, doctors, staff, reps), only in the top bar's own search: not on
  // the counter, nor where a screen picks a patient, nor on the front desk's screens, where the desk looks for patients
  // and nothing else (the owner, 2026-11-30).
  const wide = !onPick && !billing && !onDesk
  // The top bar's box says what it finds in as many words as fit it: wide on a tablet, narrow on a laptop or a phone.
  const field = useRef<HTMLInputElement>(null)
  const prompt = useFittingPrompt(field, onDesk ? DESK_PROMPTS : TOP_BAR_PROMPTS)
  const [others, setOthers] = useState<{ query: string; items: Found[] } | null>(null)
  const [doctor, setDoctor] = useState<number | null>(null)
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const { recent, ask } = useRecentPatients()
  const box = useRef<HTMLDivElement>(null)
  const term = query.trim()

  useEffect(() => {
    if (term.length < 2) return
    let current = true
    const timer = setTimeout(() => {
      api.get<{ data: Patient[] }>('/patients', { params: { q: term } }).then((res) => current && setFound({ query: term, patients: res.data.data.slice(0, 8) }))
      if (wide) api.get<Found[]>('/search', { params: { q: term } }).then((res) => current && setOthers({ query: term, items: res.data })).catch(() => undefined)
    }, 250)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [term, wide])

  // Clicking anywhere else closes the list.
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  const searched = term.length >= 2 && found?.query === term ? found.patients : null
  // What the list holds: the matches once something is typed, the recent patients before that.
  const offered: (Patient | RecentPatient)[] | null = term.length >= 2 ? searched : recent.length > 0 ? recent : null
  const extra = wide && term.length >= 2 && others?.query === term ? others.items : []
  // One list to move through with the arrows: the patients, then the rest.
  const count = (offered?.length ?? 0) + extra.length
  const goTo = (f: Found) => {
    setQuery('')
    setOpen(false)
    if (f.doctor_id) setDoctor(f.doctor_id)
    else if (f.to && f.new_tab) window.open(f.to, '_blank')
    else if (f.to) {
      const to = f.to
      leaveThen(() => navigate(to))
    }
  }
  const choose = (i: number) => {
    const list = offered ?? []
    if (i < list.length) go(list[i])
    else if (extra[i - list.length]) goTo(extra[i - list.length])
  }
  const go = (p: Patient) => {
    setQuery('')
    setOpen(false)
    if (onPick) onPick(p)
    else if (billing) navigate(`/pharmacy?patient=${p.id}`)
    // At the front desk a patient is looked up to be served: an appointment or a bill is offered for them there.
    else if (atDesk) leaveThen(() => navigate(desk, deskAsk({ found: p })))
    else if (inChamber) {
      setTrouble('')
      setChosen(p)
    }
    else leaveThen(() => navigate(`/patients/${p.id}`))
  }
  /** Not on file: the front desk's new-patient details open, started with what was typed. */
  const addNew = () => {
    const typed = term
    setQuery('')
    setOpen(false)
    leaveThen(() => navigate(desk, deskAsk({ typed })))
  }

  return (
    <div className={className} ref={box}>
      <input
        ref={field}
        type="search"
        placeholder={placeholder ?? (billing ? 'Find a patient to bill' : wide || onDesk ? prompt : 'Find a patient')}
        value={query}
        onFocus={() => {
          setOpen(true)
          ask()
        }}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
          setAt(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && count) {
            e.preventDefault()
            setOpen(true)
            setAt((i) => Math.min(i + 1, count - 1))
          } else if (e.key === 'ArrowUp' && count) {
            e.preventDefault()
            setAt((i) => Math.max(i - 1, 0))
          } else if (e.key === 'Enter' && open && count && (term.length >= 2 || at > 0 || billing)) {
            // With nothing typed, Enter takes a recent patient only after one was chosen with the arrows, or on the counter.
            choose(Math.min(at, count - 1))
          } else if (e.key === 'Escape') {
            setOpen(false)
          }
        }}
        aria-label={billing ? 'Find the patient this bill is for, by name, mobile or patient ID' : wide ? 'Find a patient by name, mobile or ID; or a bill, lab order or IPD number, a medicine, doctor, staff member or rep' : 'Find a patient by name, mobile or patient ID'}
      />
      {open && (offered || extra.length > 0 || (inChamber && term.length >= 2)) && (
        <ul className="picker">
          {term.length < 2 && <li className="picker-head">{billing ? 'Recently in the hospital · choose who the bill is for' : 'Recently in the hospital'}</li>}
          {(offered ?? []).map((p, i) => (
            <li key={p.id}>
              <button type="button" className={i === at ? 'on' : ''} onClick={() => go(p)} onMouseEnter={() => setAt(i)}>
                <strong>{fullName(p)}</strong>
                <small className="muted">
                  {p.uhid} · {p.age_label} / {p.gender.charAt(0).toUpperCase()} · {p.mobile}
                </small>
                {'recent' in p && (
                  <small className={p.recent.here ? 'recent-why here' : 'recent-why'}>
                    {recentLine(p.recent)}
                  </small>
                )}
              </button>
            </li>
          ))}
          {offered && offered.length === 0 && extra.length === 0 && <li className="none">Nothing matches.</li>}
          {extra.length > 0 && <li className="picker-head">{offered && offered.length > 0 ? 'Also found' : 'Found'}</li>}
          {extra.map((f, j) => {
            const i = (offered?.length ?? 0) + j
            return (
              <li key={`${f.kind}-${f.label}-${j}`}>
                <button type="button" className={i === at ? 'on' : ''} onClick={() => goTo(f)} onMouseEnter={() => setAt(i)}>
                  <strong>
                    <span className="pill found-kind">{KIND_LABEL[f.kind] ?? f.kind}</span> {f.label}
                  </strong>
                  {f.detail && <small className="muted">{f.detail}</small>}
                </button>
              </li>
            )
          })}
          {/* In the doctor's chamber: someone not registered is seen by name alone, and the front desk is told. */}
          {inChamber && term.length >= 2 && (
            <li className="picker-add">
              <button type="button" onClick={seeUnregistered} title="Opens a visit pad for someone not registered. They show on the front desk's list for the day, not billed, for the desk to complete their details and bill if you ask.">
                + See “{term}” now, not registered yet
              </button>
            </li>
          )}
          {/* Under whatever was found: the person may not be on file yet. */}
          {mayAdd && term.length >= 2 && (
            <li className="picker-add">
              <button type="button" onClick={addNew}>
                + Add “{term}” as a new patient
              </button>
            </li>
          )}
        </ul>
      )}
      {trouble && (
        <p className="form-error search-trouble" role="alert">
          {trouble}
        </p>
      )}
      {chosen && (
        <Popup
          size="slim"
          kind="found-patient"
          title={fullName(chosen)}
          sub={`${chosen.uhid} · ${chosen.age_label} / ${chosen.gender.charAt(0).toUpperCase()}${chosen.mobile ? ` · ${chosen.mobile}` : ''}`}
          onClose={() => setChosen(null)}
          busy={starting}
        >
          <div className="found-choices">
            <button
              type="button"
              className="btn primary"
              disabled={starting}
              onClick={() => {
                const p = chosen
                setStarting(true)
                void see(p.id, fullName(p)).then(() => {
                  setStarting(false)
                  setChosen(null)
                })
              }}
            >
              <strong>{starting ? 'Opening…' : 'See now: open the visit pad'}</strong>
              <small>Opens today’s visit. If they have none, a visit is started and shows on the day’s list.</small>
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={starting}
              onClick={() => {
                const id = chosen.id
                setChosen(null)
                leaveThen(() => navigate(`/patients/${id}`))
              }}
            >
              <strong>Patient card</strong>
              <small>Only look: visits, bills, lab reports and admissions. Nothing is started.</small>
            </button>
          </div>
        </Popup>
      )}
      {whichDoctor && (
        <Popup size="slim" kind="which-doctor" title="Which doctor is seeing them?" sub={whichDoctor.name} onClose={() => setWhichDoctor(null)}>
          {whichDoctor.doctors === null ? (
            <p className="muted">Listing the doctors…</p>
          ) : whichDoctor.doctors.length === 0 ? (
            <p className="muted">No doctor is set up yet. Add one in Setup → Staff.</p>
          ) : (
            <ul className="doctor-choices">
              {whichDoctor.doctors.map((d) => (
                <li key={d.id}>
                  <button type="button" className="btn ghost" onClick={() => void see(whichDoctor.patientId, whichDoctor.name, d.id)}>
                    {d.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Popup>
      )}
      {doctor && <DoctorCard id={doctor} onClose={() => setDoctor(null)} />}
    </div>
  )
}
