import { MEDICINE_CATEGORIES } from './medicineChoices'
import { PageBar } from '../../components/PageBar'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useLoadOnChange } from '../../loading'
import { api, fieldErrors, type FieldErrors } from '../../api'
import { useAuth } from '../../auth'
import { TextField } from '../../components/Field'
import { Link, useSearchParams } from 'react-router-dom'
import { MedicineOptions } from '../../components/MedicineOptions'
import { PharmacyTabs } from '../../components/PharmacyTabs'
import { MedicineForm } from '../../components/MedicineForm'
import { downloadCsv, placeLabel, rupees, today } from '../../format'
import type { Manufacturer, Medicine, Stockist } from '../../types'
import { PanelClose, SidePanel } from '../../components/SidePanel'

// The dosage forms offered. The three joined ones are how the medicine list first loaded names them, so a medicine filed that way shows its form here instead of a blank.
const CATEGORIES = MEDICINE_CATEGORIES
const VED = [{ value: 'V', label: 'Vital' }, { value: 'E', label: 'Essential' }, { value: 'D', label: 'Desirable' }]
const SDE = [{ value: 'S', label: 'Scarce' }, { value: 'D', label: 'Difficult to get' }, { value: 'E', label: 'Easy to get' }]
const FSN = [{ value: 'F', label: 'Fast moving' }, { value: 'S', label: 'Slow moving' }, { value: 'N', label: 'Non-moving' }]
const classLabel = (list: { value: string; label: string }[], value?: string | null) => list.find((o) => o.value === value)?.label

const blankStockist = { name: '', phone: '', email: '', gstin: '', address: '', lead_days: '2', credit_days: '0' }

type Editing = { kind: 'medicine' | 'stockist' | 'manufacturer'; id: number | null } | null

