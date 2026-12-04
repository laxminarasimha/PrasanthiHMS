import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { api } from '../api'
import { HospitalGstin, PaperBar, PaperFooter, PaperHeader } from '../components/PrintPaper'
import { paperClass, useAutoPrint, useGivenOnPaper, usePrintPaper } from '../printPaper'
import { modeLabel, rupees, fullName, stampDate } from '../format'
import type { Bill } from '../types'
import { BillSummary } from '../components/BillSummary'

/** A plain receipt page meant for the printer; opens the print dialog once loaded. */
export function BillPrint() {
  const { id } = useParams()
  const [bill, setBill] = useState<Bill | null>(null)
  const paper = usePrintPaper(['a4', 'a5', 'thermal'])

  useEffect(() => {
    api.get<Bill>(`/bills/${id}`).then((res) => setBill(res.data))
  }, [id])
  useAutoPrint(Boolean(bill) && paper.ready)
  useGivenOnPaper(Boolean(bill) && !bill?.cancelled_at && paper.ready, bill?.patient.id, bill?.items.map((item) => item.id) ?? [])

  if (!bill) return <p className="loading">Loading bill…</p>

  return (
    <div className={`receipt ${paperClass(paper)}`}>
      <PaperBar paper={paper} />
      <PaperHeader paper={paper}>
        <h2>Bill / Receipt</h2>
      </PaperHeader>

      {bill.cancelled_at && <p className="form-error">This bill was cancelled: {bill.cancel_reason}</p>}
      <div className="receipt-meta">
        <div>
          <strong>{fullName(bill.patient)}</strong>
          <br />
          Patient ID: {bill.patient.uhid} · {bill.patient.age_label} / {bill.patient.gender.charAt(0).toUpperCase()}
          <br />
          Mobile: {bill.patient.mobile}
        </div>
        <div className="right">
          Bill no: <strong>{bill.bill_no}</strong>
          <br />
          Date: {stampDate(bill.created_at)}
          {bill.appointment && (
            <>
              <br />
              Doctor: {bill.appointment.doctor.name}
            </>
          )}
          <HospitalGstin paper={paper} />
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th className="col-extra">#</th>
            <th className="col-name">Service</th>
            <th className="num">Qty</th>
            <th className="num">Price</th>
            <th className="num col-extra">GST</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {bill.items.map((item, i) => (
            <tr key={item.id}>
              <td className="col-extra">{i + 1}</td>
              <td className="col-name">{item.description}</td>
              <td className="num">{item.quantity}</td>
              <td className="num">{rupees(item.unit_price)}</td>
              <td className="num col-extra">{rupees(item.tax)}</td>
              <td className="num">{rupees(item.amount + item.tax)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <BillSummary
        money={{
          charges: bill.subtotal,
          tax: bill.tax,
          discount: bill.discount,
          total: bill.total,
          paid: bill.paid,
          refunded: bill.payments.filter((p) => p.type === 'refund').reduce((sum, p) => sum + p.amount, 0),
          fromDeposit: bill.payments.filter((p) => p.type === 'payment' && p.mode === 'deposit').reduce((sum, p) => sum + p.amount, 0),
          due: bill.due,
        }}
      />

      {bill.payments.length > 0 && (
        <p className="receipt-payments">
          {bill.payments
            .map((p) => `${p.type === 'refund' ? 'Refund' : 'Paid'} ${rupees(p.amount)} by ${modeLabel(p.mode)}${p.reference ? ` (${p.reference})` : ''}`)
            .join(' · ')}
        </p>
      )}

      <PaperFooter paper={paper} />
    </div>
  )
}
