import { FrontDeskTabs } from '../components/FrontDeskTabs'
import { DoctorTabs } from '../components/DoctorTabs'
import { useAuth } from '../auth'
import { patientsSection } from '../nav'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useLoadOnChange } from '../loading'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api, fieldErrors, type FieldErrors } from '../api'
import { SelectField, TextField } from '../components/Field'
import { ReferredBy } from '../components/ReferredBy'
import { PatientParticulars } from '../components/PatientParticulars'
import { SameMobile } from '../components/SameMobile'
import { AGE_UNITS, TITLES, downloadCsv, fullName, longDate, stampDate, today } from '../format'
import type { Patient } from '../types'
import { ask, tell } from '../questions'

type Page = { data: Patient[]; current_page: number; last_page: number; total: number }

const GENDERS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
]
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((g) => ({ value: g, label: g }))
const LANGUAGES = ['Telugu', 'English', 'Hindi', 'Urdu', 'Tamil'].map((l) => ({ value: l, label: l }))
const CHANNELS = ['Walk-in', 'Referral', 'Friend or family', 'Online search', 'Camp'].map((c) => ({ value: c, label: c }))

const blank = {
  title: '', age_unit: 'years', name: '', gender: '', age: '', date_of_birth: '', mobile: '', mobile_alt: '', email: '', blood_group: '',
  preferred_language: '', address: '', city: '', pincode: '', care_of: '', care_of_relation: '', mother_name: '', marital_status: '',
  occupation: '', religion: '', nationality: '', referred_by: '', channel: '', tag: '', existing_id: '',
}
type Form = typeof blank

function toForm(p: Patient): Form {
  const form = { ...blank }
  for (const key of Object.keys(blank) as (keyof Form)[]) {
    if (key === 'age' || key === 'age_unit') continue
    form[key] = (p[key as keyof Patient] as string | null) ?? ''
  }
  // Show the age, not the made-up birth date, when the date was estimated from an age.
  if (p.dob_estimated) {
    // Babies are shown the way they were entered: in days or months.
    const [, count, unit] = p.age_label.match(/^(\d+)([dmy])$/) ?? []
    form.age = count ?? String(p.age)
    form.age_unit = unit === 'd' ? 'days' : unit === 'm' ? 'months' : 'years'
    form.date_of_birth = ''
  }
  return form
}

