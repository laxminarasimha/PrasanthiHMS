import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { PageBar } from '../components/PageBar'
import { useSearchParams } from 'react-router-dom'
import { rememberBrand } from '../brand'
import { ClinicHeader, useClinic } from '../components/ClinicHeader'
import { PRINT_PREFS_KEY, printPrefs } from '../printPaper'
import { SetupTabs } from '../components/SetupTabs'
import { api, fieldErrors, type FieldErrors } from '../api'
import { TextField } from '../components/Field'
import { useAuth } from '../auth'
import { PAYMENT_MODES, clock, longDate } from '../format'
import { AdminList } from './AdminLists'
import { usePartLoading } from '../loading'
import { FormDesigner } from './FormDesigner'
import { ComplaintListSetup } from './ComplaintListSetup'
import { ConsentWordingSetup } from './ConsentWordingSetup'
import { leaveThen } from '../unsaved'
import type { BillingPreferences, Clinic, PatientMerge, ReferralDoctor } from '../types'
import { ask } from '../questions'
import { useKeptInAddress } from '../rangeInAddress'

type Tab = 'clinic' | 'billing' | 'forms' | 'wording' | 'complaints' | 'department' | 'payer' | 'vendor' | 'by' | 'to' | 'merge' | 'reading' | 'backups'
/** The parts of setup in the groups they are listed under, down the left of the page (a choice box on a phone). */
const GROUPS: [string, [Tab, string][]][] = [
  ['The hospital', [['clinic', 'Clinic details'], ['billing', 'Billing preferences'], ['department', 'Departments']]],
  ['Doctor’s visit pad', [['complaints', 'Complaint list']]],
  ['Papers and forms', [['forms', 'Forms'], ['wording', 'Consent wording'], ['reading', 'Reading scanned papers']]],
  ['People and payers', [['by', 'Doctors who refer to us'], ['to', 'Doctors we refer to'], ['payer', 'Insurers and payers'], ['vendor', 'Vendors']]],
  ['Records', [['merge', 'Merge patients'], ['backups', 'Backups']]],
]
const TABS: [Tab, string][] = GROUPS.reduce<[Tab, string][]>((all, [, parts]) => all.concat(parts), [])

