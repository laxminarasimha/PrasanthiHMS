import { DayStepper } from '../components/DayStepper'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLoadOnChange } from '../loading'
import { api, fieldErrors, shownOnScreen } from '../api'
import { leaveThen } from '../unsaved'
import { useAuth } from '../auth'
import { BillPanel } from '../components/BillPanel'
import { LabDay } from '../components/LabDay'
import { LabOrderForm } from '../components/LabOrderForm'
import { LabResults } from '../components/LabResults'
import { LabTabs } from '../components/LabTabs'
import { clock, longDate, rupees, settlement, STAGE_CLASS, STAGE_LABEL, today } from '../format'
import { earliestStep, STEP_CLASS, STEP_LABEL, stepOf, STEPS, type Step } from './labSteps'
import type { LabCatalogueTest, LabOrder, LabPackage, LabSettings, Patient, Service } from '../types'
import { LabTestPrint } from '../components/LabTestPrint'
import { testLabel } from '../labName'
import { useSearchParams } from 'react-router-dom'
import { dayIn, useKeptInAddress } from '../rangeInAddress'
import { PatientLink } from '../components/PatientLink'
import { useListCards } from '../listCards'
import { useFreshness } from '../freshness'
import { usePhone } from '../phone'
import { Icon, type IconName } from '../components/Icon'
import { FreshnessNote } from '../components/FreshnessNote'

/** `day` is the window with all of one patient's orders of a day; its key names the patient and the day. */
type Panel = { kind: 'new' } | { kind: 'results'; orderId: number } | { kind: 'bill'; billId: number } | { kind: 'day'; key: string } | null

