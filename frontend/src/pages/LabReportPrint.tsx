import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { ClinicFooter, ClinicHeader } from '../components/ClinicHeader'
import { useSignature } from '../components/useSignature'
import { clock, longDate, fullName } from '../format'
import type { LabOrder, LabOrderItem, LabSettings } from '../types'
import { nth } from '../labName'
import { labReportPlan, type LabPlan } from './labReportPlan'
import { useAutoPrint } from '../printPaper'
import { onePageScale } from '../rxWords'

const stamp = (at: string) => `${longDate(at)}, ${clock(at)}`
const earliest = (times: (string | null)[]) => (times.filter(Boolean) as string[]).sort()[0]
const latest = (times: (string | null)[]) => (times.filter(Boolean) as string[]).sort().pop()

type Group = { department: string; items: LabOrderItem[] }

/** The paper every report is given on: A4, as the hospital's letterheads are. Plain paper keeps these margins (mm). */
const A4 = { width: 210, height: 297, top: 10, bottom: 10, side: 10 }

/**
 * Keeps a report that runs a few lines over on its one A4 sheet: the report is laid out out of sight at the page's
 * width, measured against the page's height inside its margins, and set in slightly smaller letters in print when that
 * is enough (down to 80%; a longer report runs on to a second page at its own size). Every size of the report is in
 * rem, so the page's root letter size is what is made smaller, in print only. Not done where the lab starts each test
 * or department on a new page.
 */
function useOneSheet(sheet: RefObject<HTMLElement | null>, margins: { top: number; bottom: number; side: number }, on: boolean, when: unknown) {
  const { top, bottom, side } = margins
  useLayoutEffect(() => {
    const root = document.documentElement
    const fit = () => {
      const node = sheet.current
      if (!node || !on) return root.style.removeProperty('--lab-fit')
      // Measured at its full size, whatever was worked out the last time.
      root.style.removeProperty('--lab-fit')
      const px = 96 / 25.4
      const copy = node.cloneNode(true) as HTMLElement
      copy.setAttribute('aria-hidden', 'true')
      Object.assign(copy.style, { position: 'absolute', left: '-10000px', top: '0', width: `${(A4.width - 2 * side) * px}px`, maxWidth: 'none', minHeight: '0', padding: '0', margin: '0', display: 'flow-root', visibility: 'hidden' })
      copy.querySelectorAll('.no-print, style').forEach((part) => part.remove())
      document.body.appendChild(copy)
      const height = copy.getBoundingClientRect().height
      copy.remove()
      // A little is added to what was measured: the rules and paddings set in pixels do not shrink with the letters.
      const scale = onePageScale(height * 1.07, (A4.height - top - bottom) * px)
      if (scale < 1) root.style.setProperty('--lab-fit', String(scale))
      else root.style.removeProperty('--lab-fit')
    }
    fit()
    let live = true
    document.fonts?.ready.then(() => live && fit())
    window.addEventListener('beforeprint', fit)
    return () => {
      live = false
      window.removeEventListener('beforeprint', fit)
      root.style.removeProperty('--lab-fit')
    }
  }, [sheet, top, bottom, side, on, when])
}

/** The tests under their departments, the departments in the lab's own order; tests filed nowhere come last. */
function byDepartment(items: LabOrderItem[], order: string[]): Group[] {
  const place = (name: string) => {
    const at = order.findIndex((d) => d.toLowerCase() === name.toLowerCase())
    return name === '' ? Number.MAX_SAFE_INTEGER : at === -1 ? order.length : at
  }
  const groups: Group[] = []
  for (const item of items) {
    const department = (item.department ?? '').trim()
    const group = groups.find((g) => g.department.toLowerCase() === department.toLowerCase())
    if (group) group.items.push(item)
    else groups.push({ department, items: [item] })
  }
  // A stable sort: departments the lab has not listed keep the order their tests were ordered in.
  return groups.map((g, i) => ({ g, i })).sort((a, b) => place(a.g.department) - place(b.g.department) || a.i - b.i).map(({ g }) => g)
}

/**
 * The lab report as given to the patient: the patient's details, then the results section by section
 * (haematology, biochemistry and so on), then who reported them.
 *
 * `?letterhead=1` leaves the top and bottom of each page blank for pre-printed paper; `?items=1,2` prints only
 * those tests; `?tabular=1` puts everything in one compact table; `?with=8,9` adds the same patient's other
 * orders, so a day's tests come out as one report instead of one for each order; `?notes=0` leaves out the tests'
 * interpretation notes for this print.
 */
