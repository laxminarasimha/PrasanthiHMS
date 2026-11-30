import { ADMISSION_STATUS, bedName, clock, fullName, longDate } from '../../format'
import type { Admission } from '../../types'
import { marPrint, type MarBox } from './marPrint'
import type { Mar } from './marTypes'

const at = (value: string) => `${longDate(value)} ${clock(value)}`

/** One box of the log: a dash where the chart had no dose, each entry with its initials and time, or "see n". */
function Box({ box }: { box: MarBox }) {
  if (box.none) return <>–</>
  return (
    <>
      {box.marks.map((m, i) => (
        <span key={i} className="mar-mark">
          {m.stat && <span className="mar-stat">STAT </span>}
          {m.omitted ? <span className="mar-omitted">{m.initials}</span> : m.initials}
          {m.amount && ` ${m.amount}`}
          {m.note !== null && <sup>{m.note}</sup>}
          <span className="mar-time">{m.time}</span>
        </span>
      ))}
      {box.see !== null && <span className="mar-mark">see {box.see}</span>}
    </>
  )
}

/**
 * The medication administration record of a stay on paper, for the case sheet, as on the booklet's last page: whose it
 * is, the medicines ordered, then the administration log, a row a day for each medicine with a box for each chart time,
 * the notes the boxes point to, and who the initials are. Only what was recorded is printed. A box with nothing
 * recorded in it is left blank, never marked as due or late, and no dose is ever worked out or suggested. `labels`:
 * the case sheet's initials, so each person reads the same on every sheet of it.
 */
export function MarBody({ a, mar, labels }: { a: Admission; mar: Mar; labels?: Map<string, string> }) {
  const plan = marPrint(mar, labels)
  const allergies = (a.patient.allergies ?? '').trim()
  const across = plan.columns.length + 4

  return (
    <>
      <div className="receipt-meta">
        <div>
          <strong>{fullName(a.patient)}</strong>
          <br />
          {a.patient.age_label} / {a.patient.gender.charAt(0).toUpperCase()} · Patient ID: {a.patient.uhid}
          <br />
          Doctor: {a.doctor.name}
        </div>
        <div className="right">
          IPD no: <strong>{a.ipd_no}</strong>
          <br />
          Admitted: {at(a.admitted_at)}
          <br />
          {a.discharged_at ? `${ADMISSION_STATUS[a.status]}: ${at(a.discharged_at)}` : `Still admitted${a.bed ? ` · ${bedName(a.bed)}` : ''}`}
        </div>
      </div>
      {allergies && (
        <p className="mar-allergies">
          <strong>Allergies:</strong> {allergies}
        </p>
      )}

      <section>
        <h3>Medicines ordered</h3>
        {plan.orders.length === 0 ? (
          <p>No medicines ordered on these days.</p>
        ) : (
          <div className="mar-wrap">
            <table className="mar-orders">
              <colgroup>
                <col className="mar-o-drug" />
                <col className="mar-o-dose" />
                <col className="mar-o-route" />
                <col className="mar-o-frequency" />
                <col className="mar-o-start" />
                <col className="mar-o-stop" />
              </colgroup>
              <thead>
                <tr>
                  <th>Drug name</th>
                  <th>Dose</th>
                  <th>Route</th>
                  <th>Frequency</th>
                  <th>Start</th>
                  <th>Stop</th>
                </tr>
              </thead>
              <tbody>
                {plan.orders.map((o) => (
                  <tr key={o.id}>
                    <td>
                      {o.drug}
                      {o.instructions && <small>{o.instructions}</small>}
                      {o.telephone && <small>{o.telephone}</small>}
                    </td>
                    <td>{o.dose}</td>
                    <td>{o.route}</td>
                    <td>{o.frequency}</td>
                    <td>
                      {o.start}
                      {o.startBy && <small>{o.startBy}</small>}
                    </td>
                    <td>
                      {o.stop}
                      {o.planned && <small className="mar-planned">{o.planned}</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h3>Administration log</h3>
        <p className="mar-legend">Each entry is the initials of who recorded it, with the time it was given. Circled: not given, the reason in the notes. Blank: nothing recorded. –: no dose at that time.</p>
        {plan.days.length === 0 ? (
          <p>No medicines on these days.</p>
        ) : (
          <div className="mar-wrap">
            <table className="mar-log">
              <colgroup>
                <col className="mar-c-date" />
                <col className="mar-c-drug" />
                <col className="mar-c-route" />
                {plan.columns.map((slot) => (
                  <col key={slot} />
                ))}
                <col className="mar-c-other" />
              </colgroup>
              <thead>
                <tr>
                  <th className="mar-whose" colSpan={across}>
                    {fullName(a.patient)} · {a.ipd_no}
                  </th>
                </tr>
                <tr>
                  <th>Date</th>
                  <th>Drug &amp; dose</th>
                  <th>Route</th>
                  {plan.columns.map((slot) => (
                    <th key={slot} className="mar-slot">
                      {slot}
                    </th>
                  ))}
                  <th>PRN / other</th>
                </tr>
              </thead>
              {plan.days.map((day) => (
                <tbody key={day.date}>
                  {day.rows.map((row) => (
                    <tr key={row.key}>
                      <td>{row.date}</td>
                      <td>
                        {row.drug}
                        {row.dose && <small>{row.dose}</small>}
                      </td>
                      <td>{row.route}</td>
                      {row.boxes.map((box, i) => (
                        <td key={plan.columns[i]} className={box.none ? 'mar-slot mar-no-dose' : 'mar-slot'}>
                          <Box box={box} />
                        </td>
                      ))}
                      <td className="mar-prn">
                        <Box box={row.other} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}
      </section>

      {plan.notes.length > 0 && (
        <section>
          <h3>Notes</h3>
          <ol className="mar-notes">
            {plan.notes.map((note) => (
              <li key={note.n} value={note.n}>
                {note.text}
              </li>
            ))}
          </ol>
        </section>
      )}
      {plan.key.length > 0 && (
        <p className="mar-key">
          <strong>Initials key:</strong> {plan.key.map((person) => `${person.initials} = ${person.name}`).join(' · ')}
        </p>
      )}
    </>
  )
}