/** Thirty days back: where "Find reports" starts from. */
const monthAgo = () => {
  const d = new Date()
  d.setDate(d.getDate() - 30)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
/** The sign of each step in the bar: the sample tube, the pen that types results, the tick of approval, the printer. */
const STEP_ICON: Record<Step, IconName> = { collect: 'flask', report: 'edit', approve: 'check', ready: 'print' }
const minutesBetween = (from: string, to: number) => Math.max(0, Math.round((to - new Date(from.replace(' ', 'T')).getTime()) / 60000))
const span = (minutes: number) => (minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.floor(minutes / 1440)} d ${Math.floor((minutes % 1440) / 60)} h`)

export function Lab() {
  // Narrow (a phone, a tablet, or beside an open panel), each patient's orders are a card instead of a squeezed row.
  const [listBox, cards] = useListCards()
  const { user } = useAuth()
  const canRun = Boolean(user?.can_run_lab)
  // The day, search and step open as the address has them, so Back from a patient and a refresh keep the view.
  const [params] = useSearchParams()
  const [date, setDate] = useState(() => dayIn(params) ?? today())
  const [query, setQuery] = useState(() => params.get('q') ?? '')
  // Opened for one patient (?patient=<id>, from the front desk or the patient's page): only their orders, on every day,
  // under a banner naming them. A patient who cannot be found shows a way back, never the whole lab's list instead.
  const [patientId, setPatientId] = useState(() => Number(params.get('patient')) || null)
  // What was found for which patient: null where no such patient exists.
  const [found, setFound] = useState<{ id: number; patient: Patient | null } | null>(null)
  useEffect(() => {
    if (!patientId) return
    api
      .get<Patient>(`/patients/${patientId}`)
      .then((res) => setFound({ id: patientId, patient: res.data }))
      .catch(() => setFound({ id: patientId, patient: null }))
  }, [patientId])
  const forPatient = patientId && found?.id === patientId ? found.patient : null
  const patientMissing = Boolean(patientId) && found?.id === patientId && found.patient === null
  const [orders, setOrders] = useState<LabOrder[] | null>(null)
  const [tests, setTests] = useState<LabCatalogueTest[]>([])
  const [services, setServices] = useState<Service[]>([])
  const [packages, setPackages] = useState<LabPackage[]>([])
  const [settings, setSettings] = useState<LabSettings | null>(null)
  const approval = Boolean(settings?.approval_required)
  const [step, setStep] = useState<Step | ''>(() => ((STEPS as string[]).indexOf(params.get('step') ?? '') >= 0 ? (params.get('step') as Step) : ''))
  // Opened from an order number elsewhere (/lab?open=ID): that order's results, once.
  const [panel, setPanel] = useState<Panel>(() => {
    const asked = Number(new URLSearchParams(window.location.search).get('open'))
    return asked > 0 ? { kind: 'results', orderId: asked } : null
  })
  const [notice, setNotice] = useState('')
  // "open" is asked once and then taken out of the address, so a refresh does not open the order again.
  const [busy, setBusy] = useState(0)
  // The time the list was last fetched: waiting times are counted up to it.
  const [asOf, setAsOf] = useState(0)
  const searchBox = useRef<HTMLInputElement>(null)
  const phone = usePhone()

  const searching = !patientId && query.trim().length >= 2
  // Find reports: every order between two days (the owner, 2026-12-03), narrowed by the search box when something is typed.
  const [range, setRange] = useState<{ from: string; to: string } | null>(() => {
    const [from, to] = [dayIn(params, 'from'), dayIn(params, 'to')]
    return from && to && from <= to ? { from, to } : null
  })
  const between = !patientId && range && range.from <= range.to ? range : null
  const [from, to] = [between?.from ?? '', between?.to ?? '']
  // Orders of more than one day are on the list: each says its day, and none counts a waiting time.
  useKeptInAddress({ open: '', patient: patientId ? String(patientId) : '', day: date === today() ? '' : date, q: query, step, from: between?.from ?? '', to: between?.to ?? '' })
  const manyDays = searching || Boolean(between)
  // Only the tests of one section of the lab (Haematology, Biochemistry…), for the person working that bench.
  const [department, setDepartment] = useState('')
  // How current the list is, for the patient, search or day chosen: a failed load says so over the list.
  const fresh = useFreshness(patientId ? `patient ${patientId}` : between ? `from ${between.from} to ${between.to} ${searching ? query.trim() : ''}` : searching ? `search ${query.trim()}` : `day ${date}`)
  const { track } = fresh

  const load = useCallback(() => {
    // Nothing is asked for a patient who could not be found: the lab's list is not shown in their place.
    if (patientMissing) return
    void track(
      api.get<LabOrder[]>('/lab/orders', { params: patientId ? { patient_id: patientId, list: 1 } : from ? { from, to, ...(searching ? { q: query.trim() } : {}) } : searching ? { q: query.trim() } : { date }, ...shownOnScreen }).then((res) => {
        setOrders(res.data)
        setAsOf(Date.now())
      }),
    )
  }, [date, query, searching, patientId, patientMissing, track, from, to])

  // At once when the screen opens; after a short pause when the day or the search changes.
  useLoadOnChange(load)
  useEffect(() => {
    // Keep in step with the front desk and the doctors, who add orders from their own screens.
    const refresh = setInterval(load, 60000)
    return () => clearInterval(refresh)
  }, [load])

  useEffect(() => {
    api.get<LabCatalogueTest[]>('/lab/tests').then((res) => setTests(res.data))
    api.get<LabPackage[]>('/lab/packages').then((res) => setPackages(res.data))
    api.get<Service[]>('/services').then((res) => setServices(res.data))
    api.get<LabSettings>('/lab/settings').then((res) => setSettings(res.data))
  }, [])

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

  // One patient, one row: everything ordered for a patient on a day is worked on together, as on the front desk.
  const byPatient = new Map<string, LabOrder[]>()
  const inDepartment = (order: LabOrder) => !department || order.items.some((item) => (item.department ?? '').trim().toLowerCase() === department.toLowerCase())
  const departments = [...new Set([...(settings?.departments ?? []), ...(orders ?? []).flatMap((o) => o.items.map((item) => (item.department ?? '').trim()))].filter(Boolean))]
  for (const order of (orders ?? []).filter(inDepartment)) {
    const key = `${order.patient.id}-${order.ordered_at.slice(0, 10)}`
    byPatient.set(key, [...(byPatient.get(key) ?? []), order])
  }
  const rows = [...byPatient.entries()].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => a.ordered_at.localeCompare(b.ordered_at) || a.id - b.id)
    const each = sorted.map((order) => stepOf(order, approval))
    return { key, orders: sorted, each, step: earliestStep(each) }
  })
  // A patient is listed under every step one of their orders is waiting at.
  const counts = Object.fromEntries(STEPS.map((s) => [s, rows.filter((r) => r.each.includes(s)).length])) as Record<Step, number>
  const shown = step ? rows.filter((r) => r.each.includes(step)) : rows
  const steps = STEPS.filter((s) => s !== 'approve' || approval || counts.approve > 0)
  // The tabs count patients, because that is how the list is grouped. This line says what that stands for.
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
  const workload = orders && rows.length > 0 ? [count(rows.length, 'patient'), count(orders.length, 'order'), count(orders.reduce((n, o) => n + o.items.length, 0), 'test')].join(' · ') : ''
  const dayOrders = panel?.kind === 'day' ? rows.find((r) => r.key === panel.key)?.orders : undefined

  /** The sample for every test the patient is waiting to give, in one tap from the list. */
  const collect = async (waiting: LabOrder[]) => {
    setBusy(waiting[0].id)
    setNotice('')
    try {
      for (const order of waiting) await api.put(`/lab/orders/${order.id}/collect`, { all: true })
      setNotice(`Sample collected for ${waiting[0].patient.name} (${waiting.map((o) => o.order_no).join(', ')}).`)
      load()
    } catch (err) {
      setNotice(Object.values(fieldErrors(err))[0] ?? 'Could not save. Please try again.')
    } finally {
      setBusy(0)
    }
  }

  // The pieces of the page's own bar. On a computer they stand in the second bar under the top bar (the owner,
  // 2026-12-03: as on the front desk and the doctor's queue), and the card under it is all orders; on a phone they stay
  // at the head of the card.
  const dayPicker = !patientId && (
    <>
      {between ? (
        <span className="lab-range" role="group" aria-label="Reports between two days">
          <input type="date" value={between.from} max={between.to} onChange={(e) => e.target.value && setRange({ from: e.target.value, to: between.to })} aria-label="From" />
          <span className="muted">to</span>
          <input type="date" value={between.to} min={between.from} max={today()} onChange={(e) => e.target.value && setRange({ from: between.from, to: e.target.value })} aria-label="To" />
        </span>
      ) : (
        <DayStepper value={date} onChange={setDate} disabled={searching} />
      )}
      <button type="button" className={`btn ghost small-btn${between ? ' on' : ''}`} aria-pressed={Boolean(between)} onClick={() => setRange(between ? null : { from: date < today() ? date : monthAgo(), to: today() })} title={between ? 'One day: back to the list of a single day' : 'Find reports between two days; type a patient or an order number to narrow them'} aria-label={between ? 'One day' : 'Find reports'}>
        {phone ? (between ? 'One day' : 'Find reports') : <Icon name="calendar" size={16} />}
      </button>
    </>
  )
  const departmentPicker = departments.length > 1 && (
    <select className="narrow" value={department} onChange={(e) => setDepartment(e.target.value)} aria-label="Department" title="Only the patients with a test of this section of the lab">
      <option value="">All departments</option>
      {departments.map((d) => (
        <option key={d} value={d}>
          {d}
        </option>
      ))}
    </select>
  )
  const searchInput = !patientId && (
    <input ref={searchBox} className={phone ? 'search' : 'bar-search'} type="search" placeholder={phone ? 'Patient, mobile, ID or order no.' : 'Patient or order no.'} aria-label="Find a lab order" title="Patient, mobile, ID or order number: finds lab orders on every date. Press / to come back to this box." value={query} onChange={(e) => setQuery(e.target.value)} />
  )
  const stepTabs = (
    // In the bar a step is its sign and its count, as the front desk's statuses are (the owner, 2026-12-03: the bar was
    // so long it took two rows); its name is the hint and what a screen reader says. On a phone the names stay.
    <div className={`tabs flush${phone ? '' : ' status-icons'}`} role="group" aria-label="What the order is waiting for">
      <button className={`st-all${step === '' ? ' active' : ''}`} onClick={() => setStep('')} title={`All: ${rows.length}`} aria-label={`All: ${rows.length}`} aria-pressed={step === ''}>
        {phone ? 'All' : <Icon name="list" size={16} />} <span>{rows.length}</span>
      </button>
      {steps.map((s) => (
        <button key={s} className={`lab-st-${s}${step === s ? ' active' : ''}`} onClick={() => setStep(s)} title={`${STEP_LABEL[s]}: ${counts[s]}`} aria-label={`${STEP_LABEL[s]}: ${counts[s]}`} aria-pressed={step === s}>
          {phone ? STEP_LABEL[s] : <Icon name={STEP_ICON[s]} size={16} />} <span>{counts[s]}</span>
        </button>
      ))}
    </div>
  )
  const tally = workload && (
    <span className="muted small workload" title="Each row is one patient; a patient can have several orders, and an order several tests">
      {workload}
    </span>
  )
  const newOrder = (
    <button
      className={phone ? 'btn primary' : 'btn primary bar-add'}
      title="New lab order"
      aria-label="New lab order"
      onClick={() => {
        setNotice('')
        setPanel({ kind: 'new' })
      }}
    >
      {phone ? '+ New lab order' : <Icon name="plus" size={18} />}
    </button>
  )

  return (
    <>
    <LabTabs />
    {!phone && !patientMissing && (
      <div className={`page-bar lab-bar no-print${between ? ' ranging' : ''}`}>
        {dayPicker}
        {searchInput}
        {departmentPicker}
        {stepTabs}
        {tally}
        <span className="page-tools">{newOrder}</span>
      </div>
    )}
    <div className="split">
      {/* The results and a patient's day open as windows over the list; only a bill or a new order stands beside it. */}
      <section className={`card lab-list ${panel && panel.kind !== 'day' && panel.kind !== 'results' ? 'beside-panel' : ''}`}>
        {patientId ? (
          <div className="context-banner" role="region" aria-label="The patient this list is for">
            <div>
              <span className="context-banner-label">Lab orders for</span>
              {forPatient ? (
                <strong>
                  <PatientLink id={forPatient.id}>{forPatient.name}</PatientLink>{' '}
                  <span className="muted">
                    · {forPatient.uhid} · {forPatient.age_label} / {forPatient.gender.charAt(0).toUpperCase()}
                  </span>
                </strong>
              ) : (
                <strong className="muted">{patientMissing ? 'Patient not found' : 'Loading the patient…'}</strong>
              )}
              <small className="muted">Every day’s orders for this patient only.</small>
            </div>
            {forPatient && (
              <a className="btn ghost" href={`/lab/patients/${forPatient.id}/results`} target="_blank" rel="noreferrer" title="This patient’s reported results side by side, a column for each day">
                Results by date
              </a>
            )}
            <button type="button" className="btn ghost" onClick={() => leaveThen(() => { setPanel(null); setPatientId(null) })}>
              Show all patients
            </button>
          </div>
        ) : null}
        {patientMissing ? (
          <div className="context-missing">
            <p>
              <strong>This patient could not be found.</strong> The link may be old, or the patient may have been merged into another record. Nothing is shown in their place.
            </p>
            <div className="row wrap">
              <button type="button" className="btn ghost" onClick={() => window.history.back()}>
                Go back
              </button>
              <button type="button" className="btn" onClick={() => setPatientId(null)}>
                Show the lab’s list
              </button>
            </div>
          </div>
        ) : (
        <>
        {!phone && <h1 className="sr-only">Lab</h1>}
        {phone && (
          <>
            <div className="toolbar">
              <h1>Lab</h1>
              {dayPicker}
              {searchInput}
              {departmentPicker}
              {patientId && <span className="grow" />}
              {newOrder}
            </div>
            <div className="desk-filters">
              {stepTabs}
              {tally}
            </div>
          </>
        )}

        {notice && <p className="notice">{notice}</p>}

        <FreshnessNote fresh={fresh} what="the lab's list" onRetry={load} />
        <div ref={listBox} className={`table-wrap ${cards ? 'as-cards' : 'sticky-head'}`}>
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Patient</th>
                <th>Tests</th>
                <th>Next step</th>
                <th className="num col-bill">Bill</th>
                <th />
              </tr>
            </thead>
            {/* A list loaded for another day or search is dimmed while this one loads, and not shown if it fails. */}
            <tbody className={fresh.showingOther ? 'stale' : ''} aria-busy={fresh.showingOther}>
              {(fresh.hideRows ? [] : shown).map(({ key, orders: list, each, step: next }) => {
                const o = list[0]
                const many = list.length > 1
                // One order opens its results as before; several open the patient's window with all of them.
                const isOpen = many ? panel?.kind === 'day' && panel.key === key : panel?.kind === 'results' && panel.orderId === o.id
                const open = () => {
                  if (!isOpen) leaveThen(() => setPanel(many ? { kind: 'day', key } : { kind: 'results', orderId: o.id }))
                }
                const items = list.flatMap((order) => order.items)
                const done = items.map((i) => i.reported_at).filter(Boolean).sort().pop()
                const toCollect = list.filter((_, i) => each[i] === 'collect')
                const pending = list.find((_, i) => each[i] !== 'ready') ?? o
                const bills = list.flatMap((order) => (order.bill ? [order.bill] : []))
                const total = bills.reduce((sum, b) => sum + b.total, 0)
                const due = Math.round(bills.reduce((sum, b) => sum + b.due, 0) * 100) / 100
                return (
                  <tr key={key} className={`${next === 'ready' ? 'done' : ''} ${isOpen ? 'selected' : ''}`} onClick={open}>
                    <td>
                      {list.map((order) => (
                        <span key={order.id} className="block">
                          <strong className="mono">{order.order_no}</strong>{' '}
                          <small className="muted">
                            {manyDays ? `${longDate(order.ordered_at)} ` : ''}
                            {clock(order.ordered_at)}
                          </small>
                        </span>
                      ))}
                    </td>
                    <td className="fit-wrap">
                      <strong>{o.patient.name}</strong>
                      <small className="muted block">
                        {o.patient.uhid} · {o.patient.age_label} / {o.patient.gender.charAt(0).toUpperCase()}
                        {many ? ` · ${list.length} orders` : ''}
                      </small>
                      {list.find((order) => order.inpatient) && (
                        <small className="block">
                          <span className="pill status-ongoing" title="Ordered from the IPD case. The sample is taken at the bed, and the bill is on the IPD bill.">
                            IPD {list.find((order) => order.inpatient)!.inpatient!.bed ?? list.find((order) => order.inpatient)!.inpatient!.ipd_no}
                          </span>
                        </small>
                      )}
                    </td>
                    <td className="wrap">
                      {items.map((i) => (
                        <span key={i.id} className="lab-line" title={STAGE_LABEL[i.stage]}>
                          <i className={`stage-dot ${STAGE_CLASS[i.stage]}`} aria-hidden="true" />
                          {testLabel(i)}
                          {i.outside_lab && !i.reported_at && <small className="outside-lab"> · {i.sent_at ? 'at' : 'for'} {i.outside_lab}</small>}
                          <span className="sr-only"> ({STAGE_LABEL[i.stage]})</span>
                          {/* One test's report by itself, once its result is ready; held back with the row's own Print. */}
                          {(settings?.approval_required ? i.approved_at : i.reported_at) && !(settings && !settings.allow_print_without_payment && due > 0) && (
                            <LabTestPrint orderId={(list.find((order) => order.items.some((x) => x.id === i.id)) ?? list[0]).id} item={i} />
                          )}
                        </span>
                      ))}
                    </td>
                    <td>
                      <span className={`pill ${STEP_CLASS[next]}`}>{STEP_LABEL[next]}</span>
                      {next !== 'ready' && !manyDays && date === today() && asOf > 0 && <small className="waiting block">Waiting {span(minutesBetween(pending.ordered_at, asOf))}</small>}
                      {next === 'ready' && done && <small className="muted block">Took {span(minutesBetween(o.ordered_at, new Date(done.replace(' ', 'T')).getTime()))}</small>}
                    </td>
                    <td className="num col-bill" onClick={(e) => e.stopPropagation()}>
                      {bills.length > 0 && (
                        <>
                          <button className="link" onClick={() => leaveThen(() => setPanel(many ? { kind: 'day', key } : { kind: 'bill', billId: bills[0].id }))}>
                            {rupees(total)}
                          </button>
                          <small className={`block ${due > 0 ? 'due' : 'settled'}`}>{many ? (due > 0 ? `${rupees(due)} due` : 'Paid') : settlement(bills[0].due, bills[0].moved_to_ipd, bills[0].total)}</small>
                        </>
                      )}
                    </td>
                    <td className="num" onClick={(e) => e.stopPropagation()}>
                      {toCollect.length > 0 && canRun ? (
                        <button className="btn primary" disabled={busy === toCollect[0].id} onClick={() => collect(toCollect)} title="Marks the sample taken for every test this patient is waiting to give">
                          {busy === toCollect[0].id ? 'Saving…' : 'Mark collected'}
                        </button>
                      ) : (
                        <>
                        {/* A report that is ready prints from the row, without opening its window first (the owner,
                            2026-12-03, as in HealthPlix's list). Held back where the lab prints only once the bill is paid. */}
                        {next === 'ready' && !(settings && !settings.allow_print_without_payment && due > 0) && (
                          <a className="btn ghost row-print" href={`/lab/orders/${list[0].id}/print${many ? `?with=${list.slice(1).map((order) => order.id).join(',')}` : ''}`} target="_blank" rel="noreferrer" title="Opens the report in a new tab, ready to print or to save as a PDF" aria-label={`Print the report of ${o.patient.name}`}>
                            Print
                          </a>
                        )}
                        <button className={next === 'ready' || !canRun ? 'btn' : 'btn primary'} onClick={open}>
                          {many ? 'Open all' : !canRun ? 'Results' : next === 'report' ? 'Enter results' : next === 'approve' ? 'Approve' : 'View / print'}
                        </button>
                        </>
                      )}
                    </td>
                  </tr>
                )
              })}
              {orders && !fresh.hideRows && !(fresh.failed && fresh.updatedAt === null) && shown.length === 0 && (
                <tr className="empty">
                  <td colSpan={6}>{patientId ? 'No lab orders for this patient.' : between ? 'No lab orders between these days.' : searching ? 'No lab orders match this search.' : department && (orders?.length ?? 0) > 0 ? `No order here has a ${department} test.` : step && rows.length > 0 ? `Nothing is waiting under "${STEP_LABEL[step]}".` : 'No lab orders for this day.'}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        </>
        )}
      </section>

      {panel?.kind === 'new' && (
        <LabOrderForm
          tests={tests}
          packages={packages}
          patient={forPatient ?? undefined}
          onClose={() => setPanel(null)}
          onCreated={(order) => {
            setDate(today())
            setQuery('')
            setNotice(`Order ${order.order_no} created for ${order.patient.name}.`)
            // Go straight to the bill so payment can be collected before the sample is taken.
            setPanel(order.bill ? { kind: 'bill', billId: order.bill.id } : null)
            load()
          }}
        />
      )}
      {/* The window asks by itself before results typed and not saved are lost. */}
      {panel?.kind === 'results' && <LabResults key={panel.orderId} orderId={panel.orderId} onClose={() => setPanel(null)} onChange={load} />}
      {panel?.kind === 'bill' && <BillPanel key={panel.billId} billId={panel.billId} services={services} onClose={() => setPanel(null)} onChange={load} />}
      {dayOrders && (
        <LabDay
          orders={dayOrders}
          settings={settings}
          canRun={canRun}
          onClose={() => setPanel(null)}
          onChange={load}
          onOpenResults={(orderId) => setPanel({ kind: 'results', orderId })}
          onOpenBill={(billId) => setPanel({ kind: 'bill', billId })}
        />
      )}
    </div>
    </>
  )
}
