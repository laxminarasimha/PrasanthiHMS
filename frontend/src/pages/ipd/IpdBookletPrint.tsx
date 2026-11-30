import '../../printSheets.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { api } from '../../api'
import { useAuth } from '../../auth'
import { PaperBar, PaperFooter, PaperMargins, SheetHeader } from '../../components/PrintPaper'
import { fullName, longDate } from '../../format'
import { usePostOnPrint, usePrintPaper } from '../../printPaper'
import type { Admission, AdmissionNote, DischargeSummary, FormRecord, LabOrder, LabSettings } from '../../types'
import { DocumentBody, type PrintedDocument } from '../DocumentPrint'
import { FormBody } from '../FormPrint'
import { LabReportBody } from '../LabReportPrint'
import { labReportPlan } from '../labReportPlan'
import { AdmissionNotice, AdmissionSheet } from './AdmissionPagesPrint'
import {
  admissionSheets,
  CHART_RULE_PARTS,
  chartBetween,
  chosenParts,
  dayOf,
  ivBetween,
  labBetween,
  marBetween,
  morseBetween,
  notesBetween,
  nursingBetween,
  painBetween,
  PART_LABEL,
  PART_ORDER,
  PART_WORDS,
  sheetLanguage,
  sheetTitle,
  sheetsFor,
  sheetsForGroups,
  sugarBetween,
  summaryTitle,
  tprBetween,
  withEveryPart,
  type BookletContents,
  type PartKey,
} from './bookletParts'
import { ChartBody, type Chart, type ObservationsShown } from './IpdChartPrint'
import { SummaryBody } from './IpdSummaryPrint'
import { IvBody } from './IvSheet'
import { MarBody } from './MarSheet'
import { initialsMap, marRecorders, type Recorder } from './marPrint'
import type { Mar } from './marTypes'
import { MorseBody } from './MorseSheet'
import { NotesBody } from './NotesSheet'
import { NurseNotesBody } from './NurseNotesSheet'
import { cappedOf, observationsKept, startWords } from './nursingPrint'
import type { IvSheet, Rounds, Scores, SugarSheet } from './nursingTypes'
import { painRecorders } from './painPrint'
import { PainBody } from './PainSheet'
import { DiabeticBody } from './SugarSheet'
import { TprBody } from './TprSheet'
import { tprRecorders } from './tprPrint'

/** The parts that are fetched when they are first ticked: the admission pages come with the case itself. */
type Fetched = Exclude<PartKey, 'admission'>
/**
 * Where each part is read from, each in its own place as its screen reads it. Parts printed from one read share it,
 * and it is asked for once: the TPR sheet and the pain sheet from the rounds, the notes and the nurse notes from the
 * notes.
 */
type Source = 'notes' | 'summary' | 'chart' | 'mar' | 'lab' | 'papers' | 'rounds' | 'iv' | 'sugar' | 'scores'
const SOURCE_OF: Record<Fetched, Source> = {
  pain: 'rounds',
  morse: 'scores',
  notes: 'notes',
  lab: 'lab',
  chart: 'chart',
  diabetic: 'sugar',
  tpr: 'rounds',
  iv: 'iv',
  nursing: 'notes',
  summary: 'summary',
  mar: 'mar',
  papers: 'papers',
}
type Loaded = {
  notes?: AdmissionNote[]
  summary?: DischargeSummary
  chart?: Chart
  lab?: { settings: LabSettings; orders: LabOrder[] }
  mar?: Mar
  papers?: { documents: PrintedDocument[]; forms: FormRecord[] }
  rounds?: Rounds
  iv?: IvSheet
  sugar?: SugarSheet
  scores?: Scores
}
/** One sheet of the print: its heading (and the heading's language), what goes under it, and the class its printed rules hang on. */
type Sheet = { key: string; title: string; lang?: 'en' | 'te'; className?: string; lab?: LabSettings; body: ReactNode }

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The case sheet: the parts of the booklet the system holds so far, printed one after another in the booklet's order,
 * from one page. Each part is ticked or not, and every part but the admission pages, the summary and the papers can be
 * kept to some days of the stay; both stay in the address. Each part is read where it always is, and only when it is
 * ticked, so a part this login may not read is never asked for; parts printed from one read ask for it once. It never
 * opens the print dialog by itself.
 */
