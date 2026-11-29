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
import { admissionSheets, chartBetween, chosenParts, dayOf, labBetween, marBetween, notesBetween, PART_LABEL, PART_ORDER, sheetLanguage, sheetTitle, sheetsFor, summaryTitle, withEveryPart, type BookletContents, type PartKey } from './bookletParts'
import { ChartBody, type Chart } from './IpdChartPrint'
import { SummaryBody } from './IpdSummaryPrint'
import { MarBody } from './MarSheet'
import type { Mar } from './marTypes'
import { NotesBody } from './NotesSheet'

/** The parts that are fetched when they are first ticked: the admission pages come with the case itself. */
type Fetched = Exclude<PartKey, 'admission'>
type Loaded = {
  notes?: AdmissionNote[]
  summary?: DischargeSummary
  chart?: Chart
  lab?: { settings: LabSettings; orders: LabOrder[] }
  mar?: Mar
  papers?: { documents: PrintedDocument[]; forms: FormRecord[] }
}
/** One sheet of the print: its heading (and the heading's language), what goes under it, and the class its printed rules hang on. */
type Sheet = { key: string; title: string; lang?: 'en' | 'te'; className?: string; lab?: LabSettings; body: ReactNode }

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The case sheet: the parts of the booklet the system holds so far, printed one after another in the booklet's order,
 * from one page. Each part is ticked or not, and the notes, the chart, the medicine record and the lab reports can be
 * kept to some days of the stay; both stay in the address. Each part is read where it always is, and only when it is
 * ticked, so a part this login may not read is never asked for. It never opens the print dialog by itself.
 */
