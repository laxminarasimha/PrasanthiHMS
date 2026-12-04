import { useEffect, useState, type FormEvent } from 'react'
import { api, fieldErrors } from '../api'
import { useAuth } from '../auth'
import { PAYMENT_MODES, longDate, modeLabel, rupees, settlement, stampTime, today } from '../format'
import { ask, askText } from '../questions'
import { useSendOnce } from '../sendOnce'
import type { BillKind } from '../types'
import type { Day, DayBill } from './dayBillsData'
import { SelectField, TextField } from './Field'
import { Icon } from './Icon'
import { LineDiscount } from './LineDiscount'
import { useBillingPreferences } from './useBillingPreferences'
import { EarlierDate } from './EarlierDate'
import { earlier } from '../earlierDay'

const KIND: Record<BillKind, string> = { appointment: 'Consultation and services', lab: 'Lab tests', other: 'Other services' }

/**
 * The bills given to the patient on the day, line by line under each bill's number: what the desk reads back to the
 * patient. A line's discount is given, changed or taken off from its Disc. cell; a bill made by mistake is cancelled
 * here by someone allowed to; "Open" is for a discount on the whole bill, a refund or a change to its lines.
 */
export function DayLines({ day, patientName, onOpenBill, onChange }: { day: Day; patientName: string; onOpenBill: (billId: number) => void; onChange: () => void }) {
  const { user } = useAuth()
  const [busy, once] = useSendOnce()
  const [error, setError] = useState('')
  // The line whose discount is being given or changed, in a small window of its own.
  const [discounting, setDiscounting] = useState<{ bill: number; line: number } | null>(null)
  const discountBill = discounting && day.bills.find((b) => b.id === discounting.bill)
  const discountLine = discountBill && discountBill.items.find((i) => i.id === discounting.line)

  const cancel = async (b: DayBill) => {
    // The money already paid goes back the way it came, said in the question; another way is chosen on the bill itself.
    const paidBy = b.payments.find((p) => p.type === 'payment' && p.mode !== 'deposit' && p.mode !== 'insurance')?.mode ?? 'cash'
    const refund = b.paid > 0 ? ` The ${rupees(b.paid)} already paid is given back by ${modeLabel(paidBy)}.` : ''
    const reason = await askText({
      title: `Cancel bill ${b.bill_no}?`,
      sub: `${patientName} · ${KIND[b.kind]} · ${rupees(b.total)}`,
      body: `It stays on record as cancelled and counts for nothing.${refund}${b.kind === 'lab' ? ' Its lab order goes with it.' : ''} This cannot be undone.`,
      label: 'Why is it cancelled?',
      min: 3,
      yes: b.paid > 0 ? `Cancel bill and refund ${rupees(b.paid)}` : 'Cancel bill',
      no: 'Keep the bill',
      danger: true,
    })
    if (!reason) return
    setError('')
    await once(() =>
      api
        .post(`/bills/${b.id}/cancel`, { reason, ...(b.paid > 0 ? { refund_mode: paidBy } : {}) })
        .then(onChange)
        .catch((err) => setError(Object.values(fieldErrors(err))[0] ?? 'The bill was not cancelled. Open it and try there.')),
    )
  }

  /** One line entered by mistake comes off its bill; a lab test also off the lab's list, if the lab has not begun it. */
  const removeLine = async (b: DayBill, line: DayBill['items'][number]) => {
    const yes = await ask({
      title: `Remove ${line.description} from bill ${b.bill_no}?`,
      sub: `${patientName} · ${rupees(line.amount)}`,
      body: b.kind === 'lab' ? 'It comes off the bill, and off the lab’s list of tests to do. The rest of the bill stays.' : 'It comes off the bill. The rest of the bill stays.',
      yes: 'Remove from the bill',
      no: 'Keep it',
      danger: true,
    })
    if (!yes) return
    setError('')
    await once(() =>
      api
        .delete(`/bills/${b.id}/items/${line.id}`)
        .then(onChange)
        .catch((err) => setError(Object.values(fieldErrors(err))[0] ?? 'It was not removed. Open the bill and try there.')),
    )
  }

  if (day.bills.length === 0) return <p className="muted day-lines-none">Nothing has been billed on {longDate(day.date)} yet. Add the first service or lab test below.</p>
  // The number each bill's first line carries, counting on from the live bills before it.
  const starts = day.bills.map((_, at) => day.bills.slice(0, at).reduce((sum, b) => sum + (b.cancelled_at ? 0 : b.items.length), 0))
  return (
    <div className="table-wrap day-lines">
      {error && <div className="form-error">{error}</div>}
      <table className="compact">
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Service or test</th>
            <th className="num">Qty</th>
            <th className="num">Price</th>
            <th className="num">Disc.</th>
            <th className="num">Amount</th>
            <th aria-label="Remove a line" />
          </tr>
        </thead>
        {day.bills.map((b, at) => (
          <tbody key={b.id} className={b.cancelled_at ? 'cancelled' : ''}>
            <tr className="static day-lines-bill">
              <td colSpan={7}>
                <span className="day-lines-head">
                  <strong>{KIND[b.kind]}</strong>
                  <small className="muted">
                    <span className="mono">{b.bill_no}</span>
                    {b.order_no ? ` · ${b.order_no}` : ''} · {stampTime(b.created_at)}
                  </small>
                  <span className={`pill ${b.cancelled_at ? 'status-cancelled' : b.due > 0 ? 'owed' : 'ok'}`}>{b.cancelled_at ? 'Cancelled' : settlement(b.due, b.moved_to_ipd, b.total)}</span>
                  <span className="day-lines-acts">
                    <a className="icon-btn" href={`/bills/${b.id}/print`} target="_blank" rel="noreferrer" title={`Print bill ${b.bill_no}`} aria-label={`Print bill ${b.bill_no}`}>
                      <Icon name="print" />
                    </a>
                    <button type="button" className="link" onClick={() => onOpenBill(b.id)} title="Open this bill by itself: a discount on the whole bill, a refund, or a change to its lines">
                      Open
                    </button>
                    {!b.cancelled_at && user?.can_delete_bills && (
                      <button type="button" className="link danger" disabled={busy} onClick={() => void cancel(b)} title={`Cancel bill ${b.bill_no}: for a bill made by mistake`}>
                        Cancel bill
                      </button>
                    )}
                  </span>
                </span>
                {b.cancelled_at && <small className="muted block">Cancelled: {b.cancel_reason}</small>}
              </td>
            </tr>
            {!b.cancelled_at &&
              b.items.map((i, line) => (
                <tr key={i.id} className="static">
                  <td className="num muted">{starts[at] + line + 1}</td>
                  <td className="wrap">{i.description}</td>
                  <td className="num">{i.quantity}</td>
                  <td className="num">{rupees(i.unit_price)}</td>
                  <td className="num">
                    {/* A bill that has gone onto an IPD bill is discounted there. */}
                    {b.moved_to_ipd <= 0 && user?.can_front_desk ? (
                      <button
                        type="button"
                        className={`link line-disc${i.discount > 0 ? '' : ' none'}`}
                        disabled={busy}
                        onClick={() => setDiscounting({ bill: b.id, line: i.id })}
                        title={i.discount > 0 ? `Change the discount on ${i.description}` : `Give a discount on ${i.description}`}
                        aria-label={i.discount > 0 ? `Discount on ${i.description}: ${rupees(i.discount)}. Change it` : `Give a discount on ${i.description}`}
                      >
                        {i.discount > 0 ? rupees(i.discount) : 'Add'}
                      </button>
                    ) : i.discount > 0 ? (
                      rupees(i.discount)
                    ) : (
                      ''
                    )}
                  </td>
                  <td className="num">{rupees(i.amount)}</td>
                  <td className="line-act">
                    {/* A bill of this service alone, for a patient who needs each one on its own paper. */}
                    <a
                      className="icon-btn"
                      href={`/front-desk/patients/${day.patient.id}/bills/${day.date}/print?items=${i.id}&one=1`}
                      target="_blank"
                      rel="noreferrer"
                      title={`Print a bill of ${i.description} alone`}
                      aria-label={`Print ${i.description} alone`}
                    >
                      <Icon name="print" size={15} />
                    </a>
                    {/* The only line of a bill is not removed: the bill itself is cancelled. */}
                    {b.items.length > 1 && b.moved_to_ipd <= 0 && user?.can_front_desk && (
                      <button type="button" className="icon-btn danger" disabled={busy} onClick={() => void removeLine(b, i)} title={`Remove ${i.description} from this bill`} aria-label={`Remove ${i.description} from bill ${b.bill_no}`}>
                        <Icon name="remove" size={15} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        ))}
      </table>
      {discountBill && discountLine && <LineDiscount bill={discountBill} line={discountLine} patientName={patientName} onClose={() => setDiscounting(null)} onSaved={onChange} />}
    </div>
  )
}

type SummaryProps = {
  day: Day
  patient: { id: number; name: string }
  /** Called after money is taken or the advance is used, so both halves and the list behind are read again. */
  onChange: () => void
  /** Reads the day again and nothing more: used on coming back from a print, which notes its lines as given. */
  onLook?: () => void
}

/**
 * The day's bills in sum, beside their lines: each bill's amount, what they come to, what is paid and what is due,
 * one payment for all that is due (or the patient's advance put against it), and one sheet with all of them.
 */
export function DaySummary({ day, patient, onChange, onLook }: SummaryProps) {
  const prefs = useBillingPreferences()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, once] = useSendOnce()
  const [typed, setTyped] = useState<string | null>(null)
  const amount = typed ?? (day.due > 0 ? String(day.due) : '')
  const [chosenMode, setMode] = useState<string | null>(null)
  const mode = chosenMode ?? prefs.default_payment_mode
  const [reference, setReference] = useState('')
  // Money for an old bill is today's unless the desk says it was taken on an earlier day.
  const [paidOn, setPaidOn] = useState(today)

  const live = day.bills.filter((b) => !b.cancelled_at)
  const owing = live.filter((b) => b.due > 0)
  const sum = (pick: (b: DayBill) => number) => Math.round(live.reduce((s, b) => s + pick(b), 0) * 100) / 100
  const refunded = sum((b) => b.payments.filter((p) => p.type === 'refund').reduce((s, p) => s + p.amount, 0))
  const fromAdvance = Math.min(day.deposit_balance, day.due)
  // All that was taken off these bills: off the whole bill, and off single lines.
  const discounts = sum((b) => b.discount + b.items.reduce((s, i) => s + i.discount, 0))

  // What has been given to the patient on paper already, and what was added after that.
  const lines = live.flatMap((b) => b.items)
  const fresh = lines.filter((line) => !line.printed_at)
  const given = lines.some((line) => line.printed_at)
  // A print opens in another tab and notes its lines there: on coming back to this window, read the day again.
  useEffect(() => {
    if (!onLook) return
    window.addEventListener('focus', onLook)
    return () => window.removeEventListener('focus', onLook)
  }, [onLook])

  const done = (words: string) => {
    setNotice(words)
    setTyped(null)
    setReference('')
    onChange()
  }
  const failed = (err: unknown) => setError(Object.values(fieldErrors(err))[0] ?? 'The payment was not saved. Check the bills and try again.')
  const collect = (e: FormEvent) => {
    e.preventDefault()
    setError('')
    setNotice('')
    void once(() =>
      api
        .post('/front-desk/collect', { patient_id: patient.id, bill_ids: owing.map((b) => b.id), amount, mode, reference: reference || null, paid_on: earlier(paidOn) })
        .then(() => {
          setPaidOn(today())
          done(`${rupees(Number(amount))} received by ${modeLabel(mode)}${owing.length > 1 ? `, shared over ${owing.length} bills` : ''}.`)
        })
        .catch(failed),
    )
  }
  /** The advance the patient left is put against the unpaid bills, in the order shown, as far as it goes. */
  const useAdvance = () => {
    setError('')
    setNotice('')
    void once(async () => {
      let left = fromAdvance
      try {
        for (const b of owing) {
          const part = Math.min(left, b.due)
          if (part <= 0) break
          await api.post(`/bills/${b.id}/use-deposit`, { amount: part })
          left = Math.round((left - part) * 100) / 100
        }
        done(`${rupees(fromAdvance)} of the advance was put against ${owing.length === 1 ? 'the bill' : 'the bills'}.`)
      } catch (err) {
        failed(err)
        onChange()
      }
    })
  }

  return (
    <div className="day-part">
      <div className="day-part-head">
        <h3>Summary · {longDate(day.date)}</h3>
        {live.length > 0 && (
          <span className="day-prints">
            {/* Some lines were given on paper earlier and others were added since: a sheet of the added ones alone. */}
            {fresh.length > 0 && given && (
              <a className="btn" href={`/front-desk/patients/${patient.id}/bills/${day.date}/print?items=${fresh.map((line) => line.id).join(',')}`} target="_blank" rel="noreferrer" title={`A separate bill of only what was added after the last print: ${fresh.map((line) => line.description).join(', ')}`}>
                <Icon name="print" /> Print added only ({fresh.length})
              </a>
            )}
            <a className="btn" href={`/front-desk/patients/${patient.id}/bills/${day.date}/print`} target="_blank" rel="noreferrer" title="One sheet with all of this day's bills for this patient">
              <Icon name="print" /> {fresh.length > 0 && given ? 'Print all together' : live.length === 1 ? 'Print' : `Print all ${live.length}`}
            </a>
          </span>
        )}
      </div>

      <ul className="day-sum-bills">
        {live.map((b) => (
          <li key={b.id}>
            <span>
              {KIND[b.kind]} <small className="muted mono">{b.bill_no}</small>
            </span>
            <strong className={b.due > 0 ? 'due' : 'settled'}>{rupees(b.total)}</strong>
            <a className="icon-btn" href={`/bills/${b.id}/print`} target="_blank" rel="noreferrer" title={`Print bill ${b.bill_no}`} aria-label={`Print bill ${b.bill_no} from the summary`}>
              <Icon name="print" />
            </a>
          </li>
        ))}
        {live.length === 0 && <li className="muted">No bills on this day.</li>}
      </ul>
      <dl className="day-sum">
        <div>
          <dt>Billed</dt>
          <dd>{rupees(sum((b) => b.total))}</dd>
        </div>
        {discounts > 0 && (
          <div>
            <dt>Discount in it</dt>
            <dd>− {rupees(discounts)}</dd>
          </div>
        )}
        <div>
          <dt>Paid</dt>
          <dd className="settled">{rupees(sum((b) => b.paid))}</dd>
        </div>
        {refunded > 0 && (
          <div>
            <dt>Refunded</dt>
            <dd>{rupees(refunded)}</dd>
          </div>
        )}
        <div className="total">
          <dt>Due</dt>
          <dd className={day.due > 0 ? 'due' : 'settled'}>{rupees(day.due)}</dd>
        </div>
      </dl>

      {notice && <p className="notice">{notice}</p>}
      {error && <div className="form-error">{error}</div>}

      {owing.length > 0 && (
        <form onSubmit={collect} className="day-collect">
          <div className="grid three">
            <TextField label="Amount (₹)" required type="number" value={amount} onChange={setTyped} />
            <SelectField label="Mode" required value={mode} onChange={setMode} options={PAYMENT_MODES} />
            <TextField label="Reference" value={reference} onChange={setReference} placeholder="optional" />
          </div>
          <EarlierDate what="money" value={paidOn} onChange={setPaidOn} />
          <button className="btn primary wide-btn" disabled={busy || !(Number(amount) > 0)}>
            {busy ? 'Saving…' : `Collect ${Number(amount) > 0 ? rupees(Number(amount)) : 'payment'}`}
          </button>
          {fromAdvance > 0 && (
            <button type="button" className="btn ghost wide-btn" disabled={busy} onClick={useAdvance} title="Put the advance the patient left against these bills">
              Use {rupees(fromAdvance)} of the advance
            </button>
          )}
          {owing.length > 1 && <small className="muted block">One payment, shared over the {owing.length} unpaid bills in the order shown.</small>}
        </form>
      )}
    </div>
  )
}