export function PharmacyMedicines() {
  const { user } = useAuth()
  const canEdit = Boolean(user?.can_run_pharmacy)
  const [medicines, setMedicines] = useState<Medicine[]>([])
  const [stockists, setStockists] = useState<Stockist[]>([])
  const [manufacturers, setManufacturers] = useState<Manufacturer[]>([])
  const [manufacturerName, setManufacturerName] = useState('')
  // From a medicine's own page, "Edit" brings its name in the address and opens it here.
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '')
  const [filter, setFilter] = useState({ category: '', ved: '', sde: '', fsn: '' })
  const [editing, setEditing] = useState<Editing>(null)
  // The medicine being changed (or null while adding one), shown in its own form beside the list.
  const [current, setCurrent] = useState<Medicine | null>(null)
  const [stockist, setStockist] = useState(blankStockist)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  // Two ways of looking at the same list: every medicine in a table, or brands grouped by what they contain.
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'options' ? 'options' : 'list'

  const load = useCallback(() => {
    api.get<Medicine[]>('/pharmacy/medicines', { params: { all: 1, q: query.trim() || undefined, category: filter.category || undefined, ved: filter.ved || undefined, sde: filter.sde || undefined, fsn: filter.fsn || undefined } }).then((res) => setMedicines(res.data))
  }, [query, filter])

  const editAsked = params.get('edit')
  useEffect(() => {
    const asked = editAsked ? medicines.find((m) => String(m.id) === editAsked) : undefined
    if (!asked) return
    openMedicine(asked)
    setParams({}, { replace: true })
    // Opened once, when the list holding it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editAsked, medicines])

  // At once when the screen opens; after a short pause when a search or filter changes.
  useLoadOnChange(load)

  const loadStockists = useCallback(() => {
    api.get<Stockist[]>('/pharmacy/stockists').then((res) => setStockists(res.data))
    api.get<Manufacturer[]>('/pharmacy/manufacturers').then((res) => setManufacturers(res.data))
  }, [])
  useEffect(loadStockists, [loadStockists])

  const openMedicine = (m: Medicine | null) => {
    setEditing({ kind: 'medicine', id: m?.id ?? null })
    setCurrent(m)
    setNotice('')
  }

  const openStockist = (s: Stockist | null) => {
    setEditing({ kind: 'stockist', id: s?.id ?? null })
    setErrors({})
    setNotice('')
    setStockist(s ? { name: s.name, phone: s.phone ?? '', email: s.email ?? '', gstin: s.gstin ?? '', address: s.address ?? '', lead_days: String(s.lead_days ?? 2), credit_days: String(s.credit_days ?? 0) } : blankStockist)
  }

  const openManufacturer = (m: Manufacturer | null) => {
    setEditing({ kind: 'manufacturer', id: m?.id ?? null })
    setErrors({})
    setNotice('')
    setManufacturerName(m?.name ?? '')
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!editing) return
    setSaving(true)
    setErrors({})
    // A medicine is saved by its own form (MedicineForm); this one keeps stockists and manufacturers.
    if (editing.kind === 'medicine') return
    const base = { stockist: '/pharmacy/stockists', manufacturer: '/pharmacy/manufacturers' }[editing.kind]
    const payload = editing.kind === 'stockist' ? stockist : { name: manufacturerName }
    try {
      const res = editing.id ? await api.put<{ name: string }>(`${base}/${editing.id}`, payload) : await api.post<{ name: string }>(base, payload)
      setNotice(`${res.data.name} was ${editing.id ? 'updated' : 'added'}.`)
      setEditing(null)
      load()
      loadStockists()
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }

  const setS = (key: keyof typeof blankStockist) => (value: string) => setStockist((f) => ({ ...f, [key]: value }))

  return (
    <>
      <PharmacyTabs />
      <div className="tabs" role="group" aria-label="How to look at the medicines">
        <button className={view === 'list' ? 'active' : ''} onClick={() => setParams({})}>
          Medicines list
        </button>
        <button className={view === 'options' ? 'active' : ''} onClick={() => setParams({ view: 'options' })}>
          Options to order
        </button>
      </div>
      {view === 'options' && (
        <MedicineOptions
          canEdit={canEdit}
          startWith={params.get('show') === 'out' ? 'out' : undefined}
          onOpen={(name) => {
            setQuery(name)
            setParams({})
          }}
        />
      )}
      <div className="split" hidden={view === 'options'}>
        <div className="stack grow">
          <section className="card">
            <PageBar>
              <h1>Medicines</h1>
              <input className="search" type="search" placeholder="Filter by name, composition or manufacturer" value={query} onChange={(e) => setQuery(e.target.value)} />
              <select className="narrow" value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })} aria-label="Category">
                <option value="">Any category</option>
                {CATEGORIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
              {([['ved', VED, 'VED'], ['sde', SDE, 'SDE'], ['fsn', FSN, 'FSN']] as const).map(([key, list, name]) => (
                <select key={key} className="narrow" value={filter[key]} onChange={(e) => setFilter({ ...filter, [key]: e.target.value })} aria-label={`${name} class`}>
                  <option value="">Any {name}</option>
                  {list.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ))}
              {canEdit && (
                <button className="btn primary" onClick={() => openMedicine(null)}>
                  + New medicine
                </button>
              )}
            </PageBar>
            {notice && <p className="notice">{notice}</p>}
            <div className="table-wrap">
              <table className={`fit-table ${editing ? 'beside-panel' : ''}`}>
                <thead>
                  <tr>
                    <th>Medicine</th>
                    <th>Dosage form</th>
                    <th className="when-roomy">Manufacturer</th>
                    <th>Category and class</th>
                    <th className="num">Per pack</th>
                    <th className="num when-roomy">GST %</th>
                    <th className="num">In stock</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {medicines.map((m) => (
                    <tr key={m.id} onClick={() => openMedicine(m)} className={editing?.kind === 'medicine' && editing.id === m.id ? 'selected' : ''}>
                      <td className="fit-wrap">
                        <strong>{m.name}</strong> {m.is_scheduled && <span className="pill status-ongoing">Scheduled</span>}
                        {m.composition && <small className="muted block">{m.composition}</small>}
                        <Link className="link small block" to={`/pharmacy/medicines/${m.id}`} onClick={(e) => e.stopPropagation()}>
                          Stock, suppliers and sales
                        </Link>
                        <Link className="link small block" to={`/pharmacy/national-list?medicine=${m.id}`} onClick={(e) => e.stopPropagation()}>
                          {m.ref_brand_code || m.ref_generic_code ? 'On the national drug list' : 'Link to the national drug list'}
                        </Link>
                        {placeLabel(m.rack_no, m.box_no) && <small className="shelf-place block">{placeLabel(m.rack_no, m.box_no)}</small>}
                      </td>
                      <td className="wrap">{m.type ?? '—'}</td>
                      <td className="wrap when-roomy">{m.manufacturer ?? '—'}</td>
                      <td className="wrap">
                        {m.category ?? '—'}
                        {m.sub_category ? ` · ${m.sub_category}` : ''}
                        {(m.ved || m.sde || m.fsn) && <small className="muted block">{[classLabel(VED, m.ved), classLabel(SDE, m.sde), classLabel(FSN, m.fsn)].filter(Boolean).join(' · ')}</small>}
                      </td>
                      <td className="num">{m.units_per_pack}</td>
                      <td className="num when-roomy">{m.gst_percent}</td>
                      <td className="num">
                        {m.units_in_stock}{' '}
                        {m.is_active && m.units_in_stock <= m.reorder_level && <span className="pill off">{m.units_in_stock === 0 ? 'Out of stock' : 'Low'}</span>}
                      </td>
                      <td>
                        <span className={m.is_active ? 'pill ok' : 'pill off'}>{m.is_active ? 'Active' : 'Hidden'}</span>
                      </td>
                    </tr>
                  ))}
                  {medicines.length === 0 && (
                    <tr className="empty">
                      <td colSpan={8}>No medicines found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <PageBar>
              <h1>Stockists</h1>
              <span className="muted grow">
                We owe in all: <strong className={`loads ${stockists.some((s) => (s.balance ?? 0) > 0) ? 'due' : ''}`}>{rupees(stockists.reduce((sum, s) => sum + Math.max(0, s.balance ?? 0), 0))}</strong>
              </span>
              <button
                className="btn ghost"
                disabled={stockists.length === 0}
                onClick={() => downloadCsv(`stockists-${today()}.csv`, ['Name', 'Phone', 'Email', 'GSTIN', 'Address', 'Invoices', 'Billed', 'Paid', 'Returned', 'We owe'], stockists.map((s) => [s.name, s.phone, s.email, s.gstin, s.address, s.invoices ?? 0, s.billed ?? 0, s.paid ?? 0, s.returned ?? 0, s.balance ?? 0]))}
              >
                Export
              </button>
              {canEdit && (
                <button className="btn ghost" onClick={() => openStockist(null)}>
                  + New stockist
                </button>
              )}
            </PageBar>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Phone and email</th>
                    <th>GSTIN</th>
                    <th className="num">Invoices</th>
                    <th className="num">Billed</th>
                    <th className="num">Paid</th>
                    <th className="num">Returned</th>
                    <th className="num">We owe</th>
                  </tr>
                </thead>
                <tbody>
                  {stockists.map((s) => (
                    <tr key={s.id} onClick={() => openStockist(s)} className={editing?.kind === 'stockist' && editing.id === s.id ? 'selected' : ''}>
                      <td className="fit-wrap">
                        <strong>{s.name}</strong>
                        <Link className="link small block" to={`/pharmacy/stockists/${s.id}`} onClick={(e) => e.stopPropagation()}>
                          All bills from this stockist
                        </Link>
                      </td>
                      <td className="mono">
                        {s.phone ?? '—'}
                        {s.email && <small className="muted block">{s.email}</small>}
                      </td>
                      <td className="mono">{s.gstin ?? '—'}</td>
                      <td className="num">{s.invoices ?? 0}</td>
                      <td className="num">{rupees(s.billed ?? 0)}</td>
                      <td className="num">{rupees(s.paid ?? 0)}</td>
                      <td className="num">{s.returned ? rupees(s.returned) : '—'}</td>
                      <td className={`num ${(s.balance ?? 0) > 0 ? 'due' : 'settled'}`}>{rupees(s.balance ?? 0)}</td>
                    </tr>
                  ))}
                  {stockists.length === 0 && (
                    <tr className="empty">
                      <td colSpan={8}>No stockists yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <PageBar>
              <h1 className="grow">Manufacturers</h1>
              {canEdit && (
                <button className="btn ghost" onClick={() => openManufacturer(null)}>
                  + New manufacturer
                </button>
              )}
            </PageBar>
            <div className="chips">
              {manufacturers.map((m) => (
                <button key={m.id} className={`chip ${editing?.kind === 'manufacturer' && editing.id === m.id ? 'absent' : ''}`} onClick={() => openManufacturer(m)}>
                  {m.name}
                </button>
              ))}
              {manufacturers.length === 0 && <span className="muted when-loaded">Manufacturers are added here, or automatically when you type one on a medicine.</span>}
            </div>
          </section>
        </div>

        {editing?.kind === 'medicine' && (
          <MedicineForm
            key={editing.id ?? 'new'}
            medicine={current}
            as="panel"
            canEdit={canEdit}
            stockists={stockists}
            manufacturers={manufacturers}
            compositions={[...new Set(medicines.map((m) => m.composition ?? '').filter(Boolean))]}
            onClose={() => setEditing(null)}
            onSaved={(name, added) => {
              setNotice(`${name} was ${added ? 'added' : 'updated'}.`)
              setEditing(null)
              load()
              loadStockists()
            }}
          />
        )}
        {editing && editing.kind !== 'medicine' && (
          <SidePanel as="form" className="card panel" onSubmit={save} noValidate onClose={() => setEditing(null)}>
            <div className="panel-head">
              <h2>
                {editing.id ? 'Edit' : 'Add'} {editing.kind}
              </h2>
              <PanelClose />
            </div>
            <fieldset disabled={!canEdit}>
              {editing.kind === 'manufacturer' ? (
                <>
                  <TextField label="Manufacturer name" required value={manufacturerName} onChange={setManufacturerName} error={errors.name} autoFocus />
                  {editing.id && <p className="muted small">Renaming also updates every medicine that carries the old name.</p>}
                </>
              ) : (
                <div className="grid">
                  <div className="span-2">
                    <TextField label="Stockist name" required value={stockist.name} onChange={setS('name')} error={errors.name} autoFocus />
                  </div>
                  <TextField label="Phone" inputMode="tel" value={stockist.phone} onChange={setS('phone')} error={errors.phone} />
                  <TextField label="GSTIN" value={stockist.gstin} onChange={setS('gstin')} error={errors.gstin} />
                  <div className="span-2">
                    <TextField label="Email" type="email" value={stockist.email} onChange={setS('email')} error={errors.email} />
                  </div>
                  <div className="span-2">
                    <TextField label="Address" value={stockist.address} onChange={setS('address')} error={errors.address} />
                  </div>
                  <TextField label="Days to deliver an order" type="number" min={0} value={stockist.lead_days} onChange={setS('lead_days')} error={errors.lead_days} />
                  <TextField label="Days of credit to pay a bill" type="number" min={0} value={stockist.credit_days} onChange={setS('credit_days')} error={errors.credit_days} />
                </div>
              )}
            </fieldset>
            {errors._ && <p className="form-error">{errors._}</p>}
            {canEdit && (
              <div className="panel-foot">
                <button className="btn primary" disabled={saving}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            )}
          </SidePanel>
        )}
      </div>
    </>
  )
}