export function LabReportPrint() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const [orders, setOrders] = useState<LabOrder[] | null>(null)
  const [settings, setSettings] = useState<LabSettings | null>(null)
  const others = params.get('with') ?? ''

  useEffect(() => {
    const ids = [...new Set([Number(id), ...others.split(',').map(Number).filter((n) => n > 0)])]
    Promise.all([api.get<LabSettings>('/lab/settings'), ...ids.map((one) => api.get<LabOrder>(`/lab/orders/${one}`))]).then(([s, ...list]) => {
      setSettings(s.data as LabSettings)
      setOrders(list.map((o) => o.data as LabOrder).sort((a, b) => a.ordered_at.localeCompare(b.ordered_at) || a.id - b.id))
    })
  }, [id, others])

  const letterhead = params.get('letterhead') === '1'
  const tabular = params.get('tabular') === '1'
  const only = params.get('items')?.split(',').map(Number)
  const plan = orders && settings ? labReportPlan(orders, settings, only) : null
  const order = plan?.order ?? null
  const canPrint = Boolean(plan?.canPrint)

  const sheet = useRef<HTMLDivElement>(null)
  const pageBreaks = Boolean(settings && !tabular && (settings.each_test_on_new_page || settings.department_on_new_page))
  useOneSheet(sheet, letterhead && settings ? { top: settings.letterhead_top_mm, bottom: settings.letterhead_bottom_mm, side: 12 } : A4, canPrint && !pageBreaks, `${canPrint}|${plan?.printed.length ?? 0}|${params.toString()}`)
  // Never by itself when the page was opened only to be looked at (?view=1).
  useAutoPrint(canPrint, 800)
  // The name the file gets when the report is saved as a PDF from the print window.
  const pdfName = order && canPrint ? `Lab report - ${fullName(order.patient)} - ${longDate(order.ordered_at)}` : ''
  useEffect(() => {
    if (!pdfName) return
    const before = document.title
    document.title = pdfName
    return () => {
      document.title = before
    }
  }, [pdfName])

  if (!plan || !order || !orders || !settings) return <p className="loading">Loading report…</p>
  if (plan.mixed) return <p className="loading">These orders belong to different patients, so they cannot be printed as one report.</p>
  if (plan.unpaid) {
    return <p className="loading">{orders.length > 1 ? `The bill for ${plan.owing.map((o) => o.order_no).join(', ')} has to be paid before these reports can be printed.` : 'The bill for this order has to be paid before the report can be printed.'}</p>
  }
  if (plan.printed.length === 0) {
    return <p className="loading">{settings.approval_required ? 'No test here has been approved yet.' : 'No test here has been marked as reported yet.'}</p>
  }

  return (
    // A report shorter than its sheet has its signatures at the foot of the A4 page, not under the last result in the
    // middle of it (the owner, 2026-12-03): on paper the report is as tall as the page inside its margins.
    <div
      className={`receipt prescription lab-report${pageBreaks ? '' : ' to-foot'}`}
      ref={sheet}
      style={{ ['--sheet-h' as string]: `calc(297mm - ${letterhead ? settings.letterhead_top_mm : A4.top}mm - ${letterhead ? settings.letterhead_bottom_mm : A4.bottom}mm - 3mm)` }}
    >
      {/* A4 always: the hospital's paper and its letterheads. On a letterhead the top and the foot of every page are left clear. */}
      {letterhead ? (
        <style>{`@media print { @page { size: A4; margin: ${settings.letterhead_top_mm}mm 12mm ${settings.letterhead_bottom_mm}mm; } }`}</style>
      ) : (
        <style>{`@media print { @page { size: A4; margin: ${A4.top}mm ${A4.side}mm ${A4.bottom}mm; } .receipt.lab-report { padding: 0; } }`}</style>
      )}
      {letterhead ? (
        <div className="letterhead-gap no-print" style={{ height: `${settings.letterhead_top_mm}mm` }}>
          Space left for the letterhead ({settings.letterhead_top_mm} mm)
        </div>
      ) : (
        <ClinicHeader name={settings.lab_name} address={settings.lab_address}>
          <h2>Laboratory report</h2>
        </ClinicHeader>
      )}
      {letterhead && <h2 className="lab-title">Laboratory report</h2>}
      <LabReportBody plan={plan} settings={settings} tabular={tabular} notes={settings.print_interpretation !== false && params.get('notes') !== '0'} />
      {!letterhead && <ClinicFooter />}
    </div>
  )
}

/**
 * A lab report below its heading: whose it is, the tests section by section, what is still pending, and who reported
 * them. Used by the lab report print and by the case sheet, which puts its own heading above. Only for a plan with
 * something to print.
 */
