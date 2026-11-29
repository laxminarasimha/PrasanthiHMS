import { useEffect, useState, type FormEvent } from 'react'
import { api, fieldErrors, type FieldErrors } from '../api'
import { MEDICINE_CATEGORIES as CATEGORIES, MEDICINE_TYPES as TYPES } from '../pages/pharmacy/medicineChoices'
import type { Manufacturer, Stockist } from '../types'
import { SelectField, TextField } from './Field'
import { Popup } from './Popup'
import { PanelClose, SidePanel } from './SidePanel'

const VED = [{ value: 'V', label: 'Vital' }, { value: 'E', label: 'Essential' }, { value: 'D', label: 'Desirable' }]
const SDE = [{ value: 'S', label: 'Scarce' }, { value: 'D', label: 'Difficult to get' }, { value: 'E', label: 'Easy to get' }]
const FSN = [{ value: 'F', label: 'Fast moving' }, { value: 'S', label: 'Slow moving' }, { value: 'N', label: 'Non-moving' }]

const blank = { name: '', composition: '', type: 'Tablet', manufacturer: '', category: '', sub_category: '', ved: '', sde: '', fsn: '', hsn_code: '', gst_percent: '12', units_per_pack: '10', reorder_level: '0', desired_stock: '', preferred_stockist_id: '', is_active: true, is_scheduled: false, rack_no: '', box_no: '' }
type Form = typeof blank

/** What the form needs of a medicine: a row of the medicines list and the medicine's own page both have it. */
export type MedicineFacts = {
  id: number
  name: string
  composition?: string | null
  type: string | null
  manufacturer: string | null
  category: string | null
  sub_category?: string | null
  ved?: string | null
  sde?: string | null
  fsn?: string | null
  is_scheduled: boolean
  hsn_code: string | null
  gst_percent: number | null
  units_per_pack: number | null
  reorder_level: number | null
  desired_stock?: number | null
  preferred_stockist_id?: number | null
  is_active: boolean
  rack_no?: string | null
  box_no?: string | null
}

function toForm(m: MedicineFacts): Form {
  return {
    name: m.name, composition: m.composition ?? '', type: m.type ?? '', manufacturer: m.manufacturer ?? '', category: m.category ?? '', sub_category: m.sub_category ?? '', ved: m.ved ?? '', sde: m.sde ?? '', fsn: m.fsn ?? '', hsn_code: m.hsn_code ?? '',
    gst_percent: String(m.gst_percent ?? ''), units_per_pack: String(m.units_per_pack ?? ''), reorder_level: String(m.reorder_level ?? 0), desired_stock: m.desired_stock ? String(m.desired_stock) : '', preferred_stockist_id: m.preferred_stockist_id ? String(m.preferred_stockist_id) : '', is_active: m.is_active,
    is_scheduled: m.is_scheduled, rack_no: m.rack_no ?? '', box_no: m.box_no ?? '',
  }
}

type Props = {
  /** The medicine being changed, or null to add one. */
  medicine: MedicineFacts | null
  /** "panel" beside the medicines list; "popup" over the medicine's own page, which it then does not leave. */
  as: 'panel' | 'popup'
  /** Only those who run the pharmacy may change a medicine; anyone else sees its details without a Save. */
  canEdit: boolean
  onClose: () => void
  /** Saved: its name, and whether it was added rather than changed. */
  onSaved: (name: string, added: boolean) => void
  /** The lists the medicines page has already; the medicine's own page lets the form ask for them itself. */
  stockists?: Stockist[]
  manufacturers?: Manufacturer[]
  /** Compositions already written down, offered as the composition is typed. */
  compositions?: string[]
}

