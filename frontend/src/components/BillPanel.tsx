import { useEffect, useState, type FormEvent } from 'react'
import { DiscountWhy } from './DiscountWhy'
import { BillDiscountBox } from './BillDiscountBox'
import { BillSummary } from './BillSummary'
import { discountRupees, noDiscount, type BillDiscount } from './billDiscount'
import { noWhy, whyFields } from './discountFields'
import { isConsultation, offeredTo } from '../doctorFee'
import { useAuth } from '../auth'
import { api, fieldErrors } from '../api'
import { PAYMENT_MODES, modeLabel, rupees, stampDate, today } from '../format'
import type { Bill, BillItem, Payment, Service } from '../types'
import { ask } from '../questions'
import { useSendOnce } from '../sendOnce'
import { DepositBox } from './DepositBox'
import { SelectField, TextField } from './Field'
import { useBillingPreferences } from './useBillingPreferences'
import { PatientLink } from './PatientLink'
import { EarlierDate } from './EarlierDate'
import { dayOf, earlier } from '../earlierDay'
import { LabOrderLink } from './RecordLinks'
import { WorkFrame } from './WorkFrame'

type Props = {
  billId: number
  services: Service[]
  onClose: () => void
  /** Called after every change so the day list can refresh its amounts. */
  onChange: () => void
  /** Lets the front desk open another bill for the same patient and visit. */
  onAnotherBill?: (bill: Bill) => void
  /**
   * A window over the page, as every bill opens (the list behind waits, Escape and Close shut it, the keyboard goes
   * back to the row): live test 2026-11-30. "panel" draws it beside a list instead; no screen asks for that now.
   */
  as?: 'panel' | 'popup'
}

const KIND = { appointment: 'Appointment bill', lab: 'Lab bill', other: 'Other services bill' } as const