export function IpdBookletPrint() {
  const { id } = useParams()
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const paper = usePrintPaper()
  const root = useRef<HTMLDivElement>(null)
  const asked = useRef(new Set<Source>())
  const [contents, setContents] = useState<BookletContents | null>(null)
  const [a, setA] = useState<Admission | null>(null)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState<Loaded>({})
  const [failed, setFailed] = useState<Source[]>([])
  const [pages, setPages] = useState<number | null>(null)

  useEffect(() => {
    Promise.all([api.get<BookletContents>(`/ipd/admissions/${id}/booklet`), api.get<Admission>(`/ipd/admissions/${id}`)])
      .then(([booklet, admission]) => {
        // A part a server one release behind does not name yet reads as empty, so it is never ticked or asked for.
        setContents(withEveryPart(booklet.data))
        setA(admission.data)
      })
      .catch(() => setError('The case sheet could not be opened.'))
  }, [id])

  const chosen = contents ? chosenParts(params.get('parts'), contents.parts) : []
  const chosenKey = chosen.join(',')
  const stay = contents?.stay
  const from = stay ? dayOf(params.get('from'), stay, stay.from) : ''
  const to = stay ? dayOf(params.get('to'), stay, stay.to) : ''

  useEffect(() => {
    if (!contents) return
    const wanted = new Set(
      chosenKey
        .split(',')
        .filter((key): key is Fetched => key !== '' && key !== 'admission')
        .map((key) => SOURCE_OF[key]),
    )
    const base = `/ipd/admissions/${id}`
    const once = <K extends Source>(source: K, ask: () => Promise<Loaded[K]>) => {
      if (!wanted.has(source) || asked.current.has(source)) return
      asked.current.add(source)
      ask().then(
        (data) => setLoaded((was) => ({ ...was, [source]: data }) as Loaded),
        () => setFailed((was) => [...was, source]),
      )
    }
    once('notes', () => api.get<AdmissionNote[]>(`${base}/notes`).then((res) => res.data))
    once('summary', () => api.get<DischargeSummary>(`${base}/summary`).then((res) => res.data))
    once('chart', () => api.get<Chart>(`${base}/chart`).then((res) => res.data))
    // The whole stay's records, each read once; the days chosen are kept on this page, as for the other parts.
    once('mar', () => api.get<Mar>(`${base}/chart/mar`).then((res) => res.data))
    once('rounds', () => api.get<Rounds>(`${base}/chart/rounds`).then((res) => res.data))
    once('scores', () => api.get<Scores>(`${base}/chart/scores`).then((res) => res.data))
    once('sugar', () => api.get<SugarSheet>(`${base}/chart/sugar`).then((res) => res.data))
    once('iv', () => api.get<IvSheet>(`${base}/chart/iv`).then((res) => res.data))
    once('lab', () =>
      Promise.all([api.get<LabSettings>('/lab/settings'), ...contents.parts.lab.orders.map((order) => api.get<LabOrder>(`/lab/orders/${order}`))]).then(([settings, ...orders]) => ({
        settings: settings.data as LabSettings,
        orders: orders.map((order) => order.data as LabOrder),
      })),
    )
    once('papers', () =>
      Promise.all([
        Promise.all(contents.parts.papers.documents.map((doc) => api.get<PrintedDocument>(`/documents/${doc}`).then((res) => res.data))),
        Promise.all(contents.parts.papers.forms.map((form) => api.get<FormRecord>(`/forms/${form}`).then((res) => res.data))),
      ]).then(([documents, forms]) => ({ documents, forms })),
    )
  }, [contents, chosenKey, id])

  // The case is marked as printed the first time the admission pages go to the printer with it.
  usePostOnPrint(a && user?.can_ipd && chosen.includes('admission') ? `/ipd/admissions/${a.id}/papers/printed` : null)

  // About how many sheets of paper: measured on screen a moment after the parts change, so pictures have a chance to arrive.
  const { letterhead, top, bottom } = paper
  useEffect(() => {
    const timer = setTimeout(() => {
      const element = root.current
      if (!element) return
      if (element.clientWidth < 600) {
        setPages(null)
        return
      }
      let total = 0
      const height = (node: Element) => node.getBoundingClientRect().height
      element.querySelectorAll<HTMLElement>('[data-sheet]').forEach((sheet) => {
        // A nursing page's ruled logs are counted as the printer lays them out: their heading rows again on every page,
        // and each day (or nurse note) kept whole where it fits.
        const logs = [...sheet.querySelectorAll<HTMLTableElement>('table.log-table')]
        if (logs.length === 0) {
          total += sheetsFor(height(sheet), { letterhead, top, bottom })
          return
        }
        const measured = logs.map((table) => ({
          head: table.tHead ? height(table.tHead) : 0,
          groups: [...table.tBodies].flatMap((body) => (body.classList.contains('log-keep') ? [height(body)] : [...body.rows].map(height))),
        }))
        const inLogs = logs.reduce((sum, table) => sum + height(table), 0)
        total += sheetsForGroups(height(sheet) - inLogs, measured, { letterhead, top, bottom })
      })
      // A lab report that starts each department or test on a page of its own.
      setPages(total + element.querySelectorAll('[data-sheet] section.new-page').length)
    }, 600)
    return () => clearTimeout(timer)
  }, [letterhead, top, bottom, a, loaded, chosenKey, from, to])

  if (error) return <p className="form-error">{error}</p>
  if (!contents || !a) return <p className="loading">Loading case sheet…</p>

  const change = (name: 'parts' | 'from' | 'to', value: string) =>
    setParams(
      (was) => {
        const now = new URLSearchParams(was)
        if (value || name === 'parts') now.set(name, value)
        else now.delete(name)
        return now
      },
      { replace: true },
    )
  const tick = (key: PartKey, on: boolean) => change('parts', PART_ORDER.filter((k) => (k === key ? on : chosen.includes(k))).join(','))
  const failedPart = (key: PartKey) => key !== 'admission' && failed.includes(SOURCE_OF[key])

  const status = (key: PartKey): string => {
    const part = contents.parts[key]
    if (!part.readable) return CHART_RULE_PARTS.includes(key) ? 'For doctors and nurses' : 'Your login cannot see these'
    if (failedPart(key)) return 'Could not be loaded'
    switch (key) {
      case 'admission': {
        const papers = a.papers
        if (!papers) return 'Cover and information record'
        return [papers.declaration ? `Declaration ${papers.declaration.doc_no}` : 'Declaration not recorded yet', papers.general ? `general consent ${papers.general.doc_no}` : 'general consent not issued yet'].join(' · ')
      }
      case 'pain':
        return part.ready ? count(contents.parts.pain.count, 'pain score') : 'None recorded yet'
      case 'morse':
        return part.ready ? count(contents.parts.morse.count, 'assessment') : 'None recorded yet'
      case 'notes':
        return part.ready ? count(contents.parts.notes.count, 'note') : 'None written yet'
      case 'lab':
        return part.ready ? count(contents.parts.lab.orders.length, 'lab order') : 'No tests in this stay'
      case 'chart':
        return part.ready ? count(contents.parts.chart.count, 'entry', 'entries') : 'Nothing charted yet'
      case 'diabetic':
        return part.ready ? count(contents.parts.diabetic.count, 'entry', 'entries') : 'No sugar readings yet'
      case 'tpr':
        return part.ready ? count(contents.parts.tpr.count, 'entry', 'entries') : 'Nothing charted yet'
      case 'iv':
        return part.ready ? count(contents.parts.iv.count, 'bottle or run', 'bottles and runs') : 'No infusions recorded'
      case 'nursing':
        return part.ready ? count(contents.parts.nursing.count, 'nursing note') : 'None written yet'
      case 'summary':
        return !part.ready ? 'Not written yet' : contents.parts.summary.approved ? 'Approved' : 'Draft, not yet approved'
      case 'mar':
        return part.ready ? count(contents.parts.mar.count, 'medicine') : 'No medicines ordered'
      case 'papers': {
        const { documents, forms } = contents.parts.papers
        return part.ready ? `${count(documents.length, 'certificate or letter', 'certificates or letters')}, ${count(forms.length, 'form')}` : 'None'
      }
    }
  }

  // What each part has on the days chosen, once it has come, worked out before any sheet is built: a part may leave
  // to another sheet what that sheet prints, so no fact is printed twice, and none is lost.
  const has = (key: PartKey) => chosen.includes(key)
  // The medicine record: while it prints, the chart leaves its medicines to it; if it could not be read, or has nothing
  // on these days, the chart lists them as before.
  const mar = has('mar') && loaded.mar ? marBetween(loaded.mar, from, to) : null
  const marShown = mar !== null && mar.days.some((day) => day.rows.length > 0)
  // The TPR and intake / output chart, whole fluid days: while it prints, the chart leaves the rounds to it.
  const rounds = loaded.rounds
  const tpr = has('tpr') && rounds ? tprBetween(rounds, from, to) : null
  const tprShown = tpr !== null && tpr.days.some((day) => day.rows.length > 0)
  const pain = has('pain') && rounds ? painBetween(rounds.pain, from, to) : null
  const painShown = pain !== null && pain.length > 0
  const morse = has('morse') && loaded.scores ? morseBetween(loaded.scores.scores, from, to) : null
  const morseShown = morse !== null && morse.length > 0
  const sugar = has('diabetic') && loaded.sugar ? sugarBetween(loaded.sugar.rows, from, to) : null
  const sugarShown = sugar !== null && sugar.length > 0
  const iv = has('iv') && loaded.iv ? ivBetween(loaded.iv.rows, from, to) : null
  const nursing = has('nursing') && loaded.notes ? nursingBetween(loaded.notes, from, to) : null
  const nursingShown = nursing !== null && nursing.length > 0
  // Beside the TPR sheet, the chart keeps the sugar readings and pain scores whose own sheet is not printed with it
  // (not ticked, or not read): those sheets print every one of the days chosen.
  const painPrinted = pain !== null
  const sugarPrinted = sugar !== null
  const observations: ObservationsShown = !tprShown ? 'all' : painPrinted && sugarPrinted ? 'none' : painPrinted ? 'sugar' : sugarPrinted ? 'pain' : 'sugar_pain'
  // The rounds the TPR sheet prints, by reading: the chart leaves it only these, and keeps any other with its readings
  // (one charted after the rounds were read). The sheet holds every round of the days chosen that its read found: a
  // round of the first day before 8 AM prints there, with the whole fluid day it belongs to.
  const onTprSheet = new Set<number>(tpr && tprShown ? tpr.days.flatMap((day) => day.rows.flatMap((row) => (row.vital_id === null ? [] : [row.vital_id]))) : [])
  // One set of initials for the whole case sheet: a person reads the same on the medicine record, the TPR sheet and
  // the pain sheet, and each sheet's key names only those on it.
  const recorders: Recorder[] = []
  if (mar && marShown) recorders.push(...marRecorders(mar))
  if (tpr && tprShown) recorders.push(...tprRecorders(tpr.days))
  if (pain && painShown) recorders.push(...painRecorders(pain))
  const labels = initialsMap(recorders)

  const sheets: Sheet[] = []
  const held: string[] = []
  // Parts ticked with nothing in them on the days chosen: no sheet is printed for them.
  const nothing: PartKey[] = []
  const morseBody = (meta: boolean) => loaded.scores && morse && <MorseBody a={a} scale={loaded.scores.scale} scores={morse} meta={meta} />
  // Each part's sheets, built in the booklet's order by walking PART_ORDER, so the order never follows the code's.
  const build: Record<PartKey, () => void> = {
    admission: () => {
      for (const sheet of admissionSheets(a)) sheets.push({ key: `admission-${sheet}`, title: sheetTitle(sheet, a), lang: sheetLanguage(sheet, a), className: 'admission-sheet', body: <AdmissionSheet sheet={sheet} a={a} /> })
    },
    // The pain scale and the fall-risk score share one sheet when both print, as on the booklet's page.
    pain: () => {
      if (pain === null) return
      if (!painShown) nothing.push('pain')
      else if (morseShown)
        sheets.push({
          key: 'pain-morse',
          title: 'Pain and fall risk assessment',
          className: 'log-sheet pain-sheet morse-sheet',
          body: (
            <>
              <PainBody a={a} rows={pain} labels={labels} />
              {morseBody(false)}
            </>
          ),
        })
      else sheets.push({ key: 'pain', title: 'Pain assessment scale', className: 'log-sheet pain-sheet', body: <PainBody a={a} rows={pain} labels={labels} /> })
    },
    morse: () => {
      if (morse === null) return
      if (!morseShown) nothing.push('morse')
      else if (!painShown) sheets.push({ key: 'morse', title: 'Fall risk assessment', className: 'log-sheet morse-sheet', body: morseBody(true) })
    },
    notes: () => {
      if (!loaded.notes) return
      const shown = notesBetween(loaded.notes, from, to)
      // While the nurse notes print, the nursing notes are theirs: none printed twice, and no "nothing" said for them.
      const kept = nursingShown ? shown.filter((note) => note.kind !== 'nursing') : shown
      if (kept.length > 0) sheets.push({ key: 'notes', title: 'Notes', body: <NotesBody a={a} notes={shown} nursingApart={nursingShown} /> })
      else if (shown.length === 0) nothing.push('notes')
    },
    lab: () => {
      if (!loaded.lab) return
      const { settings } = loaded.lab
      const orders = labBetween(loaded.lab.orders, from, to)
      if (orders.length === 0) nothing.push('lab')
      for (const order of orders) {
        const plan = labReportPlan([order], settings)
        if (plan.canPrint) {
          sheets.push({ key: `lab-${order.id}`, title: 'Laboratory report', className: 'lab-report', lab: settings, body: <LabReportBody plan={plan} settings={settings} tabular={settings.tabular_print} /> })
        } else {
          held.push(`${order.order_no}: left out, ${plan.unpaid ? 'its bill is not paid yet' : settings.approval_required ? 'no test approved yet' : 'no test reported yet'}`)
        }
      }
    },
    chart: () => {
      if (!loaded.chart) return
      const chart = chartBetween(loaded.chart, from, to)
      // A fluid day holding the first day's early hours prints whole from its start the day before: the line about
      // entries the chart did not read is judged from there.
      const fluidsFrom = chart.fluid_days.reduce<string | undefined>((first, d) => (d.from && d.from < `${from} 00:00` && (first === undefined || d.from < first) ? d.from : first), undefined)
      const orders = marShown ? chart.orders.filter((o) => o.kind !== 'medicine') : chart.orders
      // What will print: the readings kept, the graphs (drawn from two readings on), the orders and, without the TPR
      // sheet, the intake and output.
      const readings = observationsKept(chart.vitals, observations, onTprSheet).length + (chart.vitals.length >= 2 ? 1 : 0)
      if (readings + orders.length + (tprShown ? 0 : chart.fluids.length) > 0)
        sheets.push({ key: 'chart', title: 'Inpatient chart', className: 'chart-print', body: <ChartBody a={a} chart={chart} medicines={!marShown} observations={observations} fluids={!tprShown} capped={cappedOf(loaded.chart, from, fluidsFrom)} onTprSheet={onTprSheet} /> })
      else nothing.push('chart')
    },
    diabetic: () => {
      if (sugar === null || !loaded.sugar) return
      if (sugarShown) sheets.push({ key: 'diabetic', title: 'Diabetic chart', className: 'log-sheet dm-sheet', body: <DiabeticBody a={a} dm={loaded.sugar.dm} rows={sugar} /> })
      else nothing.push('diabetic')
    },
    tpr: () => {
      if (tpr === null || !rounds) return
      const lastFrom = rounds.days.reduce<string | null>((was, day) => (was === null || day.from > was ? day.from : was), null)
      if (tprShown)
        sheets.push({
          key: 'tpr',
          title: 'TPR and intake / output chart',
          className: 'log-sheet tpr-sheet',
          body: <TprBody a={a} days={tpr.days} options={{ labels, open: rounds.open, dayStarts: rounds.day_starts, lastFrom, dischargedAt: a.discharged_at }} />,
        })
      else nothing.push('tpr')
    },
    iv: () => {
      if (iv === null || !loaded.iv) return
      if (iv.length > 0) sheets.push({ key: 'iv', title: 'Intravenous fluid infusion chart', className: 'log-sheet iv-sheet', body: <IvBody a={a} rows={iv} open={loaded.iv.open} /> })
      else nothing.push('iv')
    },
    nursing: () => {
      if (nursing === null) return
      if (nursingShown) sheets.push({ key: 'nursing', title: 'Nurse notes', className: 'log-sheet nn-sheet', body: <NurseNotesBody a={a} notes={nursing} /> })
      else nothing.push('nursing')
    },
    summary: () => {
      if (loaded.summary?.id) sheets.push({ key: 'summary', title: summaryTitle(loaded.summary), body: <SummaryBody a={a} s={loaded.summary} /> })
    },
    mar: () => {
      if (!mar) return
      if (marShown) sheets.push({ key: 'mar', title: 'Medication administration record', className: 'mar-sheet', body: <MarBody a={a} mar={mar} labels={labels} /> })
      else nothing.push('mar')
    },
    papers: () => {
      if (!loaded.papers) return
      for (const doc of loaded.papers.documents) sheets.push({ key: `document-${doc.id}`, title: doc.title, className: 'letter', body: <DocumentBody doc={doc} /> })
      for (const record of loaded.papers.forms) sheets.push({ key: `form-${record.id}`, title: record.name, body: <FormBody record={record} /> })
    },
  }
  for (const key of PART_ORDER) if (has(key)) build[key]()
  const waiting = chosen.filter((key): key is Fetched => key !== 'admission' && !loaded[SOURCE_OF[key]] && !failedPart(key))
  const notLoaded = chosen.filter(failedPart)
  const fluidDay = startWords(rounds?.day_starts ?? '08:00')

  return (
    <div ref={root} className={`receipt prescription booklet${paper.letterhead ? ' on-letterhead-paper' : ''}`}>
      <PaperMargins paper={paper} />
      <div className="booklet-bar no-print">
        <h1>Case sheet</h1>
        <p className="muted">
          {fullName(a.patient)} · {a.ipd_no} · admitted {longDate(a.admitted_at)}
        </p>
        {PART_ORDER.map((key) => (
          <label key={key} className="part-tick">
            <input type="checkbox" checked={chosen.includes(key)} disabled={!contents.parts[key].ready || !contents.parts[key].readable} onChange={(e) => tick(key, e.target.checked)} />
            <span>
              {PART_LABEL[key]}
              <small className="muted">{status(key)}</small>
            </span>
          </label>
        ))}
        <div className="booklet-days">
          <label className="field">
            <span className="field-label">From</span>
            <input type="date" value={from} min={contents.stay.from} max={contents.stay.to} onChange={(e) => change('from', e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">To</span>
            <input type="date" value={to} min={contents.stay.from} max={contents.stay.to} onChange={(e) => change('to', e.target.value)} />
          </label>
          <span className="muted small">
            The days apply to every part but the admission pages, the summary and the papers. The TPR and intake / output chart keeps whole fluid days, {fluidDay} to {fluidDay}.
          </span>
        </div>
        {nothing.length > 0 && <p className="muted small">Nothing on these days: {nothing.map((key) => PART_WORDS[key]).join('; ')}.</p>}
        {held.length > 0 && (
          <ul className="small">
            {held.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <p className="muted small">
          {waiting.length > 0 ? `Still loading: ${waiting.map((key) => PART_WORDS[key]).join(', ')}.` : pages === null ? 'Page count shows on a wider screen.' : `About ${count(pages, 'A4 page')}.`}
        </p>
        {notLoaded.length > 0 && <p className="form-error">Not loaded: {notLoaded.map((key) => PART_WORDS[key]).join(', ')}. Close this tab and open the case sheet again.</p>}
      </div>
      {chosen.includes('admission') && <AdmissionNotice a={a} printsItself={false} />}
      <PaperBar paper={paper} />
      {chosen.length === 0 && <p className="muted no-print">Tick the parts to print.</p>}
      {sheets.map((sheet, i) => (
        <section key={sheet.key} className={[sheet.className, i > 0 ? 'new-sheet' : ''].filter(Boolean).join(' ') || undefined} data-sheet>
          <SheetHeader paper={paper} name={sheet.lab?.lab_name} address={sheet.lab?.lab_address}>
            <h2 lang={sheet.lang}>{sheet.title}</h2>
          </SheetHeader>
          {sheet.body}
          <PaperFooter paper={paper} />
        </section>
      ))}
    </div>
  )
}
