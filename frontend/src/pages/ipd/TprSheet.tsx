import { Fragment } from 'react'
import type { Admission } from '../../types'
import { CaseSheetMeta } from './CaseSheetMeta'
import { whoseLine } from './nursingPrint'
import type { TprDay } from './nursingTypes'
import { TPR_HEADS, tprPrint, type TprCell, type TprOptions } from './tprPrint'

const ACROSS = TPR_HEADS.length

/** An intake or output cell: its figure, and what made it up, small under it. */
function Io({ cell }: { cell: TprCell }) {
  return (
    <td className="log-n">
      {cell.value}
      {cell.parts && <small>{cell.parts}</small>}
    </td>
  )
}

/**
 * The TPR and intake / output chart of a stay on paper, for the case sheet, as on the booklet's page: whose it is,
 * then one row per round in the booklet's 11 columns, each fluid day starting with its line and ending with its total
 * (in, out and the balance, as the server worked them out) and what that total leaves out. Every row carries its day
 * and time and the initials of who recorded it; who the initials are heads every printed page.
 */
export function TprBody({ a, days, options }: { a: Admission; days: TprDay[]; options: TprOptions }) {
  const plan = tprPrint(days, options)
  const key = plan.key.map((person) => `${person.initials} = ${person.name}`).join(' · ')

  return (
    <>
      <CaseSheetMeta a={a} />
      <div className="log-wrap">
        <table className="log-table tpr-log">
          <colgroup>
            <col className="tpr-c-when" />
            <col className="tpr-c-bp" />
            <col className="tpr-c-pulse" />
            <col className="tpr-c-resp" />
            <col className="tpr-c-temp" />
            <col className="tpr-c-spo2" />
            <col className="tpr-c-iv" />
            <col className="tpr-c-oral" />
            <col className="tpr-c-intake" />
            <col className="tpr-c-output" />
            <col className="tpr-c-others" />
          </colgroup>
          <thead>
            <tr>
              <th className="log-whose" colSpan={ACROSS}>
                {whoseLine('TPR and intake / output chart', a)}
                {key && <span className="log-key">Initials key: {key}</span>}
              </th>
            </tr>
            <tr>
              {TPR_HEADS.map((head) => (
                <th key={head.key}>
                  {head.head}
                  {head.unit && <span className="log-unit">{head.unit}</span>}
                  {head.booklet && <span className="log-booklet">{head.booklet}</span>}
                </th>
              ))}
            </tr>
          </thead>
          {plan.days.map((day) => (
            <tbody key={day.key} className="log-keep">
              <tr className="log-day">
                <td colSpan={ACROSS}>{day.line}</td>
              </tr>
              {day.rows.map((row) => (
                <Fragment key={row.key}>
                  <tr className="log-row">
                    <td>
                      {row.when} {row.by}
                      {row.marks.map((mark) => (
                        <small key={mark}>{mark}</small>
                      ))}
                    </td>
                    <td className="log-n">{row.bp}</td>
                    <td className="log-n">{row.pulse}</td>
                    <td className="log-n">{row.resp}</td>
                    <td className="log-n">{row.temp}</td>
                    <td className="log-n">{row.spo2}</td>
                    <Io cell={row.iv} />
                    <Io cell={row.oral_rt} />
                    <Io cell={row.intake} />
                    <Io cell={row.output} />
                    <Io cell={row.others} />
                  </tr>
                  {row.note && (
                    <tr className="log-note">
                      <td colSpan={ACROSS}>{row.note}</td>
                    </tr>
                  )}
                </Fragment>
              ))}
              <tr className="log-total">
                <td colSpan={6}>{day.total.words}</td>
                <td className="log-n">{day.total.iv}</td>
                <td className="log-n">{day.total.oral_rt}</td>
                <Io cell={day.total.intake} />
                <td className="log-n">{day.total.output}</td>
                <td className="log-n">{day.total.others}</td>
              </tr>
              {day.notCounted.length > 0 && (
                <tr className="log-note">
                  <td colSpan={ACROSS}>Not in this total: {day.notCounted.join('; ')}.</td>
                </tr>
              )}
            </tbody>
          ))}
        </table>
      </div>
    </>
  )
}
