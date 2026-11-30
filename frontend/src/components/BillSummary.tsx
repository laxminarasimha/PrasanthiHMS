import type { ReactNode } from 'react'
import { rupees } from '../format'

/** A bill's money, as every bill in the app reads it out. Amounts are in rupees; what is not given is not shown. */
export type BillMoney = {
  /** What the charges come to before anything is added or taken off. */
  charges: number
  /** GST on top of the charges (pharmacy prices already include it, and say so elsewhere). */
  tax?: number
  /** Rupees taken off the bill. */
  discount?: number
  /** How the discount was given: as a percentage, why, and who allowed it. */
  discountNote?: ReactNode
  /** The paise left off or added to make the bill whole rupees. */
  roundOff?: number
  /** What the bill comes to. */
  total: number
  /** Medicines taken back after the bill was made. */
  returned?: number
  /** Money kept from the patient: what was paid less what was refunded, as the bill holds it. */
  paid: number
  /** Money given back. */
  refunded?: number
  /** Of what was paid, the part taken from the patient's deposit. */
  fromDeposit?: number
  /** Put on the patient's IPD bill instead of being paid here. */
  onIpd?: number
  /** Still to be paid. */
  due: number
}

/**
 * A bill's money in one order everywhere, on screen and on paper: what was charged and what was added or taken off,
 * the total, then what was paid, refunded or moved to the IPD bill, and last what is still due. Each line says in
 * words what it is (a minus sign for what is taken off or given back), so nothing depends on colour alone. It only
 * reads figures: whatever changes a bill (a discount, a payment) is typed in its own box elsewhere.
 */
export function BillSummary({ money, paidBy, draft, overLabel = 'Paid over the bill' }: {
  money: BillMoney
  /** What money paid beyond the bill is: on an IPD case, an advance left (to use or to give back). */
  overLabel?: string
  /** How it was paid, on a printed bill: "Paid (Cash)". */
  paidBy?: string
  /** A bill still being written (the pharmacy counter): the figures stop at its total, shown large. */
  draft?: boolean
}) {
  const m = money
  const refunded = m.refunded ?? 0
  const handedOver = Math.round((m.paid + refunded) * 100) / 100
  const nothingCharged = m.total <= 0 && (m.returned ?? 0) <= 0
  return (
    <dl className="totals bill-summary">
      <dt>Charges</dt>
      <dd>{rupees(m.charges)}</dd>
      {(m.tax ?? 0) > 0 && (
        <>
          <dt>GST</dt>
          <dd>+{rupees(m.tax!)}</dd>
        </>
      )}
      {(m.discount ?? 0) > 0 && (
        <>
          <dt>Discount</dt>
          <dd>
            −{rupees(m.discount!)}
            {m.discountNote && <small className="muted block">{m.discountNote}</small>}
          </dd>
        </>
      )}
      {(m.roundOff ?? 0) !== 0 && (
        <>
          <dt>Round off</dt>
          <dd>
            {m.roundOff! > 0 ? '+' : '−'}
            {rupees(Math.abs(m.roundOff!))}
          </dd>
        </>
      )}
      <dt className="strong sum-line">Bill total</dt>
      <dd className={`strong sum-line${draft ? ' bill-total' : ''}`}>{rupees(m.total)}</dd>
      {/* A bill still being written stops at its total: what is paid is typed below it. */}
      {!draft && (
        <>
          {(m.returned ?? 0) > 0 && (
            <>
              <dt>Medicines returned</dt>
              <dd>−{rupees(m.returned!)}</dd>
            </>
          )}
          <dt>Paid{paidBy ? ` (${paidBy})` : ''}</dt>
          <dd>
            {rupees(handedOver)}
            {(m.fromDeposit ?? 0) > 0 && <small className="muted block">{rupees(m.fromDeposit!)} of it from the deposit</small>}
          </dd>
          {refunded > 0 && (
            <>
              <dt>Refunded</dt>
              <dd>−{rupees(refunded)}</dd>
            </>
          )}
          {(m.onIpd ?? 0) > 0 && (
            <>
              <dt>On the IPD bill</dt>
              <dd>{rupees(m.onIpd!)}</dd>
            </>
          )}
          <dt className="strong sum-line">{m.due < 0 ? overLabel : 'Due'}</dt>
          <dd className={`strong sum-line ${m.due > 0 ? 'due' : 'settled'}`}>
            {m.due > 0 ? rupees(m.due) : m.due < 0 ? rupees(-m.due) : nothingCharged ? 'Nothing · no charge' : (m.onIpd ?? 0) > 0 ? 'Nothing · on the IPD bill' : 'Nothing · paid in full'}
          </dd>
        </>
      )}
    </dl>
  )
}
