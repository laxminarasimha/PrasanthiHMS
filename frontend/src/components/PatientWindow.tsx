import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { useAuth } from '../auth'
import { mayDateBack } from '../earlierDay'
import { ADMISSION_STATUS, STATUS_LABELS, bedName, clock, longDate, modeLabel, rupees, settlement, stampDate, stampTime, today } from '../format'
import { testLabel } from '../labName'
import { saved } from '../layers'
import type { BillKind, LabCatalogueTest, LabPackage, Patient, PatientOverview, Service } from '../types'
import { ChargePanel } from './ChargePanel'
import { DayLines, DaySummary } from './DayBills'
import { useDayBills } from './dayBillsData'
import { DepositBox } from './DepositBox'
import { FromApp } from './FromApp'
import { Icon } from './Icon'
import { PatientDetailsForm } from './PatientDetailsForm'
import { Popup } from './Popup'

export type PatientTab = 'bill' | 'bills' | 'payments' | 'visits' | 'lab' | 'profile'

type Props = {
  patient: { id: number; name: string; uhid: string; gender?: string; age_label?: string; mobile?: string }
  /** The day of the list the window was opened from: the bills shown and the bill being made are that day's. */
  date: string
  /** The patient's visit on that day, when there is one: charges join it, and the visit pad opens it. */
  appointmentId?: number
  doctor?: string
  /** That visit's doctor, by id: the visit's own consultation is added to its bill, and only what that doctor gives. */
  doctorId?: number
  /** The hospital's doctors: with no visit, a consultation with one of them is booked from the bill's search. */
  doctors?: { id: number; name: string }[]
  /** Tests the doctor advised on the visit pad, put ready in the bill. */
  advised?: string
  /** The part shown on opening; the bill unless said. */
  tab?: PatientTab
  services: Service[]
  tests: LabCatalogueTest[]
  packages: LabPackage[]
  onClose: () => void
  /** Called after anything is billed, paid or changed, so the list behind can refresh. */
  onChange: () => void
  /** Opens one bill by itself, over this window: to discount it, refund it or change its lines. */
  onOpenBill: (billId: number) => void
  /** Books another visit for this patient; with a doctor, that doctor is chosen in the form. */
  onBook?: (doctorId?: string) => void
}

type Received = { id: number; at: string; bill_id: number; bill_no: string | null; kind: BillKind | null; type: 'payment' | 'refund'; mode: string; amount: number; reference: string | null; received_by: string | null }

