import { FrontDeskTabs } from '../components/FrontDeskTabs'
import { PageBar } from '../components/PageBar'
import { MoneyByMode } from '../components/MoneyByMode'
import { useCallback, useEffect, useState } from 'react'
import { useLoadOnChange } from '../loading'
import { useRangeInAddress } from '../rangeInAddress'
import { useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { BillPanel } from '../components/BillPanel'
import { DateRange } from '../components/DateRange'
import { fullName, rupees, settlement, stampDate, stampTime } from '../format'
import type { BillKind, Patient, Service } from '../types'
import { PatientLink } from '../components/PatientLink'
import { LabOrderLink } from '../components/RecordLinks'
import { MakeVisit, type LooseBill } from '../components/MakeVisit'

type Row = {
  id: number
  bill_no: string
  kind: BillKind
  total: number
  paid: number
  due: number
  moved_to_ipd: number | null
  created_at: string
  cancelled_at?: string | null
  cancel_reason?: string | null
  patient: Pick<Patient, 'id' | 'uhid' | 'name' | 'title' | 'mobile'> | null
  appointment: { doctor: { name: string } | null } | null
  lab_order: { id: number; order_no: string } | null
  /** Only in the list of consultations billed with no visit: the consultation, and its doctor when it is a doctor's own. */
  consultation?: LooseBill['consultation']
}

/** "loose" is not a kind of bill: it is the list of consultations billed with no visit, on every date, to be made visits. */
type Shown = BillKind | '' | 'loose'
const KINDS: [Shown, string][] = [['', 'All'], ['appointment', 'Appointments'], ['lab', 'Lab'], ['other', 'Other services'], ['loose', 'Consultation, no visit']]
const KIND_LABEL: Record<BillKind, string> = { appointment: 'Appointment', lab: 'Lab', other: 'Other services' }

/** Every front desk and lab bill in a date range, or found by a search across all dates. */
export function AllBills() {
  const [from, to, setRange] = useRangeInAddress('today')
  const [query, setQuery] = useState('')
  // Coming from a patient's page, the bill named in the address opens straight away. From the To do screen, the list
  // of consultations billed with no visit opens (?loose=1), with one of them ready to be made a visit (&make=).
  const [params] = useSearchParams()
  const [kind, setKind] = useState<Shown>(params.get('loose') ? 'loose' : '')
  const [dueOnly, setDueOnly] = useState(false)
  const [bills, setBills] = useState<Row[] | null>(null)
  const [services, setServices] = useState<Service[]>([])
  const [open, setOpen] = useState<number | null>(Number(params.get('open')) || null)
  const loose = kind === 'loose'
  const searching = !loose && query.trim().length >= 2
  const [making, setMaking] = useState<number | null>(Number(params.get('make')) || null)
  const toMake = loose && making ? bills?.find((b) => b.id === making && b.consultation) : undefined

  const load = useCallback(() => {
    const asked = loose ? { loose: 1 } : { ...(searching ? { q: query.trim() } : { from, to }), kind: kind || undefined, due: dueOnly ? 1 : undefined }
    api.get<Row[]>('/bills', { params: asked }).then((res) => setBills(res.data))
  }, [from, to, query, searching, kind, loose, dueOnly])

  // At once when the screen opens; after a short pause when a search or filter changes.
  useLoadOnChange(load)
  useEffect(() => {
    api.get<Service[]>('/services').then((res) => setServices(res.data))
  }, [])
  // Money that came in at the desk in the dates shown, by how it was paid. A search runs over all dates, so it has none.
  const [received, setReceived] = useState<{ key: string; amounts: Record<string, number> } | null>(null)
  useEffect(() => {
    api.get<{ received: Record<string, number> }>('/front-desk/money', { params: { from, to } }).then((res) => setReceived({ key: `${from}|${to}`, amounts: res.data.received })).catch(() => undefined)
  }, [from, to, bills])

  const sum = (key: 'total' | 'paid' | 'due') => Math.round((bills ?? []).reduce((total, b) => total + b[key], 0) * 100) / 100

  return (
    <>
    <FrontDeskTabs />
    <div className="split">
      <section className="card">
        <PageBar>
          <h1>All bills</h1>
          {!searching && !loose && <DateRange from={from} to={to} onChange={setRange} />}
          {!loose && <input className="search" type="search" placeholder="Bill no., patient, mobile or ID" title="Finds bills on every date." value={query} onChange={(e) => setQuery(e.target.value)} />}
        </PageBar>
        <div className="tabs">
          {KINDS.map(([value, label]) => (
            <button key={value} className={kind === value ? 'active' : ''} onClick={() => setKind(value)}>
              {label}
            </button>
          ))}
          {!loose && (
            <label className="check flush push">
              <input type="checkbox" checked={dueOnly} onChange={(e) => setDueOnly(e.target.checked)} />
              Only bills with money due
            </label>
          )}
        </div>
        {loose && (
          <p className="notice warn loose-note">
            Consultations that were billed as a plain service, on every date. Each is on no doctor’s list and is counted for no one. <strong>Make it a visit</strong> puts it with its doctor on the day it was billed; the bill and its payments stay as they are.
          </p>
        )}
        <div className="tiles small">
          <div className="tile"><span>Bills</span><strong>{bills?.length ?? 0}</strong></div>
          <div className="tile"><span>Billed</span><strong>{rupees(sum('total'))}</strong></div>
          <div className="tile"><span>Paid</span><strong>{rupees(sum('paid'))}</strong></div>
          <div className="tile"><span>Due</span><strong className={sum('due') > 0 ? 'due' : ''}>{rupees(sum('due'))}</strong></div>
        </div>
        {!searching && !loose && received?.key === `${from}|${to}` && (
          <MoneyByMode amounts={received.amounts} title="Money received in these dates, by how it was paid" note="At the front desk and lab, on bills and as deposits, less refunds. It counts money by the day it came in, so it can differ from “Paid”, which is about the bills listed." />
        )}
        <div className="table-wrap">
          {/* Long names wrap inside their column, so the list fits the screen without scrolling sideways. */}
          <table className="fit-table">
            <thead>
              <tr>
                <th>Bill</th>
                <th>Patient</th>
                <th>For</th>
                <th className="num">Billed</th>
                <th className="num">Paid</th>
                <th className="num">Due</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {bills?.map((b) => (
                <tr key={b.id} className={`static ${open === b.id ? 'selected' : ''}`}>
                  <td>
                    <button className="link mono" onClick={() => setOpen(b.id)}>
                      {b.bill_no}
                    </button>
                    <small className="muted block">
                      {stampDate(b.created_at)} {stampTime(b.created_at)}
                    </small>
                  </td>
                  <td className="fit-wrap">
                    {b.patient ? (
                      <>
                        <strong>
                          <PatientLink id={b.patient.id} bills>
                            {fullName(b.patient)}
                          </PatientLink>
                        </strong>
                        <small className="muted block">
                          {b.patient.uhid} · {b.patient.mobile}
                        </small>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="fit-wrap">
                    {KIND_LABEL[b.kind]}
                    <small className="muted block">
                      {b.lab_order ? (
                        <>
                          Order <LabOrderLink id={b.lab_order.id}>{b.lab_order.order_no}</LabOrderLink>
                        </>
                      ) : b.consultation ? (
                        // The consultation on it, and whose it is when it is a doctor's own. The step that puts it
                        // right sits here with it, in sight on a narrow screen too.
                        <>
                          {b.consultation.name}
                          {b.consultation.doctor?.name ? ` · ${b.consultation.doctor.name}` : ''}
                          <button type="button" className="btn ghost small-btn make-visit-btn" onClick={() => setMaking(b.id)} title={`Make bill ${b.bill_no} a visit to its doctor`}>
                            Make it a visit
                          </button>
                        </>
                      ) : (
                        (b.appointment?.doctor?.name ?? '')
                      )}
                    </small>
                  </td>
                  <td className="num">{rupees(b.total)}</td>
                  <td className="num">{rupees(b.paid)}</td>
                  <td className={`num ${b.due > 0 ? 'due strong' : 'settled'}`}>{b.cancelled_at ? <span className="pill off" title={b.cancel_reason ?? ''}>Cancelled</span> : settlement(b.due, b.moved_to_ipd, b.total)}</td>
                  <td className="num actions">
                    <a className="link" href={`/bills/${b.id}/print`} target="_blank" rel="noreferrer">
                      Print
                    </a>
                  </td>
                </tr>
              ))}
              {bills && bills.length === 0 && (
                <tr className="empty">
                  <td colSpan={7}>{loose ? 'No consultation is billed without a visit. Nothing to put right.' : searching ? 'No bills match this search.' : 'No bills in this period.'}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {bills && bills.length === 500 && <p className="muted small">Showing the newest 500. Narrow the dates or search to see others.</p>}
      </section>

      {open && <BillPanel key={open} billId={open} services={services} onClose={() => setOpen(null)} onChange={load} />}
      {toMake && toMake.consultation && <MakeVisit key={toMake.id} bill={{ ...toMake, consultation: toMake.consultation }} onClose={() => setMaking(null)} onDone={load} />}
    </div>
    </>
  )
}