export function Patients() {
  // The list is one of the doctor's pages, or the front desk's for someone who does not see patients.
  const { user } = useAuth()
  const section = user ? patientsSection(user) : 'patients'
  const [page, setPage] = useState<Page | null>(null)
  const [query, setQuery] = useState('')
  const [pageNo, setPageNo] = useState(1)
  const [exporting, setExporting] = useState(false)
  /** The whole patient list as a spreadsheet file. It holds everyone's contact details, so it asks first and is written in the activity log. */
  const exportAll = async () => {
    if (!(await ask({ title: 'Download the whole patient list as a file?', body: 'It holds every patient’s name, mobile number and address. The download is recorded in the activity log.', yes: 'Download the list' }))) return
    setExporting(true)
    try {
      const res = await api.get<{ columns: string[]; rows: (string | number | null)[][] }>('/patients/export')
      downloadCsv(`patients-${today()}.csv`, res.data.columns, res.data.rows)
    } catch {
      void tell({ title: 'The list could not be prepared', body: 'Please try again.' })
    } finally {
      setExporting(false)
    }
  }
  const [editing, setEditing] = useState<Patient | 'new' | null>(null)
  const [form, setForm] = useState<Form>(blank)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  // Which search and page the rows on screen are the answer to. While that is not what is in the box now, the rows
  // are greyed and cannot be clicked, so nobody opens a patient from the previous search by mistake.
  const [shownFor, setShownFor] = useState('')
  const wanted = `${query}\n${pageNo}`
  const lastAsked = useRef('')
  const load = useCallback(() => {
    const asked = `${query}\n${pageNo}`
    lastAsked.current = asked
    api.get<Page>('/patients', { params: { q: query || undefined, page: pageNo } }).then((res) => {
      // An answer to an earlier search that arrives late is dropped.
      if (lastAsked.current !== asked) return
      setPage(res.data)
      setShownFor(asked)
    })
  }, [query, pageNo])
  const searching = page !== null && shownFor !== wanted

  // At once when the screen opens; after a short pause when a search or filter changes.
  useLoadOnChange(load)

  const open = (target: Patient | 'new') => {
    setEditing(target)
    setForm(target === 'new' ? blank : toForm(target))
    setErrors({})
    setNotice('')
  }

  // "Edit details" on a patient's page lands here with that patient's form open.
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const editId = params.get('edit')
  useEffect(() => {
    if (!editId) return
    api.get<Patient>(`/patients/${editId}`).then((res) => {
      setEditing(res.data)
      setForm(toForm(res.data))
      setErrors({})
    })
    setParams({}, { replace: true })
  }, [editId, setParams])

  // "/" jumps to the search box, as on the other lists.
  const searchBox = useRef<HTMLInputElement>(null)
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

  const set = (key: keyof Form) => (value: string) => setForm((f) => ({ ...f, [key]: value }))

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    const payload = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === '' ? null : v]))
    try {
      const res =
        editing === 'new'
          ? await api.post<Patient>('/patients', payload)
          : await api.put<Patient>(`/patients/${(editing as Patient).id}`, payload)
      setNotice(
        editing === 'new'
          ? `${res.data.name} registered. Patient ID ${res.data.uhid}.`
          : `${res.data.name}'s details were updated.`,
      )
      setEditing(null)
      load()
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
    {section === 'doctor' ? <DoctorTabs /> : section === 'front-desk' ? <FrontDeskTabs /> : null}
    <div className="split">
      <section className="card patient-list">
        <div className="toolbar">
          <h1>Patients</h1>
          <input
            ref={searchBox}
            className="search"
            type="search"
            placeholder="Search by name, mobile or patient ID — press /"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPageNo(1)
            }}
          />
          {searching && <span className="searching muted">Searching…</span>}
          {user?.can_export && (
            <button className="btn ghost" disabled={exporting} onClick={exportAll} title="Every patient with their contact details, as a spreadsheet file">
              {exporting ? 'Preparing…' : 'Export all'}
            </button>
          )}
          <button className="btn primary" onClick={() => open('new')}>
            + New patient
          </button>
        </div>

        {notice && <p className="notice">{notice}</p>}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Patient</th>
                <th>Age / Sex</th>
                <th>Mobile</th>
                <th>City</th>
                <th>Last seen</th>
                <th />
              </tr>
            </thead>
            <tbody className={searching ? 'stale' : ''} aria-busy={searching}>
              {page?.data.map((p) => (
                <tr key={p.id} onClick={() => navigate(`/patients/${p.id}`)} className={editing !== 'new' && editing?.id === p.id ? 'selected' : ''} title="Open the patient's page">
                  <td className="fit-wrap">
                    <strong>{fullName(p)}</strong>
                    {p.is_temporary && <span className="pill status-arrived"> Temporary</span>}
                    <small className="muted block mono">{p.uhid}</small>
                  </td>
                  <td>
                    {p.age_label} / {p.gender.charAt(0).toUpperCase()}
                  </td>
                  <td className="mono">{p.mobile}</td>
                  <td className="wrap">{p.city ?? '—'}</td>
                  <td>
                    {p.last_visit_at ? longDate(p.last_visit_at) : <span className="muted">Not yet seen</span>}
                    <small className="muted block">Registered {stampDate(p.created_at)}</small>
                  </td>
                  <td className="num" onClick={(e) => e.stopPropagation()}>
                    <button className="btn small-btn" onClick={() => open(p)}>
                      {p.is_temporary ? 'Complete' : 'Edit'}
                    </button>
                  </td>
                </tr>
              ))}
              {page && page.data.length === 0 && (
                <tr className="empty">
                  <td colSpan={6}>{query ? 'No patients match this search.' : 'No patients registered yet.'}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {page && page.last_page > 1 && (
          <div className="pager">
            <button className="btn ghost" disabled={pageNo <= 1} onClick={() => setPageNo(pageNo - 1)}>
              Previous
            </button>
            <span>
              Page {page.current_page} of {page.last_page} · {page.total} patients
            </span>
            <button className="btn ghost" disabled={pageNo >= page.last_page} onClick={() => setPageNo(pageNo + 1)}>
              Next
            </button>
          </div>
        )}
      </section>

      {editing && (
        <form className="card panel" onSubmit={save} noValidate>
          <div className="panel-head">
            <h2>{editing === 'new' ? 'Register patient' : `Edit patient · ${editing.uhid}`}</h2>
            <button type="button" className="btn ghost" onClick={() => setEditing(null)}>
              Close
            </button>
          </div>

          <div className="grid">
            <SelectField label="Title" value={form.title} onChange={set('title')} options={TITLES.map((t) => ({ value: t, label: t }))} placeholder="None" error={errors.title} />
            <TextField label="Name" required value={form.name} onChange={set('name')} error={errors.name} autoFocus />
            <SelectField label="Gender" required value={form.gender} onChange={set('gender')} options={GENDERS} placeholder="Select" error={errors.gender} />
            <TextField label="Age" required type="number" min={0} max={130} value={form.age} onChange={set('age')} error={errors.age} />
            <SelectField label="Age in" value={form.age_unit} onChange={set('age_unit')} options={AGE_UNITS} error={errors.age_unit} />
            <TextField label="or Date of birth" type="date" value={form.date_of_birth} onChange={set('date_of_birth')} error={errors.date_of_birth} />
            <TextField label="Mobile" required inputMode="numeric" maxLength={10} value={form.mobile} onChange={set('mobile')} error={errors.mobile} />
            <SameMobile mobile={form.mobile} exceptId={editing === 'new' ? undefined : editing.id} onUse={editing === 'new' ? open : undefined} />
            <TextField label="Alternate mobile" inputMode="numeric" maxLength={10} value={form.mobile_alt} onChange={set('mobile_alt')} error={errors.mobile_alt} />
            <TextField label="Email" type="email" value={form.email} onChange={set('email')} error={errors.email} />
            <SelectField label="Blood group" value={form.blood_group} onChange={set('blood_group')} options={BLOOD_GROUPS} placeholder="Not known" error={errors.blood_group} />
            <SelectField label="Preferred language" value={form.preferred_language} onChange={set('preferred_language')} options={LANGUAGES} placeholder="Select" error={errors.preferred_language} />
          </div>

          <h3>Address</h3>
          <div className="grid">
            <div className="span-2">
              <TextField label="Address" value={form.address} onChange={set('address')} error={errors.address} />
            </div>
            <TextField label="City" value={form.city} onChange={set('city')} error={errors.city} />
            <TextField label="PIN code" inputMode="numeric" maxLength={6} value={form.pincode} onChange={set('pincode')} error={errors.pincode} />
          </div>

          <h3>Other details</h3>
          <div className="grid">
            <PatientParticulars value={form} onChange={(key, value) => set(key)(value)} errors={errors} />
            <ReferredBy value={form.referred_by} onChange={set('referred_by')} error={errors.referred_by} />
            <SelectField label="How they found us" value={form.channel} onChange={set('channel')} options={CHANNELS} placeholder="Select" error={errors.channel} />
            <TextField label="Tag" value={form.tag} onChange={set('tag')} error={errors.tag} />
            <TextField label="Old file / existing ID" value={form.existing_id} onChange={set('existing_id')} error={errors.existing_id} />
          </div>

          {errors._ && <p className="form-error">{errors._}</p>}
          <div className="panel-foot">
            <button className="btn primary" disabled={saving}>
              {saving ? 'Saving…' : editing === 'new' ? 'Register patient' : 'Save changes'}
            </button>
          </div>
        </form>
      )}
    </div>
    </>
  )
}
