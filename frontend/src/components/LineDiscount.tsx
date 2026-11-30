import { useState } from 'react'
import { api, fieldErrors } from '../api'
import { PAYMENT_MODES, modeLabel, rupees } from '../format'
import { ask } from '../questions'
import { useSendOnce } from '../sendOnce'
import { BillDiscountBox } from './BillDiscountBox'
import { discountRupees, type BillDiscount } from './billDiscount'
import type { DayBill } from './dayBillsData'
import { DiscountWhy } from './DiscountWhy'
import { noWhy, whyFields } from './discountFields'
import { Popup } from './Popup'

type Props = {
  bill: DayBill
  line: DayBill['items'][number]
  patientName: string
  onClose: () => void
  /** Called once the discount is saved, so the bills are read again. */
  onSaved: () => void
}

const paise = (rupees: number) => Math.round(rupees * 100) / 100

/**
 * The discount on one line already on a bill, a service or a lab test alike: given, changed or taken off in a small
 * window of its own, opened from the line's Disc. cell. Typed in rupees or as a percentage of the line. The bill keeps
 * why it was given and who allowed it; if the bill then comes to less than was paid, the difference goes back in the
 * same step.
 */
export function LineDiscount({ bill, line, patientName, onClose, onSaved }: Props) {
  // What the line is charged before any discount.
  const charge = paise(line.unit_price * line.quantity)
  const [discount, setDiscount] = useState<BillDiscount>({ mode: 'amount', typed: line.discount > 0 ? String(line.discount) : '' })
  const [why, setWhy] = useState(noWhy)
  // Money goes back the way it came, unless the desk says otherwise.
  const [refundMode, setRefundMode] = useState(() => bill.payments.find((p) => p.type === 'payment' && PAYMENT_MODES.some((m) => m.value === p.mode))?.mode ?? 'cash')
  const [error, setError] = useState('')
  const [busy, once] = useSendOnce()

  const now = discountRupees(discount, charge)
  const tooMuch = discount.mode === 'percent' ? Number(discount.typed || 0) > 100 : Number(discount.typed || 0) > charge
  const same = now === paise(line.discount)
  // What the line and the bill come to with this discount: GST is on what is left of the line.
  const net = paise(charge - now)
  const comesTo = paise(net + paise((net * (line.gst_percent ?? 0)) / 100))
  const billWorth = paise(bill.total - line.amount + comesTo)
  const excess = paise(bill.paid - billWorth)
  const needsWhy = now > 0 && !bill.discount_reason

  const save = async () => {
    if (busy || same || tooMuch) return
    setError('')
    if (excess > 0 && !(await ask({ title: `Save the discount and refund ${rupees(excess)}?`, sub: `Bill ${bill.bill_no} · ${patientName}`, body: `The bill comes to ${rupees(billWorth)}, less than the ${rupees(bill.paid)} paid, so ${rupees(excess)} is given back by ${modeLabel(refundMode)}.`, yes: `Save and refund ${rupees(excess)}`, no: 'Go back', danger: true }))) return
    await once(() =>
      api
        .put(`/bills/${bill.id}/items/${line.id}`, { line_discount: now, ...(excess > 0 ? { refund_excess: true, refund_mode: refundMode } : {}), ...(needsWhy ? whyFields(why) : {}) })
        .then(() => {
          onSaved()
          onClose()
        })
        .catch((err) => setError(Object.values(fieldErrors(err))[0] ?? 'The discount was not saved. Open the bill and try there.')),
    )
  }

  return (
    <Popup
      size="slim"
      kind="line-discount"
      title={`Discount on ${line.description}`}
      sub={`Bill ${bill.bill_no} · ${patientName}`}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
      busy={busy}
      // A discount typed and not saved (also one the server refused) is asked about before Escape or Close loses it.
      unsaved={!same}
      foot={
        <>
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className={`btn ${excess > 0 && !tooMuch ? 'danger-btn' : 'primary'}`} disabled={busy || same || tooMuch}>
            {busy ? 'Saving…' : tooMuch || same ? 'Save discount' : excess > 0 ? `Save and refund ${rupees(excess)}` : now === 0 ? 'Take the discount off' : 'Save discount'}
          </button>
        </>
      }
    >
      <dl className="line-discount-sum">
        <div>
          <dt>Charge</dt>
          <dd>
            {line.quantity !== 1 && (
              <small className="muted">
                {line.quantity} × {rupees(line.unit_price)} ={' '}
              </small>
            )}
            {rupees(charge)}
          </dd>
        </div>
        <div>
          <dt>Discount</dt>
          <dd>
            <BillDiscountBox label={`Discount on ${line.description}`} value={discount} onChange={setDiscount} subtotal={charge} />
          </dd>
        </div>
        <div className="total">
          <dt>Comes to{(line.gst_percent ?? 0) > 0 ? ', with GST' : ''}</dt>
          <dd>{rupees(tooMuch ? paise(line.amount) : comesTo)}</dd>
        </div>
      </dl>

      {needsWhy && <DiscountWhy id="line-discount-why" value={why} onChange={setWhy} />}
      {now > 0 && bill.discount_reason && (
        <p className="muted line-discount-note">
          Discount on this bill: {bill.discount_reason} · allowed by {bill.discount_allowed_by}
        </p>
      )}

      {excess > 0 && !tooMuch && (
        <div className="notice warn line-discount-refund">
          <span>
            {rupees(bill.paid)} is paid on this bill, and it would come to {rupees(billWorth)}: <strong>{rupees(excess)}</strong> is given back.
          </span>
          <label className="row refund-by">
            <small className="muted">Refund by</small>
            <select value={refundMode} onChange={(e) => setRefundMode(e.target.value)} aria-label="Refund mode">
              {PAYMENT_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {error && <div className="form-error">{error}</div>}
    </Popup>
  )
}
