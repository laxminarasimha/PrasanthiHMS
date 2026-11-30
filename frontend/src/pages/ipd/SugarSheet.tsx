import { Fragment } from 'react'
import type { Admission } from '../../types'
import { CaseSheetMeta } from './CaseSheetMeta'
import { whoseLine } from './nursingPrint'
import type { DmBlock, SugarRow } from './nursingTypes'
import { diabeticPrint, DRUG_LINES } from './sugarPrint'

/**
 * The diabetic chart of a stay on paper, for the case sheet, as on the booklet's page: "DM since" and the drugs the
 * patient is on, read from the health summary and said to be from there (lines to write on where it has none), then
 * every sugar and urine reading, oldest first, with the insulin given on it, and who did each, by name. A meter's HI or
 * LO prints as the meter showed it; a dose not given is ringed, with its reason.
 */
export function DiabeticBody({ a, dm, rows }: { a: Admission; dm: DmBlock | null; rows: SugarRow[] }) {
  const plan = diabeticPrint(dm, rows)
  const blank = Array.from({ length: DRUG_LINES }, (_, i) => i)

  return (
    <>
      <CaseSheetMeta a={a} />
      <section className="dm-part">
        <h3>Patient is on the following drugs</h3>
        <div className="log-wrap">
          <table className="log-table dm-drugs">
            <colgroup>
              <col className="dm-c-drug" />
              <col className="dm-c-dose" />
              <col className="dm-c-route" />
              <col className="dm-c-frequency" />
            </colgroup>
            <tbody>
              <tr className="dm-since">
                <td colSpan={4}>
                  <strong>DM since:</strong> {plan.dm.since ?? ''}
                  {plan.dm.sinceFrom && <small>{plan.dm.sinceFrom}</small>}
                </td>
              </tr>
              <tr className="dm-head">
                <td>Drug name</td>
                <td>Dose</td>
                <td>Route</td>
                <td>Frequency</td>
              </tr>
              {plan.dm.drugs.length > 0
                ? plan.dm.drugs.map((drug) => (
                    <tr key={drug.key}>
                      <td>
                        {drug.name}
                        {drug.since && <small>{drug.since}</small>}
                      </td>
                      <td colSpan={3}>
                        {drug.detail}
                        {drug.changed && <small>{drug.changed}</small>}
                      </td>
                    </tr>
                  ))
                : blank.map((i) => (
                    <tr key={i} className="dm-blank">
                      <td />
                      <td />
                      <td />
                      <td />
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
        <p className="dm-from">
          {plan.dm.hidden ? 'Left to write by hand: the login that printed this may not read the health summary.' : plan.dm.drugs.length > 0 ? 'From the health summary (regular medicines), as written there.' : 'The health summary lists no regular medicine.'}
        </p>
      </section>
      <div className="log-wrap">
        <table className="log-table dm-log">
          <colgroup>
            <col className="dm-c-date" />
            <col className="dm-c-time" />
            <col className="dm-c-urine-sugar" />
            <col className="dm-c-ketones" />
            <col className="dm-c-grbs" />
            <col className="dm-c-insulin" />
            <col className="dm-c-amount" />
            <col className="dm-c-sign" />
          </colgroup>
          <thead>
            <tr>
              <th className="log-whose" colSpan={8}>
                {whoseLine('Diabetic chart', a)}
              </th>
            </tr>
            <tr>
              <th>Date</th>
              <th>Time</th>
              <th>Urine sugar</th>
              <th>Urine ketones</th>
              <th>GRBS</th>
              <th>Insulin type</th>
              <th>Dose</th>
              <th>Route / signature</th>
            </tr>
          </thead>
          {plan.days.map((day) => (
            <tbody key={day.date} className="log-keep">
              {day.rows.map((row) => (
                <Fragment key={row.key}>
                  <tr className="log-row">
                    <td>{row.date}</td>
                    <td>
                      {row.time}
                      {row.marks.map((mark) => (
                        <small key={mark}>{mark}</small>
                      ))}
                    </td>
                    <td>{row.urineSugar}</td>
                    <td>{row.urineKetones}</td>
                    <td className="log-n">{row.grbsMark ? <strong className="dm-mark">{row.grbs}</strong> : row.grbs}</td>
                    <td>
                      {row.insulin}
                      {row.insulinNote && <small>{row.insulinNote}</small>}
                    </td>
                    <td>
                      {row.omitted ? <span className="dm-omitted">{row.dose}</span> : row.dose}
                      {row.doseAt && <small>{row.doseAt}</small>}
                      {row.doseNote && <small>{row.doseNote}</small>}
                    </td>
                    <td>{row.sign}</td>
                  </tr>
                  {row.lines.length > 0 && (
                    <tr className="log-note">
                      <td colSpan={8}>{row.lines.join(' · ')}</td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </>
  )
}
