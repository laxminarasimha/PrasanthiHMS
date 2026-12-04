import { Fragment, useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { HospitalGstin, PaperBar, PaperFooter, PaperHeader } from '../components/PrintPaper'
import { longDate, modeLabel, rupees, stampTime } from '../format'
import { paperClass, useAutoPrint, useGivenOnPaper, usePrintPaper } from '../printPaper'
import type { BillKind } from '../types'

type DayBill = {
  id: number
  bill_no: string
  kind: BillKind
  order_no: string | null
  created_at: string
  doctor: string | null
  discount: number
  total: number
  paid: number
  due: number
  cancelled_at: string | null
  items: { id: number; description: string; quantity: number; unit_price: number; amount: number; added_at?: string | null }[]
  payments: { type: 'payment' | 'refund'; mode: string; amount: number }[]
}
type Day = { date: string; patient: { id: number; uhid: string; title: string | null; name: string; gender: string; age_label: string; mobile: string }; bills: DayBill[]; total: number; paid: number; due: number }

const KIND: Record<BillKind, string> = { appointment: 'Consultation and services', lab: 'Lab tests', other: 'Other services' }

/**
 * Everything billed to one patient on one day, on one sheet: each bill with its lines, then what it all comes to.
 * For the patient who was billed several times in a visit and wants a single paper to take away.
 *
 * With `?items=4,5` it is a sheet of those lines alone: what was added after the morning's bill was printed (the owner,
 * 2026-12-04: "individual bill for only the things which we haven't given print"). It still says where the whole day
 * stands, so the patient sees what is owed in all.
 */
export function DayBillsPrint() {
  const { id, date } = useParams()
  const [day, setDay] = useState<Day | null>(null)
  const paper = usePrintPaper(['a4', 'a5', 'thermal'])

  useEffect(() => {
    api.get<Day>('/front-desk/day-bills', { params: { patient_id: id, date } }).then((res) => setDay(res.data))
  }, [id, date])
  // A cancelled bill is a record of a mistake, not something to hand to the patient.
  const only = (useSearchParams()[0].get('items') ?? '').split(',').map(Number).filter((n) => n > 0)
  const added = only.length > 0
  // `?one=1` with the lines: a bill of one service by itself, asked for from its row (the owner, 2026-12-04). It shows
  // that service and its amount only, not where the rest of the day stands.
  const [asked] = useSearchParams()
  const one = added && asked.get('one') === '1'
  const bills = (day?.bills.filter((b) => !b.cancelled_at) ?? []).map((b) => (added ? { ...b, items: b.items.filter((item) => only.includes(item.id)) } : b)).filter((b) => b.items.length > 0 || !added)
  const ready = Boolean(day) && bills.length > 0 && paper.ready
  useAutoPrint(ready)
  useGivenOnPaper(ready, day?.patient.id, bills.flatMap((b) => b.items.map((item) => item.id)))

  if (!day) return <p className="loading">Loading the bills…</p>
  if (bills.length === 0) return <p className="loading">{added ? 'These lines are no longer on the bills of' : 'Nothing was billed to this patient on'} {longDate(day.date)}.</p>
  const addedTotal = bills.reduce((sum, b) => sum + b.items.reduce((s, item) => s + item.amount, 0), 0)

  // How the money came in over all the bills, by mode, with refunds taken off.
  const byMode = new Map<string, number>()
  for (const p of bills.flatMap((b) => b.payments)) byMode.set(p.mode, (byMode.get(p.mode) ?? 0) + (p.type === 'refund' ? -p.amount : p.amount))
  const modes = [...byMode.entries()].filter(([mode, amount]) => mode !== 'ipd' && Math.abs(amount) > 0.004)
  const name = `${day.patient.title ? `${day.patient.title} ` : ''}${day.patient.name}`

  return (
    <div className={`receipt ${paperClass(paper)}`}>
      <PaperBar paper={paper} />
      <PaperHeader paper={paper}>
        <h2>{one ? 'Bill' : added ? 'Bill for added services' : 'Bills for the day'}</h2>
      </PaperHeader>

      <div className="receipt-meta">
        <div>
          <strong>{name}</strong>
          <br />
          Patient ID: {day.patient.uhid} · {day.patient.age_label} / {day.patient.gender.charAt(0).toUpperCase()}
          <br />
          Mobile: {day.patient.mobile}
        </div>
        <div className="right">
          Date: <strong>{longDate(day.date)}</strong>
          <br />
          {added ? 'On' : bills.length} {bills.length === 1 ? 'bill' : 'bills'}{added ? '' : ':'} {bills.map((b) => b.bill_no).join(', ')}
          <HospitalGstin paper={paper} />
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th className="col-name">Service</th>
            <th className="num">Qty</th>
            <th className="num">Price</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {bills.map((b) => (
            <Fragment key={b.id}>
              <tr className="bill-group">
                <td colSpan={4} className="col-name">
                  <strong>{KIND[b.kind]}</strong> · {b.bill_no}
                  {b.order_no ? ` · ${b.order_no}` : ''} · {added && !one ? 'added ' : ''}{stampTime((added && b.items[0]?.added_at) || b.created_at)}
                  {b.doctor ? ` · ${b.doctor}` : ''}
                </td>
              </tr>
              {b.items.map((item) => (
                <tr key={item.id}>
                  <td className="col-name">{item.description}</td>
                  <td className="num">{item.quantity}</td>
                  <td className="num">{rupees(item.unit_price)}</td>
                  <td className="num">{rupees(item.amount)}</td>
                </tr>
              ))}
              <tr className="bill-group-foot">
                <td colSpan={3} className="num">
                  {!added && b.discount > 0 ? `Discount ${rupees(b.discount)} · ` : ''}
                  {one ? 'Total' : added ? `Added on ${b.bill_no}` : `${b.bill_no} total`}
                </td>
                <td className="num">
                  <strong>{rupees(added ? b.items.reduce((sum, item) => sum + item.amount, 0) : b.total)}</strong>
                </td>
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>

      {!one && (
      <dl className="totals">
        {added && (
          <>
            <dt className="strong">Added services</dt>
            <dd className="strong">{rupees(addedTotal)}</dd>
          </>
        )}
        <dt className={added ? '' : 'strong'}>Total for the day</dt>
        <dd className={added ? '' : 'strong'}>{rupees(day.total)}</dd>
        <dt>Paid</dt>
        <dd>{rupees(day.paid)}</dd>
        <dt className="strong">Balance due</dt>
        <dd className="strong">{rupees(day.due)}</dd>
      </dl>
      )}

      {!one && modes.length > 0 && <p className="receipt-payments">{modes.map(([mode, amount]) => `${amount < 0 ? 'Refunded' : 'Paid'} ${rupees(Math.abs(amount))} by ${modeLabel(mode)}`).join(' · ')}</p>}

      <PaperFooter paper={paper} />
    </div>
  )
}