/** The hospital's name, address, logo and the lines printed on every document. */
function ClinicDetails() {
  const [form, setForm] = useState<Clinic | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [notice, setNotice] = useState('')

  useEffect(() => {
    api.get<Clinic>('/clinic').then((res) => setForm(res.data))
  }, [])
  if (!form) return <p className="loading">Loading…</p>

  const text = (key: 'name' | 'tagline' | 'address' | 'phone' | 'phone_alt' | 'email' | 'footer' | 'gstin') => ({ value: form[key] ?? '', onChange: (value: string) => setForm({ ...form, [key]: value }), error: errors[key] })
  const done = (clinic: Clinic, message: string) => {
    setForm(clinic)
    setNotice(message)
    setErrors({})
    // The prints read the last copy seen; give them the new one straight away.
    try {
      localStorage.setItem('hms_clinic', JSON.stringify(clinic))
    } catch {
      // Not being able to store it only means the next print fetches it.
    }
    // And the top of the app wears the logo from this moment.
    rememberBrand({ name: clinic.name, logo: clinic.logo ?? null })
  }
  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      done((await api.put<Clinic>('/clinic', form)).data, 'Clinic details saved. They appear on every print.')
    } catch (err) {
      setErrors(fieldErrors(err))
    }
  }
  const logo = async (file?: File) => {
    try {
      if (file) {
        const body = new FormData()
        body.append('file', file)
        done((await api.post<Clinic>('/clinic/logo', body)).data, 'Logo saved. It now shows at the top of the app, on the sign-in page and on prints.')
      } else {
        done((await api.delete<Clinic>('/clinic/logo')).data, 'Logo removed.')
      }
    } catch (err) {
      setErrors({ _: Object.values(fieldErrors(err))[0] })
    }
  }
  /** The hospital's letterhead as a picture, for the top or the foot of prints. Saved straight away, like the logo. */
  const letterhead = async (slot: 'header' | 'footer', file?: File) => {
    try {
      if (file) {
        const body = new FormData()
        body.append('slot', slot)
        body.append('file', file)
        done((await api.post<Clinic>('/clinic/letterhead', body)).data, 'Picture saved. To print it, choose "Letterhead pictures" under Billing preferences → Heading of prints.')
      } else {
        done((await api.delete<Clinic>(`/clinic/letterhead/${slot}`)).data, 'Picture removed.')
      }
    } catch (err) {
      setErrors({ _: Object.values(fieldErrors(err))[0] })
    }
  }

  return (
    <form className="narrow" onSubmit={save} noValidate>
      {notice && <p className="notice">{notice}</p>}
      <p className="muted small">These are printed at the top of bills, prescriptions, lab reports, IPD bills and discharge summaries.</p>
      <div className="grid">
        <TextField label="Hospital name" required {...text('name')} />
        <TextField label="Line under the name (optional)" placeholder="e.g. Multi-speciality hospital" {...text('tagline')} />
        <div className="span-2">
          <TextField label="Address" {...text('address')} />
        </div>
        <TextField label="Phone" {...text('phone')} />
        <TextField label="Second phone" {...text('phone_alt')} />
        <TextField label="Email" type="email" {...text('email')} />
        <TextField label="Line at the foot of prints (optional)" placeholder="e.g. Get well soon" {...text('footer')} />
        <TextField label="GSTIN (optional)" placeholder="15 characters, as on the GST certificate" maxLength={20} {...text('gstin')} />
      </div>
      <p className="muted small">The GSTIN is printed under the bill number on bills and receipts. Leave it empty if the hospital has none.</p>

      <h3>Logo</h3>
      <p className="muted small">Shown at the top of the app, on the sign-in page and the browser tab, and printed at the top of bills, prescriptions and reports. A PNG or JPG up to 500 KB; a square or wide picture on a white or clear background looks best.</p>
      <div className="signature-box">
        {form.logo ? <img src={form.logo} alt="Hospital logo" /> : <span className="muted small">No logo yet. The hospital name is printed on its own, and the app shows a plain cross.</span>}
        <div className="row">
          <label className="btn ghost small-btn">
            {form.logo ? 'Replace' : 'Upload'}
            <input
              type="file"
              hidden
              accept="image/png,image/jpeg"
              onChange={(e) => {
                logo(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
          {form.logo && (
            <button type="button" className="link danger" onClick={() => logo()}>
              Remove
            </button>
          )}
          <span className="muted small">PNG or JPG, up to 500 KB.</span>
        </div>
      </div>

      <h3>Letterhead pictures</h3>
      <p className="muted small">
        If you have your letterhead as a picture, upload the band across the top and, if there is one, the band across the foot. Prints on plain paper can then carry them instead of the logo and the words: choose
        "Letterhead pictures" under Billing preferences → Heading of prints. A wide PNG or JPG up to 600 KB each, about 2000 pixels across, prints sharply.
      </p>
      <div className="letterhead-box">
        {(
          [
            ['header', 'Top of the page', form.letterhead_header],
            ['footer', 'Foot of the page', form.letterhead_footer],
          ] as const
        ).map(([slot, label, picture]) => (
          <div className="signature-box" key={slot}>
            <span className="field-label">{label}</span>
            {picture ? <img src={picture} alt={`Letterhead, ${label.toLowerCase()}`} /> : <span className="muted small">No picture.</span>}
            <div className="row">
              <label className="btn ghost small-btn">
                {picture ? 'Replace' : 'Upload'}
                <input
                  type="file"
                  hidden
                  accept="image/png,image/jpeg"
                  onChange={(e) => {
                    letterhead(slot, e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </label>
              {picture && (
                <button type="button" className="link danger" onClick={() => letterhead(slot)}>
                  Remove
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {errors._ && <p className="form-error">{errors._}</p>}
      <div className="panel-foot">
        <button className="btn primary">Save details</button>
      </div>
    </form>
  )
}

/** How the front desk bills a visit. */
function BillingPrefs() {
  const [form, setForm] = useState<BillingPreferences | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  // Whether the letterhead pictures are there to be chosen, and whether there is a GSTIN to print.
  const clinic = useClinic()

  useEffect(() => {
    api.get<BillingPreferences>('/billing-preferences').then((res) => setForm(res.data))
  }, [])
  if (!form) return <p className="loading">Loading…</p>

  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      const res = await api.put<BillingPreferences>('/billing-preferences', { ...form, patient_prefix: (form.patient_prefix ?? '').trim() || null })
      setForm(res.data)
      setNotice('Billing preferences saved.')
      setError('')
      try {
        localStorage.setItem('hms_billing', JSON.stringify(res.data))
        // The print pages read this copy, so the next bill printed on this computer already follows the new setting.
        localStorage.setItem(PRINT_PREFS_KEY, JSON.stringify(printPrefs(res.data)))
      } catch {
        // The booking form fetches it again if it cannot be stored.
      }
    } catch (err) {
      setError(Object.values(fieldErrors(err))[0])
    }
  }

  return (
    <form className="narrow" onSubmit={save}>
      {notice && <p className="notice">{notice}</p>}
      <h3>Consultation billing</h3>
      {(
        [
          ['before', 'Pay before', 'The consultation is paid for when the visit is booked. The booking form offers "Paid in full".'],
          ['after', 'Pay after', 'The bill is made at booking and left unpaid; the patient pays after seeing the doctor.'],
        ] as const
      ).map(([value, label, hint]) => (
        <label className="check top" key={value}>
          <input type="radio" name="pay_timing" checked={form.pay_timing === value} onChange={() => setForm({ ...form, pay_timing: value })} />
          <span>
            {label}
            <small className="muted block">{hint}</small>
          </span>
        </label>
      ))}

      <h3>Free follow-up</h3>
      <p className="muted small">
        A patient who comes back to the same doctor within this many days of a consultation is booked as a follow-up and is not charged. The days are counted from the consultation, and the desk can still charge when it is a new
        complaint. 0 switches this off.
      </p>
      <input className="narrow" type="number" min={0} max={180} value={form.follow_up_days ?? 15} onChange={(e) => setForm({ ...form, follow_up_days: Number(e.target.value) })} aria-label="Free follow-up days" />

      <h3>Usual payment mode</h3>
      <p className="muted small">Chosen to begin with when taking money at the front desk. It can be changed for each payment.</p>
      <select className="narrow" value={form.default_payment_mode} onChange={(e) => setForm({ ...form, default_payment_mode: e.target.value })} aria-label="Usual payment mode">
        {PAYMENT_MODES.map((m) => (
          <option key={m.value} value={m.value}>
            {m.label}
          </option>
        ))}
      </select>

      <h3>Patient IDs</h3>
      <p className="muted small">
        Letters placed before the ID of each new patient, for example {(form.patient_prefix ?? '').trim().toUpperCase() || 'PH'}2026110042. Leave empty for the number alone. Patients already registered keep the ID they
        have, and anyone can still be found by typing just the number.
      </p>
      <input className="narrow" maxLength={6} placeholder="None" value={form.patient_prefix ?? ''} onChange={(e) => setForm({ ...form, patient_prefix: e.target.value })} aria-label="Patient ID prefix" />

      <h3>IPD case numbers</h3>
      <p className="muted small">The letters placed before the running number of each new IPD case, for example {form.ipd_prefix || 'IP'}00012. Cases already made keep their numbers.</p>
      <input className="narrow" maxLength={8} value={form.ipd_prefix ?? 'IP'} onChange={(e) => setForm({ ...form, ipd_prefix: e.target.value })} aria-label="IPD case number prefix" />

      <h3>IPD bill numbers</h3>
      <p className="muted small">The letters placed before the running number of each numbered IPD bill, for example {form.ipd_bill_prefix || 'IPB'}00012.</p>
      <input className="narrow" maxLength={8} value={form.ipd_bill_prefix ?? 'IPB'} onChange={(e) => setForm({ ...form, ipd_bill_prefix: e.target.value })} aria-label="IPD bill number prefix" />

      <h3>Medicines on the IPD bill</h3>
      <label className="check top">
        <input type="checkbox" checked={form.ipd_print_medicines ?? true} onChange={(e) => setForm({ ...form, ipd_print_medicines: e.target.checked })} />
        <span>
          List each medicine under its pharmacy bill on the printed IPD bill
          <small className="muted block">Unticked, the IPD bill shows only the pharmacy bill's number and amount. The case screen lists the medicines either way.</small>
        </span>
      </label>

      <h3>Heading of prints</h3>
      <p className="muted small">How the hospital's logo, name and address sit at the top of everything printed on plain paper: bills and receipts, prescriptions, lab reports, discharge summaries, bedside charts, certificates and forms. The picture below changes as you choose; nothing is saved until you press Save.</p>
      {(
        [
          ['side', 'Logo on the left', 'The logo sits on the left, with the hospital name, address and phone beside it on the right.'],
          ['centre', 'Centred', 'The logo sits on top, with the name, address and phone centred under it.'],
          ['image', 'Letterhead pictures', 'Your own letterhead, uploaded as pictures under Clinic details, across the top and the foot of the page in place of the logo and the words.'],
        ] as const
      ).map(([value, label, hint]) => (
        <label className="check top" key={value}>
          <input type="radio" name="bill_heading" checked={(form.bill_heading ?? 'side') === value} disabled={value === 'image' && !clinic?.letterhead_header} onChange={() => setForm({ ...form, bill_heading: value })} />
          <span>
            {label}
            <small className="muted block">{value === 'image' && !clinic?.letterhead_header ? 'Upload the picture for the top of the page under Clinic details first.' : hint}</small>
          </span>
        </label>
      ))}
      <div className="row gap-top">
        <label className="field">
          <span className="field-label">Size of the name and address</span>
          <select value={form.bill_heading_size ?? 'small'} onChange={(e) => setForm({ ...form, bill_heading_size: e.target.value as BillingPreferences['bill_heading_size'] })}>
            <option value="small">Small</option>
            <option value="medium">Medium</option>
            <option value="large">Large</option>
          </select>
        </label>
        <label className="field">
          <span className="field-label">Size of the logo</span>
          <select value={form.bill_logo_size ?? 'medium'} onChange={(e) => setForm({ ...form, bill_logo_size: e.target.value as BillingPreferences['bill_logo_size'] })}>
            <option value="small">Small</option>
            <option value="medium">Medium</option>
            <option value="large">Large</option>
          </select>
        </label>
      </div>
      <div className="receipt heading-preview" aria-label="How the heading of a bill will look">
        <ClinicHeader layout={form.bill_heading ?? 'side'} size={form.bill_heading_size ?? 'small'} logoSize={form.bill_logo_size ?? 'medium'}>
          <h2>Bill / Receipt</h2>
        </ClinicHeader>
      </div>
      <p className="muted small">The logo and the words themselves come from Clinic details. With no logo uploaded, only the name and address are printed.</p>

      <h3>GSTIN on bills</h3>
      <label className="check top">
        <input type="checkbox" checked={form.print_gstin ?? true} onChange={(e) => setForm({ ...form, print_gstin: e.target.checked })} />
        <span>
          Print the hospital's GSTIN under the bill number
          <small className="muted block">
            {clinic?.gstin ? `GSTIN ${clinic.gstin}, on front desk, lab, pharmacy and IPD bills and receipts.` : 'No GSTIN is saved yet: type it under Clinic details and it is printed from then on.'}
          </small>
        </span>
      </label>

      <h3>Size of paper for receipts</h3>
      <p className="muted small">Front desk and lab bills, pharmacy bills and IPD receipts. A counter with another printer can change it on the print page, and that computer remembers its choice. The full IPD bill is always on A4.</p>
      {(
        [
          ['a4', 'A4', 'A full sheet.'],
          ['a5', 'A5', 'A half sheet, with everything a little smaller.'],
          ['thermal', 'Thermal roll (80 mm)', 'A narrow receipt for a thermal printer. The hospital name is always printed on it, small and centred.'],
        ] as const
      ).map(([value, label, hint]) => (
        <label className="check top" key={value}>
          <input type="radio" name="bill_paper_size" checked={(form.bill_paper_size ?? 'a4') === value} onChange={() => setForm({ ...form, bill_paper_size: value })} />
          <span>
            {label}
            <small className="muted block">{hint}</small>
          </span>
        </label>
      ))}

      <h3>Paper for bills</h3>
      <p className="muted small">Front desk, pharmacy and IPD bills and receipts. A counter that uses the other kind can change it on the print page, and that computer remembers its choice.</p>
      {(
        [
          [false, 'Plain paper', 'The hospital name, address, phone numbers and logo are printed at the top of each bill.'],
          [true, 'Letterhead paper', 'Nothing of the hospital is printed: the letterhead already has it. Room is left at the top and bottom of the page.'],
        ] as const
      ).map(([value, label, hint]) => (
        <label className="check top" key={label}>
          <input type="radio" name="bill_paper" checked={Boolean(form.print_on_letterhead) === value} onChange={() => setForm({ ...form, print_on_letterhead: value })} />
          <span>
            {label}
            <small className="muted block">{hint}</small>
          </span>
        </label>
      ))}
      <div className="row gap-top">
        <label className="field">
          <span className="field-label">Room for the letterhead at the top (mm)</span>
          <input className="narrow" type="number" min={0} max={150} value={form.letterhead_top_mm ?? 40} onChange={(e) => setForm({ ...form, letterhead_top_mm: Number(e.target.value) })} />
        </label>
        <label className="field">
          <span className="field-label">Room at the bottom (mm)</span>
          <input className="narrow" type="number" min={0} max={100} value={form.letterhead_bottom_mm ?? 20} onChange={(e) => setForm({ ...form, letterhead_bottom_mm: Number(e.target.value) })} />
        </label>
      </div>
      <p className="muted small">Measure the printed part of your letterhead with a ruler. Lab reports have their own letterhead setting under Lab → Preferences.</p>

      {error && <p className="form-error">{error}</p>}
      <div className="panel-foot">
        <button className="btn primary">Save preferences</button>
      </div>
    </form>
  )
}

const blankDoctor = { name: '', specialization: '', phone: '', place: '' }

/** Outside doctors in one direction: those who send patients here, or those patients are sent to. */
function ReferralDoctors({ direction }: { direction: 'by' | 'to' }) {
  const [doctors, setDoctors] = useState<ReferralDoctor[]>([])
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const [form, setForm] = useState(blankDoctor)
  const [errors, setErrors] = useState<FieldErrors>({})

  const load = useCallback(() => {
    api.get<ReferralDoctor[]>('/referral-doctors').then((res) => setDoctors(res.data))
  }, [])
  useEffect(load, [load])

  const open = (d: ReferralDoctor | null) => {
    setEditing(d?.id ?? 'new')
    setErrors({})
    setForm(d ? { name: d.name, specialization: d.specialization ?? '', phone: d.phone ?? '', place: d.place ?? '' } : blankDoctor)
  }
  const save = async (e: FormEvent) => {
    e.preventDefault()
    const body = { ...form, direction, specialization: form.specialization || null, phone: form.phone || null, place: form.place || null }
    try {
      await (editing === 'new' ? api.post('/referral-doctors', body) : api.put(`/referral-doctors/${editing}`, body))
      setEditing(null)
      load()
    } catch (err) {
      setErrors(fieldErrors(err))
    }
  }
  const remove = async (d: ReferralDoctor) => {
    if (!(await ask({ title: `Remove ${d.name} from the list?`, yes: 'Remove the doctor', danger: true }))) return
    await api.delete(`/referral-doctors/${d.id}`)
    load()
  }
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }))
  const shown = doctors.filter((d) => d.direction === direction)

  return (
    <div>
      <div className="row gap-bottom">
        <p className="muted small grow">
          {direction === 'by'
            ? 'Suggested in the "Referred by" box when registering a patient or making a lab order.'
            : 'Suggested in the "Refer to" box on the visit pad.'}
        </p>
        <button className="btn primary" onClick={() => open(null)}>
          + Add doctor
        </button>
      </div>

      {editing && (
        <form className="note-form" onSubmit={save} noValidate>
          <div className="grid">
            <TextField label="Name" required value={form.name} onChange={set('name')} error={errors.name} autoFocus />
            <TextField label="Specialization" value={form.specialization} onChange={set('specialization')} error={errors.specialization} />
            <TextField label="Phone" inputMode="tel" value={form.phone} onChange={set('phone')} error={errors.phone} />
            <TextField label="Hospital or place" value={form.place} onChange={set('place')} error={errors.place} />
          </div>
          {errors._ && <p className="form-error">{errors._}</p>}
          <div className="panel-foot row">
            <button type="button" className="btn ghost" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button className="btn primary">Save</button>
          </div>
        </form>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Specialization</th>
              <th>Phone</th>
              <th>Hospital or place</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((d) => (
              <tr key={d.id} className="static">
                <td className="fit-wrap">
                  <strong>{d.name}</strong>
                </td>
                <td className="wrap">{d.specialization ?? '—'}</td>
                <td className="mono">{d.phone ?? '—'}</td>
                <td className="wrap">{d.place ?? '—'}</td>
                <td className="num actions">
                  <button className="link" onClick={() => open(d)}>
                    Edit
                  </button>
                  <button className="link danger" onClick={() => remove(d)}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr className="empty">
                <td colSpan={5}>No doctors in this list yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Folds a duplicate registration into the right one, and shows what has been merged before. */
function MergePatients() {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [log, setLog] = useState<PatientMerge[]>([])
  const [errors, setErrors] = useState<FieldErrors>({})
  const [notice, setNotice] = useState('')

  const load = useCallback(() => {
    api.get<PatientMerge[]>('/patient-merges').then((res) => setLog(res.data))
  }, [])
  useEffect(load, [load])

  const moved = (m: PatientMerge) => Object.entries(m.moved ?? {}).map(([what, count]) => `${count} ${what}`).join(', ') || 'nothing to move'

  const merge = async (e: FormEvent) => {
    e.preventDefault()
    setNotice('')
    if (!(await ask({ title: `Merge patient ${from.trim()} into patient ${to.trim()}?`, body: `Everything recorded under ${from.trim()} moves to ${to.trim()}. This cannot be undone here.`, yes: 'Merge the patients', danger: true }))) return
    try {
      const res = await api.post<PatientMerge>('/patient-merges', { from: from.trim(), to: to.trim() })
      setNotice(`${res.data.from_name} (${res.data.from_uhid}) was merged into ${res.data.to_name} (${res.data.to_uhid}): ${moved(res.data)}.`)
      setFrom('')
      setTo('')
      setErrors({})
      load()
    } catch (err) {
      setErrors(fieldErrors(err))
    }
  }

  return (
    <div>
      <p className="muted small">
        When one person was registered twice, merge the duplicate into the record you want to keep. Their visits, bills, lab orders, pharmacy bills, admissions and attachments all move across, and the duplicate stops appearing in
        searches. The two patient IDs are on the Patients page.
      </p>
      {notice && <p className="notice">{notice}</p>}
      <form className="grid three" onSubmit={merge} noValidate>
        <TextField label="Duplicate patient ID (merge from)" required value={from} onChange={setFrom} error={errors.from} />
        <TextField label="Patient ID to keep (merge into)" required value={to} onChange={setTo} error={errors.to} />
        <div className="field">
          <span className="field-label">&nbsp;</span>
          <button className="btn primary" disabled={!from.trim() || !to.trim()}>
            Merge
          </button>
        </div>
      </form>
      {errors._ && <p className="form-error">{errors._}</p>}

      <h3>Merged so far</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Duplicate</th>
              <th>Merged into</th>
              <th>Moved</th>
              <th>By</th>
            </tr>
          </thead>
          <tbody>
            {log.map((m) => (
              <tr key={m.id} className="static">
                <td>{longDate(m.created_at)}</td>
                <td className="fit-wrap">
                  {m.from_name} <small className="muted mono">{m.from_uhid}</small>
                </td>
                <td className="fit-wrap">
                  {m.to_name} <small className="muted mono">{m.to_uhid}</small>
                </td>
                <td className="wrap">{moved(m)}</td>
                <td className="wrap">{m.staff?.name ?? '—'}</td>
              </tr>
            ))}
            {log.length === 0 && (
              <tr className="empty">
                <td colSpan={5}>No patients have been merged.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

type ReadingState = { marker: { set_up: boolean; online: boolean; seen_at: string | null }; ai: { set_up: boolean }; waiting?: number; key?: string }

/** How scanned old papers get read: the hospital's own reading computer, and the outside AI service for hard pages. */
function ReadingSetup() {
  const [state, setState] = useState<ReadingState | null>(null)
  const [key, setKey] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    api.get<ReadingState>('/past-records/setup').then((res) => setState(res.data)).catch(() => setError('Could not load this page.'))
  }, [])

  const makeKey = async () => {
    if (state?.marker.set_up && !(await ask({ title: 'Make a new key?', body: 'The reading computer stops working until the new key is put into it.', yes: 'Make a new key', danger: true }))) return
    const res = await api.post<ReadingState>('/past-records/setup/reader-key', {})
    setState(res.data)
    setKey(res.data.key ?? '')
  }
  const switchOff = async () => {
    if (!(await ask({ title: 'Switch the reading computer off?', body: 'Its key stops working, and papers waiting to be read go back to being typed by hand.', yes: 'Switch it off', danger: true }))) return
    const res = await api.delete<ReadingState>('/past-records/setup/reader-key')
    setState(res.data)
    setKey('')
  }

  if (error) return <p className="form-error">{error}</p>
  if (!state) return <p className="loading">Loading…</p>
  const m = state.marker

  return (
    <div className="stack gap-top">
      <p className="muted">
        Old papers that patients bring are scanned on the patient’s page. A machine reads each scan into a draft, and a member of staff checks the draft against the scan before anything is filed. Two things can do the reading.
      </p>
      <div>
        <h2>1. The reading computer (inside the hospital)</h2>
        <p>
          One ordinary computer in the hospital, left switched on, runs a free reading program called Marker. It reads printed papers well, and the scans never leave the hospital. It is not good at handwriting.
        </p>
        <p>
          <span className={`pill ${m.set_up ? (m.online ? 'ok' : 'warn') : 'status-booked'}`}>{m.set_up ? (m.online ? 'Switched on and reading' : 'Set up, but not switched on just now') : 'Not set up'}</span>{' '}
          {m.seen_at && <span className="muted">Last heard from on {longDate(m.seen_at)} at {clock(m.seen_at)}.</span>} {state.waiting ? <span className="muted">{state.waiting} waiting to be read.</span> : null}
        </p>
        {key && (
          <p className="notice">
            The key for the reading computer, shown this once: <code className="key">{key}</code>
            <br />
            Put it in the file <code>reader.ini</code> on the reading computer. Anyone holding it can fetch scans waiting to be read, so do not send it by message or email.
          </p>
        )}
        <div className="foot-buttons">
          <button className="btn ghost" onClick={makeKey}>
            {m.set_up ? 'Make a new key' : 'Make a key for the reading computer'}
          </button>
          {m.set_up && (
            <button className="link danger" onClick={switchOff}>
              Switch the reading computer off
            </button>
          )}
        </div>
        <p className="muted small">Setting the computer up takes about half an hour once: the steps are in the file tools/record-reader/README.md that comes with this system.</p>
      </div>
      <div>
        <h2>2. AI reading (outside the hospital, only when asked)</h2>
        <p>
          For handwriting and pages the reading computer cannot manage, staff can press “Send to AI reading” on one paper. That page is sent over the internet to Anthropic’s Claude service, read, and the draft comes back in about a minute. Nothing is sent
          unless someone presses the button, and every send is written in the patient’s record log. Each page costs a few rupees.
        </p>
        <p>
          <span className={`pill ${state.ai.set_up ? 'ok' : 'status-booked'}`}>{state.ai.set_up ? 'Switched on' : 'Not set up'}</span>{' '}
          {!state.ai.set_up && <span className="muted">It is switched on by adding the service’s key to the server settings; the key is never typed into this screen.</span>}
        </p>
      </div>
      <p className="muted small">With neither set up, scanning and filing still work: staff type what matters from the scan on the checking screen.</p>
    </div>
  )
}

type BackupList = {
  backups: { name: string; size: number; made_at: string }[]
  keep: number
  automatic: boolean
  error: string | null
  copied_at: string | null
  copied_by: string | null
  files: { count: number; size: number; waiting: number; waiting_size: number; downloaded_at: string | null; downloaded_by: string | null }
  alert: string | null
}

/** Database backups and the uploaded files beside them: made on the server, and copied off it from here. */
function Backups() {
  const { user, refresh } = useAuth()
  const [data, setData] = useState<BackupList | null>(null)
  const [busy, setBusy] = useState<'' | 'make' | 'files' | 'all'>('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // What comes back also settles the reminder at the top of every screen.
  const show = (next: BackupList) => {
    setData(next)
    if (user && (user.backup_alert ?? null) !== next.alert) refresh({ ...user, backup_alert: next.alert })
  }
  const load = () => api.get<BackupList>('/backups').then((res) => show(res.data))

  useEffect(() => {
    load().catch(() => setError('Could not load the backups.'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A download must reach the server every time: that is how it knows a copy has left. The changing number stops
  // the browser answering from a copy it kept of an earlier download.
  const fresh = () => ({ t: String(Date.now()) })

  const save = (blob: Blob, name: string) => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }

  const make = async () => {
    setBusy('make')
    setError('')
    setNotice('')
    try {
      show((await api.post<BackupList>('/backups')).data)
    } catch {
      setError('The backup could not be made. Try again in a minute.')
    } finally {
      setBusy('')
    }
  }

  const download = async (name: string) => {
    setError('')
    setNotice('')
    try {
      const res = await api.get<Blob>(`/backups/${name}/download`, { responseType: 'blob', params: fresh() })
      save(res.data, name)
      setNotice('Downloaded. Keep the file somewhere safe that is not this computer alone, such as a pen drive kept at home.')
      await load()
    } catch {
      setError('Could not download that backup.')
    }
  }

  /** The uploaded files come as zip files, oldest first. Each press takes the next one until none are waiting. */
  const downloadFiles = async (fromStart: boolean) => {
    setBusy('files')
    setError('')
    setNotice('')
    try {
      const res = await api.get<Blob>('/backups/files', { responseType: 'blob', params: { ...(fromStart ? { from: 'start' } : {}), ...fresh() } })
      const name = /filename="?([^";]+)"?/.exec(String(res.headers['content-disposition'] ?? ''))?.[1] ?? 'hms-files.zip'
      save(res.data, name)
      // Only now, with the file in hand, is the app told how far the copy has got.
      show((await api.post<BackupList>('/backups/files/done', { through: Number(res.headers['x-backup-through']) })).data)
      const more = Number(res.headers['x-backup-more'] ?? 0)
      setNotice(`${res.headers['x-backup-count']} files downloaded as ${name}.${more > 0 ? ` ${more} more are waiting: press the button again for the next part.` : ''}`)
    } catch {
      setError('The files could not be downloaded. Check the internet connection and try again.')
    } finally {
      setBusy('')
    }
  }

  /**
   * Everything the reminder asks for, in one press: the newest backup, then every zip of uploaded files that is
   * still waiting. The reminder at the top goes as soon as the last of them has arrived.
   */
  const copyAll = async () => {
    setBusy('all')
    setError('')
    setNotice('')
    let got = 0
    try {
      const newestName = data?.backups[0]?.name
      if (newestName) {
        const res = await api.get<Blob>(`/backups/${newestName}/download`, { responseType: 'blob', params: fresh() })
        save(res.data, newestName)
        got += 1
      }
      // Each zip holds the next lot of files; there are rarely more than one or two.
      let waiting = data?.files.waiting ?? 0
      for (let part = 0; waiting > 0 && part < 40; part += 1) {
        setNotice(`Downloading the uploaded files${part > 0 ? `, part ${part + 1}` : ''}…`)
        const res = await api.get<Blob>('/backups/files', { responseType: 'blob', params: fresh() })
        const name = /filename="?([^";]+)"?/.exec(String(res.headers['content-disposition'] ?? ''))?.[1] ?? 'hms-files.zip'
        save(res.data, name)
        got += 1
        const next = (await api.post<BackupList>('/backups/files/done', { through: Number(res.headers['x-backup-through']) })).data
        show(next)
        waiting = Number(res.headers['x-backup-more'] ?? 0)
      }
      await load()
      setNotice(got > 0 ? `${got} ${got === 1 ? 'file' : 'files'} downloaded to this computer. Move them somewhere safe that is not this computer alone, such as a pen drive kept at home.` : 'There is nothing to download yet. Press “Back up now” first.')
    } catch {
      setError(`The copy stopped part-way${got > 0 ? ` after ${got} ${got === 1 ? 'file' : 'files'}` : ''}. Check the internet connection and press the button again: it carries on from where it stopped.`)
      await load().catch(() => undefined)
    } finally {
      setBusy('')
    }
  }

  const size = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)
  const newest = data?.backups[0]
  const files = data?.files

  return (
    <div>
      <div className="toolbar">
        <span className="grow">
          {newest ? (
            <>
              Last backup: <strong>{longDate(newest.made_at)} {clock(newest.made_at)}</strong>
            </>
          ) : (
            'No backup has been made yet.'
          )}
          <small className="muted block">
            {data?.automatic ? 'The app makes one by itself every day, when the first person opens it.' : 'Automatic daily backups are switched off on this server.'} The newest {data?.keep ?? 30} are kept.
          </small>
        </span>
        <button className="btn ghost" onClick={make} disabled={busy !== ''}>
          {busy === 'make' ? 'Making backup…' : 'Back up now'}
        </button>
        <button className="btn primary" onClick={copyAll} disabled={busy !== '' || !data || (data.backups.length === 0 && data.files.waiting === 0)} title="Downloads the newest backup and every uploaded file not yet copied, one after the other">
          {busy === 'all' ? 'Copying…' : 'Copy everything now'}
        </button>
      </div>
      {data?.alert && <p className="form-error">{data.alert}</p>}
      {data?.error && <p className="form-error">{data.error} Press “Back up now”; if that fails too, tell whoever looks after the system.</p>}
      <p className={data && !data.copied_at ? 'form-error' : 'notice'}>
        {data?.copied_at ? (
          <>
            Last copied off the server: <strong>{longDate(data.copied_at)} {clock(data.copied_at)}</strong>
            {data.copied_by ? ` by ${data.copied_by}` : ''}.{' '}
          </>
        ) : (
          <strong>No backup has been copied off the server yet. </strong>
        )}
        These backups sit on the same server as the hospital's data, so they are lost with it. Download the newest one every week and keep it away from this computer. A backup holds every patient's records: do not send it by email or WhatsApp.
      </p>
      {error && <p className="form-error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
      <div className="table-wrap">
        <table className="compact">
          <thead>
            <tr>
              <th>Made</th>
              <th>File</th>
              <th className="num">Size</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data?.backups.map((b) => (
              <tr key={b.name} className="static">
                <td>
                  {longDate(b.made_at)} <small className="muted">{clock(b.made_at)}</small>
                </td>
                <td className="mono">{b.name}</td>
                <td className="num">{size(b.size)}</td>
                <td className="num">
                  <button className="link" onClick={() => download(b.name)}>
                    Download
                  </button>
                </td>
              </tr>
            ))}
            {data && data.backups.length === 0 && (
              <tr className="empty">
                <td colSpan={4}>No backups yet. Press “Back up now” to make the first one.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h3 className="gap-top">Uploaded files</h3>
      <p className="muted small">
        Scanned old records, attachments, lab report files, signatures, seals and the logo are files, not database rows, so they are not inside the backups above. They are downloaded here as zip files.
      </p>
      {files && (
        <div className="toolbar">
          <span className="grow">
            <strong>{files.count}</strong> files on the server ({size(files.size)}).{' '}
            {files.waiting > 0 ? (
              <span className="due">
                <strong>{files.waiting}</strong> not yet downloaded ({size(files.waiting_size)}).
              </span>
            ) : files.count > 0 ? (
              'All of them have been downloaded.'
            ) : (
              'Nothing has been uploaded yet.'
            )}
            {files.downloaded_at && (
              <small className="muted block">
                Last downloaded {longDate(files.downloaded_at)} {clock(files.downloaded_at)}
                {files.downloaded_by ? ` by ${files.downloaded_by}` : ''}
              </small>
            )}
          </span>
          {files.count > 0 && files.waiting < files.count && (
            <button className="btn ghost" onClick={() => downloadFiles(true)} disabled={busy !== ''} title="Start again from the very first file">
              Download all again
            </button>
          )}
          <button className="btn primary" onClick={() => downloadFiles(false)} disabled={busy !== '' || files.waiting === 0}>
            {busy === 'files' ? 'Preparing…' : files.waiting === files.count ? 'Download the files' : 'Download new files'}
          </button>
        </div>
      )}
      <p className="muted small">
        To put things back after a loss: the database backup is loaded through the hosting panel's phpMyAdmin, and each zip of files is unzipped into the app's <span className="mono">storage/app/private</span> folder.
      </p>
    </div>
  )
}

export function Admin() {
  const { user } = useAuth()
  // A link such as /admin?tab=backups opens straight on that tab.
  const [params] = useSearchParams()
  const [tab, setTab] = useState<Tab>(() => (TABS.some(([key]) => key === params.get('tab')) ? (params.get('tab') as Tab) : 'clinic'))
  // Backups are for the admin alone.
  const shown = (key: Tab) => key !== 'backups' || user?.role === 'admin'
  const groups = GROUPS.map(([name, parts]) => [name, parts.filter(([key]) => shown(key))] as const).filter(([, parts]) => parts.length > 0)
  // Each tab asks for its own list when it is opened; until that comes, its "nothing yet" line reads "Loading…".
  const loading = usePartLoading(tab)
  // The part open is kept in the address, so a refresh or Back comes back to it.
  useKeptInAddress({ tab: tab === 'clinic' ? '' : tab })
  // A part with wording not yet saved (the consent wording) asks before it is closed for another.
  const choose = (key: Tab) => {
    if (tab !== key) leaveThen(() => setTab(key))
  }

  return (
    <>
    <SetupTabs />
    <section className="card">
      <PageBar>
        <h1>Hospital setup</h1>
      </PageBar>
      <div className="setup-layout">
        <nav className="setup-nav" aria-label="Parts of setup">
          {groups.map(([name, parts]) => (
            <div key={name} className="setup-group">
              <span className="setup-group-name">{name}</span>
              {parts.map(([key, label]) => (
                <button key={key} type="button" className={tab === key ? 'active' : ''} aria-current={tab === key ? 'page' : undefined} onClick={() => choose(key)}>
                  {label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <label className="setup-pick field">
          <span className="field-label">Part of setup</span>
          <select value={tab} onChange={(e) => choose(e.target.value as Tab)}>
            {groups.map(([name, parts]) => (
              <optgroup key={name} label={name}>
                {parts.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      <div className={loading ? 'first-load' : undefined} aria-busy={loading}>
        {tab === 'clinic' && <ClinicDetails />}
        {tab === 'billing' && <BillingPrefs />}
        {tab === 'forms' && <FormDesigner />}
        {tab === 'wording' && <ConsentWordingSetup />}
        {tab === 'complaints' && <ComplaintListSetup />}
        {(tab === 'department' || tab === 'payer' || tab === 'vendor') && <AdminList key={tab} kind={tab} />}
        {(tab === 'by' || tab === 'to') && <ReferralDoctors key={tab} direction={tab} />}
        {tab === 'merge' && <MergePatients />}
        {tab === 'reading' && <ReadingSetup />}
        {tab === 'backups' && <Backups />}
      </div>
      </div>
    </section>
    </>
  )
}
