import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { useAuth } from '../auth'
import { longDate, rupees, settlement, stampTime } from '../format'
import { Popup } from './Popup'

type Test = { id: number; name: string; stage: 'booked' | 'collected' | 'reported' | 'approved'; price: number }
type LabBill = { id: number; bill_no: string; kind: string; order_no: string | null; lab_order_id: number | null; created_at: string; total: number; due: number; moved_to_ipd: number; cancelled_at: string | null; tests: Test[] }

const STAGE: Record<Test['stage'], [string, string]> = {
  booked: ['Sample to collect', 'status-booked'],
  collected: ['Results to enter', 'status-ongoing'],
  reported: ['To be approved', 'status-arrived'],
  approved: ['Ready', 'ok'],
}

type Props = {
  patient: { id: number; name: string; uhid: string }
  date: string
  onClose: () => void
  /** Goes on to the patient's window, to add more tests or take the payment. */
  onBill: () => void
}

/**
 * The lab tests a patient was billed for on one day, each with its price and how far the lab has got with it: what
 * the desk is asked most ("is my report ready?"), answered from the day list without opening the lab.
 */
export function LabTestsWindow({ patient, date, onClose, onBill }: Props) {
  const { user } = useAuth()
  const [orders, setOrders] = useState<LabBill[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api
      .get<{ bills: LabBill[] }>('/front-desk/day-bills', { params: { patient_id: patient.id, date } })
      .then((res) => setOrders(res.data.bills.filter((b) => b.kind === 'lab' && !b.cancelled_at)))
      .catch(() => setError('Could not load the lab tests. Close this and try again.'))
  }, [patient.id, date])

  return (
    <Popup
      size="slim"
      focus="window"
      onClose={onClose}
      title={`Lab tests for ${patient.name}`}
      sub={`${patient.uhid} · ${longDate(date)}`}
      foot={
        <button type="button" className="btn ghost" onClick={onBill}>
          Add tests or take payment
        </button>
      }
    >
      {error && <div className="form-error">{error}</div>}
      {!orders && !error && <p className="loading">Loading the lab tests…</p>}
      {orders?.length === 0 && <p className="muted">No lab tests were billed to this patient on this day.</p>}
      {orders?.map((o) => {
        const ready = o.tests.filter((t) => t.stage === 'approved').length
        return (
          <section key={o.id} className="lab-tests">
            <header>
              <strong className="mono">{o.order_no ?? o.bill_no}</strong>
              <small className="muted">
                {stampTime(o.created_at)} · {ready} of {o.tests.length} ready
              </small>
              <span className={o.due > 0 ? 'due' : 'settled'}>{o.due > 0 ? `${rupees(o.due)} due` : settlement(0, o.moved_to_ipd, o.total)}</span>
            </header>
            <table className="compact">
              <tbody>
                {o.tests.map((t) => (
                  <tr key={t.id} className="static">
                    <td className="wrap">{t.name}</td>
                    <td className="num muted">{rupees(t.price)}</td>
                    <td className="num">
                      <span className={`pill ${STAGE[t.stage][1]}`}>{STAGE[t.stage][0]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="lab-tests-foot">
              {ready > 0 && o.lab_order_id && (
                <a className="link" href={`/lab/orders/${o.lab_order_id}/print`} target="_blank" rel="noreferrer">
                  Print the report
                </a>
              )}
              {user?.can_run_lab && o.lab_order_id && (
                <Link className="link" to={`/lab?open=${o.lab_order_id}`}>
                  Open in lab
                </Link>
              )}
            </p>
          </section>
        )
      })}
    </Popup>
  )
}
