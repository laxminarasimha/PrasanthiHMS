import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useParams } from 'react-router-dom'
import { api } from '../api'
import { ClinicFooter, ClinicHeader } from '../components/ClinicHeader'
import { useSignature } from '../components/useSignature'
import { clock, fullName, longDate, stampDate } from '../format'
import { parseComplaints } from '../padText'
import { onlyLooking, useAutoPrint } from '../printPaper'
import { bmiOf, frequencyInWords, fromThen, headedLine, linesOf, onePageScale } from '../rxWords'
import type { Visit } from '../types'

/** The paper: A4, and the margins the browser leaves when the doctor has set none. */
const A4 = { width: 210, height: 297, margin: 12 }
/**
 * Keeps a prescription that runs a few lines over on its one page: the sheet is laid out out of sight at the page's
 * width, measured against the page's height inside its margins, and set in slightly smaller letters in print when that
 * is enough. Measured again just before printing, when the pictures and the fonts are in.
 */
function useOnePage(sheet: RefObject<HTMLElement | null>, margins: { top: number; bottom: number; side: number }, when: unknown) {
  const { top, bottom, side } = margins
  useLayoutEffect(() => {
    const fit = () => {
      const node = sheet.current
      if (!node) return
      const px = 96 / 25.4
      const box = document.createElement('div')
      box.className = node.parentElement?.className ?? 'receipt'
      box.setAttribute('aria-hidden', 'true')
      Object.assign(box.style, { position: 'absolute', left: '-10000px', top: '0', width: `${(A4.width - 2 * side) * px}px`, maxWidth: 'none', minHeight: '0', padding: '0', display: 'flow-root', visibility: 'hidden', fontSize: node.parentElement?.style.fontSize ?? '' })
      const copy = node.cloneNode(true) as HTMLElement
      // The copy is measured at its full size, whatever was worked out the last time.
      copy.style.removeProperty('--fit')
      copy.querySelectorAll('.no-print').forEach((part) => part.remove())
      box.appendChild(copy)
      document.body.appendChild(box)
      const height = box.getBoundingClientRect().height
      box.remove()
      node.style.setProperty('--fit', String(onePageScale(height, (A4.height - top - bottom) * px)))
    }
    fit()
    let live = true
    document.fonts?.ready.then(() => live && fit())
    window.addEventListener('beforeprint', fit)
    return () => {
      live = false
      window.removeEventListener('beforeprint', fit)
    }
  }, [sheet, top, bottom, side, when])
}

