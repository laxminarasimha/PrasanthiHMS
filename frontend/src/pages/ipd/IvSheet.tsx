import type { Admission } from '../../types'
import { CaseSheetMeta } from './CaseSheetMeta'
import { ivPrint } from './ivPrint'
import { whoseLine } from './nursingPrint'
import type { InfusionRow } from './nursingTypes'

/** Lines printed small under a cell's first words. */
function Lines({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.map((line, i) => (
        <small key={i}>{line}</small>
      ))}
    </>
  )
}

/**
 * The IV fluid infusion chart of a stay on paper, for the case sheet, as the owner chose it (30 Nov): the IV fluids,
 * then the IV medications, each row one bottle or one run, oldest first, a group for each day one started on. Each
 * gives its start, every rate as it was set, its end, and who did each, by name; a bottle with no end recorded says
 * "Running" while the case is open and "End not recorded" once it is closed. The volume that went in is printed, and
 * whether it was added to the intake; it is counted only there, on the TPR and intake / output chart.
 */
export function IvBody({ a, rows, open }: { a: Admission; rows: InfusionRow[]; open: boolean }) {
  const plan = ivPrint(rows, open)

  return (
    <>
      <CaseSheetMeta a={a} />
      {plan.fluids.length > 0 && (
        <section className="iv-part">
          <h3>IV fluids</h3>
          <div className="log-wrap">
            <table className="log-table iv-log iv-fluids">
              <colgroup>
                <col className="iv-c-start" />
                <col className="iv-c-fluid" />
                <col className="iv-c-rate" />
                <col className="iv-c-by" />
                <col className="iv-c-end" />
                <col className="iv-c-volume" />
              </colgroup>
              <thead>
                <tr>
                  <th className="log-whose" colSpan={6}>
                    {whoseLine('IV fluid infusion chart: IV fluids', a)}
                  </th>
                </tr>
                <tr>
                  <th>Date &amp; start</th>
                  <th>Fluid, dose, additives</th>
                  <th>Rate</th>
                  <th>Started by</th>
                  <th>End (time · by)</th>
                  <th>Volume</th>
                </tr>
              </thead>
              {plan.fluids.map((day) => (
                <tbody key={day.date} className="log-keep">
                  {day.rows.map((row) => (
                    <tr key={row.key} className="log-row">
                      <td>{row.start}</td>
                      <td>
                        {row.fluid}
                        <Lines lines={row.details} />
                      </td>
                      <td>
                        <Lines lines={row.rates} />
                      </td>
                      <td>{row.startedBy}</td>
                      <td>{row.end}</td>
                      <td>
                        {row.volume}
                        {row.addedToIntake && <small>added to intake</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </section>
      )}
      {plan.drugs.length > 0 && (
        <section className="iv-part">
          <h3>IV medications</h3>
          <div className="log-wrap">
            <table className="log-table iv-log iv-drugs">
              <colgroup>
                <col className="iv-c-date" />
                <col className="iv-c-medicine" />
                <col className="iv-c-span" />
                <col className="iv-c-who" />
                <col className="iv-c-drug-rate" />
              </colgroup>
              <thead>
                <tr>
                  <th className="log-whose" colSpan={5}>
                    {whoseLine('IV fluid infusion chart: IV medications', a)}
                  </th>
                </tr>
                <tr>
                  <th>Date</th>
                  <th>Medicine and dose</th>
                  <th>Start – end</th>
                  <th>Given by / ended by</th>
                  <th>Rate</th>
                </tr>
              </thead>
              {plan.drugs.map((day) => (
                <tbody key={day.date} className="log-keep">
                  {day.rows.map((row) => (
                    <tr key={row.key} className="log-row">
                      <td>{row.date}</td>
                      <td>
                        {row.medicine}
                        <Lines lines={row.details} />
                      </td>
                      <td>{row.span}</td>
                      <td>{row.who}</td>
                      <td>
                        <Lines lines={row.rates} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </section>
      )}
    </>
  )
}