const TABS: [PatientTab, string, string][] = [
  ['bill', 'Add bill', 'The day’s bills, adding services and lab tests, and the payment'],
  ['bills', 'Bills', 'Every bill given to this patient, on any day'],
  ['payments', 'Payments', 'The money received from this patient'],
  ['visits', 'Visits', 'Appointments today and before, and stays in the hospital'],
  ['lab', 'Lab', 'Lab orders and their reports'],
  ['profile', 'Profile', 'The patient’s details, to read and change'],
]
const KIND: Record<BillKind, string> = { appointment: 'Consultation and services', lab: 'Lab tests', other: 'Other services' }
const DEPOSIT = { deposit: 'Advance taken', used: 'Advance used on a bill', refund: 'Advance given back' } as const
/** A year back, the furthest a bill can be dated. */
const furthest = () => {
  const d = new Date()
  d.setDate(d.getDate() - 365)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * One patient at the front desk, in one window. "Add bill" has the day's bills line by line with the box that adds
 * to them under the lines, and beside them their summary with the one payment; the bill's date and the patient's
 * advance are at its top. Behind the other tabs are every bill, the money received, the appointments, the lab orders
 * and the patient's details, changed in place. It opens from the patient's name, a bill amount or "+ Bill" on the day
 * list (the owner's requests of 2026-11-30, after the reference app's patient window).
 */
export function PatientWindow({ patient, date, appointmentId, doctor, doctorId, doctors, advised, tab: first = 'bill', services, tests, packages, onClose, onChange, onOpenBill, onBook }: Props) {
  const { user } = useAuth()
  const [tab, setTab] = useState<PatientTab>(first)
  // The day whose bills are shown and added to: the list's day, changed here by someone allowed to bill an earlier day.
  const [billDay, setBillDay] = useState(date)
  const { day, error: dayError, load: loadDay } = useDayBills(patient.id, billDay)
  // What is read once the first tab that needs it is opened: the patient's past, and the money received.
  const [past, setPast] = useState<PatientOverview | null>(null)
  const [received, setReceived] = useState<Received[] | null>(null)
  const [error, setError] = useState('')
  const [which, setWhich] = useState<'today' | 'all'>('today')
  const needsPast = tab !== 'bill'

  useEffect(() => {
    if (!needsPast || past) return
    api.get<PatientOverview>(`/patients/${patient.id}/overview`).then((res) => setPast(res.data)).catch(() => setError('Could not load this patient’s records. Close this and try again.'))
  }, [needsPast, past, patient.id])
  useEffect(() => {
    if (tab !== 'payments' || received) return
    api.get<Received[]>('/front-desk/payments', { params: { patient_id: patient.id } }).then((res) => setReceived(res.data)).catch(() => setError('Could not load the payments. Close this and try again.'))
  }, [tab, received, patient.id])

  const changed = () => {
    // What was read before the change is stale: the day now, the rest when its tab is next opened.
    void loadDay()
    setPast(null)
    setReceived(null)
    onChange()
  }
  const who = past?.patient
  const details = [who?.gender ?? patient.gender, who?.age_label ?? patient.age_label, patient.uhid, who?.mobile ?? patient.mobile].filter(Boolean)
  const loading = <p className="loading">Loading…</p>
  const mayDate = mayDateBack(user)
  const visits = past ? (which === 'today' ? past.visits.filter((v) => v.scheduled_at.slice(0, 10) === date) : past.visits) : []

  return (
    <Popup
      kind="patient-window"
      size="wide"
      focus="window"
      onClose={onClose}
      title={who?.name ?? patient.name}
      sub={details.map((d, i) => (i === 0 && d ? d.charAt(0).toUpperCase() + d.slice(1) : d)).join(' · ')}
      actions={
        <>
          {appointmentId && user?.can_consult && (
            <Link className="btn visit-pad" to={`/visits/${appointmentId}`} title="Open the doctor’s visit pad for this visit">
              Visit pad
            </Link>
          )}
          <div className="pw-tabs" role="tablist" aria-label={`Parts of ${patient.name}’s window`}>
            {TABS.map(([key, label, hint]) => (
              <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'active' : ''} title={hint} onClick={() => setTab(key)}>
                {label}
              </button>
            ))}
          </div>
        </>
      }
    >
      {error && <div className="form-error">{error}</div>}

      {tab === 'bill' && (
        <div className="pw-bill">
          <div className="work-side">
            <div className="pw-line">
              {mayDate ? (
                <label className="pw-date">
                  <span>Bill date</span>
                  <input type="date" value={billDay} min={furthest()} max={today()} onChange={(e) => setBillDay(e.target.value || today())} aria-label="Bill date" />
                  {billDay !== today() && (
                    <button type="button" className="btn ghost small-btn" onClick={() => setBillDay(today())}>
                      Today
                    </button>
                  )}
                </label>
              ) : (
                <strong>Bills of {longDate(billDay)}</strong>
              )}
              <DepositBox patientId={patient.id} balance={day?.deposit_balance ?? 0} onChange={changed} />
            </div>
            {billDay !== today() && (
              <p className="pw-earlier">
                {mayDate ? `What is added here is dated ${longDate(billDay)}, not today: that day’s lists and reports will show it.` : `These are the bills of ${longDate(billDay)}. What you add now is dated today.`}
              </p>
            )}
            {dayError && <div className="form-error">{dayError}</div>}
            {!day && !dayError && loading}
            {day && <DayLines day={day} patientName={patient.name} onOpenBill={onOpenBill} onChange={changed} />}
            <ChargePanel
              key={billDay}
              as="part"
              collect={false}
              patient={patient}
              appointmentId={appointmentId}
              doctor={doctor}
              doctorId={doctorId}
              doctors={doctors}
              onBook={onBook}
              advised={advised}
              date={billDay}
              services={services}
              tests={tests}
              packages={packages}
              onClose={onClose}
              onChange={() => {
                // Someone who may not date a bill back has just made today's: the window goes to today to show it.
                if (!mayDate && billDay !== today()) setBillDay(today())
                changed()
              }}
              onOpenBill={onOpenBill}
            />
          </div>
          {day && (
            <DaySummary
              day={day}
              patient={patient}
              onChange={() => {
                saved(document.querySelector('.patient-window'))
                changed()
              }}
              onLook={loadDay}
            />
          )}
        </div>
      )}

      {tab === 'bills' &&
        (!past ? (
          loading
        ) : (
          <>
            <div className="pw-line">
              <span>
                Due on all bills <strong className={past.outstanding > 0 ? 'due' : 'settled'}>{rupees(past.outstanding)}</strong>
              </span>
              <span>
                Advance held <strong>{rupees(past.deposit_balance)}</strong>
              </span>
            </div>
            <List heads={['Date', 'Bill', 'For', 'Billed', 'Paid', 'Due', '']} nums={[3, 4, 5]} empty="No bills yet." rows={past.bills}>
              {(b) => (
                <tr key={b.id} className={`static ${b.cancelled_at ? 'faded' : ''}`}>
                  <td>{stampDate(b.created_at)}</td>
                  <td className="mono">{b.bill_no}</td>
                  <td className="fit-wrap">
                    {KIND[b.kind]}
                    {b.lab_order ? ` · ${b.lab_order.order_no}` : ''}
                  </td>
                  <td className="num">{rupees(b.total)}</td>
                  <td className="num">{rupees(b.paid)}</td>
                  <td className={`num ${b.due > 0 ? 'due' : 'settled'}`}>{b.cancelled_at ? <span className="pill status-cancelled">Cancelled</span> : settlement(b.due, b.moved_to_ipd, b.total)}</td>
                  <td className="num actions">
                    <button type="button" className="link" onClick={() => onOpenBill(b.id)} title={`Open bill ${b.bill_no}: its lines, a discount, a refund`}>
                      Open
                    </button>
                    <a className="icon-btn" href={`/bills/${b.id}/print`} target="_blank" rel="noreferrer" title={`Print bill ${b.bill_no}`} aria-label={`Print bill ${b.bill_no}`}>
                      <Icon name="print" />
                    </a>
                  </td>
                </tr>
              )}
            </List>
            {past.pharmacy_bills.length > 0 && (
              <>
                <h3>Pharmacy bills</h3>
                <List heads={['Date', 'Bill', 'Billed', 'Due', '']} nums={[2, 3]} empty="" rows={past.pharmacy_bills}>
                  {(sale) => (
                    <tr key={sale.id} className="static">
                      <td>{longDate(sale.sold_at)}</td>
                      <td className="mono">{sale.bill_no}</td>
                      <td className="num">{rupees(sale.total)}</td>
                      <td className={`num ${sale.due > 0 ? 'due' : 'settled'}`}>{settlement(sale.due, sale.ipd_transfer, sale.total)}</td>
                      <td className="num actions">
                        {user?.can_view_pharmacy && (
                          <Link className="link" to={`/pharmacy/bills?open=${sale.id}`}>
                            Open in pharmacy
                          </Link>
                        )}
                      </td>
                    </tr>
                  )}
                </List>
              </>
            )}
          </>
        ))}

      {tab === 'payments' &&
        (!received || !past ? (
          loading
        ) : (
          <>
            <List heads={['Date', 'Bill', 'For', 'Amount', 'Mode', 'Taken by']} nums={[3]} empty="Nothing has been received from this patient yet." rows={received}>
              {(p) => (
                <tr key={p.id} className="static">
                  <td>
                    {longDate(p.at)} <small className="muted">{clock(p.at)}</small>
                  </td>
                  <td className="mono">
                    <button type="button" className="link" onClick={() => onOpenBill(p.bill_id)} title="Open the bill this money is on">
                      {p.bill_no}
                    </button>
                  </td>
                  <td>{p.kind ? KIND[p.kind] : ''}</td>
                  <td className={`num ${p.type === 'refund' ? 'due' : 'settled'}`}>
                    {p.type === 'refund' ? `− ${rupees(p.amount)}` : rupees(p.amount)}
                    {p.type === 'refund' && <small className="muted block">Refunded</small>}
                  </td>
                  <td>
                    {modeLabel(p.mode)}
                    {p.reference && <small className="muted block">{p.reference}</small>}
                  </td>
                  <td>{p.received_by ?? ''}</td>
                </tr>
              )}
            </List>
            <h3>
              Advance <small className="muted">held now: {rupees(past.deposit_balance)}</small>
            </h3>
            <List heads={['Date', 'What', 'Amount', 'Mode', 'Taken by']} nums={[2]} empty="No advance has been taken from this patient." rows={past.deposits}>
              {(d) => (
                <tr key={d.id} className="static">
                  <td>
                    {stampDate(d.created_at)} <small className="muted">{stampTime(d.created_at)}</small>
                  </td>
                  <td>{DEPOSIT[d.type]}</td>
                  <td className="num">{rupees(d.amount)}</td>
                  <td>{d.mode ? modeLabel(d.mode) : ''}</td>
                  <td>{d.receiver?.name ?? ''}</td>
                </tr>
              )}
            </List>
          </>
        ))}

      {tab === 'visits' &&
        (!past ? (
          loading
        ) : (
          <>
            <div className="pw-line">
              <div className="tabs flush" role="group" aria-label="Which appointments">
                <button type="button" className={which === 'today' ? 'active' : ''} onClick={() => setWhich('today')}>
                  {date === today() ? 'Today' : longDate(date)} <span>{past.visits.filter((v) => v.scheduled_at.slice(0, 10) === date).length}</span>
                </button>
                <button type="button" className={which === 'all' ? 'active' : ''} onClick={() => setWhich('all')}>
                  All <span>{past.visits.length}</span>
                </button>
              </div>
              {onBook && (
                <button type="button" className="btn ghost small-btn" onClick={() => onBook()}>
                  <Icon name="plus" /> New appointment
                </button>
              )}
            </div>
            <List heads={['Date', 'Doctor', 'Status', '']} empty={which === 'today' ? 'No appointment on this day. “All” has the earlier ones.' : 'No visits yet.'} rows={visits}>
              {(v) => (
                <tr key={v.id} className="static">
                  <td>
                    {longDate(v.scheduled_at)} <small className="muted">{clock(v.scheduled_at)}</small> <FromApp via={v.booked_via} />
                  </td>
                  <td className="fit-wrap">
                    {v.doctor.name}
                    <small className="muted block">{v.consultation?.diagnosis?.split('\n')[0] || v.service?.name || ''}</small>
                  </td>
                  <td>
                    <span className={`pill status-${v.status}`}>{STATUS_LABELS[v.status]}</span>
                  </td>
                  <td className="num actions">
                    {user?.can_consult && (
                      <Link className="link" to={`/visits/${v.id}`}>
                        Visit pad
                      </Link>
                    )}
                    {v.consultation && (
                      <a className="link" href={`/visits/${v.id}/print`} target="_blank" rel="noreferrer">
                        Prescription
                      </a>
                    )}
                  </td>
                </tr>
              )}
            </List>
            {which === 'all' && past.admissions.length > 0 && (
              <>
                <h3>Stays in the hospital</h3>
                <List heads={['IPD no.', 'Admitted', 'Doctor', 'Status', '']} empty="" rows={past.admissions}>
                  {(a) => (
                    <tr key={a.id} className="static">
                      <td className="mono">{a.ipd_no}</td>
                      <td>
                        {longDate(a.admitted_at)}
                        {a.bed && <small className="muted block">{bedName(a.bed)}</small>}
                      </td>
                      <td>{a.doctor.name}</td>
                      <td>
                        <span className={`pill ${a.status === 'admitted' ? 'status-ongoing' : 'status-reviewed'}`}>{ADMISSION_STATUS[a.status] ?? a.status}</span>
                      </td>
                      <td className="num actions">
                        {user?.can_ipd && (
                          <Link className="link" to={`/ipd/${a.id}`}>
                            Open in IPD
                          </Link>
                        )}
                      </td>
                    </tr>
                  )}
                </List>
              </>
            )}
          </>
        ))}

      {tab === 'lab' &&
        (!past ? (
          loading
        ) : (
          <List heads={['Date', 'Order', 'Tests', 'Status', '']} empty="No lab orders yet." rows={past.lab_orders}>
            {(o) => (
              <tr key={o.id} className="static">
                <td>{longDate(o.ordered_at)}</td>
                <td className="mono">{o.order_no}</td>
                <td className="wrap">{o.items.map(testLabel).join(', ')}</td>
                <td>
                  <span className={`pill ${o.status === 'completed' ? 'ok' : 'status-arrived'}`}>{o.status === 'completed' ? 'Ready' : o.status === 'partial' ? 'Partly ready' : 'Pending'}</span>
                </td>
                <td className="num actions">
                  {user?.can_run_lab && (
                    <Link className="link" to={`/lab?open=${o.id}`}>
                      Open in lab
                    </Link>
                  )}
                  {o.status !== 'pending' && (
                    <a className="link" href={`/lab/orders/${o.id}/print`} target="_blank" rel="noreferrer">
                      Report
                    </a>
                  )}
                </td>
              </tr>
            )}
          </List>
        ))}

      {tab === 'profile' &&
        (!who ? (
          loading
        ) : (
          <>
            <div className="pw-line">
              <span className="muted">Change anything here and save: there is no need to leave this window.</span>
              <Link className="link" to={`/patients/${patient.id}`} title="The patient’s own page: medicines, papers, certificates and old records">
                Papers and certificates: the patient’s page
              </Link>
            </div>
            <PatientDetailsForm
              key={who.id}
              patient={who as Patient}
              as="part"
              onClose={onClose}
              onSaved={() => {
                saved(document.querySelector('.patient-window'))
                changed()
              }}
            />
          </>
        ))}
    </Popup>
  )
}

/** A short table inside the window: its headings, its rows, and what to say when there are none. */
function List<T>({ heads, nums = [], rows, empty, children }: { heads: string[]; nums?: number[]; rows: T[]; empty: string; children: (row: T) => ReactNode }) {
  return (
    <div className="table-wrap">
      <table className="compact pw-table">
        <thead>
          <tr>
            {heads.map((h, i) => (
              <th key={i} className={nums.includes(i) ? 'num' : ''}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(children)}
          {rows.length === 0 && (
            <tr className="empty">
              <td colSpan={heads.length}>{empty}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
