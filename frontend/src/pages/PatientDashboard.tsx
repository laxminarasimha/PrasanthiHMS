import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react'
import { PageBar } from '../components/PageBar'
import { Link, useLocation, useParams } from 'react-router-dom'
import { api } from '../api'
import { useAuth } from '../auth'
import { DeskForPatient } from '../components/DeskForPatient'
import { AppAccountBox } from '../components/AppAccountBox'
import { DepositBox } from '../components/DepositBox'
import { PastRecordsPanel } from '../components/PastRecords'
import { PatientDocuments } from '../components/PatientDocuments'
import { PatientDetailsForm } from '../components/PatientDetailsForm'
import { AttachmentsPanel } from '../components/FrontDeskPanels'
import { boughtOn } from '../dayRecords'
import { ADMISSION_STATUS, STATUS_LABELS, bedName, careOf, clock, fullName, longDate, nowLocal, rupees, settlement, stampDate, today } from '../format'
import type { PatientOverview } from '../types'
import { testLabel } from '../labName'
import { DoctorLink } from '../components/DoctorLink'
import { IpdLink, LabOrderLink } from '../components/RecordLinks'
import { MedicineLink } from '../components/MedicineLink'
import { FromApp } from '../components/FromApp'

const KIND = { appointment: 'Appointment', lab: 'Lab', other: 'Other services' } as const
/** How many rows of each list show before "Show all". */
const FIRST = 5

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter((word) => /^[a-z]/i.test(word))
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join('')

/** One list of the patient's past, with its count, the latest few rows, and the rest behind "Show all". */
function History<T>({ title, rows, empty, anchor, children }: { title: string; rows: T[]; empty: string; anchor?: string; children: (row: T) => ReactNode }) {
  const [all, setAll] = useState(false)
  return (
    <section className="card" id={anchor}>
      <h2>
        {title} {rows.length > 0 && <small className="count">{rows.length}</small>}
      </h2>
      <table className="compact gap-top">
        <tbody>
          {(all ? rows : rows.slice(0, FIRST)).map(children)}
          {rows.length === 0 && (
            <tr className="empty">
              <td>{empty}</td>
            </tr>
          )}
        </tbody>
      </table>
      {rows.length > FIRST && (
        <button type="button" className="link show-all" onClick={() => setAll(!all)}>
          {all ? `Show only the latest ${FIRST}` : `Show all ${rows.length}`}
        </button>
      )}
    </section>
  )
}

