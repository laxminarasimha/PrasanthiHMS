import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { setUnsaved } from '../unsaved'
import { PatientDocuments } from '../components/PatientDocuments'
import { type IcdCode } from '../components/IcdPicker'
import { HealthSummary } from '../components/HealthSummary'
import { LabResultsTable } from '../components/LabResultsTable'
import { Link, useParams } from 'react-router-dom'
import { api, fieldErrors, type FieldErrors } from '../api'
import { useAuth } from '../auth'
import { Field, TextField } from '../components/Field'
import { FormsPanel } from '../components/FormsPanel'
import { MedicineRows, emptyMedicine, filledMedicines } from '../components/MedicineRows'
import { PhraseChips } from '../components/PhraseChips'
import { ReferralList } from '../components/ReferralList'
import { clock, longDate, rupees, stampDate, stampDay, stampTime, today } from '../format'
import type { Consultation, DiagnosisSet, DoctorLibrary, PadLists, LabCatalogueTest, LabOrder, PhraseKind, PrescribedMedicine as Medicine, PrescriptionTemplate, RxGroup, Visit } from '../types'
import { readDayRecords, type DayRecords } from '../dayRecords'
import { testLabel } from '../labName'
import { LabOrderLink } from '../components/RecordLinks'
import { ask } from '../questions'
import { ComplaintRows } from '../components/pad/ComplaintRows'
import { LineRows } from '../components/LineRows'
import { EarlierDays, LabOfDay, PharmacyOfDay } from '../components/pad/DayRecords'
import { PartTools } from '../components/pad/PartTools'
import { setHospitalComplaints } from '../complaintList'
import { DiagnosisRows } from '../components/pad/DiagnosisRows'
import { HistoryParts } from '../components/pad/HistoryParts'
import { SystemicExam } from '../components/pad/SystemicExam'
import { PAST, complaintNames, formatHeaded, parseHeaded } from '../padText'
import { Popup } from '../components/Popup'
import { Icon } from '../components/Icon'

/** The vitals, each with a name short enough for all of them to sit in one row, and its full name for a screen reader. */
const VITALS = [
  { key: 'weight_kg', label: 'Weight', unit: 'kg', full: 'Weight (kg)' },
  { key: 'height_cm', label: 'Height', unit: 'cm', full: 'Height (cm)' },
  { key: 'bp_systolic', label: 'BP', unit: 'mmHg', full: 'BP systolic' },
  { key: 'bp_diastolic', label: 'BP', unit: 'mmHg', full: 'BP diastolic' },
  { key: 'pulse', label: 'Pulse', unit: '/min', full: 'Pulse (/min)' },
  { key: 'temperature_f', label: 'Temp', unit: '°F', full: 'Temp (°F)' },
  { key: 'spo2', label: 'SpO₂', unit: '%', full: 'SpO₂ (%)' },
  { key: 'resp_rate', label: 'Resp.', unit: '/min', full: 'Resp. rate (/min)' },
] as const

/** The written parts of a visit that can be brought over from the patient's last visit, each with its name in a sentence. */
const CARRIED: { key: 'complaints' | 'history' | 'past_medication' | 'general_exam_notes' | 'findings' | 'diagnosis' | 'assessment_plan' | 'advice'; name: string }[] = [
  { key: 'complaints', name: 'complaints' },
  { key: 'history', name: 'history' },
  { key: 'past_medication', name: 'past medication' },
  { key: 'general_exam_notes', name: 'general examination' },
  { key: 'findings', name: 'systemic examination' },
  { key: 'diagnosis', name: 'diagnosis' },
  { key: 'assessment_plan', name: 'plan' },
  { key: 'advice', name: 'advice' },
]

/** The standard order of the pad, used until the doctor's own order has loaded. */
/** Each part of the pad as the jump bar names it: short enough to sit in one row. */
const PAD_LABELS: Record<string, string> = {
  quick_notes: 'Notes', vitals: 'Vitals', complaints: 'Complaints', history: 'History', past_medication: 'Past meds', general_exam: 'General',
  systemic_exam: 'Systemic', diagnosis: 'Diagnosis', assessment_plan: 'Plan', tests: 'Tests', results: 'Results', prescription: 'Prescription', advice: 'Advice', follow_up: 'Next visit',
}

/** Each part's name in full, down the left of the pad on a computer. */
const PAD_NAMES: Record<string, string> = {
  quick_notes: 'Quick notes', vitals: 'Vitals', complaints: 'Complaints', history: 'History', past_medication: 'Past medication', general_exam: 'General examination',
  systemic_exam: 'Systemic examination', diagnosis: 'Diagnosis', assessment_plan: 'Assessment / plan', tests: 'Tests', results: 'Test results', prescription: 'Prescription', advice: 'Advice', follow_up: 'Refer · next visit',
}

/** The usual gaps before the next visit, in days. */
const NEXT_VISITS: [string, number][] = [['3 days', 3], ['5 days', 5], ['1 week', 7], ['10 days', 10], ['2 weeks', 14], ['1 month', 30], ['3 months', 90]]
/** The day so many days after a day, both as YYYY-MM-DD. */
const dayAfter = (day: string, days: number) => {
  const at = new Date(`${day}T00:00:00`)
  at.setDate(at.getDate() + days)
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
}

const PAD_ORDER = ['quick_notes', 'vitals', 'complaints', 'history', 'past_medication', 'general_exam', 'systemic_exam', 'diagnosis', 'assessment_plan', 'tests', 'results', 'prescription', 'advice', 'follow_up']

/** The general examination checklist, in the order doctors recite it. */
const SIGNS = [
  { key: 'pallor', label: 'Pallor' },
  { key: 'icterus', label: 'Icterus' },
  { key: 'cyanosis', label: 'Cyanosis' },
  { key: 'clubbing', label: 'Clubbing' },
  { key: 'lymphadenopathy', label: 'Lymphadenopathy' },
  { key: 'edema', label: 'Edema' },
] as const

const TEXT_KEYS = [
  'quick_notes', 'complaints', 'history', 'past_medication', 'general_exam_notes', 'findings', 'diagnosis',
  'assessment_plan', 'tests_advised', 'advice', 'refer_to', 'follow_up_on', 'admit_reason',
]

type Exam = Record<string, 'present' | 'absent' | ''>

/** The parts of a visit a template can fill in. */
const TEMPLATE_KEYS = ['complaints', 'findings', 'diagnosis', 'assessment_plan', 'tests_advised', 'advice'] as const

type Form = Record<string, string>

function toForm(c: Consultation | null, allergies: string | null = null): Form {
  const form: Form = { allergies: allergies ?? '' }
  for (const key of [...VITALS.map((v) => v.key), ...TEXT_KEYS]) {
    const value = c?.[key as keyof Consultation]
    form[key] = value === null || value === undefined ? '' : String(value)
  }
  // A tick, kept with the rest of the pad so that changing it counts as an unsaved change.
  form.advise_admission = c?.admit_advised_at ? '1' : ''
  return form
}

const toExam = (c: Consultation | null): Exam => Object.fromEntries(SIGNS.map((sign) => [sign.key, c?.general_exam?.[sign.key] ?? '']))