export function BillPanel({ billId, services, onClose, onChange, onAnotherBill, as = 'popup' }: Props) {
  const { user } = useAuth()
  const [bill, setBill] = useState<Bill | null>(null)
  const [error, setError] = useState('')
  const [line, setLine] = useState({ service_id: '', description: '', unit_price: '', quantity: '1', line_discount: '' })
  // The bill discount being typed, in rupees or as a percentage; the bill keeps the rupees it comes to.
  const [discount, setDiscount] = useState<BillDiscount>(noDiscount())
  const [why, setWhy] = useState(noWhy)
  const [refundMode, setRefundMode] = useState('cash')
  const [payType, setPayType] = useState<'payment' | 'refund'>('payment')
  const [amount, setAmount] = useState('')
  const prefs = useBillingPreferences()
  const [chosenMode, setMode] = useState<string | null>(null)
  const mode = chosenMode ?? prefs.default_payment_mode
  const [reference, setReference] = useState('')
  const [paidOn, setPaidOn] = useState(today)
  // The payment whose mode is being corrected, with what is typed for it.
  const [fixing, setFixing] = useState<Payment | null>(null)
  const [fix, setFix] = useState({ mode: 'cash', reference: '', reason: '' })
  const [notice, setNotice] = useState('')
  // Cancelling a bill made by mistake: why, and how the money already paid goes back.
  const [cancelling, setCancelling] = useState({ reason: '', mode: 'cash' })

  const apply = (next: Bill) => {
    setBill(next)
    setDiscount({ mode: 'amount', typed: next.discount ? String(next.discount) : '' })
    setWhy(noWhy)
    setAmount(next.due > 0 ? String(next.due) : '')
    setPayType('payment')
    setError('')
    setFixing(null)
  }

  useEffect(() => {
    api.get<Bill>(`/bills/${billId}`).then((res) => apply(res.data))
  }, [billId])

  // Runs one change against the API, then shows the updated bill or the reason it was refused. One at a time: while
  // a change is on its way, busy is true for the money buttons, and a second press of any of them sends nothing.
  const [busy, once] = useSendOnce()
  const run = async (request: () => Promise<{ data: Bill }>) =>
    (await once(async () => {
      try {
        apply((await request()).data)
        onChange()
        return true
      } catch (err) {
        setError(Object.values(fieldErrors(err))[0])
        return false
      }
    })) ?? false

  const pickService = (value: string) => {
    const service = services.find((s) => String(s.id) === value)
    setLine((l) => ({ ...l, service_id: value, description: service?.name ?? '', unit_price: service ? String(service.price) : l.unit_price }))
  }

  // The discount is of the whole bill: its charges and the GST on them.
  const base = bill ? Math.round((bill.subtotal + bill.tax) * 100) / 100 : 0
  const discountNow = discountRupees(discount, base)
  // A discount of more than the bill, or of more than 100%, cannot be applied.
  const discountTooBig = discount.mode === 'percent' ? Number(discount.typed || 0) > 100 : Number(discount.typed || 0) > base
  // A discount on a line is explained once per bill; a new bill discount is explained each time the amount changes.
  const lineNeedsWhy = Number(line.line_discount || 0) > 0 && !bill?.discount_reason
  const billNeedsWhy = discountNow > 0 && discountNow !== bill?.discount

  const addLine = async (e: FormEvent) => {
    e.preventDefault()
    const ok = await run(() =>
      api.post(`/bills/${billId}/items`, {
        service_id: line.service_id || null,
        description: line.description || null,
        unit_price: line.unit_price === '' ? null : line.unit_price,
        quantity: line.quantity || 1,
        line_discount: line.line_discount || 0,
        ...(lineNeedsWhy ? whyFields(why) : {}),
      }),
    )
    if (ok) setLine({ service_id: '', description: '', unit_price: '', quantity: '1', line_discount: '' })
  }

  const pay = async (e: FormEvent) => {
    e.preventDefault()
    if (!bill) return
    // Money going back out is asked about first, naming whose bill, how much and how; taking money in is not.
    if (payType === 'refund' && !(await ask({ title: `Refund ${rupees(Number(amount))} to ${bill.patient.name}?`, sub: `Bill ${bill.bill_no} · by ${modeLabel(mode)}`, body: 'It is recorded on this bill as money given back.', yes: `Refund ${rupees(Number(amount))}`, no: 'Go back', danger: true }))) return
    const ok = await run(() => api.post(`/bills/${billId}/payments`, { type: payType, amount, mode, reference: reference || null, paid_on: payType === 'payment' ? earlier(paidOn) : null }))
    if (ok) {
      setReference('')
      setPaidOn(today())
    }
  }

  /** Takes one charge off the bill, once the person has seen which and for how much. */
  const removeLine = async (item: BillItem) => {
    if (!bill) return
    const charge = rupees(item.amount + item.tax)
    if (!(await ask({ title: `Remove this charge from bill ${bill.bill_no}?`, sub: `${bill.patient.name} · ${bill.patient.uhid}`, body: `${item.description}${item.quantity > 1 ? ` × ${item.quantity}` : ''}, ${charge}, comes off the bill.`, yes: 'Remove charge', no: 'Keep it', danger: true }))) return
    await run(() => api.delete(`/bills/${billId}/items/${item.id}`))
  }

  const fixMode = async (e: FormEvent) => {
    e.preventDefault()
    if (!fixing) return
    setNotice('')
    const ok = await run(() => api.put(`/bills/${billId}/payments/${fixing.id}`, { mode: fix.mode, reference: fix.reference.trim() || null, reason: fix.reason }))
    if (ok) setNotice(`Recorded as ${modeLabel(fix.mode)} now. The change is kept in the record with your reason.`)
  }
  // Staff who take money on these bills may correct how it was entered.
  const canFix = Boolean(user?.can_front_desk || user?.can_run_lab)

  if (!bill) {
    return (
      <WorkFrame as={as} title="Bill" focus="window" onClose={onClose}>
        <p className="loading">Loading bill…</p>
      </WorkFrame>
    )
  }

  // A cancelled bill is only a record: what it was, who cancelled it and why. Nothing on it can be changed.
  if (bill.cancelled_at) {
    return (
      <WorkFrame
        as={as}
        focus="window"
        onClose={onClose}
        title={
          <>
            Bill {bill.bill_no} <span className="pill status-cancelled">Cancelled</span>
          </>
        }
        sub={
          <>
            <PatientLink id={bill.patient.id} bills>
              {bill.patient.name}
            </PatientLink>{' '}
            · {bill.patient.uhid} · {KIND[bill.kind]}
          </>
        }
      >
        <p className="form-error">
          Cancelled on {stampDate(bill.cancelled_at)}
          {bill.canceller ? ` by ${bill.canceller.name}` : ''}: {bill.cancel_reason}
        </p>
        <table className="compact">
          <tbody>
            {bill.items.map((item) => (
              <tr key={item.id} className="static faded">
                <td>
                  <s>{item.description}</s>
                </td>
                <td className="num">{item.quantity}</td>
                <td className="num">
                  <s>{rupees(item.amount + item.tax)}</s>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">This bill counts for nothing now. Its lines are kept only as a record of what was entered.</p>
        {bill.payments.length > 0 && (
          <ul className="history">
            {bill.payments.map((p) => (
              <li key={p.id}>
                <span>
                  {p.type === 'refund' ? 'Refunded' : 'Paid'} · {modeLabel(p.mode)}
                  {p.reference ? ` · ${p.reference}` : ''}
                </span>
                <strong>{rupees(p.amount)}</strong>
              </li>
            ))}
          </ul>
        )}
      </WorkFrame>
    )
  }

  // A discount that takes the bill below what is paid needs the difference handed back.
  const worth = base - discountNow
  const excess = Math.round((bill.paid - worth) * 100) / 100
  const isLab = bill.kind === 'lab'
  const sum = (type: Payment['type'], depositOnly = false) => Math.round(bill.payments.filter((p) => p.type === type && (!depositOnly || p.mode === 'deposit')).reduce((all, p) => all + p.amount, 0) * 100) / 100

  return (
    <WorkFrame
      as={as}
      focus="window"
      onClose={onClose}
      title={`Bill ${bill.bill_no}`}
      sub={
        <>
          <PatientLink id={bill.patient.id} bills>
            {bill.patient.name}
          </PatientLink>{' '}
          · {bill.patient.uhid} · {KIND[bill.kind]}
          {bill.lab_order ? (
            <>
              {' · '}
              <LabOrderLink id={bill.lab_order.id}>{bill.lab_order.order_no}</LabOrderLink>
            </>
          ) : null}
          {bill.entered_at && (
            <small className="muted block">
              Dated {stampDate(bill.created_at)} · entered on {stampDate(bill.entered_at)}
            </small>
          )}
        </>
      }
      actions={
        <a className="btn ghost" href={`/bills/${bill.id}/print`} target="_blank" rel="noreferrer" title={`Prints bill ${bill.bill_no} as it is saved now. Nothing on it changes.`}>
          Print this bill
        </a>
      }
    >

      <table className="compact">
        <thead>
          <tr>
            <th>Service</th>
            <th className="num">Qty</th>
            <th className="num">Price</th>
            <th className="num">Disc.</th>
            <th className="num">Amount</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {bill.items.map((item) => (
            <tr key={item.id} className="static">
              <td>
                {item.description}
                {item.gst_percent > 0 && <small className="muted"> +{item.gst_percent}% GST</small>}
              </td>
              <td className="num">{item.quantity}</td>
              <td className="num">{rupees(item.unit_price)}</td>
              <td className="num">{item.discount > 0 ? rupees(item.discount) : '—'}</td>
              <td className="num">{rupees(item.amount)}</td>
              <td className="num">
                {!isLab && (
                  <button className="link danger" title="Remove from bill" disabled={busy} onClick={() => void removeLine(item)}>
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
          {bill.items.length === 0 && (
            <tr className="empty">
              <td colSpan={6}>No services on this bill yet.</td>
            </tr>
          )}
        </tbody>
      </table>

      {isLab ? (
        <p className="muted small">Lab tests are added or changed from the Lab screen.</p>
      ) : (
        <form className="line-row bill-add" onSubmit={addLine}>
          <select className="line-what" value={line.service_id} onChange={(e) => pickService(e.target.value)} aria-label="Service to add">
            <option value="">Choose a service…</option>
            {/* A consultation is added only to its own visit's bill, and only what that visit's doctor gives. */}
            {services
              .filter((s) => !isConsultation(s) || (bill.appointment?.doctor ? offeredTo(services, String(bill.appointment.doctor.id)).includes(s) : false))
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} — {rupees(s.price)}
                </option>
              ))}
          </select>
          <input className="line-what" placeholder="or type a charge" value={line.description} onChange={(e) => setLine((l) => ({ ...l, description: e.target.value }))} aria-label="Charge description" />
          <input type="number" min={0} step="0.01" placeholder="Price ₹" value={line.unit_price} disabled={Boolean(line.service_id) && !user?.can_change_price} onChange={(e) => setLine((l) => ({ ...l, unit_price: e.target.value }))} aria-label="Price" />
          <input type="number" min={1} placeholder="Qty" value={line.quantity} onChange={(e) => setLine((l) => ({ ...l, quantity: e.target.value }))} aria-label="Quantity" />
          <input type="number" min={0} step="0.01" placeholder="Disc. ₹" value={line.line_discount} onChange={(e) => setLine((l) => ({ ...l, line_discount: e.target.value }))} aria-label="Line discount" />
          <button className="btn ghost" disabled={busy || (!line.service_id && !line.description.trim()) || line.unit_price === ''}>
            Add
          </button>
        </form>
      )}

      {lineNeedsWhy && <DiscountWhy id="line-why" value={why} onChange={setWhy} />}

      {/* What changes the bill is typed here, apart from the figures below, which only read what is saved. */}
      <form
        className="discount-row"
        onSubmit={async (e) => {
          e.preventDefault()
          // A discount that leaves the bill worth less than was paid gives the difference back: that is asked first.
          if (excess > 0 && !(await ask({ title: `Apply the discount and refund ${rupees(excess)}?`, sub: `Bill ${bill.bill_no} · ${bill.patient.name}`, body: `The bill comes to ${rupees(worth)}, less than the ${rupees(bill.paid)} paid, so ${rupees(excess)} is given back by ${modeLabel(refundMode)}.`, yes: `Apply and refund ${rupees(excess)}`, no: 'Go back', danger: true }))) return
          void run(() => api.put(`/bills/${billId}`, { discount: discountNow, ...(excess > 0 ? { refund_excess: true, refund_mode: refundMode } : {}), ...(billNeedsWhy ? whyFields(why) : {}) }))
        }}
      >
        <span className="field-label">Bill discount</span>
        <BillDiscountBox value={discount} onChange={setDiscount} subtotal={base} />
        <button className="btn ghost" disabled={busy || discountTooBig || discountNow === bill.discount}>
          {discountTooBig ? 'Apply discount' : excess > 0 ? `Apply and refund ${rupees(excess)}` : discountNow === 0 && bill.discount > 0 ? 'Take the discount off' : 'Apply discount'}
        </button>
      </form>
      {billNeedsWhy && <DiscountWhy id="bill-why" value={why} onChange={setWhy} />}
      {excess > 0 && !discountTooBig && (
        <div className="row refund-by">
          <small className="muted">Refund by</small>
          <select value={refundMode} onChange={(e) => setRefundMode(e.target.value)} aria-label="Refund mode">
            {PAYMENT_MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <BillSummary
        money={{
          charges: bill.subtotal,
          tax: bill.tax,
          discount: bill.discount,
          discountNote: bill.discount_reason ? `${bill.discount_reason} · allowed by ${bill.discount_allowed_by}` : undefined,
          total: bill.total,
          paid: bill.paid,
          refunded: sum('refund'),
          fromDeposit: sum('payment', true),
          due: bill.due,
        }}
      />

      <DepositBox patientId={bill.patient.id} balance={bill.deposit_balance ?? 0} onChange={(balance) => setBill((b) => (b ? { ...b, deposit_balance: balance } : b))} />
      {(bill.deposit_balance ?? 0) > 0 && bill.due > 0 && (
        <button type="button" className="btn ghost gap-top" disabled={busy} onClick={() => void run(() => api.post(`/bills/${billId}/use-deposit`, { amount: Math.min(bill.deposit_balance ?? 0, bill.due) }))}>
          Pay {rupees(Math.min(bill.deposit_balance ?? 0, bill.due))} from the deposit
        </button>
      )}

      {error && !fixing && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <h3>{payType === 'payment' ? 'Collect payment' : 'Give refund'}</h3>
      <form onSubmit={pay}>
        <div className="grid three">
          <TextField label="Amount (₹)" required type="number" min={0} step="0.01" value={amount} onChange={setAmount} />
          <SelectField label="Mode" required value={mode} onChange={setMode} options={PAYMENT_MODES} />
          <TextField label="Reference" placeholder="optional" value={reference} onChange={setReference} />
        </div>
        {payType === 'payment' && <EarlierDate what="money" value={paidOn} onChange={setPaidOn} min={dayOf(bill.created_at)} />}
        <div className="panel-foot between">
          <button
            type="button"
            className="link"
            onClick={() => {
              setPayType(payType === 'payment' ? 'refund' : 'payment')
              setAmount('')
            }}
          >
            {payType === 'payment' ? 'Give a refund instead' : 'Back to collecting payment'}
          </button>
          <button className={`btn primary${payType === 'refund' ? ' danger' : ''}`} disabled={busy || !amount || Number(amount) <= 0}>
            {busy ? 'Saving…' : payType === 'payment' ? 'Collect payment' : Number(amount) > 0 ? `Refund ${rupees(Number(amount))}` : 'Refund'}
          </button>
        </div>
      </form>

      {bill.payments.length > 0 && (
        <>
          <h3>Payment history</h3>
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          <ul className="history payments-list">
            {bill.payments.map((p) => (
              <li key={p.id}>
                <span>
                  {p.type === 'refund' ? 'Refund' : 'Payment'} · {modeLabel(p.mode)}
                  {p.reference ? ` · ${p.reference}` : ''}
                  <small className="muted">
                    {' '}
                    {new Date(p.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' })}
                    {p.entered_at ? ` (entered on ${stampDate(p.entered_at)})` : ''}
                    {p.receiver ? ` by ${p.receiver.name}` : ''}
                  </small>
                </span>
                {canFix && PAYMENT_MODES.some((m) => m.value === p.mode) && (
                  <button
                    type="button"
                    className="link"
                    title="Entered under the wrong mode? Correct it here"
                    onClick={() => {
                      setFixing(p)
                      setFix({ mode: p.mode, reference: p.reference ?? '', reason: '' })
                      setNotice('')
                      setError('')
                    }}
                  >
                    Change mode
                  </button>
                )}
                <strong className={p.type === 'refund' ? 'due' : ''}>
                  {p.type === 'refund' ? '−' : ''}
                  {rupees(p.amount)}
                </strong>
              </li>
            ))}
          </ul>
          {fixing && (
            <form className="action-box" onSubmit={fixMode}>
              <h3>Change how this was paid</h3>
              <p className="muted small">
                {fixing.type === 'refund' ? 'Refund' : 'Payment'} of {rupees(fixing.amount)}, recorded as <strong>{modeLabel(fixing.mode)}</strong>. Only the mode changes: the amount and the day it was taken stay as they are.
              </p>
              <div className="grid">
                <SelectField label="Mode" required value={fix.mode} onChange={(v) => setFix({ ...fix, mode: v })} options={PAYMENT_MODES} />
                <TextField label="Reference" placeholder="UPI or card slip number, optional" value={fix.reference} onChange={(v) => setFix({ ...fix, reference: v })} />
                <div className="span-2">
                  <TextField label="Reason for the change" required value={fix.reason} onChange={(v) => setFix({ ...fix, reason: v })} />
                </div>
              </div>
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              <div className="panel-foot row">
                <button type="button" className="btn ghost" onClick={() => setFixing(null)}>
                  Cancel
                </button>
                <button className="btn primary" disabled={busy || fix.reason.trim().length < 3 || (fix.mode === fixing.mode && fix.reference.trim() === (fixing.reference ?? ''))}>
                  {busy ? 'Saving…' : `Save as ${modeLabel(fix.mode)}`}
                </button>
              </div>
            </form>
          )}
        </>
      )}

      {user?.can_delete_bills && (
        <details className="cancel-bill">
          <summary>Cancel this bill</summary>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              // The reason is typed in the form; the last word is a question naming the bill and what it undoes.
              const refund = bill.paid > 0 ? ` ${rupees(bill.paid)} is given back by ${modeLabel(cancelling.mode)}.` : ''
              const lab = isLab ? ' Its lab order comes off the lab list.' : ''
              if (!(await ask({ title: `Cancel bill ${bill.bill_no}?`, sub: `${bill.patient.name} · ${bill.patient.uhid} · ${rupees(bill.total)}`, body: `It stays on record as cancelled and counts for nothing.${refund}${lab} This cannot be undone.`, yes: bill.paid > 0 ? `Cancel bill and refund ${rupees(bill.paid)}` : 'Cancel bill', no: 'Keep the bill', danger: true }))) return
              void run(() => api.post(`/bills/${billId}/cancel`, { reason: cancelling.reason, ...(bill.paid > 0 ? { refund_mode: cancelling.mode } : {}) }))
            }}
          >
            <p className="muted small">
              For a bill made by mistake. It stays on record as cancelled and counts for nothing{bill.paid > 0 ? `; the ${rupees(bill.paid)} already paid is given back` : ''}
              {isLab ? '. Its lab order is removed from the lab list' : ''}. This cannot be undone.
            </p>
            <div className={bill.paid > 0 ? 'grid' : ''}>
              <TextField label="Reason" required value={cancelling.reason} onChange={(reason) => setCancelling((c) => ({ ...c, reason }))} placeholder="for example: entered for the wrong patient" />
              {bill.paid > 0 && <SelectField label={`Refund ${rupees(bill.paid)} by`} required value={cancelling.mode} onChange={(mode) => setCancelling((c) => ({ ...c, mode }))} options={PAYMENT_MODES.filter((m) => m.value !== 'insurance')} />}
            </div>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="panel-foot">
              <button className="btn danger-btn" disabled={busy || cancelling.reason.trim().length < 3}>
                {busy ? 'Saving…' : bill.paid > 0 ? `Cancel bill and refund ${rupees(bill.paid)}` : 'Cancel bill'}
              </button>
            </div>
          </form>
        </details>
      )}

      {onAnotherBill && (
        <button type="button" className="link add-medicine" onClick={() => onAnotherBill(bill)}>
          + Add another bill for {bill.patient.name}
        </button>
      )}
    </WorkFrame>
  )
}