/** Everything about one medicine in the pharmacy's list: what it is, where it is kept, how it is ordered and taxed. */
export function MedicineForm({ medicine, as, canEdit, onClose, onSaved, stockists: givenStockists, manufacturers: givenManufacturers, compositions = [] }: Props) {
  const [form, setForm] = useState<Form>(() => (medicine ? toForm(medicine) : blank))
  const [errors, setErrors] = useState<FieldErrors>({})
  const [saving, setSaving] = useState(false)
  const [fetchedStockists, setStockists] = useState<Stockist[]>([])
  const [fetchedManufacturers, setManufacturers] = useState<Manufacturer[]>([])
  const asks = !givenStockists || !givenManufacturers
  useEffect(() => {
    if (!asks) return
    api.get<Stockist[]>('/pharmacy/stockists').then((res) => setStockists(res.data))
    api.get<Manufacturer[]>('/pharmacy/manufacturers').then((res) => setManufacturers(res.data))
  }, [asks])
  const stockists = givenStockists ?? fetchedStockists
  const manufacturers = givenManufacturers ?? fetchedManufacturers
  const set = (key: keyof Form) => (value: string) => setForm((f) => ({ ...f, [key]: value }))

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!canEdit) return
    setSaving(true)
    setErrors({})
    const payload = { ...form, ved: form.ved || null, sde: form.sde || null, fsn: form.fsn || null, desired_stock: form.desired_stock || null, preferred_stockist_id: form.preferred_stockist_id || null }
    try {
      const res = medicine ? await api.put<{ name: string }>(`/pharmacy/medicines/${medicine.id}`, payload) : await api.post<{ name: string }>('/pharmacy/medicines', payload)
      onSaved(res.data.name, !medicine)
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }

  const fields = (
    <fieldset disabled={!canEdit}>
      <div className="grid">
        <div className="span-2">
          <TextField label="Name and strength" required placeholder="Paracetamol 650mg Tablet" value={form.name} onChange={set('name')} error={errors.name} autoFocus />
        </div>
        <div className="span-2">
          <TextField label="What it contains (composition)" placeholder="Paracetamol 650 mg" list="form-compositions" value={form.composition} onChange={set('composition')} error={errors.composition} />
          <datalist id="form-compositions">
            {compositions.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <small className="muted">For a combination, put a plus between its drugs: “Paracetamol 325 mg + Aceclofenac 100 mg”. Each drug is linked, so a search for one finds it alone and in combinations.</small>
        </div>
        <SelectField
          label="Dosage form"
          value={form.type}
          onChange={set('type')}
          // A form typed some other way in the past is still shown as it is, never silently as nothing.
          options={form.type && !TYPES.some((t) => t.value === form.type) ? [{ value: form.type, label: form.type }, ...TYPES] : TYPES}
          placeholder="Not set"
          error={errors.type}
        />
        <label className="field">
          <span className="field-label">Manufacturer</span>
          <input list="manufacturer-names" value={form.manufacturer} onChange={(e) => set('manufacturer')(e.target.value)} />
          <datalist id="manufacturer-names">
            {manufacturers.map((m) => (
              <option key={m.id} value={m.name} />
            ))}
          </datalist>
        </label>
        <label className="field">
          <span className="field-label">Category</span>
          <input list="medicine-categories" placeholder="Choose or type" value={form.category} onChange={(e) => set('category')(e.target.value)} />
          <datalist id="medicine-categories">
            {CATEGORIES.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
        <TextField label="Sub category" placeholder="e.g. Antibiotic" value={form.sub_category} onChange={set('sub_category')} error={errors.sub_category} />
        <SelectField label="How vital (VED)" value={form.ved} onChange={set('ved')} options={VED} placeholder="Not set" error={errors.ved} />
        <SelectField label="How easy to get (SDE)" value={form.sde} onChange={set('sde')} options={SDE} placeholder="Not set" error={errors.sde} />
        <SelectField label="How fast it sells (FSN)" value={form.fsn} onChange={set('fsn')} options={FSN} placeholder="Not set" error={errors.fsn} />
        <TextField label="HSN code" value={form.hsn_code} onChange={set('hsn_code')} error={errors.hsn_code} />
        <TextField label="Kept in rack" value={form.rack_no} onChange={set('rack_no')} error={errors.rack_no} maxLength={30} placeholder="for example: A, or Fridge" />
        <TextField label="Box on that rack" value={form.box_no} onChange={set('box_no')} error={errors.box_no} maxLength={30} placeholder="for example: 3" />
        <TextField label="Units per pack" required type="number" min={1} value={form.units_per_pack} onChange={set('units_per_pack')} error={errors.units_per_pack} />
        <TextField label="GST %" required type="number" min={0} step="0.01" value={form.gst_percent} onChange={set('gst_percent')} error={errors.gst_percent} />
        <TextField label="Minimum on the shelf (units)" type="number" min={0} value={form.reorder_level} onChange={set('reorder_level')} error={errors.reorder_level} />
        <TextField label="When ordering, fill up to (units)" type="number" min={0} value={form.desired_stock} onChange={set('desired_stock')} error={errors.desired_stock} />
        <label className="field">
          <span className="field-label">Usual supplier</span>
          <select value={form.preferred_stockist_id} onChange={(e) => set('preferred_stockist_id')(e.target.value)}>
            <option value="">The one it was last bought from</option>
            {stockists.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="check span-2">
          <input type="checkbox" checked={form.is_scheduled} onChange={(e) => setForm((f) => ({ ...f, is_scheduled: e.target.checked }))} />
          Scheduled drug (sold only on prescription; listed in the schedule drug report)
        </label>
        {medicine && (
          <label className="check span-2">
            <input type="checkbox" checked={form.is_active} onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))} />
            Active (untick to hide it from billing)
          </label>
        )}
      </div>
    </fieldset>
  )
  const button = canEdit && (
    <button className="btn primary" disabled={saving}>
      {saving ? 'Saving…' : 'Save'}
    </button>
  )

  if (as === 'popup') {
    return (
      <Popup title={medicine ? (canEdit ? 'Edit medicine' : 'Medicine details') : 'Add medicine'} sub={medicine?.name} size="wide" onClose={onClose} onSubmit={save} foot={button || undefined}>
        {fields}
        {errors._ && <p className="form-error">{errors._}</p>}
      </Popup>
    )
  }
  return (
    <SidePanel as="form" className="card panel" onSubmit={save} noValidate onClose={onClose}>
      <div className="panel-head">
        <h2>{medicine ? 'Edit medicine' : 'Add medicine'}</h2>
        <PanelClose />
      </div>
      {fields}
      {errors._ && <p className="form-error">{errors._}</p>}
      {button && <div className="panel-foot">{button}</div>}
    </SidePanel>
  )
}
