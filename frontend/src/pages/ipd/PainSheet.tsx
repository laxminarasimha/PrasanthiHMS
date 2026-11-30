import type { Admission } from '../../types'
import { CaseSheetMeta } from './CaseSheetMeta'
import { byDay, softHyphens, whoseLine } from './nursingPrint'
import type { PainRow } from './nursingTypes'
import { painPrint } from './painPrint'
import { FLACC, NRS_SCORES, NRS_WORDS } from './painScales'

/** The first head row of a log: whose sheet it is and who the initials are, on every printed page. */
function Whose({ a, across, keyText }: { a: Admission; across: number; keyText: string }) {
  return (
    <tr>
      <th className="log-whose" colSpan={across}>
        {whoseLine('Pain assessment', a)}
        {keyText && <span className="log-key">Initials key: {keyText}</span>}
      </th>
    </tr>
  )
}

/**
 * The pain scores of a stay on paper, for the case sheet, as on the booklet's pain page: for each scale used, the
 * scale in the booklet's own words, then every score recorded on it, oldest first, with its day and time and the
 * initials of who recorded it (who they are heads every printed page). No line to sign: each score is its recorder's,
 * typed by login. `meta`: whose sheet it is, left out when the page goes on with the fall-risk score.
 */
export function PainBody({ a, rows, labels, meta = true }: { a: Admission; rows: PainRow[]; labels?: Map<string, string>; meta?: boolean }) {
  const plan = painPrint(rows, labels)
  const key = plan.key.map((person) => `${person.initials} = ${person.name}`).join(' · ')

  return (
    <>
      {meta && <CaseSheetMeta a={a} />}
      {plan.flacc.length > 0 && (
        <section className="pain-part">
          <h3>Pain scale: 0–5 years (FLACC)</h3>
          <div className="log-wrap">
            <table className="log-table pain-legend">
              <colgroup>
                <col className="pain-c-category" />
                <col className="pain-c-words" />
                <col className="pain-c-words" />
                <col className="pain-c-words" />
              </colgroup>
              <thead>
                <tr>
                  <th>Category</th>
                  <th>0</th>
                  <th>1</th>
                  <th>2</th>
                </tr>
              </thead>
              <tbody>
                {FLACC.map((item) => (
                  <tr key={item.key}>
                    <td>{item.label}</td>
                    {item.words.map((words, points) => (
                      <td key={points}>{words}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="log-wrap">
            <table className="log-table pain-log pain-flacc">
              <colgroup>
                <col className="pain-c-when" />
                {FLACC.map((item) => (
                  <col key={item.key} className="pain-c-item" />
                ))}
                <col className="pain-c-total" />
                <col className="pain-c-by" />
              </colgroup>
              <thead>
                <Whose a={a} across={FLACC.length + 3} keyText={key} />
                <tr>
                  <th>Date &amp; Time</th>
                  {FLACC.map((item) => (
                    <th key={item.key}>{item.label}</th>
                  ))}
                  <th>Total /10</th>
                  <th>By</th>
                </tr>
              </thead>
              {byDay(plan.flacc, (row) => row.day).map((day) => (
                <tbody key={day.date} className="log-keep">
                  {day.rows.map((row) => (
                    <tr key={row.key} className="log-row">
                      <td>{row.when}</td>
                      {FLACC.map((item) => (
                        <td key={item.key} className="log-n">
                          {row.items[item.key]}
                        </td>
                      ))}
                      <td className="log-n">
                        <strong>{row.total}</strong>
                      </td>
                      <td>{row.by}</td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </section>
      )}
      {plan.nrs.length > 0 && (
        <section className="pain-part">
          <h3>Pain scale: above 5 years (numeric rating, 0–10)</h3>
          <div className="log-wrap">
            <table className="log-table pain-legend pain-scale">
              <tbody>
                <tr>
                  {NRS_SCORES.map((score) => (
                    <td key={score}>
                      <strong>{score}</strong>
                      {NRS_WORDS[score] && <small>{softHyphens(NRS_WORDS[score])}</small>}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <div className="log-wrap">
            <table className="log-table pain-log pain-nrs">
              <colgroup>
                <col className="pain-c-when" />
                <col className="pain-c-score" />
                <col className="pain-c-word" />
                <col className="pain-c-by" />
              </colgroup>
              <thead>
                <Whose a={a} across={4} keyText={key} />
                <tr>
                  <th>Date &amp; Time</th>
                  <th>Score /10</th>
                  <th>Pain</th>
                  <th>By</th>
                </tr>
              </thead>
              {byDay(plan.nrs, (row) => row.day).map((day) => (
                <tbody key={day.date} className="log-keep">
                  {day.rows.map((row) => (
                    <tr key={row.key} className="log-row">
                      <td>{row.when}</td>
                      <td className="log-n">
                        <strong>{row.score}</strong>
                      </td>
                      <td>{row.word}</td>
                      <td>{row.by}</td>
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