export function LabReportBody({ plan, settings, tabular, notes = settings.print_interpretation !== false }: { plan: LabPlan; settings: LabSettings; tabular: boolean; /** Each test's note on how to read it, where it has one. */ notes?: boolean }) {
  const printed = plan.printed
  const last = printed[printed.length - 1] as LabOrderItem | undefined
  const signerSignature = useSignature((last?.approver ?? last?.reporter)?.id)
  const order = plan.order
  if (!order || !last) return null

  const signer = last.approver ?? last.reporter
  const pending = order.items.length - plan.ready.length
  const groups = settings.group_by_department ? byDepartment(printed, settings.departments ?? []) : [{ department: '', items: printed }]
  const named = groups.some((g) => g.department !== '')
  const heading = (g: Group) => (named ? g.department || 'Other tests' : '')
  const flagged = printed.some((item) => item.results?.some((r) => r.flag))
  // Each test says when it was collected and reported only when the tests on this report differ; otherwise once, at the top.
  const distinct = (pick: (i: LabOrderItem) => string | null) => new Set(printed.map((i) => pick(i)?.slice(0, 16) ?? '')).size > 1
  const perTestDates = distinct((i) => i.collected_at) || distinct((i) => i.reported_at)

  /** The patient's details and the dates of the tests shown beside them, in a ruled box. */
  const patientBox = (items: LabOrderItem[]) => {
    const collected = settings.print_sample_date ? earliest(items.map((i) => i.collected_at)) : undefined
    const reported = latest(items.map((i) => i.reported_at))
    const approved = settings.print_approved_date ? latest(items.map((i) => i.approved_at)) : undefined
    const rows: [string, ReactNode][] = [
      ['Patient', <strong key="name">{fullName(order.patient)}</strong>],
      ['Order no.', <strong key="no">{order.order_no}</strong>],
      ['Age / Sex', `${order.patient.age_label} / ${order.patient.gender.charAt(0).toUpperCase()}${order.patient.gender.slice(1)}`],
      ['Registered', stamp(order.ordered_at)],
      ['Patient ID', order.patient.uhid],
      ['Collected', collected ? stamp(collected) : '—'],
      ['Referred by', order.referred_by || 'Self'],
      ['Reported', reported ? stamp(reported) : '—'],
    ]
    if (approved) rows.push(['', ''], ['Approved', stamp(approved)])
    return (
      <dl className="lab-patient">
        {rows.map(([label, value], i) => (
          <div key={i}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    )
  }

  /** Which version of its template a test was reported on, when the lab prints that. */
  const version = (item: LabOrderItem) => (settings.print_template_version && item.template_version ? `Template v${item.template_version}` : '')

  // Abnormal results are bold; in red too unless the lab prints in black only (Lab → Preferences).
  const valuesClass = `lab-values${settings.abnormal_in_red === false ? '' : ' in-red'}`

  /** Where a test was done, when that was an outside lab and the lab prints it. */
  const processedAt = (item: LabOrderItem) => (settings.print_outside_lab && item.outside_lab ? `Processed at ${item.outside_lab}` : '')

  /** One test: its name, then a line for each parameter, or its written report. */
  const testBody = (item: LabOrderItem) => (
    <tbody key={item.id} className="lab-test">
      <tr className="lab-test-name">
        <td colSpan={4}>
          {item.test_name}
          {item.repeat_no ? ` (${nth(item.repeat_no)} sample)` : ''}
          {(item.sample_type || version(item) || processedAt(item)) && <small>{[item.sample_type ? `Sample: ${item.sample_type}` : '', processedAt(item), version(item)].filter(Boolean).join(' · ')}</small>}
        </td>
      </tr>
      {perTestDates && (
        <tr className="lab-test-dates">
          <td colSpan={4}>
            {settings.print_sample_date && item.collected_at && <span>Collected {stamp(item.collected_at)}</span>}
            {item.reported_at && <span>Reported {stamp(item.reported_at)}</span>}
            {settings.print_approved_date && item.approved_at && <span>Approved {stamp(item.approved_at)}</span>}
          </td>
        </tr>
      )}
      {item.kind === 'text' ? (
        <tr>
          <td colSpan={4} className="report-text">
            {item.report_text}
          </td>
        </tr>
      ) : (
        (item.results ?? []).map((r) =>
          r.is_heading ? (
            <tr key={r.id} className="lab-heading">
              <td colSpan={4}>{r.parameter}</td>
            </tr>
          ) : (
            <tr key={r.id}>
              <td className="lab-what">
                {r.parameter}
                {settings.print_method && r.method && <small className="method">{r.method}</small>}
              </td>
              <td className={r.flag ? 'result abnormal' : 'result'}>
                {r.value}
                {r.flag && (
                  <span className="flag" title={r.flag === 'high' ? 'Above the range' : 'Below the range'}>
                    {r.flag === 'high' ? '▲ H' : '▼ L'}
                  </span>
                )}
              </td>
              <td className="lab-unit">{r.unit}</td>
              <td className="lab-ref">{r.reference_range}</td>
            </tr>
          ),
        )
      )}
      {item.remarks && (
        <tr>
          <td colSpan={4} className="lab-comment">
            <strong>Comment:</strong> {item.remarks}
          </td>
        </tr>
      )}
      {settings.print_critical_informed !== false && item.critical_note && item.critical_informed && (
        <tr>
          <td colSpan={4} className="lab-comment lab-critical-line">
            <strong>Critical value</strong> informed to {item.critical_informed}
            {item.critical_informed_at ? ` on ${stamp(item.critical_informed_at)}` : ''}.
          </td>
        </tr>
      )}
      {notes && item.interpretation && (
        <tr>
          <td colSpan={4} className="lab-interp">
            <strong>Interpretation</strong>
            {item.interpretation}
          </td>
        </tr>
      )}
    </tbody>
  )

  const columns = (
    <thead>
      <tr>
        <th>Investigation</th>
        <th>Result</th>
        <th>Unit</th>
        <th>Reference interval</th>
      </tr>
    </thead>
  )

  // How the report is cut into pages: everything running on, a page for each department, or a page for each test.
  const pages: { key: string; items: LabOrderItem[]; body: ReactNode }[] = tabular
    ? [
        {
          key: 'all',
          items: printed,
          body: (
            <table className={valuesClass}>
              {columns}
              {groups.map((g) => (
                <FragmentRows key={g.department} title={heading(g)}>
                  {g.items.map(testBody)}
                </FragmentRows>
              ))}
            </table>
          ),
        },
      ]
    : settings.each_test_on_new_page
      ? groups.flatMap((g) =>
          g.items.map((item) => ({
            key: `t${item.id}`,
            items: [item],
            body: (
              <>
                {heading(g) && <h3 className="lab-dept">{heading(g)}</h3>}
                <table className={valuesClass}>
                  {columns}
                  {testBody(item)}
                </table>
              </>
            ),
          })),
        )
      : groups.map((g) => ({
          key: `d${g.department}`,
          items: g.items,
          body: (
            <>
              {heading(g) && <h3 className="lab-dept">{heading(g)}</h3>}
              <table className={valuesClass}>
                {columns}
                {g.items.map(testBody)}
              </table>
            </>
          ),
        }))
  const breaks = !tabular && (settings.each_test_on_new_page || settings.department_on_new_page)

  return (
    <>
      {!breaks && patientBox(printed)}

      {pages.map((page, index) => (
        <section key={page.key} className={breaks && index > 0 ? 'new-page' : ''}>
          {/* A page that starts afresh says again whose report it is. */}
          {breaks && patientBox(page.items)}
          {page.body}
        </section>
      ))}

      {pending > 0 && <p className="lab-pending">{pending === 1 ? '1 test' : `${pending} tests`} {plan.count > 1 ? 'of these orders' : 'in this order'} {pending === 1 ? 'is' : 'are'} still pending and will follow.</p>}
      {flagged && <p className="lab-legend">Results outside the reference interval are in bold{settings.abnormal_in_red === false ? '' : ' red'}: ▲ H = above it, ▼ L = below it.</p>}
      {settings.print_end_mark && <p className="lab-end">End of report</p>}
      {settings.report_note && <p className="lab-note">{settings.report_note}</p>}

      <div className="lab-signatures">
        {([1, 2] as const).filter((slot) => settings[`technician_${slot}`]).map((slot) => (
          <div key={slot}>
            {settings[`technician_${slot}_signature`] && <img src={settings[`technician_${slot}_signature`]!} alt="" />}
            <strong>{settings[`technician_${slot}`]}</strong>
            <br />
            <small>Lab technician</small>
          </div>
        ))}
        <div className="right">
          {signerSignature && <img src={signerSignature} alt="" />}
          <strong>{signer?.signature_text || signer?.name}</strong>
          <br />
          <small>{last.approver ? 'Approved by' : 'Reported by'}</small>
        </div>
      </div>
    </>
  )
}

/** In the compact layout a department is a banded row inside the one table, followed by its tests. */
function FragmentRows({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      {title && (
        <tbody>
          <tr className="lab-dept-row">
            <td colSpan={4}>{title}</td>
          </tr>
        </tbody>
      )}
      {children}
    </>
  )
}
