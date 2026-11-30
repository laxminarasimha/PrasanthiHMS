import type { Admission, AdmissionNote } from '../../types'
import { CaseSheetMeta } from './CaseSheetMeta'
import { nurseNotesPrint } from './nurseNotesPrint'
import { whoseLine } from './nursingPrint'

/**
 * The nurse notes of a stay on paper, for the case sheet, in the booklet's four columns: when; the note, under any
 * figures it carries and with its author's name (and who changed it last); the handover given, by whom and when; and
 * the handover taken. Names are typed by login, never a line to sign. A row is never cut across two pages where it
 * fits, but a day's notes run on from page to page, each page headed with whose notes they are.
 */
export function NurseNotesBody({ a, notes }: { a: Admission; notes: AdmissionNote[] }) {
  const days = nurseNotesPrint(notes)

  return (
    <>
      <CaseSheetMeta a={a} />
      <div className="log-wrap">
        <table className="log-table nn-log">
          <colgroup>
            <col className="nn-c-when" />
            <col className="nn-c-note" />
            <col className="nn-c-given" />
            <col className="nn-c-taken" />
          </colgroup>
          <thead>
            <tr>
              <th className="log-whose" colSpan={4}>
                {whoseLine('Nurse notes', a)}
              </th>
            </tr>
            <tr>
              <th>Date &amp; Time</th>
              <th>Nurse notes</th>
              <th>Hand-over given</th>
              <th>Hand-over taken</th>
            </tr>
          </thead>
          {days.map((day) => (
            <tbody key={day.date}>
              {day.rows.map((row) => (
                <tr key={row.key} className="log-row">
                  <td>{row.when}</td>
                  <td>
                    {row.figures.map((line) => (
                      <small key={line} className="nn-figures">
                        {line}
                      </small>
                    ))}
                    {row.fell && <strong className="nn-fell">{row.fell}</strong>}
                    {row.text && <span className="nn-text">{row.text}</span>}
                    <small className="nn-by">{row.author}</small>
                    {row.changed && <small className="nn-by">{row.changed}</small>}
                  </td>
                  <td>
                    {row.given && (
                      <>
                        {row.given.who}
                        <small>{row.given.what}</small>
                      </>
                    )}
                  </td>
                  <td>
                    {row.taken && (
                      <>
                        {row.taken.taken ? row.taken.who : <span className="nn-untaken">{row.taken.who}</span>}
                        {row.taken.note && <small>{row.taken.note}</small>}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </>
  )
}