const weekday = (day: string) => new Date(`${day.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long' })
const SEX: Record<string, string> = { male: 'Male', female: 'Female', other: 'Other' }

/** One part of the clinical notes: its name down the left, what was written beside it. */
function Note({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="rxp-note">
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/** Lines written as "Heading: text" (history, findings): the heading in bold, a line each. */
function Headed({ text }: { text: string }) {
  return (
    <>
      {linesOf(text).map((line, i) => {
        const { heading, text: said } = headedLine(line)
        return (
          <p key={i}>
            {heading && <b>{heading}: </b>}
            {said}
          </p>
        )
      })}
    </>
  )
}

/**
 * The prescription as it is handed to the patient, on plain paper or the hospital's letterhead, and saved as a PDF
 * from the same page (the print window's "Save as PDF"; the file is named after the patient and the day).
 *
 * Laid out to be read at a glance (the owner, 2026-12-03, after HealthPlix's page): who and when in one band, the
 * vitals as a row of small boxes, the clinical notes as a list with each part's name down the left, the diagnosis set
 * apart, then the medicines as a table whose frequency is also said in words, and what the patient must do next
 * (tests, advice, next visit) at the foot beside the doctor's signature. What prints, the letter size and the room
 * left for a letterhead are the doctor's own choices (My library → print layout), as before.
 */
export function PrescriptionPrint() {
  const { id } = useParams()
  const [visit, setVisit] = useState<Visit | null>(null)
  // What each medicine contains, printed under its name so any pharmacy can dispense it.
  const [contains, setContains] = useState<Record<string, string>>({})
  const [ready, setReady] = useState(false)

  useEffect(() => {
    api.get<Visit>(`/appointments/${id}/consultation`).then(async (res) => {
      setVisit(res.data)
      const names = (res.data.consultation?.medicines ?? []).map((m) => m.medicine).filter(Boolean)
      if (names.length) {
        await api.get<{ name: string; composition: string | null }[]>('/medicines/describe', { params: { names } }).then(
          (about) => setContains(Object.fromEntries(about.data.filter((a) => a.composition).map((a) => [a.name, a.composition as string]))),
          () => undefined,
        )
      }
      setReady(true)
    })
  }, [id])
  const sheet = useRef<HTMLDivElement>(null)
  const set = visit?.rx_print?.print
  useOnePage(sheet, { top: set?.margin_top_mm ?? A4.margin, bottom: set?.margin_bottom_mm ?? A4.margin, side: set?.margin_side_mm ?? A4.margin }, `${ready}|${JSON.stringify(contains)}`)
  const signature = useSignature(visit?.doctor.id)
  const seal = useSignature(visit?.doctor.id, 0, 'seal')
  // A moment for the signature picture to arrive before the print window opens; never when only looked at.
  useAutoPrint(ready && Boolean(visit?.consultation), 800)

  // The name the file gets when the page is saved as a PDF.
  const pdfName = visit?.consultation ? `Prescription - ${fullName(visit.patient)} - ${longDate(visit.consultation.completed_at ?? visit.appointment.scheduled_at)}` : ''
  useEffect(() => {
    if (!pdfName) return
    const before = document.title
    document.title = pdfName
    return () => {
      document.title = before
    }
  }, [pdfName])

  if (!visit) return <p className="loading">Loading prescription…</p>

  // Shows a word in the doctor's chosen language when it has a translation.
  const rx = visit.rx_print
  const known = new Map((rx?.translations ?? []).map((t) => [t.phrase.trim().toLowerCase(), t.translation]))
  const translated = (text: string | null | undefined) => Boolean(text && rx && rx.print_language !== 'en' && known.has(text.trim().toLowerCase()))
  const tr = (text: string | null | undefined) => {
    const translation = text ? known.get(text.trim().toLowerCase()) : undefined
    if (!text || !translation || !rx || rx.print_language === 'en') return text ?? ''
    return rx.print_language === 'local' ? translation : `${text} (${translation})`
  }
  // The doctor's page layout: what prints, how large, and how much room to leave.
  const layout = rx?.print
  const shows = (section: string) => layout?.sections?.[section] !== false
  const column = (name: string) => layout?.columns?.[name] !== false
  const patientName = rx?.capitalize_name ? fullName(visit.patient).toUpperCase() : fullName(visit.patient)
  const c = visit.consultation
  if (!c) return <p className="loading">Nothing has been recorded for this visit yet.</p>

  const day = c.completed_at ? stampDate(c.completed_at) : longDate(visit.appointment.scheduled_at)
  const visitDay = visit.appointment.scheduled_at.slice(0, 10)
  const bmi = bmiOf(c.weight_kg, c.height_cm)
  const vitals: [string, string, string][] = (
    [
      ['Weight', c.weight_kg, 'kg'],
      ['Height', c.height_cm, 'cm'],
      ['BMI', bmi, ''],
      ['BP', c.bp_systolic ? `${c.bp_systolic}/${c.bp_diastolic ?? '–'}` : '', 'mmHg'],
      ['Pulse', c.pulse, '/min'],
      ['Temp', c.temperature_f, '°F'],
      ['SpO₂', c.spo2, '%'],
      ['Resp.', c.resp_rate, '/min'],
    ] as [string, string | number | null | undefined, string][]
  )
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([name, value, unit]) => [name, String(value), unit])

  const signs = Object.entries(c.general_exam ?? {})
  const present = signs.filter(([, value]) => value === 'present').map(([sign]) => sign)
  const absent = signs.filter(([, value]) => value === 'absent').map(([sign]) => sign)
  const generalExam = [present.length ? `${present.join(', ')} present` : '', absent.length ? `no ${absent.join(', ')}` : '', c.general_exam_notes ?? ''].filter(Boolean).join('; ')
  const complaints = shows('complaints') ? parseComplaints(c.complaints ?? '').filter((one) => one.name.trim()) : []
  const diagnoses = linesOf(c.diagnosis)
  const codeOf = (name: string) => c.diagnosis_codes?.find((d) => d.name.trim().toLowerCase() === name.trim().toLowerCase())
  const otherCodes = (c.diagnosis_codes ?? []).filter((d) => !diagnoses.some((name) => name.trim().toLowerCase() === d.name.trim().toLowerCase()))
  const hasNotes =
    complaints.length > 0 ||
    (shows('history') && c.history) ||
    (shows('past_medication') && c.past_medication) ||
    (shows('examination') && (generalExam || c.findings)) ||
    (shows('results') && c.investigations?.length) ||
    (shows('plan') && c.assessment_plan)
  const tests = shows('tests') ? linesOf(c.tests_advised) : []
  const advice = shows('advice') ? linesOf(c.advice) : []
  const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ')

  return (
    <div className="receipt prescription rxp" style={layout ? { fontSize: `${layout.font_size_pt}pt` } : undefined}>
      {layout && <style>{`@media print { @page { size: A4; margin: ${layout.margin_top_mm}mm ${layout.margin_side_mm}mm ${layout.margin_bottom_mm}mm; } .receipt.prescription { padding: 0; } }`}</style>}
      {/* Opened by itself (not inside the pad's preview window): the ways to print it or keep it as a file. */}
      {(onlyLooking() ? window.self === window.top : true) && (
        <div className="rxp-bar no-print">
          <button type="button" className="btn" onClick={() => window.print()}>
            Print
          </button>
          <button type="button" className="btn ghost" onClick={() => window.print()} title="In the print window, choose “Save as PDF” as the printer">
            Save as PDF
          </button>
          <span className="muted small">For a PDF, choose “Save as PDF” as the printer in the window that opens. The file is named after the patient and the day.</span>
        </div>
      )}
      {/* A short prescription has the next visit and the signature at the foot of its A4 page, not in the middle of it. */}
      <div className="rxp-sheet" ref={sheet} style={{ ['--sheet-h' as string]: `calc(297mm - ${set?.margin_top_mm ?? A4.margin}mm - ${set?.margin_bottom_mm ?? A4.margin}mm - 3mm)` }}>
      {layout?.letterhead ? (
        <div className="letterhead-gap no-print" style={{ height: `${layout.margin_top_mm}mm` }}>
          Space left for the letterhead ({layout.margin_top_mm} mm)
        </div>
      ) : (
        <ClinicHeader />
      )}

      <div className="rxp-who">
        <div className="rxp-patient">
          <strong className="rxp-name">{patientName}</strong>
          <span>
            {visit.patient.age_label} · {SEX[visit.patient.gender] ?? visit.patient.gender}
            {layout?.show_patient_id !== false && (
              <>
                {' '}
                · ID <b>{visit.patient.uhid}</b>
              </>
            )}
          </span>
          {layout?.show_mobile !== false && visit.patient.mobile && <span>Mobile {visit.patient.mobile}</span>}
        </div>
        <div className="rxp-visit">
          <strong>{visit.doctor.name}</strong>
          {visit.doctor.department && <span>{visit.doctor.department}</span>}
          <span>
            {day} · {clock(visit.appointment.scheduled_at)}
            {visit.appointment.is_follow_up ? ' · Follow-up' : ''}
          </span>
        </div>
      </div>

      {visit.patient.allergies && (
        <p className="rxp-allergy">
          <b>Allergies:</b> {visit.patient.allergies}
        </p>
      )}

      {shows('vitals') && vitals.length > 0 && (
        <ul className="rxp-vitals" aria-label="Vitals">
          {vitals.map(([name, value, unit]) => (
            <li key={name}>
              <small>{name}</small>
              <b>{value}</b>
              {unit && <span> {unit}</span>}
            </li>
          ))}
        </ul>
      )}

      {hasNotes ? (
        <dl className="rxp-notes">
          {complaints.length > 0 && (
            <Note name="Complaints">
              <ul className="rxp-list">
                {complaints.map((one, i) => {
                  const more = [one.duration.trim() && `for ${one.duration.trim()}`, one.frequency.trim().toLowerCase(), one.severity.trim().toLowerCase(), one.since.trim() && `since ${/^\d{4}-\d{2}-\d{2}$/.test(one.since) ? longDate(one.since) : one.since.trim()}`].filter(Boolean)
                  return (
                    <li key={i}>
                      <b>{one.name.trim()}</b>
                      {more.length > 0 && <> — {more.join(', ')}</>}
                    </li>
                  )
                })}
              </ul>
            </Note>
          )}
          {shows('history') && c.history && (
            <Note name="History">
              <Headed text={c.history} />
            </Note>
          )}
          {shows('past_medication') && c.past_medication && (
            <Note name="Past medication">
              <p>{c.past_medication}</p>
            </Note>
          )}
          {shows('examination') && (generalExam || c.findings) && (
            <Note name="Examination">
              {generalExam && (
                <p>
                  <b>General: </b>
                  <span className="capitalise-first">{generalExam}</span>
                </p>
              )}
              {c.findings && <Headed text={c.findings} />}
            </Note>
          )}
          {shows('results') && c.investigations?.length ? (
            <Note name="Test results">
              <ul className="rxp-list">
                {c.investigations.map((r, i) => (
                  <li key={i}>
                    {r.name}
                    {r.result ? (
                      <>
                        : <b>{r.result}</b>
                      </>
                    ) : null}
                    {r.date ? <small> ({longDate(r.date)})</small> : null}
                  </li>
                ))}
              </ul>
            </Note>
          ) : null}
          {shows('plan') && c.assessment_plan && (
            <Note name="Plan">
              <p>{c.assessment_plan}</p>
            </Note>
          )}
        </dl>
      ) : null}

      {shows('diagnosis') && (diagnoses.length > 0 || otherCodes.length > 0) && (
        <div className="rxp-dx">
          <span className="rxp-dx-name">Diagnosis</span>
          <ul>
            {diagnoses.map((name, i) => (
              <li key={i}>
                <b>{name}</b>
                {codeOf(name) && <small> ICD-10 {codeOf(name)?.code}</small>}
              </li>
            ))}
            {otherCodes.map((d) => (
              <li key={d.code}>
                <b>{d.name}</b>
                <small> ICD-10 {d.code}</small>
              </li>
            ))}
          </ul>
        </div>
      )}

      {c.medicines.length > 0 && (
        <section className="rxp-rx">
          <h3>
            <span className="rxp-symbol" aria-hidden="true">
              ℞
            </span>{' '}
            Medicines
          </h3>
          <table>
            <thead>
              <tr>
                <th className="rxp-no">#</th>
                <th>Medicine</th>
                {column('dose') && <th>Dose</th>}
                {column('frequency') && <th>When to take</th>}
                {column('timing') && <th>Food</th>}
                {column('duration') && <th>For</th>}
              </tr>
            </thead>
            <tbody>
              {c.medicines.map((m, i) => {
                const words = translated(m.frequency) ? '' : frequencyInWords(m.frequency)
                return (
                  <tr key={m.id}>
                    <td className="rxp-no">{i + 1}</td>
                    <td>
                      <strong>{m.medicine}</strong>
                      {contains[key(m.medicine)] && <small className="block rx-contains">{contains[key(m.medicine)]}</small>}
                      {column('instructions') && m.instructions && <small className="block rxp-how">{tr(m.instructions)}</small>}
                    </td>
                    {column('dose') && <td className="rxp-tight">{tr(m.dose)}</td>}
                    {column('frequency') && (
                      <td>
                        {words ? (
                          <>
                            <b>{words}</b> <small className="rxp-count">({m.frequency})</small>
                          </>
                        ) : (
                          tr(m.frequency)
                        )}
                      </td>
                    )}
                    {column('timing') && <td className="rxp-tight">{tr(m.timing)}</td>}
                    {column('duration') && <td className="rxp-tight">{tr(m.duration)}</td>}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      )}

      {(tests.length > 0 || advice.length > 0) && (
        <div className={`rxp-next${tests.length > 0 && advice.length > 0 ? ' two' : ''}`}>
          {tests.length > 0 && (
            <section>
              <h3>Tests advised</h3>
              <ul className="rxp-list">
                {tests.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </section>
          )}
          {advice.length > 0 && (
            <section>
              <h3>Advice</h3>
              <ul className="rxp-list">
                {advice.map((line, i) => (
                  <li key={i}>{tr(line)}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {shows('refer') && c.refer_to && (
        <p className="rxp-line">
          <b>Referred to:</b> {c.refer_to}
        </p>
      )}
      {c.admit_advised_at && (
        <p className="rxp-line">
          <b>Admission advised:</b> {c.admit_reason || 'Please come to the IPD desk for admission.'}
        </p>
      )}
      {(c.amendments?.length ?? 0) > 0 && (
        <section className="rxp-amend">
          <h3>Amendments</h3>
          {c.amendments!.map((a) => (
            <p key={a.id} className="report-text">
              {stampDate(a.created_at)}, {a.author?.name ?? 'Staff'}: {a.body}
            </p>
          ))}
        </section>
      )}

      <div className="rxp-foot">
        {shows('next_visit') && c.follow_up_on ? (
          <div className="rxp-review">
            <small>Next visit</small>
            <b>
              {weekday(c.follow_up_on)}, {longDate(c.follow_up_on)}
            </b>
            {fromThen(c.follow_up_on, visitDay) && <span>{fromThen(c.follow_up_on, visitDay)}</span>}
          </div>
        ) : (
          <span />
        )}
        <div className="signature rxp-sign">
          {signature && <img src={signature} alt="" />}
          {seal ? (
            <img className="seal" src={seal} alt="" />
          ) : (
            <>
              <strong>{visit.doctor.signature_text || visit.doctor.name}</strong>
              {!visit.doctor.signature_text && visit.doctor.department && <span className="block">{visit.doctor.department}</span>}
            </>
          )}
        </div>
      </div>
      {!layout?.letterhead && <ClinicFooter />}
      </div>
    </div>
  )
}
