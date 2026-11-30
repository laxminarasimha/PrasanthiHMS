import { useState, type FormEvent } from 'react'
import { api, fieldErrors, type FieldErrors } from '../api'
import { AGE_UNITS, TITLES } from '../format'
import type { Patient } from '../types'
import { SelectField, TextField } from './Field'
import { PatientParticulars } from './PatientParticulars'
import { Popup } from './Popup'
import { ReferredBy } from './ReferredBy'
import { SameMobile } from './SameMobile'
import { PanelClose, SidePanel } from './SidePanel'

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

type Props = {
  /** The patient whose details are changed, or "new" to register someone. */
  patient: Patient | 'new'
  /**
   * "panel" beside the patient list, where registering is done while reading the list; "popup" over a patient's own
   * page, so changing their details does not take the person away from that page.
   *
   * "part" draws the form alone, with its Save button: inside the patient's window, where the details are changed in
   * place under the Profile tab.
   */
  as: 'panel' | 'popup' | 'part'
  onClose: () => void
  onSaved: (patient: Patient) => void
  /** While registering, the mobile number turns out to be on file already: open that patient instead. */
  onUseExisting?: (patient: Patient) => void
}

/** A patient's details: registering someone new, or changing what is on file for someone already registered. */
export function PatientDetailsForm({ patient, as, onClose, onSaved, onUseExisting }: Props) {
  const isNew = patient === 'new'
  const [form, setForm] = useState<Form>(() => (isNew ? blank : toForm(patient)))
  const [errors, setErrors] = useState<FieldErrors>({})
  const [saving, setSaving] = useState(false)
  const set = (key: keyof Form) => (value: string) => setForm((f) => ({ ...f, [key]: value }))

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    const payload = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === '' ? null : v]))
    try {
      const res = isNew ? await api.post<Patient>('/patients', payload) : await api.put<Patient>(`/patients/${patient.id}`, payload)
      onSaved(res.data)
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }

  const title = isNew ? 'Register patient' : patient.is_temporary ? 'Complete registration' : 'Edit patient'
  const button = (
    <button className="btn primary" disabled={saving}>
      {saving ? 'Saving…' : isNew ? 'Register patient' : 'Save changes'}
    </button>
  )
  const fields = (
    <>
      <div className="grid">
        <SelectField label="Title" value={form.title} onChange={set('title')} options={TITLES.map((t) => ({ value: t, label: t }))} placeholder="None" error={errors.title} />
        <TextField label="Name" required value={form.name} onChange={set('name')} error={errors.name} autoFocus />
        <SelectField label="Gender" required value={form.gender} onChange={set('gender')} options={GENDERS} placeholder="Select" error={errors.gender} />
        <TextField label="Age" required type="number" min={0} max={130} value={form.age} onChange={set('age')} error={errors.age} />
        <SelectField label="Age in" value={form.age_unit} onChange={set('age_unit')} options={AGE_UNITS} error={errors.age_unit} />
        <TextField label="or Date of birth" type="date" value={form.date_of_birth} onChange={set('date_of_birth')} error={errors.date_of_birth} />
        <TextField label="Mobile" required inputMode="numeric" maxLength={10} value={form.mobile} onChange={set('mobile')} error={errors.mobile} />
        <SameMobile mobile={form.mobile} exceptId={isNew ? undefined : patient.id} onUse={isNew ? onUseExisting : undefined} />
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
    </>
  )

  if (as === 'part') {
    return (
      <form className="details-part" onSubmit={save} noValidate>
        {fields}
        <div className="panel-foot row end">{button}</div>
      </form>
    )
  }
  if (as === 'popup') {
    return (
      <Popup title={title} sub={isNew ? undefined : `${patient.name} · ${patient.uhid}`} size="wide" onClose={onClose} onSubmit={save} foot={button}>
        {fields}
      </Popup>
    )
  }
  return (
    <SidePanel as="form" className="card panel" onSubmit={save} noValidate onClose={onClose}>
      <div className="panel-head">
        <h2>{isNew ? 'Register patient' : `Edit patient · ${patient.uhid}`}</h2>
        <PanelClose />
      </div>
      {fields}
      <div className="panel-foot">{button}</div>
    </SidePanel>
  )
}
