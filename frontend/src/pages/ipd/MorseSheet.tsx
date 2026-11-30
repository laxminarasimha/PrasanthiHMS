import { Fragment } from 'react'
import type { Admission } from '../../types'
import { CaseSheetMeta } from './CaseSheetMeta'
import { morsePrint } from './morsePrint'
import { byDay, softHyphens, whoseLine } from './nursingPrint'
import type { MorseScale, MorseScore } from './nursingTypes'

/** "Crutches/Cane/Walker" may break after each slash in a narrow column, never inside a word. */
const slashBreaks = (text: string) =>
  text.split('/').map((part, i) => (
    <Fragment key={i}>
      {i > 0 && (
        <>
          /<wbr />
        </>
      )}
      {part}
    </Fragment>
  ))

/**
 * The fall-risk scores of a stay on paper, for the case sheet, as on the booklet's Morse page: the scale once, each
 * risk factor with its answers and their points and the risk bands, then a row for every assessment, oldest first,
 * with each answer and its points as they were scored, the total, the risk (High in bold, as a word) and the nurse's
 * name, typed by login. `meta`: whose sheet it is, left out when it follows the pain scores on one page.
 */
export function MorseBody({ a, scale, scores, meta = true }: { a: Admission; scale: MorseScale; scores: MorseScore[]; meta?: boolean }) {
  const plan = morsePrint(scale, scores)
  const across = plan.columns.length + 4

  return (
    <>
      {meta && <CaseSheetMeta a={a} />}
      <section className="morse-part">
        <h3>Patient fall risk assessment scale (Morse)</h3>
        <div className="log-wrap">
          <table className="log-table morse-legend">
            <colgroup>
              <col className="morse-c-factor" />
              <col className="morse-c-scale" />
            </colgroup>
            <thead>
              <tr>
                <th>Risk factor</th>
                <th>Scale</th>
              </tr>
            </thead>
            <tbody>
              {plan.legend.map((item) => (
                <tr key={item.key}>
                  <td>{item.factor}</td>
                  <td>{item.scale}</td>
                </tr>
              ))}
              <tr className="log-total">
                <td>Morse fall risk</td>
                <td>{plan.bands}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="log-wrap">
          <table className="log-table morse-log">
            <colgroup>
              <col className="morse-c-when" />
              {plan.columns.map((column) => (
                <col key={column.key} className="morse-c-item" />
              ))}
              <col className="morse-c-total" />
              <col className="morse-c-risk" />
              <col className="morse-c-by" />
            </colgroup>
            <thead>
              <tr>
                <th className="log-whose" colSpan={across}>
                  {whoseLine('Fall risk (Morse)', a)}
                </th>
              </tr>
              <tr>
                <th>Date &amp; Time</th>
                {plan.columns.map((column) => (
                  <th key={column.key}>{softHyphens(column.label)}</th>
                ))}
                <th>Total</th>
                <th>Risk</th>
                <th>Nurse</th>
              </tr>
            </thead>
            {byDay(plan.rows, (row) => row.day).map((day) => (
              <tbody key={day.date} className="log-keep">
                {day.rows.map((row) => (
                  <Fragment key={row.key}>
                    <tr className="log-row">
                      <td>
                        {row.when}
                        {row.occasion && <small>{row.occasion}</small>}
                      </td>
                      {row.cells.map((cell) => (
                        <td key={cell.key}>
                          {slashBreaks(cell.answer)}
                          {cell.points !== '' && <small>{cell.points}</small>}
                        </td>
                      ))}
                      <td className="log-n">
                        <strong>{row.total}</strong>
                      </td>
                      <td>{row.high ? <strong className="morse-high">{row.band}</strong> : row.band}</td>
                      <td>{row.by}</td>
                    </tr>
                    {row.remarks && (
                      <tr className="log-note">
                        <td colSpan={across}>Remarks: {row.remarks}</td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </section>
    </>
  )
}