export function VisitPad() {
  const { id } = useParams()
  const { user } = useAuth()
  const [visit, setVisit] = useState<Visit | null>(null)
  const [form, setForm] = useState<Form>(toForm(null))
  const [medicines, setMedicines] = useState<Medicine[]>([emptyMedicine()])
  const [amendment, setAmendment] = useState('')
  const [baseline, setBaseline] = useState(0)
  const [savedPad, setSavedPad] = useState<string | null>(null)
  const [codes, setCodes] = useState<IcdCode[]>([])
  const [warnings, setWarnings] = useState<{ kind: string; medicine: string; message: string }[]>([])
  const [exam, setExam] = useState<Exam>(toExam(null))
  const [investigations, setInvestigations] = useState<{ name: string; result: string; date: string }[]>([])
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [history, setHistory] = useState<Consultation[]>([])
  // The health summary, lab results and past visits: a window opened from the pad's bar, so the pad has the whole width.
  const [summaryOpen, setSummaryOpen] = useState(false)
  // The prescription looked at before the visit is ended: the moment it was opened, so each look is read afresh.
  const [preview, setPreview] = useState(0)
  // Counts the times that window was closed: the pad's past history is read again then, as it may have been changed there.
  const [summaryClosed, setSummaryClosed] = useState(0)
  // The past history as the patient's record has it, told by the history part; null where the record may not be read.
  const pastOnRecord = useRef<Record<string, string> | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  // Which part of the pad is on screen, for the jump bar.
  const [here, setHere] = useState('')
  // Saves the draft: at the doctor's word (Ctrl+S), or quietly, by itself.
  const saveNow = useRef<(quiet?: boolean) => void>(() => {})
  // When the pad was last saved, by the doctor or by itself: said beside the saving state.
  const [savedAt, setSavedAt] = useState(0)
  const [labOrders, setLabOrders] = useState<LabOrder[]>([])
  const [labTests, setLabTests] = useState<LabCatalogueTest[]>([])
  // What the lab and the pharmacy did for the patient on the day of this visit and on the days before it.
  const [dayGot, setDayGot] = useState<{ id: string | undefined; records: DayRecords | null } | null>(null)
  const [dayAsked, setDayAsked] = useState(0)
  const dayRecords = dayGot && dayGot.id === id ? dayGot.records : null
  const [picking, setPicking] = useState(false)
  const [chosenTests, setChosenTests] = useState<number[]>([])
  const [testFilter, setTestFilter] = useState('')
  const [library, setLibrary] = useState<DoctorLibrary | null>(null)
  // A finished visit opens to be read. Until it locks at midnight the doctor may choose to correct it, which opens
  // the pad for typing again ("Correct this visit"); saving puts it back to reading.
  const [correcting, setCorrecting] = useState(false)
  const [naming, setNaming] = useState<{ what: 'group' | 'template'; name: string } | null>(null)

  // The vitals as the server last gave them. The desk may enter vitals while this pad is open, so on saving only
  // the ones the doctor actually changed are sent; the rest are left as the server has them.
  const loadedVitals = useRef<Record<string, unknown>>({})
  const apply = (next: Visit) => {
    setVisit(next)
    loadedVitals.current = toForm(next.consultation, next.patient.allergies)
    setForm(toForm(next.consultation, next.patient.allergies))
    setExam(toExam(next.consultation))
    setInvestigations((next.consultation?.investigations ?? []).map((row) => ({ name: row.name, result: row.result ?? '', date: row.date ?? '' })))
    setMedicines(next.consultation?.medicines.length ? next.consultation.medicines : [emptyMedicine()])
    setCodes(next.consultation?.diagnosis_codes ?? [])
    setBaseline((n) => n + 1)
  }

  // Read again after tests are ordered from the pad. Not knowing is "nothing", never a broken pad.
  useEffect(() => {
    let live = true
    api
      .get(`/appointments/${id}/day-records`)
      .then((res) => live && setDayGot({ id, records: readDayRecords(res.data) }))
      .catch(() => live && setDayGot({ id, records: null }))
    return () => {
      live = false
    }
  }, [id, dayAsked])
  useEffect(() => {
    api.get<Visit>(`/appointments/${id}/consultation`).then((res) => {
      apply(res.data)
      api.get<Consultation[]>(`/patients/${res.data.patient.id}/consultations`).then((h) => setHistory(h.data))
      api.get<LabOrder[]>('/lab/orders', { params: { patient_id: res.data.patient.id } }).then((l) => setLabOrders(l.data))
      // The shortcuts belong to the doctor seeing the patient, whoever is typing.
      api.get<DoctorLibrary>('/doctor/library', { params: { doctor_id: res.data.doctor.id } }).then((l) => (setHospitalComplaints(l.data.hospital_complaints), setLibrary(l.data))).catch(() => setLibrary(null))
    })
    api.get<LabCatalogueTest[]>('/lab/tests', { params: { brief: 1 } }).then((res) => setLabTests(res.data))
    api.get<string[]>('/medicines/suggest').then((res) => setSuggestions(res.data))
  }, [id])

  // Notes typed since the pad was last loaded or saved. Leaving the page with these unsaved asks first.
  const pad = JSON.stringify([form, exam, medicines.filter((m) => m.medicine.trim()), investigations, codes])
  const latestPad = useRef(pad)
  latestPad.current = pad
  useEffect(() => {
    // Only when the pad is loaded or saved afresh: that is the point to measure changes from.
    if (baseline > 0) setSavedPad(latestPad.current)
  }, [baseline])
  const unsaved = savedPad !== null && pad !== savedPad && Boolean(user?.can_consult) && !visit?.locked
  useEffect(() => {
    setUnsaved(unsaved ? 'This visit has notes that are not saved yet. Leave without saving them?' : null)
    return () => setUnsaved(null)
  }, [unsaved])

  // A second pair of eyes on the prescription: allergies and the same medicine twice.
  const names = medicines.map((m) => m.medicine.trim()).filter(Boolean).join('|')
  const allergyText = String(form.allergies ?? '')
  const patientId = visit?.patient.id
  const checkable = Boolean(user?.can_consult) && Boolean(visit) && !visit?.locked
  useEffect(() => {
    if (!patientId || !checkable) return
    if (!names) {
      setWarnings([])
      return
    }
    let current = true
    const timer = setTimeout(() => {
      api.post<{ warnings: { kind: string; medicine: string; message: string }[] }>(`/patients/${patientId}/prescription-check`, { medicines: names.split('|'), allergies: allergyText || null })
        .then((res) => current && setWarnings(res.data.warnings))
        .catch(() => undefined)
    }, 600)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [names, allergyText, patientId, checkable])

  // The jump bar follows the page: the part nearest the top of the screen is the one marked.
  const padReady = Boolean(visit) && Boolean(library)
  useEffect(() => {
    if (!padReady) return
    const parts = [...document.querySelectorAll<HTMLElement>('.pad-section')]
    // A part counts as "here" from just below where a jump lands it: under the top bar and the pad's own header.
    const barHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bar-h')) || 63
    const head = document.querySelector<HTMLElement>('.pad-head')?.getBoundingClientRect().height
    const landing = barHeight + (window.innerWidth <= 700 ? 56 : Math.round(head || 150) + 8)
    // The watcher only reports parts that have just come or gone, so the ones on screen are kept count of here.
    const onScreen = new Set<string>()
    const watcher = new IntersectionObserver(
      (changed) => {
        for (const entry of changed) {
          const key = (entry.target as HTMLElement).dataset.pad ?? ''
          if (entry.isIntersecting) onScreen.add(key)
          else onScreen.delete(key)
        }
        const first = parts.find((part) => onScreen.has(part.dataset.pad ?? ''))
        if (first) setHere(first.dataset.pad ?? '')
        // At the very top the first part may still be under the cards over it, with none in the band watched: the
        // mark then goes back to the first part instead of staying on the one last passed.
        else if (window.scrollY < 10 && parts[0]) setHere(parts[0].dataset.pad ?? '')
      },
      { rootMargin: `-${landing + 7}px 0px -45% 0px` },
    )
    parts.forEach((part) => watcher.observe(part))
    return () => watcher.disconnect()
  }, [padReady])

  // How tall the pad's header is, for where a jump lands a part (scroll-margin-top in index.css): it changes with the
  // width of the screen, the patient's allergies and whether the bar of parts takes one line or two.
  useEffect(() => {
    if (!padReady) return
    const head = document.querySelector<HTMLElement>('.pad-head')
    const card = head?.parentElement
    if (!head || !card || typeof ResizeObserver === 'undefined') return
    const measure = () => card.style.setProperty('--pad-head-h', `${Math.round(head.getBoundingClientRect().height)}px`)
    measure()
    const watcher = new ResizeObserver(measure)
    watcher.observe(head)
    return () => watcher.disconnect()
  }, [padReady])

  // The marked part is kept in view in the jump bar itself, which scrolls sideways when the screen is narrow.
  useEffect(() => {
    const chip = document.querySelector<HTMLElement>('.pad-jump .here')
    const bar = chip?.parentElement
    if (chip && bar) bar.scrollTo({ left: chip.offsetLeft - bar.clientWidth / 2 + chip.clientWidth / 2, behavior: 'smooth' })
  }, [here])

  // The pad saves itself (the owner, 2026-12-02: a consultation's notes must never be lost): a few seconds after the
  // doctor stops typing, and at once when the pad is left for another window or the phone's screen goes off. Only a
  // visit still open is saved so; a finished one being corrected is saved when the doctor says.
  useEffect(() => {
    if (!unsaved) return
    const timer = window.setTimeout(() => saveNow.current(true), 4000)
    return () => window.clearTimeout(timer)
  }, [pad, unsaved])
  useEffect(() => {
    const hidden = () => document.visibilityState === 'hidden' && saveNow.current(true)
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [])

  // Ctrl+S (or ⌘S) saves the draft, as doctors' hands expect from any editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveNow.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!visit) return <p className="loading">Loading visit…</p>

  const canEdit = Boolean(user?.can_consult) && visit.appointment.status !== 'cancelled'
  const completed = Boolean(visit.consultation?.completed_at)
  const locked = Boolean(visit.locked)
  // The notes themselves can be changed only until the visit locks; forms and the health summary stay open.
  const canWrite = canEdit && !locked
  // The pad takes typing: an open visit, or a finished one the doctor chose to correct today. Otherwise it is read.
  const writing = canWrite && (!completed || correcting)
  const set = (key: string) => (value: string) => setForm((f) => ({ ...f, [key]: value }))
  const reloadLibrary = () => api.get<DoctorLibrary>('/doctor/library', { params: { doctor_id: visit.doctor.id } }).then((l) => (setHospitalComplaints(l.data.hospital_complaints), setLibrary(l.data)))
  const phrases = (kind: PhraseKind) => (library && !Array.isArray(library.phrases) ? (library.phrases[kind] ?? []) : [])
  /** A part of the pad the doctor has switched off, unless this visit already has something in it. */
  const hidden = (section: string, ...keys: string[]) => Boolean(library?.pad_hidden_sections.includes(section)) && keys.every((key) => !form[key])
  // Typing in the empty row at the foot of the results adds it to the list.
  const setInvestigation = (index: number, key: 'name' | 'result' | 'date', value: string) =>
    setInvestigations((rows) => (index >= rows.length ? [...rows, { name: '', result: '', date: '', [key]: value }] : rows.map((row, i) => (i === index ? { ...row, [key]: value } : row))))
  const filled = () => medicines.filter((m) => m.medicine.trim())
  const addMedicines = (rows: Medicine[]) => setMedicines([...filled(), ...rows.map((m) => ({ ...emptyMedicine(), ...m }))])

  // The doctor's own lists: complaints with their questions, and what they usually give for a diagnosis.
  const padLists: PadLists = library?.pad_lists ?? { complaints: [], diagnosis_sets: [] }
  const savePadLists = async (next: PadLists) => {
    try {
      const res = await api.put<PadLists>('/doctor/pad-lists', { ...next, doctor_id: visit.doctor.id })
      setLibrary((l) => (l ? { ...l, pad_lists: res.data } : l))
    } catch (err) {
      setErrors(fieldErrors(err))
      throw err
    }
  }
  /** The lines of one text that another does not have yet, added under it. */
  const withLines = (text: string, more: string | null) => {
    const have = text.split('\n').map((line) => line.trim().toLowerCase())
    const added = (more ?? '').split('\n').filter((line) => line.trim() && !have.includes(line.trim().toLowerCase()))
    return added.length ? [text.trimEnd(), ...added].filter(Boolean).join('\n') : text
  }
  /** The usual for a diagnosis, added to this visit: nothing already written is changed. */
  const applySet = (kept: DiagnosisSet) => {
    const have = medicines.map((m) => m.medicine.trim().toLowerCase())
    const more = kept.medicines.filter((m) => !have.includes(m.medicine.trim().toLowerCase()))
    if (more.length) addMedicines(more)
    setForm((f) => ({ ...f, advice: withLines(f.advice, kept.advice), tests_advised: withLines(f.tests_advised, kept.tests_advised) }))
    setNotice(`Your usual for “${kept.diagnosis}” was added. Check it before completing the visit.`)
  }
  /** Today's tests, medicines and advice, kept as the usual for a diagnosis. A medicine stopped today is not part of it. */
  const keepSet = (diagnosis: string) => {
    const advice = form.advice.split('\n').filter((line) => line.trim() && !/^stop /i.test(line.trim())).join('\n')
    const kept: DiagnosisSet = { diagnosis, tests_advised: form.tests_advised.trim() || null, advice: advice || null, medicines: filledMedicines(medicines) }
    void savePadLists({ ...padLists, diagnosis_sets: [...padLists.diagnosis_sets.filter((one) => one.diagnosis.trim().toLowerCase() !== diagnosis.trim().toLowerCase()), kept] }).then(
      () => setNotice(`Kept as your usual for “${diagnosis}”. It is offered whenever you write this diagnosis.`),
      () => undefined,
    )
  }

  const applyTemplate = (template: PrescriptionTemplate) => {
    // Only the parts the template has are replaced; anything else already typed stays.
    setForm((f) => ({ ...f, ...Object.fromEntries(TEMPLATE_KEYS.filter((key) => template.content[key]).map((key) => [key, template.content[key] as string])) }))
    if (template.content.medicines?.length) addMedicines(template.content.medicines)
    setNotice(`Template "${template.name}" applied. Check it before completing the visit.`)
  }

  const saveNamed = async () => {
    if (!naming?.name.trim()) return
    setErrors({})
    try {
      if (naming.what === 'group') {
        await api.post<RxGroup>('/doctor/rx-groups', { doctor_id: visit.doctor.id, name: naming.name, medicines: filledMedicines(medicines) })
      } else {
        await api.post<PrescriptionTemplate>('/doctor/templates', {
          doctor_id: visit.doctor.id,
          name: naming.name,
          content: { ...Object.fromEntries(TEMPLATE_KEYS.map((key) => [key, form[key] || null])), medicines: filledMedicines(medicines) },
        })
      }
      setNotice(`${naming.what === 'group' ? 'Rx group' : 'Template'} "${naming.name}" saved to the library.`)
      setNaming(null)
      reloadLibrary()
    } catch (err) {
      setErrors(fieldErrors(err))
    }
  }

  /**
   * 'draft' keeps the visit open as it is; 'waiting' saves it and marks the patient as gone for lab reports; 'end'
   * finishes the consultation, whether or not anything has been written.
   */
  const save = async (how: 'draft' | 'waiting' | 'end', quiet = false) => {
    const complete = how === 'end'
    setSaving(true)
    // Saved by itself, the pad says nothing and changes nothing on the screen: only what is kept changes.
    if (!quiet) {
      setErrors({})
      setNotice('')
    }
    const payload: Record<string, unknown> = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === '' ? null : v]))
    payload.advise_admission = form.advise_admission === '1'
    if (!payload.advise_admission) payload.admit_reason = null
    payload.general_exam = Object.fromEntries(SIGNS.map((sign) => [sign.key, exam[sign.key] || null]))
    payload.medicines = filledMedicines(medicines)
    payload.diagnosis_codes = codes.map((c) => ({ code: c.code }))
    // The past history is the patient's own record: the visit's text carries it as it stands now, so the prescription
    // and this visit, read later, say what was known on the day.
    if (pastOnRecord.current && !hidden('history', 'history')) {
      const headings = [...complaintNames(form.complaints).filter((name) => !PAST.some((p) => p.toLowerCase() === name.toLowerCase())), ...PAST]
      const { known, rest } = parseHeaded(form.history, headings)
      payload.history = formatHeaded(headings, { ...known, ...pastOnRecord.current }, rest) || null
    }
    payload.investigations = investigations.filter((row) => row.name.trim() || row.result.trim()).map((row) => ({ name: row.name.trim(), result: row.result.trim() || null, date: row.date || null }))
    if (complete) payload.complete = true
    if (how === 'waiting') payload.awaiting_reports = true
    // Vitals the doctor did not touch are not sent, so a blank box here cannot wipe what the desk has entered since.
    // The two blood pressure values travel together.
    const changed = (key: string) => String(form[key] ?? '') !== String(loadedVitals.current[key] ?? '')
    const bpChanged = changed('bp_systolic') || changed('bp_diastolic')
    for (const v of VITALS) {
      if (!(v.key.startsWith('bp_') ? bpChanged : changed(v.key))) delete payload[v.key]
    }
    const sent = latestPad.current
    try {
      const res = await api.put<Visit>(`/appointments/${id}/consultation`, payload)
      if (!quiet && latestPad.current === sent) {
        apply(res.data)
      } else {
        // Something was typed while the save was on its way. What is on the screen stays; only what was sent counts as saved.
        const before = loadedVitals.current
        const now = toForm(res.data.consultation, res.data.patient.allergies)
        loadedVitals.current = now
        setVisit(res.data)
        setForm((f) => ({ ...f, ...Object.fromEntries(VITALS.filter((v) => String(f[v.key] ?? '') === String(before[v.key] ?? '')).map((v) => [v.key, now[v.key]])) }))
        // Saved by itself with nothing typed meanwhile: the pad as it now stands, the desk's vitals in it, is what is saved.
        if (latestPad.current === sent) setBaseline((n) => n + 1)
        else setSavedPad(sent)
      }
      setSavedAt(Date.now())
      if (!quiet) setNotice(
        complete
          ? 'Consultation ended. You can print the prescription now.'
          : how === 'waiting'
            ? 'Saved. The patient is shown as waiting for lab reports; open this visit again when the reports are in.'
            : completed
              ? 'Changes saved. The visit is shown to read again.'
              : 'Draft saved.',
      )
      // A correction saved: the finished visit goes back to being read.
      if (!quiet && completed && !complete) setCorrecting(false)
      if (complete) {
        api.get<Consultation[]>(`/patients/${res.data.patient.id}/consultations`).then((h) => setHistory(h.data))
        reloadLibrary()
      }
    } catch (err) {
      // A save by itself that did not go is tried again at the next change; the pad still says "Not saved yet".
      if (!quiet) setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }


  saveNow.current = (quiet = false) => {
    if (quiet ? writing && !completed && !saving && unsaved : writing && !saving) void save('draft', quiet)
  }

  const orderTests = async () => {
    setErrors({})
    try {
      const res = await api.post<LabOrder>('/lab/orders', {
        patient_id: visit.patient.id,
        appointment_id: visit.appointment.id,
        referred_by: visit.doctor.name,
        test_ids: chosenTests,
      })
      setNotice(`Lab order ${res.data.order_no} sent to the lab. The patient pays at the lab or front desk.`)
      setPicking(false)
      setChosenTests([])
      api.get<LabOrder[]>('/lab/orders', { params: { patient_id: visit.patient.id } }).then((l) => setLabOrders(l.data))
      setDayAsked((n) => n + 1)
    } catch (err) {
      setErrors(fieldErrors(err))
    }
  }

  // The jump bar: the parts showing on this doctor's pad, which of them have something written, and which is on screen.
  const has = (value: unknown) => (typeof value === 'string' ? value.trim() !== '' : Boolean(value))
  const written: Record<string, boolean> = {
    quick_notes: has(form.quick_notes), vitals: VITALS.some((v) => has(form[v.key])), complaints: has(form.complaints), history: has(form.history), past_medication: has(form.past_medication),
    general_exam: has(form.general_exam_notes) || SIGNS.some((sign) => has(exam[sign.key])), systemic_exam: has(form.findings), diagnosis: has(form.diagnosis) || codes.length > 0,
    assessment_plan: has(form.assessment_plan), tests: has(form.tests_advised), results: investigations.some((row) => row.name.trim()), prescription: medicines.some((m) => m.medicine.trim()),
    advice: has(form.advice), follow_up: has(form.follow_up_on) || has(form.refer_to) || has(form.advise_admission),
  }
  const padOrder = library?.pad_section_order ?? PAD_ORDER
  // A part the doctor has hidden still shows when the lab or the pharmacy has something of the day for it.
  const fromCounters: Record<string, boolean> = { tests: (dayRecords?.lab.length ?? 0) > 0, prescription: (dayRecords?.pharmacy.length ?? 0) > 0 }
  const jump = padOrder.filter((key) => PAD_LABELS[key] && (!library?.pad_hidden_sections.includes(key) || written[key] || fromCounters[key]))
  const jumpTo = (key: string) => document.getElementById(`pad-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  /**
   * Ending a visit is the step that cannot be taken back while the patient is still in the room, so it is asked about
   * last, naming the patient: what is not written yet, tests whose results have not come, results not typed in, and
   * what the prescription check found. Nothing here stops the doctor; it only puts it in front of them once.
   */
  /** What is typed is saved first, quietly, so the preview is of the pad as it stands. */
  const openPreview = async () => {
    if (unsaved || !visit.consultation) await save('draft', true)
    setPreview(Date.now())
  }
  const endVisit = async () => {
    const hiddenHere = library?.pad_hidden_sections ?? []
    const notWritten = ['complaints', 'diagnosis', 'prescription', 'advice', 'follow_up'].filter((key) => !written[key] && !hiddenHere.includes(key)).map((key) => PAD_LABELS[key])
    // Tests ordered in the week up to this visit whose results have not come: those of this visit, and those the
    // patient may have come back to show.
    const day = visit.appointment.scheduled_at.slice(0, 10)
    const weekBefore = new Date(`${day}T00:00:00`)
    weekBefore.setDate(weekBefore.getDate() - 7)
    const from = `${weekBefore.getFullYear()}-${String(weekBefore.getMonth() + 1).padStart(2, '0')}-${String(weekBefore.getDate()).padStart(2, '0')}`
    const awaited = labOrders
      .filter((o) => o.ordered_at.slice(0, 10) >= from && o.ordered_at.slice(0, 10) <= day)
      .flatMap((o) => o.items.filter((item) => !item.reported_at).map((item) => `${testLabel(item)}${o.ordered_at.slice(0, 10) === day ? '' : ` (${longDate(o.ordered_at).slice(0, 6)})`}`))
    const untyped = investigations.filter((row) => row.name.trim() && !row.result.trim()).map((row) => row.name.trim())
    const nothingOpen = notWritten.length + awaited.length + untyped.length + warnings.length === 0
    const yes = await ask({
      title: `End the consultation for ${visit.patient.name}?`,
      sub: `${visit.patient.age_label} / ${visit.patient.gender.charAt(0).toUpperCase()} · ${visit.patient.uhid} · ${visit.doctor.name}`,
      body: (
        <div className="ready-check">
          {nothingOpen && <p>Everything on the pad is written and no test is waiting for its result.</p>}
          {notWritten.length > 0 && (
            <p>
              <strong>Not written yet:</strong> {notWritten.join(', ')}.
            </p>
          )}
          {awaited.length > 0 && (
            <p>
              <strong>Lab results not in yet:</strong> {awaited.join(', ')}. If the patient will come back with them, choose “Waiting for lab reports” instead.
            </p>
          )}
          {untyped.length > 0 && (
            <p>
              <strong>Results with nothing typed in:</strong> {untyped.join(', ')}.
            </p>
          )}
          {warnings.length > 0 && (
            <p className="due">
              <strong>Prescription check:</strong> {warnings.map((w) => w.message).join(' ')}
            </p>
          )}
          <p className="muted">What is typed now is saved with it, and the prescription can then be printed.</p>
        </div>
      ),
      yes: 'End consultation',
      no: 'Go back to the pad',
      // A warning about the prescription starts the keyboard on going back, as any step that should be read first.
      danger: warnings.length > 0,
    })
    if (yes) void save('end')
  }

  // The ways out of an open visit, at the top of the pad and again at the bottom: waiting for reports looks like a
  // pause (amber), ending is the main step and stands apart from the rest.
  const padEnd = !completed && (
    <>
      {!(visit.appointment.status === 'ongoing' && visit.appointment.awaiting_reports) && (
        <button type="button" className="btn wait small-btn" disabled={saving} onClick={() => save('waiting')} title="Save, and show the patient as gone for lab reports: the visit stays open">
          Waiting for lab reports
        </button>
      )}
      <button type="button" className="btn primary end-visit small-btn" disabled={saving} onClick={() => void endVisit()} title="Finish the visit: a last look at what is written comes first">
        End consultation
      </button>
    </>
  )

  const height = Number(form.height_cm) / 100
  const bmi = height > 0 && Number(form.weight_kg) > 0 ? (Number(form.weight_kg) / (height * height)).toFixed(1) : null

  const visibleTests = labTests.filter((t) => t.name.toLowerCase().includes(testFilter.trim().toLowerCase()))
  const errorList = Object.entries(errors)
  const pastVisits = history.filter((h) => h.id !== visit.consultation?.id)
  // The last visit before this one (the list is newest first): what "from last visit" brings over.
  const lastVisit = pastVisits[0] ?? null
  // "02 Nov", with the year only when it is not this one: short enough to sit in a link under each box.
  const lastDay = lastVisit?.completed_at ? stampDate(lastVisit.completed_at).replace(` ${today().slice(0, 4)}`, '') : ''
  /** What the last visit had written in a part, when it is not already in this visit's box. */
  const fromLast = (key: (typeof CARRIED)[number]['key']) => {
    const was = (lastVisit?.[key] ?? '').trim()
    return was && !form[key].includes(was) ? was : ''
  }
  /** Brings a part over: into an empty box as it was, under what is already written otherwise. */
  const carry = (key: (typeof CARRIED)[number]['key']) => {
    const was = fromLast(key)
    if (was) setForm((f) => ({ ...f, [key]: f[key].trim() ? `${f[key].trimEnd()}\n${was}` : was }))
  }
  /** The small button beside a part's name that brings that part over from the last visit. */
  const lastLink = (key: (typeof CARRIED)[number]['key']) =>
    fromLast(key) ? (
      <button type="button" className="link from-last side" onClick={() => carry(key)} title={`Last visit, ${lastDay}: ${fromLast(key)}`} aria-label={`From last visit · ${lastDay}`}>
        ↺ Last visit · {lastDay}
      </button>
    ) : null
  /**
   * The tools beside a part's name: from the last visit, the doctor's own kept texts for the part, keep, clear.
   * A part with more than words (the signs of the general examination, the codes of a diagnosis) gives its own
   * "from last visit" and its own way of clearing.
   */
  const partTools = (key: (typeof CARRIED)[number]['key'], name: string, own: { last?: ReactNode; clear?: () => void; filled?: boolean } = {}) => {
    if (!writing) return null
    const texts = padLists.part_texts ?? []
    const others = (called: string) => texts.filter((t) => !(t.part === key && t.name.trim().toLowerCase() === called.trim().toLowerCase()))
    return (
      <PartTools
        name={name}
        last={own.last !== undefined ? own.last : lastLink(key)}
        text={form[key].trim() || (own.filled ? ' ' : '')}
        keepable={Boolean(form[key].trim())}
        onClear={own.clear ?? (() => set(key)(''))}
        kept={texts.filter((t) => t.part === key)}
        onUse={(text) => setForm((f) => ({ ...f, [key]: f[key].trim() ? `${f[key].trimEnd()}\n${text}` : text }))}
        onKeep={(called) => savePadLists({ ...padLists, part_texts: [...others(called), { part: key, name: called, text: form[key].trim() }] })}
        onDrop={(called) => savePadLists({ ...padLists, part_texts: others(called) })}
      />
    )
  }
  const lastMedicines = (lastVisit?.medicines ?? []).filter((m) => !medicines.some((mine) => mine.medicine.trim().toLowerCase() === m.medicine.trim().toLowerCase()))
  const lastCodes = (lastVisit?.diagnosis_codes ?? []).filter((d) => !codes.some((c) => c.code === d.code))
  const lastSigns = lastVisit?.general_exam && SIGNS.some((sign) => lastVisit.general_exam?.[sign.key] && !exam[sign.key]) ? lastVisit.general_exam : null
  /** Everything the last visit had, into the parts of this one that are still empty. Nothing written is replaced. */
  const carryAll = () => {
    if (!lastVisit) return
    setForm((f) => ({ ...f, ...Object.fromEntries(CARRIED.filter(({ key }) => !f[key].trim() && (lastVisit[key] ?? '').trim()).map(({ key }) => [key, (lastVisit[key] ?? '').trim()])) }))
    if (codes.length === 0 && lastVisit.diagnosis_codes?.length) setCodes(lastVisit.diagnosis_codes)
    if (lastVisit.general_exam && SIGNS.every((sign) => !exam[sign.key])) setExam(toExam(lastVisit))
    if (filled().length === 0 && lastVisit.medicines.length) setMedicines(lastVisit.medicines.map(({ id: _id, ...rest }) => rest))
    setNotice(`The last visit (${lastDay}) was brought into the empty parts. Check each before completing the visit.`)
  }
  // The review of a patient seen before: how long ago, and what becomes of each medicine given then.
  const daysSince = lastVisit?.completed_at ? Math.round((Date.parse(`${visit.appointment.scheduled_at.slice(0, 10)}T00:00:00`) - Date.parse(`${stampDay(lastVisit.completed_at)}T00:00:00`)) / 86400000) : null
  const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const onToday = (name: string) => medicines.some((mine) => sameName(mine.medicine, name))
  const stopLine = (name: string) => `Stop ${name}`
  const stopped = (name: string) => form.advice.split('\n').some((line) => sameName(line, stopLine(name)))
  const keepOne = (rows: Medicine[]) => (rows.length ? rows : [emptyMedicine()])
  const continueMedicine = ({ id: _id, ...m }: Medicine) => {
    if (stopped(m.medicine)) setForm((f) => ({ ...f, advice: f.advice.split('\n').filter((line) => !sameName(line, stopLine(m.medicine))).join('\n') }))
    if (!onToday(m.medicine)) addMedicines([m as Medicine])
  }
  /** Medicines known only by name (from a pharmacy bill): on to the prescription, the dose left for the doctor. */
  const addByName = (names: string[]) => {
    const more = names.filter((name) => !onToday(name))
    if (more.length) addMedicines(more.map((name) => ({ ...emptyMedicine(), medicine: name })))
  }
  const visitDay = visit ? visit.appointment.scheduled_at.slice(0, 10) : ''
  const dayWord = visitDay === today() ? 'today' : visitDay ? `on ${longDate(visitDay)}` : ''
  /** Given again, with the cursor in its dose: what is usually changed. */
  const changeMedicine = (m: Medicine) => {
    const row = onToday(m.medicine) ? medicines.findIndex((mine) => sameName(mine.medicine, m.medicine)) : filled().length
    continueMedicine(m)
    window.setTimeout(() => document.querySelector<HTMLInputElement>(`[data-rx="${row}-dose"]`)?.focus(), 60)
  }
  /** Stopped: off today's list, and said in the advice so the patient reads it. Pressed again, it is taken back. */
  const stopMedicine = (name: string) => {
    const was = stopped(name)
    setForm((f) => ({ ...f, advice: was ? f.advice.split('\n').filter((line) => !sameName(line, stopLine(name))).join('\n') : f.advice.trim() ? `${f.advice.trimEnd()}\n${stopLine(name)}` : stopLine(name) }))
    if (!was && onToday(name)) setMedicines(keepOne(medicines.filter((mine) => !sameName(mine.medicine, name))))
  }
  // The days the lab or the pharmacy served the patient before this visit. Where the newest of them is after the last
  // visit written on the pad (that day's prescription was on paper), it is read first.
  const earlierDays = dayRecords && !completed && <EarlierDays days={dayRecords.earlier} visitDay={visitDay} has={onToday} onContinue={writing ? addByName : undefined} />
  const earlierFirst = Boolean(dayRecords?.earlier.length) && (!lastVisit?.completed_at || dayRecords!.earlier[0].day > stampDay(lastVisit.completed_at))
  const lastHasSomething = Boolean(lastVisit) && (CARRIED.some(({ key }) => (lastVisit?.[key] ?? '').trim()) || (lastVisit?.medicines.length ?? 0) > 0)
  // The last visit's vitals in one line, to read today's against.
  const lastVitals = lastVisit
    ? [
        lastVisit.weight_kg ? `${lastVisit.weight_kg} kg` : '',
        lastVisit.bp_systolic ? `BP ${lastVisit.bp_systolic}/${lastVisit.bp_diastolic ?? '—'}` : '',
        lastVisit.pulse ? `pulse ${lastVisit.pulse}` : '',
        lastVisit.temperature_f ? `${lastVisit.temperature_f} °F` : '',
        lastVisit.spo2 ? `SpO₂ ${lastVisit.spo2}%` : '',
        lastVisit.resp_rate ? `RR ${lastVisit.resp_rate}` : '',
      ].filter(Boolean)
    : []
  // Today's vitals against the last visit's: only those that have moved.
  const vitalMoves = lastVisit
    ? VITALS.filter((v) => v.key !== 'height_cm')
        .map((v) => ({ label: v.key === 'bp_systolic' ? 'BP sys' : v.key === 'bp_diastolic' ? 'BP dia' : v.label, unit: v.key.startsWith('bp_') ? '' : ` ${v.unit}`, was: Number(lastVisit[v.key]), now: Number(form[v.key]) }))
        .filter((move) => move.was > 0 && move.now > 0 && move.now !== move.was)
        .map((move) => ({ ...move, by: Math.round((move.now - move.was) * 10) / 10 }))
    : []
  const vitalBox = (key: (typeof VITALS)[number]['key'], placeholder?: string) => {
    const v = VITALS.find((one) => one.key === key)!
    return <input type="number" step="any" inputMode="decimal" placeholder={placeholder} value={form[key]} onChange={(e) => set(key)(e.target.value)} aria-label={v.full} aria-invalid={Boolean(errors[key])} />
  }

  // Each movable part of the pad, so it can be laid out in the order this doctor prefers.
  const sections: Record<string, ReactNode> = {
    quick_notes: (
          <>
          {!hidden('quick_notes', 'quick_notes') && (
            <Field label="Quick notes (for you only; not printed)" error={errors.quick_notes}>
              <textarea rows={2} placeholder="For you only; not printed" value={form.quick_notes} onChange={(e) => set('quick_notes')(e.target.value)} />
            </Field>
          )}
          </>
    ),
    vitals: (
          <>
          <h3>Vitals</h3>
          {/* Two short rows of four (the owner, 2026-12-02): small boxes under short names, the two BP numbers side by side. */}
          <div className="vitals two-rows">
            {VITALS.filter((v) => v.key !== 'bp_diastolic').map((v) =>
              v.key === 'bp_systolic' ? (
                <div key="bp" className="field vital bp">
                  <span className="field-label">
                    BP <small>mmHg</small>
                  </span>
                  <span className="bp-pair">
                    {vitalBox('bp_systolic', 'Sys')}
                    <span aria-hidden="true">/</span>
                    {vitalBox('bp_diastolic', 'Dia')}
                  </span>
                </div>
              ) : (
                <Fragment key={v.key}>
                  <label className="field vital">
                    <span className="field-label">
                      {v.label} <small>{v.unit}</small>
                    </span>
                    {vitalBox(v.key)}
                  </label>
                  {/* Worked out from the two before it, so it stands beside them. */}
                  {v.key === 'height_cm' && (
                    <label className="field vital">
                      <span className="field-label">BMI</span>
                      <output className="bmi">{bmi ?? '—'}</output>
                    </label>
                  )}
                </Fragment>
              ),
            )}
          </div>
          {VITALS.filter((v) => errors[v.key]).map((v) => (
            <span key={v.key} className="field-error block">
              {v.full}: {errors[v.key]}
            </span>
          ))}
          {vitalMoves.length > 0 && (
            <p className="small vital-moves" aria-label="Change since the last visit">
              Since the last visit:{' '}
              {vitalMoves.map((move) => (
                <span key={move.label} className={move.by > 0 ? 'up' : 'down'}>
                  {move.label} {move.by > 0 ? '↑' : '↓'} {Math.abs(move.by)}
                  {move.unit}
                </span>
              ))}
            </p>
          )}
          {lastVitals.length > 0 && (
            <p className="muted small last-vitals">
              Last visit, {lastDay}: {lastVitals.join(' · ')}
            </p>
          )}
          </>
    ),
    complaints: (
          <>
          <h3>Complaints</h3>
          {/* A table, as in HealthPlix; the hospital's list of complaints is offered while one is typed. */}
          <ComplaintRows value={form.complaints} onChange={set('complaints')} own={padLists.complaints} invalid={Boolean(errors.complaints)} />
          {errors.complaints && <span className="field-error block">{errors.complaints}</span>}
          {partTools('complaints', 'Complaints')}
          </>
    ),
    history: (
          <>
          {!hidden('history', 'history') && (
            <>
              <h3>History</h3>
              <HistoryParts value={form.history} onChange={set('history')} complaints={complaintNames(form.complaints)} patientId={visit.patient.id} canEdit={canEdit} refresh={summaryClosed} onPast={(past) => (pastOnRecord.current = past)} own={padLists.complaints} onOwn={writing ? (next) => savePadLists({ ...padLists, complaints: next }) : undefined} />
              {errors.history && <span className="field-error block">{errors.history}</span>}
            </>
          )}
          {!hidden('history', 'history') && partTools('history', 'History')}
          </>
    ),
    past_medication: (
          <>
          {!hidden('past_medication', 'past_medication') && (
            <Field label="Past medication" error={errors.past_medication}>
              <textarea rows={2} placeholder="Medicines the patient is already taking" value={form.past_medication} onChange={(e) => set('past_medication')(e.target.value)} />
            </Field>
          )}
          {!hidden('past_medication', 'past_medication') && partTools('past_medication', 'Past medication')}
          </>
    ),
    general_exam: (
          <>
          {!(hidden('general_exam', 'general_exam_notes') && SIGNS.every((sign) => !exam[sign.key])) && (
          <>
          <h3>General examination</h3>
          <div className="signs">
            {SIGNS.map((sign) => (
              <div key={sign.key} className="sign">
                <span>{sign.label}</span>
                {(['present', 'absent'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`chip ${exam[sign.key] === value ? value : ''}`}
                    aria-pressed={exam[sign.key] === value}
                    onClick={() => setExam((current) => ({ ...current, [sign.key]: current[sign.key] === value ? '' : value }))}
                  >
                    {value === 'present' ? 'Present' : 'Absent'}
                  </button>
                ))}
              </div>
            ))}
          </div>
          <Field label="General examination notes" error={errors.general_exam_notes}>
            <textarea rows={2} placeholder="" value={form.general_exam_notes} onChange={(e) => set('general_exam_notes')(e.target.value)} />
          </Field>
          {partTools('general_exam_notes', 'General examination', {
            filled: SIGNS.some((sign) => exam[sign.key]),
            clear: () => {
              setExam(toExam(null))
              set('general_exam_notes')('')
            },
            last: lastSigns || fromLast('general_exam_notes') ? (
            <button
              type="button"
              className="link from-last side"
              aria-label={`From last visit · ${lastDay}`}
              onClick={() => {
                // Only the signs not marked today are taken; one already marked stays as the doctor marked it.
                if (lastSigns) setExam((current) => ({ ...current, ...Object.fromEntries(SIGNS.filter((sign) => !current[sign.key] && lastSigns[sign.key]).map((sign) => [sign.key, lastSigns[sign.key]])) }))
                carry('general_exam_notes')
              }}
            >
              ↺ Last visit · {lastDay}
            </button>
            ) : null,
          })}
          </>
          )}
          </>
    ),
    systemic_exam: (
          <>
          {!hidden('systemic_exam', 'findings') && (
            <>
              <h3>Systemic examination</h3>
              <SystemicExam value={form.findings} onChange={set('findings')} />
              {errors.findings && <span className="field-error block">{errors.findings}</span>}
            </>
          )}
          {!hidden('systemic_exam', 'findings') && partTools('findings', 'Systemic examination')}
          </>
    ),
    diagnosis: (
          <>
          <h3>Diagnosis</h3>
          {/* The diagnosis and its ICD-10 code are one box: the list is searched as the diagnosis is typed. */}
          <DiagnosisRows value={form.diagnosis} onChange={set('diagnosis')} codes={codes} onCodes={setCodes} disabled={!writing} invalid={Boolean(errors.diagnosis)} sets={padLists.diagnosis_sets} onApply={applySet} onKeep={filled().length > 0 || form.advice.trim() || form.tests_advised.trim() ? keepSet : undefined} />
          {errors.diagnosis && <span className="field-error block">{errors.diagnosis}</span>}
          {partTools('diagnosis', 'Diagnosis', {
            filled: codes.length > 0,
            clear: () => {
              setCodes([])
              set('diagnosis')('')
            },
            last: fromLast('diagnosis') || lastCodes.length > 0 ? (
            <button
              type="button"
              className="link from-last side"
              aria-label={`From last visit · ${lastDay}`}
              title={`Last visit, ${lastDay}: ${[lastVisit?.diagnosis, ...lastCodes.map((d) => `${d.code} ${d.name}`)].filter(Boolean).join('; ')}`}
              onClick={() => {
                carry('diagnosis')
                if (lastCodes.length) setCodes([...codes, ...lastCodes])
              }}
            >
              ↺ Last visit · {lastDay}
            </button>
            ) : null,
          })}
          </>
    ),
    assessment_plan: (
          <>
          {!hidden('assessment_plan', 'assessment_plan') && (
            <Field label="Assessment / plan" error={errors.assessment_plan}>
              <textarea rows={2} placeholder="" value={form.assessment_plan} onChange={(e) => set('assessment_plan')(e.target.value)} />
            </Field>
          )}
          {!hidden('assessment_plan', 'assessment_plan') && partTools('assessment_plan', 'Assessment / plan')}
          </>
    ),
    tests: (
          <>
          {!hidden('tests', 'tests_advised') && (
          <>
          <h3>Tests prescribed</h3>
          {picking ? (
            <div className="lab-pick">
              <input type="search" placeholder="Filter tests" value={testFilter} onChange={(e) => setTestFilter(e.target.value)} aria-label="Filter lab tests" />
              <ul className="checklist short">
                {visibleTests.map((t) => (
                  <li key={t.id}>
                    <label>
                      <input type="checkbox" checked={chosenTests.includes(t.id)} onChange={() => setChosenTests((ids) => (ids.includes(t.id) ? ids.filter((i) => i !== t.id) : [...ids, t.id]))} />
                      <span className="grow">{t.name}</span>
                      <span className="mono">{rupees(t.price)}</span>
                    </label>
                  </li>
                ))}
              </ul>
              <div className="row gap-top">
                <button type="button" className="btn primary" disabled={chosenTests.length === 0} onClick={orderTests}>
                  Send {chosenTests.length || ''} test{chosenTests.length === 1 ? '' : 's'} to lab
                </button>
                <button type="button" className="btn ghost" onClick={() => setPicking(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="link" onClick={() => setPicking(true)}>
              + Order lab tests
            </button>
          )}
          <div className="field">
            <span className="field-label">Other tests advised (done outside)</span>
            <LineRows label="Other test" placeholder="A test done outside" second={{ label: 'By when', placeholder: 'By when', between: ' — by ' }} value={form.tests_advised} onChange={set('tests_advised')} invalid={Boolean(errors.tests_advised)} />
            {errors.tests_advised && <span className="field-error">{errors.tests_advised}</span>}
          </div>

          </>
          )}
          {dayRecords && <LabOfDay orders={dayRecords.lab} dayWord={dayWord} />}
          </>
    ),
    results: (
          <>
          {/* What our own lab has reported, as a sheet by day: there by itself, whatever the doctor has hidden. */}
          {labOrders.some((o) => o.items.some((item) => item.reported_at)) && (
            <>
              <h3>Lab results</h3>
              <LabResultsTable orders={labOrders} />
            </>
          )}
          {!(library?.pad_hidden_sections.includes('results') && investigations.every((row) => !row.name.trim())) && (
          <>
          <h3>{labOrders.some((o) => o.items.some((item) => item.reported_at)) ? 'Results from outside' : 'Test results'}</h3>
          <p className="muted small">
            Type in results from reports the patient has brought.{' '}
            {labOrders.some((o) => o.items.some((item) => item.reported_at)) ? 'Our own lab’s results are in the table above.' : 'Our own lab’s results come here by themselves once the lab reports them.'}
          </p>
          {/* Always one empty row at the foot, so the next result is typed without pressing anything. */}
          {(investigations.length === 0 || investigations[investigations.length - 1].name.trim() ? [...investigations, { name: '', result: '', date: '' }] : investigations).map((row, i) => (
            <div className="inv-row" key={i}>
              <input list="inv-tests" placeholder="Test" value={row.name} onChange={(e) => setInvestigation(i, 'name', e.target.value)} aria-label={`Test ${i + 1}`} aria-invalid={Boolean(errors[`investigations.${i}.name`])} />
              <input placeholder="Result" value={row.result} onChange={(e) => setInvestigation(i, 'result', e.target.value)} aria-label={`Result ${i + 1}`} />
              <input type="date" max={today()} value={row.date} onChange={(e) => setInvestigation(i, 'date', e.target.value)} aria-label={`Date of test ${i + 1}`} aria-invalid={Boolean(errors[`investigations.${i}.date`])} />
              <button type="button" className="link danger" disabled={i >= investigations.length} onClick={() => setInvestigations((rows) => rows.filter((_, r) => r !== i))} aria-label={`Remove result ${i + 1}`} title="Remove">
                ✕
              </button>
            </div>
          ))}
          <datalist id="inv-tests">
            {labTests.map((t) => (
              <option key={t.id} value={t.name} />
            ))}
          </datalist>
          </>
          )}
          </>
    ),
    prescription: (
          <>
          <h3>Prescription</h3>
          {writing && lastMedicines.length > 0 && (
            <button type="button" className="link from-last" onClick={() => addMedicines(lastMedicines.map(({ id: _id, ...rest }) => rest as Medicine))} title={`Last visit, ${lastDay}: ${lastMedicines.map((m) => m.medicine).join(', ')}`}>
              ↺ Add the last visit’s medicines · {lastDay} ({lastMedicines.length})
            </button>
          )}
          {library && (
            <div className="pad-tools">
              <select
                value=""
                disabled={library.rx_groups.length === 0}
                onChange={(e) => {
                  const group = library.rx_groups.find((g) => g.id === Number(e.target.value))
                  if (group) addMedicines(group.medicines)
                }}
                aria-label="Add an Rx group"
              >
                <option value="">{library.rx_groups.length ? 'Add an Rx group…' : 'No Rx groups saved yet'}</option>
                {library.rx_groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.medicines.length})
                  </option>
                ))}
              </select>
              {naming?.what === 'group' ? (
                <>
                  <input autoFocus placeholder="Group name, e.g. Fever basic" value={naming.name} onChange={(e) => setNaming({ what: 'group', name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), saveNamed())} aria-label="Rx group name" />
                  <button type="button" className="btn primary small-btn" onClick={saveNamed}>
                    Save
                  </button>
                  <button type="button" className="btn ghost small-btn" onClick={() => setNaming(null)}>
                    Cancel
                  </button>
                </>
              ) : (
                filled().length > 0 && (
                  <button type="button" className="link" onClick={() => setNaming({ what: 'group', name: '' })}>
                    Save these medicines as an Rx group
                  </button>
                )
              )}
            </div>
          )}
          {dayRecords && <PharmacyOfDay sales={dayRecords.pharmacy} dayWord={dayWord} has={onToday} onAdd={writing ? addByName : undefined} />}
          <MedicineRows quantities rows={medicines} onChange={setMedicines} names={suggestions} defaults={library?.medicine_defaults} frequencies={library?.rx_settings.frequencies} timings={library?.rx_settings.timings} invalid={(i) => Boolean(errors[`medicines.${i}.medicine`])} />
          {warnings.length > 0 && (
            <div className="rx-warnings" role="alert">
              {warnings.map((w, i) => (
                <p key={i} className={w.kind}>
                  <b>{w.kind === 'allergy' ? 'Allergy' : 'Repeated'}:</b> {w.message}
                </p>
              ))}
              <small className="muted">A basic check of names only. It does not know doses or how different medicines act on each other.</small>
            </div>
          )}
          </>
    ),
    advice: (
          <>
          <h3>Advice</h3>
          <LineRows label="Advice" placeholder="Diet, rest, warning signs" value={form.advice} onChange={set('advice')} invalid={Boolean(errors.advice)} />
          {errors.advice && <span className="field-error block">{errors.advice}</span>}
          <PhraseChips phrases={phrases('advice')} text={form.advice} onPick={set('advice')} />
          {partTools('advice', 'Advice')}
          </>
    ),
    follow_up: (
          <>
          <ReferralList id="refer-to-doctors" direction="to" />
          <div className="grid gap-top">
            {!hidden('refer_to', 'refer_to') && <TextField label="Refer to" placeholder="Doctor or hospital, and why" list="refer-to-doctors" value={form.refer_to} onChange={set('refer_to')} error={errors.refer_to} />}
            <TextField label="Next visit date" type="date" value={form.follow_up_on} onChange={set('follow_up_on')} error={errors.follow_up_on} />
          </div>
          {/* Pressed, not picked from a calendar: counted from the day of this visit. */}
          <div className="rx-quick next-quick" role="group" aria-label="Next visit after">
            <span className="muted">Come back after:</span>
            {NEXT_VISITS.map(([label, days]) => {
              const day = dayAfter(visit.appointment.scheduled_at.slice(0, 10), days)
              return (
                <button key={label} type="button" className={form.follow_up_on === day ? 'on' : ''} onClick={() => set('follow_up_on')(form.follow_up_on === day ? '' : day)}>
                  {label}
                </button>
              )
            })}
            {form.follow_up_on && <span className="muted">{new Date(`${form.follow_up_on}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long' })}, {longDate(form.follow_up_on)}</span>}
          </div>
          <div className="admit-advice">
            <label className="check two-line">
              <input type="checkbox" checked={form.advise_admission === '1'} onChange={(e) => set('advise_admission')(e.target.checked ? '1' : '')} />
              <span>
                Advise admission
                <small className="muted block">
                  {visit.consultation?.admit_advised_at && form.advise_admission === '1'
                    ? `IPD was told on ${longDate(visit.consultation.admit_advised_at)}. They see it until the patient is admitted.`
                    : 'IPD is told when this is saved, and the admit form opens with your name and the reason filled in.'}
                </small>
              </span>
            </label>
            {form.advise_admission === '1' && <TextField label="Reason for admission" placeholder="For example: for appendicectomy" value={form.admit_reason} onChange={set('admit_reason')} error={errors.admit_reason} />}
          </div>
          </>
    ),
  }

  return (
    <>
      {/* The pad's own bar under the top bar, across the whole screen (the owner, 2026-12-02): the way back to the queue,
          who the patient is, their card and their health summary, and the saving and the ways out of the visit. It stays
          in sight while the pad scrolls, with the bar of parts under it. The pad itself is all boxes to write in. */}
      <div className="pad-head">
          <div className="pad-top">
            <Link className="btn ghost small-btn pad-back" to="/doctor">
              ← Queue
            </Link>
            <div className="pad-who">
              <h1>
                {visit.patient.name}{' '}
                <small className="muted nowrap">
                  {visit.patient.age_label} / {visit.patient.gender.charAt(0).toUpperCase()}
                </small>
              </h1>
              {/* Each piece keeps its words together, so a narrow screen breaks the line between pieces, not inside one. */}
              <p className="pad-info muted">
                <span>{visit.patient.uhid}</span> · <span>{visit.patient.mobile}</span>
                {visit.patient.blood_group ? (
                  <>
                    {' '}
                    · <span>{visit.patient.blood_group}</span>
                  </>
                ) : null}{' '}
                {/* Short, so the bar is one row: the doctor and the time; the day too when it is not today. */}
                · <span title={`${visit.service?.name ?? 'Visit'} with ${visit.doctor.name}, ${longDate(visit.appointment.scheduled_at)} ${clock(visit.appointment.scheduled_at)}`}>{visit.doctor.name},</span>{' '}
                <span>
                  {visit.appointment.scheduled_at.slice(0, 10) === today() ? '' : `${longDate(visit.appointment.scheduled_at)} `}
                  {clock(visit.appointment.scheduled_at)}
                </span>
              </p>
            </div>
            {visit.patient.allergies && <span className="pill off">Allergic to {visit.patient.allergies}</span>}
            {completed && <span className="pill ok">Completed</span>}
            {!completed && visit.appointment.status === 'ongoing' && visit.appointment.awaiting_reports && <span className="pill status-arrived">Waiting for lab reports</span>}
            <div className="pad-links">
              {/* The whole patient page (bills, visits, reports, admissions) is one press from any visit. */}
              <Link className="btn ghost small-btn pad-card" to={`/patients/${visit.patient.id}`} title="Everything about this patient: visits, bills, lab reports and admissions">
                Patient card →
              </Link>
              {/* What stood in a panel beside the pad: the health summary, the lab results and the past visits, in one window. */}
              <button type="button" className="btn ghost small-btn" onClick={() => setSummaryOpen(true)} title="Long-term conditions, medicines, surgeries, lab results and past visits">
                <Icon name="pulse" size={16} /> Health summary
              </button>
            </div>
            <div className="pad-acts">
              {writing && <span className={`save-state ${unsaved ? 'unsaved' : ''}`} title="The pad saves itself a few seconds after you stop typing">{saving ? 'Saving…' : unsaved ? 'Not saved yet' : visit.consultation ? `Saved${savedAt ? ` ${new Date(savedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : ''}` : ''}</span>}
              {visit.consultation && (
                <a className="btn ghost small-btn" href={`/visits/${visit.appointment.id}/print`} target="_blank" rel="noreferrer">
                  Print
                </a>
              )}
              {/* An open visit saves itself (and Ctrl + S, and Save draft at the foot of the pad): the bar keeps the
                  room for the preview. A finished visit being corrected is saved only at the doctor's word. */}
              {writing && completed && (
                <button type="button" className="btn ghost small-btn" disabled={saving} onClick={() => save('draft')} title="Ctrl + S">
                  Save changes
                </button>
              )}
              {completed && canWrite && !correcting && (
                <button type="button" className="btn ghost small-btn" onClick={() => setCorrecting(true)} title="Finished today: it can be corrected until midnight, then only amendments are added">
                  Correct this visit
                </button>
              )}
              {writing && !completed && (
                <button type="button" className="btn ghost small-btn" disabled={saving} onClick={() => void openPreview()} title="The prescription as it will print, before the consultation is ended">
                  Preview
                </button>
              )}
              {canWrite && padEnd}
            </div>
          </div>
          <nav className="pad-jump" aria-label="Parts of the visit pad">
            {jump.map((key) => (
              <button key={key} type="button" className={`${here === key ? 'here' : ''} ${written[key] ? 'filled' : ''}`} onClick={() => jumpTo(key)} title={written[key] ? 'Something is written here' : 'Nothing written yet'}>
                {PAD_LABELS[key]}
              </button>
            ))}
          </nav>
      </div>
      <section className="card">

        {notice && <p className="notice">{notice}</p>}
        {errorList.length > 0 && (
          <div className="form-error">
            {errorList.map(([field, message]) => (
              <div key={field}>{message}</div>
            ))}
          </div>
        )}

        {locked && (
          <p className="notice lock-note">
            This visit was finished on {longDate(visit.consultation!.completed_at!)} and is locked, so its notes cannot be changed. To correct or add something, write an amendment below; it is kept with the visit, with your name and the date.
          </p>
        )}
        {/* Read, not written: the boxes read as text and the buttons that change the visit are put away. */}
        <fieldset disabled={!writing} className={writing ? '' : 'pad-read'}>
          <div className={`allergy ${form.allergies.trim() ? 'has' : ''}`}>
            <TextField label="Allergies (kept on the patient's record)" placeholder="None known" value={form.allergies} onChange={set('allergies')} error={errors.allergies} />
          </div>
          {earlierFirst && earlierDays}
          {/* A patient seen before: the last visit beside today's (the owner's plan, stage 3). What was found and
              given then, and for each medicine whether it goes on, is changed or is stopped. */}
          {writing && !completed && lastVisit && lastHasSomething && (
            <details className="last-visit" open>
              <summary>
                <strong>Last visit · {lastDay}</strong>
                <span className="muted">
                  {lastVisit.doctor ? ` · ${lastVisit.doctor.name}` : ''}
                  {daysSince !== null && daysSince >= 0 ? ` · ${daysSince === 0 ? 'earlier today' : daysSince === 1 ? 'yesterday' : `${daysSince} days ago`}` : ''}
                </span>
              </summary>
              <dl className="last-facts">
                {lastVisit.diagnosis && (
                  <div>
                    <dt>Diagnosis</dt>
                    <dd>{lastVisit.diagnosis.split('\n').join('; ')}</dd>
                  </div>
                )}
                {lastVisit.complaints && (
                  <div>
                    <dt>Complaints</dt>
                    <dd>{lastVisit.complaints.split('\n').join('; ')}</dd>
                  </div>
                )}
                {lastVisit.assessment_plan && (
                  <div>
                    <dt>Plan</dt>
                    <dd>{lastVisit.assessment_plan}</dd>
                  </div>
                )}
                {lastVisit.advice && (
                  <div>
                    <dt>Advice</dt>
                    <dd>{lastVisit.advice.split('\n').join('; ')}</dd>
                  </div>
                )}
              </dl>
              {lastVisit.medicines.length > 0 && (
                <ul className="last-meds" aria-label="Medicines given at the last visit">
                  {lastVisit.medicines.map((m) => {
                    const on = onToday(m.medicine)
                    const off = stopped(m.medicine)
                    return (
                      <li key={m.id ?? m.medicine} className={off ? 'stopped' : on ? 'on' : ''}>
                        <span className="last-med">
                          <b>{m.medicine}</b> <span className="muted">{[m.dose, m.frequency, m.timing, m.duration].filter(Boolean).join(' · ')}</span>
                        </span>
                        <span className="last-med-acts" role="group" aria-label={`${m.medicine} today`}>
                          <button type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => (on ? setMedicines(keepOne(medicines.filter((mine) => !sameName(mine.medicine, m.medicine)))) : continueMedicine(m))} title="Give it again as it was">
                            {on ? '✓ Continued' : 'Continue'}
                          </button>
                          <button type="button" onClick={() => changeMedicine(m)} title="Give it again, and go to its dose to change it">
                            Change
                          </button>
                          <button type="button" className={off ? 'off' : ''} aria-pressed={off} onClick={() => stopMedicine(m.medicine)} title="Not given today, and “Stop …” is written in the advice">
                            {off ? '✓ Stopped' : 'Stop'}
                          </button>
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
              <div className="last-acts">
                {lastVisit.medicines.some((m) => !onToday(m.medicine) && !stopped(m.medicine)) && (
                  <button type="button" className="btn ghost small-btn" onClick={() => lastVisit.medicines.filter((m) => !onToday(m.medicine) && !stopped(m.medicine)).length && addMedicines(lastVisit.medicines.filter((m) => !onToday(m.medicine) && !stopped(m.medicine)).map(({ id: _id, ...rest }) => rest as Medicine))}>
                    Continue all the medicines
                  </button>
                )}
                <button type="button" className="btn ghost small-btn" onClick={carryAll} title="Fills only the parts of this visit that are still empty, the medicines too. Nothing you have written is changed.">
                  ↺ Fill the empty parts from the last visit · {lastDay}
                </button>
              </div>
            </details>
          )}
          {!earlierFirst && earlierDays}
          {library && (
            <div className="pad-tools">
              <select
                value=""
                disabled={library.templates.length === 0}
                onChange={(e) => {
                  const template = library.templates.find((t) => t.id === Number(e.target.value))
                  if (template) applyTemplate(template)
                }}
                aria-label="Apply a template"
              >
                <option value="">{library.templates.length ? 'Apply a template…' : 'No templates saved yet'}</option>
                {library.templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              {naming?.what === 'template' ? (
                <>
                  <input autoFocus placeholder="Template name, e.g. Viral fever" value={naming.name} onChange={(e) => setNaming({ what: 'template', name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), saveNamed())} aria-label="Template name" />
                  <button type="button" className="btn primary small-btn" onClick={saveNamed}>
                    Save
                  </button>
                  <button type="button" className="btn ghost small-btn" onClick={() => setNaming(null)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button type="button" className="link" onClick={() => setNaming({ what: 'template', name: '' })}>
                  Save this visit as a template
                </button>
              )}
            </div>
          )}
          {/* Each part is a row: its name down the left, what is written beside it (as in HealthPlix; the owner,
              2026-12-02). On a phone the name goes back over the part. A part this doctor has hidden has no name. */}
          {padOrder.map((key) => {
            const shown = jump.includes(key) || (key === 'results' && labOrders.some((o) => o.items.some((item) => item.reported_at)))
            return (
              <div key={key} id={`pad-${key}`} className={`pad-section${shown ? ' labelled' : ''}`} data-pad={key}>
                {shown && (
                  <div className="pad-label" aria-hidden="true">
                    {PAD_NAMES[key] ?? PAD_LABELS[key]}
                  </div>
                )}
                <div className="pad-body">{sections[key]}</div>
              </div>
            )
          })}
        </fieldset>

        {writing ? (
          <div className="panel-foot row">
            <button className="btn ghost" disabled={saving} onClick={() => save('draft')}>
              {completed ? 'Save changes' : 'Save draft'}
            </button>
            {padEnd}
          </div>
        ) : completed && canWrite ? (
          <p className="muted gap-top">
            This visit is finished. It can be corrected until midnight with “Correct this visit” at the top; after that, only amendments are added.
          </p>
        ) : (
          !locked && <p className="muted gap-top">You can view this visit but not change it.</p>
        )}

        {completed && ((visit.consultation?.amendments?.length ?? 0) > 0 || (locked && canEdit)) && (
          <div className="amendments">
            <h3>Amendments</h3>
            {visit.consultation?.amendments?.map((a) => (
              <div key={a.id} className="amendment">
                <small className="muted">
                  {stampDate(a.created_at)} {stampTime(a.created_at)} · {a.author?.name ?? 'Staff'}
                </small>
                <p>{a.body}</p>
              </div>
            ))}
            {locked && canEdit && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault()
                  setErrors({})
                  try {
                    apply((await api.post<Visit>(`/appointments/${id}/consultation/amendments`, { body: amendment })).data)
                    setAmendment('')
                    setNotice('Amendment added.')
                  } catch (err) {
                    setErrors(fieldErrors(err))
                  }
                }}
              >
                <textarea rows={3} maxLength={5000} placeholder="What needs correcting or adding, e.g. a result that came later" value={amendment} onChange={(e) => setAmendment(e.target.value)} aria-label="Amendment" />
                {errors.body && <p className="form-error">{errors.body}</p>}
                <div className="panel-foot">
                  <button className="btn" disabled={!amendment.trim()}>
                    Add amendment
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        <h3>Certificates and letters</h3>
        <PatientDocuments patient={visit.patient} canIssue={Boolean(user?.can_approve_ipd)} appointmentId={visit.appointment.id} />

        <h3>Forms</h3>
        <p className="muted small">Assessment sheets, consents and other forms designed under Admin → Forms. They are saved on their own, apart from the visit notes above.</p>
        <FormsPanel url={`/appointments/${visit.appointment.id}/forms`} use="doctor" canEdit={canEdit} />
      </section>

      {/* On a phone the pad's own bar scrolls away with the page: saving and ending stay in reach at the foot. */}
      {canWrite && padEnd && (
        <div className="pad-foot" role="group" aria-label="Save or end the visit">
          <span className={`save-state ${unsaved ? 'unsaved' : ''}`}>{saving ? 'Saving…' : unsaved ? 'Not saved yet' : visit.consultation ? 'Saved' : ''}</span>
          <button type="button" className="btn ghost small-btn" disabled={saving} onClick={() => void openPreview()}>
            Preview
          </button>
          <button type="button" className="btn primary small-btn" disabled={saving} onClick={() => void endVisit()}>
            End consultation
          </button>
        </div>
      )}
      {preview > 0 && (
        <Popup
          size="wide"
          kind="rx-preview"
          title="The prescription, as it will print"
          sub={`${visit.patient.name} · ${visit.patient.uhid}`}
          onClose={() => setPreview(0)}
          foot={
            <>
              <button type="button" className="btn ghost" onClick={() => setPreview(0)}>
                Back to the pad
              </button>
              {canWrite && !completed && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    setPreview(0)
                    void endVisit()
                  }}
                >
                  End consultation
                </button>
              )}
            </>
          }
        >
          {/* The print page itself, opened to be looked at: what is shown is what prints. */}
          <iframe className="rx-preview" title="Prescription preview" src={`/visits/${visit.appointment.id}/print?view=1&at=${preview}`} />
        </Popup>
      )}
      {summaryOpen && (
      <Popup size="wide" kind="health-summary" title="Health summary" sub={`${visit.patient.name} · ${visit.patient.uhid}`} onClose={() => (setSummaryOpen(false), setSummaryClosed((n) => n + 1))}>
        <HealthSummary
          patientId={visit.patient.id}
          canEdit={canEdit}
          hideAllergies
          onUseMedicines={(rows) => addMedicines(rows.map((r) => ({ ...emptyMedicine(), medicine: r.medicine, instructions: r.instructions ? r.instructions.slice(0, 255) : null })))}
        />

        <h2 className="gap-top">Lab results</h2>
        {labOrders.length === 0 && <p className="muted when-loaded">No lab orders for this patient yet.</p>}
        {labOrders.map((o) => (
          <details key={o.id} className="past" open={o.status !== 'pending' && labOrders[0].id === o.id}>
            <summary>
              <strong>{longDate(o.ordered_at)}</strong>
              <span className="muted">
                {' · '}
                <LabOrderLink id={o.id}>{o.order_no}</LabOrderLink> ·{' '}
              </span>
              <span className={`pill ${o.status === 'completed' ? 'ok' : o.status === 'partial' ? 'status-ongoing' : 'status-arrived'}`}>
                {o.status === 'completed' ? 'Ready' : o.status === 'partial' ? 'Partly ready' : 'Pending'}
              </span>
            </summary>
            {o.items.map((item) => (
              <div key={item.id} className="lab-mini">
                <b>{testLabel(item)}</b>
                {item.reported_at ? (
                  <table className="compact">
                    <tbody>
                      {(item.results ?? []).map((r) => (
                        <tr key={r.id} className="static">
                          <td>{r.parameter}</td>
                          <td className={r.flag ? 'due strong' : ''}>
                            {r.value} {r.unit ?? ''} {r.flag === 'high' ? '↑' : r.flag === 'low' ? '↓' : ''}
                          </td>
                          <td className="muted">{r.reference_range ?? ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <span className="muted"> — awaiting result</span>
                )}
              </div>
            ))}
          </details>
        ))}

        <h2 className="gap-top">Past visits</h2>
        <a className="link" href={`/patients/${visit.patient.id}/history`} target="_blank" rel="noreferrer">
          Full case history and test trends ↗
        </a>
        {pastVisits.length === 0 && <p className="muted when-loaded">No earlier visits recorded here.</p>}
        {pastVisits.map((h) => (
          <details key={h.id} className="past">
            <summary>
              <strong>{longDate(h.completed_at ?? '')}</strong>
              <span className="muted"> · {h.diagnosis?.split('\n')[0] || 'No diagnosis noted'}</span>
            </summary>
            {h.doctor && <p className="muted">{h.doctor.name}</p>}
            {h.complaints && <p><b>Complaints:</b> {h.complaints}</p>}
            {h.history && <p><b>History:</b> {h.history}</p>}
            {h.findings && <p><b>Examination:</b> {h.findings}</p>}
            {h.investigations?.length ? <p><b>Test results:</b> {h.investigations.map((r) => `${r.name}${r.result ? ` ${r.result}` : ''}`).join('; ')}</p> : null}
            {h.assessment_plan && <p><b>Plan:</b> {h.assessment_plan}</p>}
            {h.bp_systolic && <p><b>BP:</b> {h.bp_systolic}/{h.bp_diastolic}{h.weight_kg ? ` · ${h.weight_kg} kg` : ''}</p>}
            {h.medicines.length > 0 && (
              <ol className="rx-list">
                {h.medicines.map((m) => (
                  <li key={m.id}>
                    <b>{m.medicine}</b> {[m.dose, m.frequency, m.timing, m.duration].filter(Boolean).join(' · ')}
                  </li>
                ))}
              </ol>
            )}
            {h.diagnosis_codes?.length ? <p><b>Codes:</b> {h.diagnosis_codes.map((d) => `${d.code} ${d.name}`).join('; ')}</p> : null}
            {h.advice && <p><b>Advice:</b> {h.advice}</p>}
            {h.amendments?.map((a) => (
              <p key={a.id}>
                <b>Amendment, {stampDate(a.created_at)}:</b> {a.body}
              </p>
            ))}
            {h.medicines.length > 0 && canEdit && (
              <button type="button" className="link" onClick={async () => (filled().length === 0 || (await ask({ title: 'Replace the medicines already written on this visit with these?', yes: 'Replace the medicines' }))) && setMedicines(h.medicines.map(({ id: _id, ...rest }) => rest))}>
                Repeat these medicines
              </button>
            )}
          </details>
        ))}
      </Popup>
      )}
    </>
  )
}