export function IpdBookletPrint() {
  const { id } = useParams()
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const paper = usePrintPaper()
  const root = useRef<HTMLDivElement>(null)
  const asked = useRef(new Set<Fetched>())
  const [contents, setContents] = useState<BookletContents | null>(null)
  const [a, setA] = useState<Admission | null>(null)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState<Loaded>({})
  const [failed, setFailed] = useState<Fetched[]>([])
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
    const wanted = chosenKey.split(',')
    const base = `/ipd/admissions/${id}`
    const once = <K extends Fetched>(key: K, ask: () => Promise<Loaded[K]>) => {
      if (!wanted.includes(key) || asked.current.has(key)) return
      asked.current.add(key)
      ask().then(
        (data) => setLoaded((was) => ({ ...was, [key]: data }) as Loaded),
        () => setFailed((was) => [...was, key]),
      )
    }
    once('notes', () => api.get<AdmissionNote[]>(`${base}/notes`).then((res) => res.data))
    once('summary', () => api.get<DischargeSummary>(`${base}/summary`).then((res) => res.data))
    once('chart', () => api.get<Chart>(`${base}/chart`).then((res) => res.data))
    // The whole stay's record, read once; the days chosen are kept on this page, as for the other parts.
    once('mar', () => api.get<Mar>(`${base}/chart/mar`).then((res) => res.data))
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
      element.querySelectorAll<HTMLElement>('[data-sheet]').forEach((sheet) => {
        total += sheetsFor(sheet.getBoundingClientRect().height, { letterhead, top, bottom })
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

  const status = (key: PartKey): string => {
    const part = contents.parts[key]
    if (!part.readable) return key === 'chart' || key === 'mar' ? 'For doctors and nurses' : 'Your login cannot see these'
    if (key !== 'admission' && failed.includes(key)) return 'Could not be loaded'
    switch (key) {
      case 'admission': {
        const papers = a.papers
        if (!papers) return 'Cover and information record'
        return [papers.declaration ? `Declaration ${papers.declaration.doc_no}` : 'Declaration not recorded yet', papers.general ? `general consent ${papers.general.doc_no}` : 'general consent not issued yet'].join(' · ')
      }
      case 'notes':
        return part.ready ? count(contents.parts.notes.count, 'note') : 'None written yet'
      case 'lab':
        return part.ready ? count(contents.parts.lab.orders.length, 'lab order') : 'No tests in this stay'
      case 'chart':
        return part.ready ? count(contents.parts.chart.count, 'entry', 'entries') : 'Nothing charted yet'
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

  const sheets: Sheet[] = []
  const held: string[] = []
  // Parts ticked with nothing in them on the days chosen: no sheet is printed for them.
  const nothing: string[] = []
  // The medicine record of the days chosen, once it has come. While it prints, the chart leaves its medicines to it, so
  // no dose is printed twice; if it could not be read, or has nothing on these days, the chart lists them as before.
  const mar = chosen.includes('mar') && loaded.mar ? marBetween(loaded.mar, from, to) : null
  const marShown = mar !== null && mar.days.some((day) => day.rows.length > 0)
  if (chosen.includes('admission')) {
    for (const sheet of admissionSheets(a)) sheets.push({ key: `admission-${sheet}`, title: sheetTitle(sheet, a), lang: sheetLanguage(sheet, a), className: 'admission-sheet', body: <AdmissionSheet sheet={sheet} a={a} /> })
  }
  if (chosen.includes('notes') && loaded.notes) {
    const shown = notesBetween(loaded.notes, from, to)
    if (shown.length > 0) sheets.push({ key: 'notes', title: 'Notes', body: <NotesBody a={a} notes={shown} /> })
    else nothing.push(PART_LABEL.notes)
  }
  if (chosen.includes('lab') && loaded.lab) {
    const { settings } = loaded.lab
    const orders = labBetween(loaded.lab.orders, from, to)
    if (orders.length === 0) nothing.push(PART_LABEL.lab)
    for (const order of orders) {
      const plan = labReportPlan([order], settings)
      if (plan.canPrint) {
        sheets.push({ key: `lab-${order.id}`, title: 'Laboratory report', className: 'lab-report', lab: settings, body: <LabReportBody plan={plan} settings={settings} tabular={settings.tabular_print} /> })
      } else {
        held.push(`${order.order_no}: left out, ${plan.unpaid ? 'its bill is not paid yet' : settings.approval_required ? 'no test approved yet' : 'no test reported yet'}`)
      }
    }
  }
  if (chosen.includes('chart') && loaded.chart) {
    const chart = chartBetween(loaded.chart, from, to)
    const orders = marShown ? chart.orders.filter((o) => o.kind !== 'medicine') : chart.orders
    if (chart.vitals.length + orders.length + chart.fluids.length > 0) sheets.push({ key: 'chart', title: 'Inpatient chart', className: 'chart-print', body: <ChartBody a={a} chart={chart} medicines={!marShown} /> })
    else nothing.push(PART_LABEL.chart)
  }
  if (chosen.includes('summary') && loaded.summary?.id) {
    sheets.push({ key: 'summary', title: summaryTitle(loaded.summary), body: <SummaryBody a={a} s={loaded.summary} /> })
  }
  if (mar) {
    if (marShown) sheets.push({ key: 'mar', title: 'Medication administration record', className: 'mar-sheet', body: <MarBody a={a} mar={mar} /> })
    else nothing.push(PART_LABEL.mar)
  }
  if (chosen.includes('papers') && loaded.papers) {
    for (const doc of loaded.papers.documents) sheets.push({ key: `document-${doc.id}`, title: doc.title, className: 'letter', body: <DocumentBody doc={doc} /> })
    for (const record of loaded.papers.forms) sheets.push({ key: `form-${record.id}`, title: record.name, body: <FormBody record={record} /> })
  }
  const waiting = chosen.filter((key): key is Fetched => key !== 'admission' && !loaded[key] && !failed.includes(key))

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
          <span className="muted small">The days apply to the notes, the chart, the medicine record and the lab reports.</span>
        </div>
        {nothing.length > 0 && <p className="muted small">Nothing on these days: {nothing.map((label) => label.toLowerCase()).join('; ')}.</p>}
        {held.length > 0 && (
          <ul className="small">
            {held.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <p className="muted small">
          {waiting.length > 0 ? `Still loading: ${waiting.map((key) => PART_LABEL[key].toLowerCase()).join(', ')}.` : pages === null ? 'Page count shows on a wider screen.' : `About ${count(pages, 'A4 page')}.`}
        </p>
        {failed.length > 0 && <p className="form-error">Not loaded: {failed.map((key) => PART_LABEL[key].toLowerCase()).join(', ')}. Close this tab and open the case sheet again.</p>}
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
