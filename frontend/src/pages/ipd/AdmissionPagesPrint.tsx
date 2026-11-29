import '../../printSheets.css'
import { useEffect, useState, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { api } from '../../api'
import { useAuth } from '../../auth'
import { PaperBar, PaperFooter, PaperMargins, SheetHeader } from '../../components/PrintPaper'
import { ADMISSION_STATUS, bedName, careOf, clock, fullName, longDate } from '../../format'
import { useAutoPrint, usePostOnPrint, usePrintPaper } from '../../printPaper'
import type { Admission, AdmissionPaper, DeclarationDetails, PaperStaff } from '../../types'
import { admissionSheets, sheetLanguage, sheetTitle, type AdmissionSheetKey } from './bookletParts'

/*
 * The admission pages of the hospital's booklet, filled in from the case: the cover with the patient particulars, the
 * patient information record with the payment declaration, and the general consent. Whatever the case does not know
 * prints as a ruled line to write on by hand, never as "No" or a dash. The patient or attendant signs, or puts a left
 * thumb impression, in the boxes left for it.
 */

/** A line to write on by hand: short for a number or a date, the full width for an address. */
const Blank = ({ short = false, wide = false }: { short?: boolean; wide?: boolean }) => <span className={short ? 'fill short' : wide ? 'fill wide' : 'fill'} />

const words = (value?: string | null) => (value ?? '').trim()

/** What the case knows, or a line to write it on. */
function Written({ text, short = false, wide = false }: { text?: string | null; short?: boolean; wide?: boolean }) {
  const shown = words(text)
  return shown ? <>{shown}</> : <Blank short={short} wide={wide} />
}

/** One of the booklet's rows: the question, and the answer beside it. Inside a dl.form-lines. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  )
}

const sexOf = (gender?: string | null) => (gender ? gender.charAt(0).toUpperCase() + gender.slice(1) : '')

/**
 * The patient's age and sex, each a line to write on when the record does not know it. A temporary registration has
 * neither yet: its sex is only a placeholder. An age the record cannot work out comes as a dash.
 */
function AgeSex({ p }: { p: Admission['patient'] }) {
  const age = words(p.age_label)
  return (
    <>
      <Written text={p.is_temporary || age === '—' ? '' : age} short /> / <Written text={p.is_temporary ? '' : sexOf(p.gender)} short />
    </>
  )
}

const addressOf = (p: Admission['patient']) => [p.address, p.city, p.pincode].map(words).filter(Boolean).join(', ')
/** "24 Nov 2026, 9:05 AM" for a time, "24 Nov 2026" for a day. */
const whenOf = (at?: string | null) => (!at ? '' : at.length > 10 ? `${longDate(at)}, ${clock(at)}` : longDate(at))

/** Where a member of staff signs for the hospital: a line for the signature, then who they are. */
function StaffSign({ title, staff, date, place = false }: { title: string; staff: PaperStaff | null; date: string; place?: boolean }) {
  return (
    <div className="sign-block">
      <span className="sign-line" />
      <strong>{title}</strong>
      <p>
        Name: <Written text={staff?.name} />
      </p>
      <p>
        Emp. No.: <Written text={staff?.employee_no} short />
      </p>
      {place && (
        <p>
          Place: <Blank />
        </p>
      )}
      <p>
        {place ? 'Date & Time' : 'Date'}: <Written text={date} short />
      </p>
    </div>
  )
}

/** Where the patient or someone for them signs, or puts a left thumb impression instead. */
function PersonSign({ who, name, relation, timeToo = false }: { who: string; name?: string | null; relation?: string | null; timeToo?: boolean }) {
  return (
    <div className="sign-block">
      <div className="sign-and-thumb">
        <span className="sign-line" />
        <span className="thumb-box">Left thumb impression</span>
      </div>
      <strong>Signature or left thumb impression of {who}</strong>
      <p>
        Name: <Written text={name} />
      </p>
      {relation !== undefined && (
        <p>
          Relation: <Written text={relation} />
        </p>
      )}
      <p>
        {timeToo ? 'Date & Time' : 'Date'}: <Blank short />
      </p>
    </div>
  )
}

function CoverSheet({ a }: { a: Admission }) {
  const p = a.patient
  const stays = a.bed_stays ?? []
  // The bed the patient came into, as the booklet's cover asks; each later bed is a line under it.
  const first = stays[0] ?? a.bed
  // The room recorded when the patient moved in; for a stay still in the bed it started in and recorded before the bed
  // had a room, the bed's own room as Setup has it now.
  const firstRoom = stays[0] ? stays[0].room || (stays[0].bed_id === a.bed?.id ? a.bed?.room : null) : a.bed?.room
  const department = words(a.department) || words(a.doctor.department)

  return (
    <>
      {a.is_mlc === true && <p className="mlc-mark">MLC</p>}
      <dl className="form-lines">
        <Row label="M.R. No. / IP No.">
          {p.uhid} / {a.ipd_no}
        </Row>
        <Row label="D.O.A.">
          {longDate(a.admitted_at)}
          <span className="at">Time: {clock(a.admitted_at)}</span>
        </Row>
        <Row label="D.O.D.">
          {a.discharged_at ? (
            <>
              {longDate(a.discharged_at)}
              <span className="at">Time: {clock(a.discharged_at)}</span>
              {a.status !== 'discharged' && ` (${ADMISSION_STATUS[a.status] ?? a.status})`}
            </>
          ) : (
            <>
              <Blank short />
              <span className="at">
                Time: <Blank short />
              </span>
            </>
          )}
        </Row>
        <Row label="Bed No.">{first ? bedName({ ward: first.ward, bed_no: first.bed_no }) : <Blank short />}</Row>
        <Row label="Room No.">
          <Written text={firstRoom} short />
        </Row>
      </dl>
      {stays.length > 1 && (
        <ul className="bed-moves">
          {stays.slice(1).map((stay) => (
            <li key={stay.id}>
              Moved to {bedName(stay)} on {whenOf(stay.from_at)}
            </li>
          ))}
        </ul>
      )}

      <h3>Patient particulars</h3>
      <dl className="form-lines">
        <Row label="Patient Name">{fullName(p)}</Row>
        <Row label="Age / Sex">
          <AgeSex p={p} />
        </Row>
        <Row label="Phone No.">
          <Written text={p.mobile} />
        </Row>
        <Row label="Address">
          <Written text={addressOf(p)} wide />
        </Row>
        <Row label="Consulting Doctor">
          {a.doctor.name}
          {department ? ` · ${department}` : ''}
        </Row>
      </dl>
    </>
  )
}

/** The payment declaration as issued, or the hospital's wording with nothing ticked when it is not recorded yet. */
function DeclarationBlock({ paper, details }: { paper: AdmissionPaper<DeclarationDetails> | null; details: DeclarationDetails }) {
  const copy = details.answers?.policy_copy
  return (
    <div className="declaration">
      <div className="paper-head">
        <h3 lang={paper?.language ?? 'en'}>{details.title}</h3>
        {paper && (
          <span className="paper-no">
            No. {paper.doc_no} · {longDate(paper.issued_on)}
          </span>
        )}
      </div>
      <div lang={paper?.language ?? 'en'}>
        <ol className="declaration-lines">
          {details.lines.map((line, i) => (
            <li key={line.key}>
              <span className={line.ticked ? 'tick-box on' : 'tick-box'} />
              {i + 1}. {line.text}
            </li>
          ))}
        </ol>
        {details.note && <p className="paper-note">{details.note}</p>}
        <p>{details.closing}</p>
      </div>
      {/* For the office: the hospital's own words above say "(copy enclosed)" whatever the desk was given. */}
      {details.answers?.payment === 'insurance' && <p className="office-line">Policy copy: {copy === true ? 'received' : copy === false ? 'not yet received' : <Blank short />}</p>}
      <div className="sign-row">
        <StaffSign title="Signature of Admission Clerk" staff={details.staff} date={paper ? longDate(details.issued_at ?? paper.issued_on) : ''} />
        <PersonSign who="Patient / Attendant" />
      </div>
    </div>
  )
}

function RecordSheet({ a }: { a: Admission }) {
  const p = a.patient
  const kin = careOf(p)
  const lives = addressOf(p)
  const attendant = words(a.attendant_name)
  const relation = words(a.attendant_relation)
  // The patient's address only when the desk said the attendant lives there. A stay from before that was asked prints
  // a line to write on, never the patient's address as a guess.
  const attendantLives = words(a.attendant_address) || (a.attendant_same_address === true ? lives : '')
  const department = words(a.department) || words(a.doctor.department)
  const papers = a.papers ?? null
  const declaration = papers ? (papers.declaration?.details ?? papers.blank.declaration ?? null) : null

  return (
    <>
      <dl className="form-lines">
        {/* Only S/o, D/o and W/o name the father or the husband; a plain C/o is left to write by hand. */}
        <Row label="Father / Husband Name">{kin?.fatherOrHusband ? kin.name : <Blank />}</Row>
        <Row label="Marital Status / Occupation">
          <Written text={p.marital_status} short /> / <Written text={p.occupation} short />
        </Row>
        <Row label="Mother’s Name">
          <Written text={p.mother_name} />
        </Row>
        <Row label="Religion / Nationality">
          <Written text={p.religion} short /> / <Written text={p.nationality} short />
        </Row>
        <Row label="Address">
          <Written text={lives} wide />
        </Row>
        <Row label="Attendant / Next of Kin: Name & Address">
          {attendant ? (
            <>
              {attendant} (<Written text={relation} short />)
              <br />
              <Written text={attendantLives} wide />
            </>
          ) : (
            <>
              <Blank />
              <Blank wide />
            </>
          )}
        </Row>
        <Row label="Phone No. (patient)">
          <Written text={p.mobile} />
        </Row>
        <Row label="Phone No. (attendant)">
          <Written text={a.attendant_phone} />
        </Row>
        <Row label="Consultant Doctor">{a.doctor.name}</Row>
        <Row label="Department">
          <Written text={department} />
        </Row>
        {/* The stay's own referral only: the patient record's is offered on the case, never printed as this stay's. */}
        <Row label="Ref by Dr.">
          <Written text={a.referred_by} />
        </Row>
        <Row label="Phone No. (referring doctor)">
          <Written text={a.referred_by ? a.referral_doctor?.phone : null} />
        </Row>
      </dl>
      {declaration && <DeclarationBlock paper={papers?.declaration ?? null} details={declaration} />}
    </>
  )
}

function GeneralSheet({ a }: { a: Admission }) {
  const paper = a.papers?.general ?? null
  const details = paper?.details ?? a.papers?.blank.general ?? null
  if (!details) return null
  const p = a.patient
  const answers = details.answers
  // The patient signs for themself, or someone signs for them.
  const self = answers?.signer === 'patient'
  const rep = answers?.signer === 'representative' ? answers.representative : null
  const lives = addressOf(p)

  return (
    <>
      <dl className="form-lines">
        <Row label="Patient Name">{fullName(p)}</Row>
        <Row label="Age / Sex">
          <AgeSex p={p} />
        </Row>
        <Row label="M.R. No.">{p.uhid}</Row>
        <Row label="S/o, W/o, D/o">
          <Written text={careOf(p)?.line} />
        </Row>
        <Row label="Representative’s Name">{self ? fullName(p) : <Written text={rep?.name} />}</Row>
        <Row label="Representative’s Age / Sex">
          {self ? (
            <AgeSex p={p} />
          ) : (
            <>
              <Written text={rep?.age ? String(rep.age) : ''} short /> / <Written text={sexOf(rep?.gender)} short />
            </>
          )}
        </Row>
        {/* A representative with no address of their own lives at the patient's. */}
        <Row label="Address of Communication">
          <Written text={self ? lives : rep ? words(rep.address) || lives : ''} wide />
        </Row>
        <Row label="Relation to Patient">{self ? 'Self' : <Written text={rep?.relation} />}</Row>
        <Row label="Phone No.">
          <Written text={self ? p.mobile : rep?.phone} />
        </Row>
        <Row label="Date / Time">
          <Written text={whenOf(details.issued_at)} />
        </Row>
      </dl>
      <div lang={paper?.language ?? 'en'}>
        <ol className="consent-lines">
          <li>
            1. {details.intro}
            <ol className="consent-items">
              {details.items.map((item, i) => (
                <li key={i}>
                  {String.fromCharCode(97 + i)}. {item}
                </li>
              ))}
            </ol>
          </li>
          {details.clauses.map((clause, i) => (
            <li key={i}>
              {i + 2}. {clause}
            </li>
          ))}
        </ol>
        <p>{details.closing}</p>
      </div>
      <div className="sign-row">
        <StaffSign title="Signature of Admission Staff" staff={details.staff} date={whenOf(details.issued_at)} place />
        <PersonSign who="Patient / Legal Representative" name={self ? fullName(p) : rep?.name} relation={self ? 'Self' : (rep?.relation ?? null)} timeToo />
      </div>
    </>
  )
}

/** One sheet of the admission pages, below its heading. Used by this print and by the case sheet. */
export function AdmissionSheet({ sheet, a }: { sheet: AdmissionSheetKey; a: Admission }) {
  if (sheet === 'cover') return <CoverSheet a={a} />
  if (sheet === 'record') return <RecordSheet a={a} />
  return <GeneralSheet a={a} />
}

/**
 * What the desk should know before printing the admission pages; never printed itself. `printsItself` says whether the
 * page around it opens the print dialog by itself once both papers are recorded (the case sheet never does).
 */
export function AdmissionNotice({ a, printsItself = true }: { a: Admission; printsItself?: boolean }) {
  const papers = a.papers ?? null
  if (!papers) {
    return <p className="notice warn no-print">Your login cannot see the admission papers, so the payment declaration and the general consent are left out.</p>
  }
  const both = Boolean(papers.declaration && papers.general)
  const lines = [
    papers.missing.length > 0 && `Blank on these pages: ${papers.missing.map((m) => m.label).join(', ')}. They print as lines to fill in by hand, or fill them in on the case first.`,
    !papers.declaration && 'The payment declaration is not recorded yet: its four lines print unticked.',
    !papers.general && 'The general consent is not issued yet: it prints blank, to fill in by hand.',
    printsItself && !both && 'So these pages do not print by themselves. Press Print to print them as they are.',
    papers.changed_since_signing.length > 0 && `Changed after signing: print again and have it signed again. What changed: ${papers.changed_since_signing.join(', ')}.`,
    (!papers.wording.declaration.checked || !papers.wording.general.checked) && 'The wording has not been checked yet: Setup → Consent wording',
  ].filter((line): line is string => typeof line === 'string')
  if (lines.length === 0) return null
  return (
    <div className="notice warn no-print">
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  )
}

/**
 * The admission pages, ready to sign: printed by the desk when the patient is admitted. It opens the print dialog by
 * itself only once the declaration and the general consent are both recorded. The first time it goes to the printer,
 * the case is marked as printed.
 */
export function IpdAdmissionPagesPrint() {
  const { id } = useParams()
  const { user } = useAuth()
  const [a, setA] = useState<Admission | null>(null)
  const [error, setError] = useState('')
  const paper = usePrintPaper()

  useEffect(() => {
    api
      .get<Admission>(`/ipd/admissions/${id}`)
      .then((res) => setA(res.data))
      .catch(() => setError('The admission pages could not be opened.'))
  }, [id])
  const papers = a?.papers ?? null
  useAutoPrint(Boolean(papers?.declaration && papers.general) && paper.ready, 500)
  usePostOnPrint(a && user?.can_ipd ? `/ipd/admissions/${a.id}/papers/printed` : null)

  if (error) return <p className="form-error">{error}</p>
  if (!a) return <p className="loading">Loading admission pages…</p>

  return (
    <div className={`receipt prescription booklet${paper.letterhead ? ' on-letterhead-paper' : ''}`}>
      <PaperMargins paper={paper} />
      <PaperBar paper={paper} />
      <AdmissionNotice a={a} />
      {admissionSheets(a).map((sheet, i) => (
        <section key={sheet} className={i > 0 ? 'admission-sheet new-sheet' : 'admission-sheet'} data-sheet>
          <SheetHeader paper={paper}>
            <h2 lang={sheetLanguage(sheet, a)}>{sheetTitle(sheet, a)}</h2>
          </SheetHeader>
          <AdmissionSheet sheet={sheet} a={a} />
          <PaperFooter paper={paper} />
        </section>
      ))}
    </div>
  )
}