/** Everything the hospital holds on one patient, on one page. */
export function PatientDashboard() {
  const { id } = useParams()
  const { user } = useAuth()
  const [data, setData] = useState<PatientOverview | null>(null)
  // The patient's details are changed here, in a window over this page, and the page then shows them at once.
  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState('')
  // The front desk's work for this patient (a bill, a new appointment), also in a window over this page.
  const [desk, setDesk] = useState<'bill' | 'book' | null>(null)

  const load = useCallback(() => {
    api.get<PatientOverview>(`/patients/${id}/overview`).then((res) => setData(res.data))
  }, [id])
  useEffect(load, [load])

  // A link can name the part of the page it is about: a name clicked on a money screen opens at the bills,
  // one from the old-papers list at the scanning section.
  const ready = data !== null
  const { hash } = useLocation()
  useEffect(() => {
    if (ready && hash) document.getElementById(hash.slice(1))?.scrollIntoView()
  }, [ready, hash])

  if (!data) return <p className="loading">Loading patient…</p>
  const p = data.patient

  const now = nowLocal().replace('T', ' ')
  // Seen means the patient came: a visit only booked, or cancelled, does not count.
  const seen = data.visits.filter((v) => v.status === 'arrived' || v.status === 'ongoing' || v.status === 'reviewed')
  const coming = data.visits.filter((v) => v.status === 'booked' && v.scheduled_at.slice(0, 16) > now).slice(-1)[0]
  const admitted = data.admissions.find((a) => a.status === 'admitted')
  const sameDay = (at: string, day: string) => at.slice(0, 10) === day.slice(0, 10)
  const listed = (medicines: { name: string; quantity: number }[]) => medicines.map((m) => `${m.name} × ${m.quantity}`).join(', ')
  const testsOn = (day: string) => (data.day_records?.lab ?? []).filter((o) => sameDay(o.at, day)).flatMap((o) => o.tests.map((t) => t.name)).join(', ')
  const boughtOnDay = (day: string) => listed(boughtOn((data.day_records?.pharmacy ?? []).filter((s) => sameDay(s.at, day))))
  const medicinesOf = (saleId: number) => listed(data.day_records?.pharmacy.find((s) => s.id === saleId)?.medicines ?? [])
  const pendingLab = data.lab_orders.filter((o) => o.status !== 'completed').length
  // The C/O person named by how they are related: Father, Husband, or plain Care of.
  const kin = careOf(p)
  const facts: [string, ReactNode][] = [
    ['Mobile', <>
      <a className="link" href={`tel:${p.mobile}`}>{p.mobile}</a>
      {p.mobile_alt && <span className="muted"> · {p.mobile_alt}</span>}
    </>],
    ['Blood group', p.blood_group],
    ['Address', [p.address, p.city, p.pincode].filter(Boolean).join(', ')],
    [kin?.who ?? 'Care of', kin?.name],
    ['Mother', p.mother_name],
    ['Marital status', p.marital_status],
    ['Language', p.preferred_language],
    ['Religion', p.religion],
    ['Nationality', p.nationality],
    ['Referred by', p.referred_by],
    ['Old file ID', p.existing_id],
    ['Registered', stampDate(p.created_at)],
  ]
  // What goes with the patient to another screen: only what its forms show.
  const brief = { id: p.id, uhid: p.uhid, name: p.name, title: p.title, gender: p.gender, age: p.age, age_label: p.age_label, mobile: p.mobile }

  return (
    <div className="stack">
      <section className="card">
        <PageBar>
          <Link className="btn ghost" to="/patients">
            ← Patients
          </Link>
          <span className="patient-avatar" aria-hidden="true">
            {initials(p.name) || '?'}
          </span>
          <div className="grow">
            <h1>
              {fullName(p)} {p.is_temporary && <span className="pill status-arrived">Temporary</span>}
            </h1>
            <span className="muted">
              <span className="mono">{p.uhid}</span> · {p.age_label} / {p.gender.charAt(0).toUpperCase()}
              {p.occupation ? ` · ${p.occupation}` : ''}
            </span>
          </div>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setNotice('')
              setEditing(true)
            }}
          >
            {p.is_temporary ? 'Complete registration' : 'Edit details'}
          </button>
          {(user?.can_view_clinical ?? (user?.can_consult || user?.can_run_lab)) && (
            <Link className="btn" to={`/patients/${p.id}/history`}>
              Case history and test trends
            </Link>
          )}
        </PageBar>
        {notice && <p className="notice">{notice}</p>}
        {desk && (
          <DeskForPatient
            key={desk}
            patient={brief}
            start={desk}
            // Their visit of today, if they have one: what is billed joins it.
            visit={data.visits.filter((v) => v.scheduled_at.slice(0, 10) === today() && v.status !== 'cancelled').map((v) => ({ id: v.id, doctor: v.doctor }))[0]}
            onClose={() => setDesk(null)}
            onChange={(words) => {
              if (words) setNotice(words)
              load()
            }}
          />
        )}
        {editing && (
          <PatientDetailsForm
            patient={p}
            as="popup"
            onClose={() => setEditing(false)}
            onSaved={(saved) => {
              setEditing(false)
              setNotice(`${saved.name}'s details were updated.`)
              load()
            }}
          />
        )}

        {p.allergies && (
          <p className="allergy-banner">
            <strong>Allergic to</strong> {p.allergies}
          </p>
        )}
        {admitted && (
          <p className="notice">
            Admitted now · <IpdLink id={admitted.id}>{admitted.ipd_no}</IpdLink>
            {admitted.bed ? ` · ${bedName(admitted.bed)}` : ''} · since {longDate(admitted.admitted_at)} ·{' '}
            <Link className="link" to={`/ipd/${admitted.id}`}>
              Open the case
            </Link>
          </p>
        )}
        {p.is_temporary && <p className="notice">Temporary patient: booked with a name and number only. Complete the registration to add the rest.</p>}

        <dl className="case-facts">
          {facts
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
        </dl>

        {(user?.can_front_desk || user?.can_ipd) && (
          <div className="quick-actions">
            {user?.can_front_desk && (
              <>
                {/* Done in a window over this page, so closing it leaves the person here, where they were. */}
                <button type="button" className="btn primary" onClick={() => setDesk('book')}>
                  + Appointment
                </button>
                <button type="button" className="btn" onClick={() => setDesk('bill')}>
                  + Bill services or lab tests
                </button>
              </>
            )}
            {user?.can_ipd && !admitted && !p.is_temporary && (
              <Link className="btn" to="/ipd" state={{ admit: p }}>
                Admit
              </Link>
            )}
          </div>
        )}

        <div className="tiles small patient-stats">
          <div className="tile">
            <span>Last seen</span>
            <strong>{seen[0] ? longDate(seen[0].scheduled_at) : 'Not yet'}</strong>
            <small className="muted">{seen[0] ? `${seen[0].doctor.name} · ${seen.length} visit${seen.length === 1 ? '' : 's'}` : 'No visits so far'}</small>
          </div>
          <div className="tile">
            <span>Next appointment</span>
            <strong>{coming ? longDate(coming.scheduled_at) : 'None booked'}</strong>
            <small className="muted">
              {coming ? (
                <>
                  {clock(coming.scheduled_at)} · {coming.doctor.name} <FromApp via={coming.booked_via} />
                </>
              ) : (
                ' '
              )}
            </small>
          </div>
          <div className="tile">
            <span>Lab orders</span>
            <strong>{data.lab_orders.length}</strong>
            <small className={pendingLab ? 'waiting' : 'muted'}>{pendingLab ? `${pendingLab} not ready yet` : data.lab_orders.length ? 'All reported' : ' '}</small>
          </div>
          <div className="tile">
            <span>Outstanding</span>
            <strong className={data.outstanding > 0 ? 'due' : ''}>{rupees(data.outstanding)}</strong>
            <small className="muted">{data.deposit_balance > 0 ? `${rupees(data.deposit_balance)} on deposit` : 'No deposit held'}</small>
          </div>
        </div>

        <AppAccountBox patientId={p.id} canManage={Boolean(user?.can_front_desk)} />
        <DepositBox patientId={p.id} balance={data.deposit_balance} history={data.deposits} onChange={(balance, deposits) => setData({ ...data, deposit_balance: balance, deposits })} />
      </section>

      <div className="two-up">
        <History title="Visits" rows={data.visits} empty="No visits yet.">
          {(v) => {
            const tests = v.status !== 'cancelled' && testsOn(v.scheduled_at)
            const bought = v.status !== 'cancelled' && boughtOnDay(v.scheduled_at)
            return (
            <Fragment key={v.id}>
            <tr className={`static${tests || bought ? ' has-day' : ''}`}>
              <td>
                {longDate(v.scheduled_at)} <small className="muted">{clock(v.scheduled_at)}</small> <FromApp via={v.booked_via} />
              </td>
              <td>
                <DoctorLink id={v.doctor.id}>{v.doctor.name}</DoctorLink>
                <small className="muted block">{v.consultation?.diagnosis?.split('\n')[0] || v.service?.name || ''}</small>
              </td>
              <td>
                <span className={`pill status-${v.status}`}>{STATUS_LABELS[v.status]}</span>
              </td>
              <td className="num">
                {v.consultation && (
                  <a className="link" href={`/visits/${v.id}/print`} target="_blank" rel="noreferrer">
                    Prescription
                  </a>
                )}
              </td>
            </tr>
            {/* What the lab and the pharmacy did that day: all the card knows of a visit written on paper. */}
            {(tests || bought) && (
              <tr className="static visit-day-row">
                <td colSpan={4}>
                  {tests && (
                    <small className="block visit-day-line">
                      <b>Tests:</b> {tests}
                    </small>
                  )}
                  {bought && (
                    <small className="block visit-day-line">
                      <b>Pharmacy:</b> {bought}
                    </small>
                  )}
                </td>
              </tr>
            )}
            </Fragment>
            )
          }}
        </History>

        <History title="Lab orders" rows={data.lab_orders} empty="No lab orders yet.">
          {(o) => (
            <tr key={o.id} className="static">
              <td className="mono">
                <LabOrderLink id={o.id}>{o.order_no}</LabOrderLink>
              </td>
              <td>
                {longDate(o.ordered_at)}
                <small className="muted block">{o.items.map(testLabel).join(', ')}</small>
              </td>
              <td>
                <span className={`pill ${o.status === 'completed' ? 'ok' : 'status-arrived'}`}>{o.status === 'completed' ? 'Ready' : o.status === 'partial' ? 'Partly ready' : 'Pending'}</span>
              </td>
              <td className="num">
                {o.status !== 'pending' && (
                  <a className="link" href={`/lab/orders/${o.id}/print`} target="_blank" rel="noreferrer">
                    Report
                  </a>
                )}
              </td>
            </tr>
          )}
        </History>

        {/* Each of the next parts comes only to those whose work needs it; without it, the part is not drawn. */}
        {data.medicines_prescribed && (
          <History title="Medicines prescribed" anchor="medicines" rows={data.medicines_prescribed} empty="No medicines prescribed yet.">
            {(rx) => (
              <tr key={rx.key} className="static">
                <td>
                  {longDate(rx.date)}
                  <small className="muted block">
                    {rx.kind === 'visit' ? (
                      'At a visit'
                    ) : (
                      <>
                        On discharge · <IpdLink id={rx.admission_id}>{rx.ipd_no}</IpdLink>
                      </>
                    )}
                  </small>
                </td>
                <td>
                  {rx.doctor && <DoctorLink id={rx.doctor.id}>{rx.doctor.name}</DoctorLink>}
                  <ol className="rx-list">
                    {rx.medicines.map((m, i) => (
                      <li key={i}>
                        <MedicineLink id={m.medicine_id}>{m.medicine}</MedicineLink>
                        {m.directions && <small className="muted"> · {m.directions}</small>}
                      </li>
                    ))}
                  </ol>
                </td>
                <td className="num">
                  {rx.kind === 'visit' ? (
                    <a className="link" href={`/visits/${rx.appointment_id}/print`} target="_blank" rel="noreferrer">
                      Prescription
                    </a>
                  ) : (
                    // The summary's print is offered only to those who may see the summaries themselves.
                    data.discharge_summaries && (
                      <a className="link" href={`/ipd/${rx.admission_id}/summary/print`} target="_blank" rel="noreferrer">
                        Summary
                      </a>
                    )
                  )}
                </td>
              </tr>
            )}
          </History>
        )}

        {data.monthly_medicines && (
          <History title="Monthly medicines" anchor="monthly-medicines" rows={data.monthly_medicines} empty="No monthly medicine lists in the patient app.">
            {(s) => (
              <tr key={s.id} className="static">
                <td>
                  {longDate(s.next_due_on)}
                  <small className="muted block">Every month on day {s.day_of_month}</small>
                  {s.due_soon && <small className="soon block">Due this week</small>}
                </td>
                <td>
                  {s.title} {s.status === 'paused' && <span className="pill off">Paused</span>}
                  {s.notes && <small className="muted block">{s.notes}</small>}
                  <ol className="rx-list">
                    {s.items.map((item, i) => (
                      <li key={i}>
                        <MedicineLink id={item.medicine_id}>{item.name}</MedicineLink>
                        {item.quantity !== null && (
                          <>
                            {' '}
                            × <strong>{item.quantity}</strong>
                          </>
                        )}
                        {!item.medicine_id && <small className="muted"> (typed by the patient, not from our list)</small>}
                      </li>
                    ))}
                  </ol>
                </td>
                <td>
                  <small className="muted block">{s.last_prepared_on ? `Last made up ${longDate(s.last_prepared_on)}` : 'Not made up yet'}</small>
                </td>
              </tr>
            )}
          </History>
        )}

        <History title="Bills" anchor="bills" rows={data.bills} empty="No bills yet.">
          {(b) => (
            <tr key={b.id} className="static">
              <td className="mono">
                {user?.can_front_desk ? (
                  <Link className="link" to={`/front-desk/bills?open=${b.id}`} title="Open this bill at the front desk">
                    {b.bill_no}
                  </Link>
                ) : (
                  b.bill_no
                )}
              </td>
              <td>
                {stampDate(b.created_at)}
                <small className="muted block">
                  {KIND[b.kind]}
                  {b.lab_order ? ` · ${b.lab_order.order_no}` : ''}
                </small>
              </td>
              <td className="num">{rupees(b.total)}</td>
              <td className={`num ${b.due > 0 ? 'due' : 'settled'}`}>{b.cancelled_at ? <span className="pill status-cancelled">Cancelled</span> : settlement(b.due, b.moved_to_ipd, b.total)}</td>
              <td className="num">
                <a className="link" href={`/bills/${b.id}/print`} target="_blank" rel="noreferrer">
                  Print
                </a>
              </td>
            </tr>
          )}
        </History>

        <History title="Pharmacy bills" rows={data.pharmacy_bills} empty="No pharmacy bills yet.">
          {(sale) => (
            <tr key={sale.id} className="static">
              <td className="mono">
                {user?.can_run_pharmacy ? (
                  <Link className="link" to={`/pharmacy/bills?open=${sale.id}`} title="Open this bill in the pharmacy">
                    {sale.bill_no}
                  </Link>
                ) : (
                  sale.bill_no
                )}
              </td>
              <td>
                {longDate(sale.sold_at)}
                <small className="muted block">{medicinesOf(sale.id)}</small>
              </td>
              <td className="num">{rupees(sale.total)}</td>
              <td className={`num ${sale.due > 0 ? 'due' : 'settled'}`}>{settlement(sale.due, sale.ipd_transfer, sale.total)}</td>
              <td className="num">
                <a className="link" href={`/pharmacy/bills/${sale.id}/print`} target="_blank" rel="noreferrer">
                  Print
                </a>
              </td>
            </tr>
          )}
        </History>

        <History title="Admissions" rows={data.admissions} empty="Never admitted.">
          {(a) => (
            <tr key={a.id} className="static">
              <td className="mono">
                <Link className="link" to={`/ipd/${a.id}`}>
                  {a.ipd_no}
                </Link>
              </td>
              <td>
                {longDate(a.admitted_at)}
                {a.discharged_at ? ` to ${longDate(a.discharged_at)}` : ''}
                <small className="muted block">
                  <DoctorLink id={a.doctor.id}>{a.doctor.name}</DoctorLink>
                  {a.bed ? ` · ${bedName(a.bed)}` : ''}
                </small>
              </td>
              <td>
                <span className={`pill ${a.status === 'admitted' ? 'status-ongoing' : a.status === 'discharged' ? 'ok' : 'off'}`}>{ADMISSION_STATUS[a.status]}</span>
              </td>
              <td className={`num ${a.due > 0 ? 'due' : ''}`}>{a.due > 0 ? `${rupees(a.due)} due` : ''}</td>
            </tr>
          )}
        </History>

        {data.discharge_summaries && (
          <History title="Discharge summaries" anchor="discharge-summaries" rows={data.discharge_summaries} empty="No approved discharge summaries.">
            {(d) => (
              <tr key={d.admission_id} className="static">
                <td className="mono">
                  <IpdLink id={d.admission_id}>{d.ipd_no}</IpdLink>
                </td>
                <td>
                  {longDate(d.admitted_at)}
                  {d.discharged_at ? ` to ${longDate(d.discharged_at)}` : ''}
                  {d.doctor && (
                    <small className="muted block">
                      <DoctorLink id={d.doctor.id}>{d.doctor.name}</DoctorLink>
                    </small>
                  )}
                  {/* Only those who may read clinical notes are sent the diagnosis. */}
                  {d.diagnosis && <small className="muted block">{d.diagnosis}</small>}
                </td>
                <td>
                  <small className="muted block">Approved {longDate(d.approved_at)}</small>
                  {d.follow_up_on && <small className="muted block">Review on {longDate(d.follow_up_on)}</small>}
                </td>
                <td className="num">
                  <a className="link" href={`/ipd/${d.admission_id}/summary/print`} target="_blank" rel="noreferrer">
                    Print
                  </a>
                </td>
              </tr>
            )}
          </History>
        )}
      </div>

      <section className="card">
        <h2>Certificates and letters</h2>
        <PatientDocuments patient={p} canIssue={Boolean(user?.can_approve_ipd)} />
      </section>

      {user?.can_file_past_records && (
        <section className="card" id="old-papers">
          <div className="toolbar">
            <h2>Old paper records</h2>
            <span className="muted grow">Prescriptions, reports and summaries the patient brings from before. Scan them in; once checked, they join the case history.</span>
            <Link className="btn ghost small-btn" to="/past-records">
              All papers to check
            </Link>
          </div>
          <PastRecordsPanel patient={p} />
        </section>
      )}

      <section className="card">
        <h2>Attachments</h2>
        <AttachmentsPanel patient={p} />
      </section>
    </div>
  )
}
