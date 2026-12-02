import { clock, longDate } from '../../format'
import { boughtOn, type DayLab, type DaySale, type EarlierDay } from '../../dayRecords'
import type { LabStage } from '../../types'

const STAGE: Record<LabStage, string> = { booked: 'sample not taken yet', collected: 'result awaited', reported: 'reported', approved: 'reported' }
const stageWord = (t: DayLab['tests'][number]) => {
  const done = t.stage === 'reported' || t.stage === 'approved'
  if (!done) return t.outside ? 'sent to an outside lab' : STAGE[t.stage]
  return t.abnormal > 0 ? `reported · ${t.abnormal} outside the normal range` : 'reported'
}

function Tests({ orders }: { orders: DayLab[] }) {
  return (
    <ul className="pad-day-tests">
      {orders.flatMap((o) =>
        o.tests.map((t, i) => (
          <li key={`${o.id}-${i}`} className={t.stage === 'reported' || t.stage === 'approved' ? (t.abnormal > 0 ? 'done flagged' : 'done') : ''}>
            <b>{t.name}</b> <small>{stageWord(t)}</small>
          </li>
        )),
      )}
    </ul>
  )
}

/** The tests our lab booked for the patient on the day of the visit, whoever booked them: there by themselves. */
export function LabOfDay({ orders, dayWord }: { orders: DayLab[]; dayWord: string }) {
  if (orders.length === 0) return null
  const fromCounter = orders.some((o) => !o.from_pad)
  return (
    <div className="pad-day" aria-label={`Tests at our lab ${dayWord}`}>
      <span className="field-label">
        Tests at our lab {dayWord} <small>{fromCounter ? 'booked at the front desk or the lab; joined to this visit by themselves' : 'ordered from this pad'}</small>
      </span>
      <Tests orders={orders} />
    </div>
  )
}

type PharmacyProps = {
  sales: DaySale[]
  dayWord: string
  /** Whether a medicine is already on the visit's prescription. */
  has: (name: string) => boolean
  /** Left out where the visit is only read: the medicines are then listed without the buttons. */
  onAdd?: (names: string[]) => void
}

/**
 * The medicines our pharmacy billed in the patient's name on the day of the visit. Shown by themselves; they go on to
 * the visit's prescription only when the doctor (or an admin) adds them, since the pharmacy may have given another
 * brand, or something the patient asked for on their own.
 */
export function PharmacyOfDay({ sales, dayWord, has, onAdd }: PharmacyProps) {
  if (sales.length === 0) return null
  const missing = boughtOn(sales).filter((m) => !has(m.name))
  return (
    <div className="pad-day" aria-label={`Bought at our pharmacy ${dayWord}`}>
      <span className="field-label">
        Bought at our pharmacy {dayWord} <small>from the pharmacy bills in this patient’s name</small>
      </span>
      {sales.map((sale) => (
        <div key={sale.id} className="pad-day-bill">
          <small className="muted">
            <span className="mono">{sale.bill_no}</span> · {clock(sale.at)}
            {sale.from_prescription ? ' · billed from a prescription on the pad' : ''}
          </small>
          <ul className="pad-day-meds">
            {sale.medicines.map((m) => {
              const on = has(m.name)
              return (
                <li key={m.name} className={on ? 'on' : ''}>
                  <span>
                    <b>{m.name}</b> <span className="muted">× {m.quantity}</span>
                  </span>
                  {on ? (
                    <span className="pill ok">On the prescription</span>
                  ) : (
                    onAdd && (
                      <button type="button" className="btn ghost small-btn" onClick={() => onAdd([m.name])} aria-label={`Add ${m.name} to the prescription`}>
                        Add
                      </button>
                    )
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
      {onAdd && missing.length > 1 && (
        <button type="button" className="btn ghost small-btn" onClick={() => onAdd(missing.map((m) => m.name))}>
          Add all {missing.length} to the prescription
        </button>
      )}
    </div>
  )
}

type EarlierProps = {
  days: EarlierDay[]
  /** The day of this visit, to say how long ago each day was. */
  visitDay: string
  has: (name: string) => boolean
  /** Give a medicine bought then again today. Left out where the visit is only read. */
  onContinue?: (names: string[]) => void
}

const ago = (day: string, from: string) => {
  const n = Math.round((Date.parse(`${from}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400000)
  return n === 1 ? 'the day before' : `${n} days before`
}

/**
 * The earlier days the patient had tests or medicines here, newest first: what a review needs when the last
 * prescription was written on paper and the pad of that day is empty.
 */
export function EarlierDays({ days, visitDay, has, onContinue }: EarlierProps) {
  if (days.length === 0) return null
  return (
    <details className="last-visit pad-earlier" open>
      <summary>
        <strong>From the lab and the pharmacy · earlier days</strong>
        <span className="muted"> · joined by the day the patient came</span>
      </summary>
      {days.map((d) => {
        const bought = boughtOn(d.pharmacy)
        const toGive = bought.filter((m) => !has(m.name))
        return (
          <section key={d.day} className="pad-earlier-day" aria-label={`Lab and pharmacy on ${longDate(d.day)}`}>
            <h4>
              {longDate(d.day)}
              <small className="muted">
                {' '}
                · {ago(d.day, visitDay)}
                {d.doctors.length ? ` · ${d.doctors.join(', ')}` : ''}
                {d.written ? '' : d.doctors.length ? ' · nothing written on the pad' : ' · no visit that day'}
              </small>
            </h4>
            {d.lab.length > 0 && (
              <div className="pad-earlier-part">
                <span className="pad-earlier-name">Tests</span>
                <Tests orders={d.lab} />
              </div>
            )}
            {bought.length > 0 && (
              <div className="pad-earlier-part">
                <span className="pad-earlier-name">Medicines bought</span>
                <ul className="pad-day-meds">
                  {bought.map((m) => {
                    const on = has(m.name)
                    return (
                      <li key={m.name} className={on ? 'on' : ''}>
                        <span>
                          <b>{m.name}</b> <span className="muted">× {m.quantity}</span>
                        </span>
                        {onContinue && (
                          <span className="last-med-acts">
                            <button type="button" className={on ? 'on' : ''} disabled={on} onClick={() => onContinue([m.name])} aria-label={`Continue ${m.name}`} title="Put it on today’s prescription; the dose is yours to write">
                              {on ? '✓ On today’s' : 'Continue'}
                            </button>
                          </span>
                        )}
                      </li>
                    )
                  })}
                </ul>
                {onContinue && toGive.length > 1 && (
                  <button type="button" className="btn ghost small-btn" onClick={() => onContinue(toGive.map((m) => m.name))}>
                    Continue all {toGive.length}
                  </button>
                )}
              </div>
            )}
          </section>
        )
      })}
    </details>
  )
}
