import { useEffect, useState, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { api } from '../../api'
import { HospitalGstin, PaperBar, PaperFooter, PaperHeader } from '../../components/PrintPaper'
import { useAutoPrint, usePrintPaper, type Paper } from '../../printPaper'
import { ADMISSION_STATUS, bedName, clock, longDate, modeLabel, rupees, fullName } from '../../format'
import type { Admission, AdmissionCharge } from '../../types'
import { count, stayDays, wholeBillTitle } from './billParts'
import { BillSummary } from '../../components/BillSummary'

type NumberedBill = NonNullable<Admission['bills']>[number]

/** A numbered bill of the stay, printed on its own; opens the print dialog once loaded. The whole bill and the separate bills print from IpdBillsPrint. */
export function IpdPrint() {
  const { id, billId } = useParams()
  const [a, setA] = useState<Admission | null>(null)
  const paper = usePrintPaper()

  useEffect(() => {
    api.get<Admission>(`/ipd/admissions/${id}`).then((res) => setA(res.data))
  }, [id])
  useAutoPrint(Boolean(a) && paper.ready)

  if (!a) return <p className="loading">Loading bill…</p>

  // One numbered bill lists only its own charges; the whole-case bill lists everything.
  const bill = billId ? a.bills?.find((b) => String(b.id) === billId) : undefined
  if (billId && !bill) return <p className="form-error">This bill was cancelled or does not belong to this case.</p>

  return (
    <div className="receipt prescription">
      <PaperBar paper={paper} />
      <PaperHeader paper={paper}>
        <h2>{wholeBillTitle(a, bill)}</h2>
      </PaperHeader>
      <WholeBillBody a={a} bill={bill} paper={paper} />
      <PaperFooter paper={paper} />
    </div>
  )
}

/**
 * Whose stay a bill is for, and the stay itself: the block under the heading of every inpatient bill. `right` goes
 * above the stay's own facts. The separate bills (summary and break-up) also give the address, the days of stay and the
 * day the bill is issued (`issued`), as the hospital's own final bill did.
 */
export function StayMeta({ a, paper, right, issued }: { a: Admission; paper: Paper; right?: ReactNode; issued?: string }) {
  const address = issued ? [a.patient.address, a.patient.city].filter(Boolean).join(', ') : ''
  const days = stayDays(a.admitted_at, a.discharged_at)
  return (
    <div className="receipt-meta">
      <div>
        <strong>{fullName(a.patient)}</strong>
        <br />
        {a.patient.age_label} / {a.patient.gender.charAt(0).toUpperCase()} · Patient ID: {a.patient.uhid}
        <br />
        Mobile: {a.patient.mobile}
        {address && (
          <>
            <br />
            {address}
          </>
        )}
        <br />
        Doctor: {a.doctor.name}
        {a.gst_no && (
          <>
            <br />
            Patient's GSTIN: {a.gst_no}
          </>
        )}
        {a.payer && (
          <>
            <br />
            Bill to: {a.payer.name}
          </>
        )}
      </div>
      <div className="right">
        {right}
        IPD no: <strong>{a.ipd_no}</strong>
        <br />
        Admitted: {longDate(a.admitted_at)} {clock(a.admitted_at)}
        <br />
        {a.discharged_at ? `${ADMISSION_STATUS[a.status]}: ${longDate(a.discharged_at)} ${clock(a.discharged_at)}` : 'Still admitted'}
        {issued && ` (${count(days, 'day')}${a.discharged_at ? '' : ' so far'})`}
        {a.bed && (
          <>
            <br />
            {bedName(a.bed)}
          </>
        )}
        {issued && (
          <>
            <br />
            Issued: {longDate(issued)}
          </>
        )}
        <HospitalGstin paper={paper} label="Hospital GSTIN" />
      </div>
    </div>
  )
}

/**
 * The inpatient bill below its heading, as it has always printed: every charge of the stay in one list (or of one
 * numbered bill), the medicines under each pharmacy bill, then the stay's money, its payments, the approval and the
 * doctor's signature.
 */
export function WholeBillBody({ a, bill, paper }: { a: Admission; bill?: NumberedBill; paper: Paper }) {
  const charges = bill ? a.charges?.filter((c) => c.admission_bill_id === bill.id) : a.charges

  return (
    <>
      <StayMeta
        a={a}
        paper={paper}
        right={
          bill && (
            <>
              Bill no: <strong>{bill.bill_no}</strong>
              <br />
              Bill date: {longDate(bill.billed_on)}
              <br />
            </>
          )
        }
      />

      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Charge</th>
            <th className="num">Qty</th>
            <th className="num">Rate</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {charges?.map((c) => (
            <ChargeRow key={c.id} c={c} medicines={paper.ipdMedicines} />
          ))}
        </tbody>
      </table>

      {bill && (
        <>
          <dl className="totals">
            <dt className="strong">This bill</dt>
            <dd className="strong">{rupees(bill.total)}</dd>
          </dl>
          {bill.notes && <p className="receipt-payments">{bill.notes}</p>}
          <p className="receipt-payments">
            <strong>Whole stay so far</strong>
            {(a.bills?.length ?? 0) > 1 && `: bills ${a.bills!.map((b) => `${b.bill_no} ${rupees(b.total)}`).join(', ')}`}
          </p>
        </>
      )}

      <StayMoney a={a} />

      <div className="signature">
        <strong>{a.doctor.signature_text || a.doctor.name}</strong>
      </div>
    </>
  )
}

/**
 * One charge of an inpatient bill: its day, what it was (the tests under a lab line), how many, the rate (and any
 * discount on it) and the amount; with `medicines`, each medicine of a pharmacy bill under its line.
 */
export function ChargeRow({ c, medicines }: { c: AdmissionCharge; medicines: boolean }) {
  return (
    <>
      <tr>
        <td>{longDate(c.charged_on)}</td>
        <td>
          {c.description}
          {c.tests && c.tests.length > 0 && <small className="block">{c.tests.join(', ')}</small>}
        </td>
        <td className="num">{c.quantity}</td>
        <td className="num">
          {rupees(c.unit_price)}
          {c.discount > 0 && <small className="block">less {rupees(c.discount)}</small>}
        </td>
        <td className="num">{rupees(c.amount)}</td>
      </tr>
      {/* What the pharmacy bill was for: each medicine, for the patient to see what was given. The amounts are already in the line above. */}
      {medicines &&
        c.medicines?.map((m, i) => (
          <tr key={i} className="bill-medicine">
            <td />
            <td>
              {m.name}
              {m.returned > 0 ? ` (${m.returned} returned)` : ''}
            </td>
            <td className="num">{m.quantity}</td>
            <td className="num">{rupees(m.rate)}</td>
            <td className="num">({rupees(m.amount)})</td>
          </tr>
        ))}
    </>
  )
}

/** The stay's money in the bill's own order, its payments in one line, and the approval: on the whole bill and the summary. */
export function StayMoney({ a }: { a: Admission }) {
  return (
    <>
      <BillSummary
        overLabel="Advance to refund"
        money={{
          charges: a.total,
          discount: a.discount,
          total: a.net,
          paid: a.paid,
          refunded: (a.payments ?? []).filter((p) => p.type === 'refund').reduce((sum, p) => sum + p.amount, 0),
          due: a.due,
        }}
      />

      {(a.payments?.length ?? 0) > 0 && (
        <p className="receipt-payments">
          {a.payments!.map((p) => `${p.type === 'refund' ? 'Refund' : p.type === 'advance' ? 'Advance' : 'Paid'} ${rupees(p.amount)} by ${modeLabel(p.mode)}`).join(' · ')}
        </p>
      )}

      {a.bill_approved_at && (
        <p className="receipt-payments">
          Bill approved by {a.bill_approver?.name ?? 'the doctor'} on {longDate(a.bill_approved_at)} {clock(a.bill_approved_at)}
        </p>
      )}
    </>
  )
}
