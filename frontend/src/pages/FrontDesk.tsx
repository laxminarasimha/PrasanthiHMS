import { FrontDeskTabs } from '../components/FrontDeskTabs'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLoadOnChange } from '../loading'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api, shownOnScreen } from '../api'
import { AppointmentForm } from '../components/AppointmentForm'
import { PatientBrief } from '../components/PatientBrief'
import { BillPanel } from '../components/BillPanel'
import { PatientWindow, type PatientTab } from '../components/PatientWindow'
import { LabTestsWindow } from '../components/LabTestsWindow'
import { AttachmentsPanel, EditAppointmentPanel, SummaryPanel, VitalsPanel } from '../components/FrontDeskPanels'
import { PatientPicker } from '../components/PatientPicker'
import { Popup } from '../components/Popup'
import { STATUS_LABELS, clock, longDate, rupees, settlement, stampTime, today } from '../format'
import type { Appointment, AppointmentStatus, Doctor, FollowUp, LabCatalogueTest, LabPackage, Patient, Service, WalkInBill, NotReturned } from '../types'
import { PatientLink } from '../components/PatientLink'
import { DoctorLink } from '../components/DoctorLink'
import { FromApp } from '../components/FromApp'
import { dayIn, useKeptInAddress } from '../rangeInAddress'
import { ask } from '../questions'
import { PanelClose, SidePanel } from '../components/SidePanel'
import { useListCards } from '../listCards'
import { usePhone } from '../phone'
import { Icon } from '../components/Icon'
import { DayStepper } from '../components/DayStepper'
import type { DeskAsk } from '../deskAsk'
import { useFreshness } from '../freshness'
import { FreshnessNote } from '../components/FreshnessNote'

type PatientShort = { id: number; name: string; uhid: string; gender?: string; age_label?: string; mobile?: string }
type DayList = { data: Appointment[]; counts: Partial<Record<AppointmentStatus, number>> }
type Panel =
  | { kind: 'new'; preset?: { patient: Appointment['patient']; doctorId: string; date: string } }
  | { kind: 'followups' }
  /**
   * One patient in one window: adding to the bill beside the day's bills and their payment, and tabs for all their
   * bills, payments, visits, lab orders and details. It opens from the name, a bill amount or "+ Bill".
   */
  | { kind: 'patient'; patient: PatientShort; appointmentId?: number; doctor?: string; doctorId?: number; advised?: string; tab?: PatientTab }
  /** A bill by itself opens over the patient's window; closing goes back to it (back). */
  | { kind: 'bill'; billId: number; back?: Panel }
  /** The lab tests billed to one patient on the day shown, and how far the lab has got with each. */
  | { kind: 'labtests'; patient: PatientShort; appointmentId?: number; doctor?: string }
  /**
   * Whoever has just walked up, asked for from the top bar: a new patient's details (its New button, or "add as a new
   * patient" under its search, which starts them with what was typed), or a patient its search found. Either way the
   * window ends in an appointment or a bill.
   */
  | { kind: 'walkin'; add?: boolean; typed?: string }
  | { kind: 'vitals' | 'attachments' | 'edit'; appointment: Appointment }
  | { kind: 'summary' }
  | null

const STATUSES = Object.keys(STATUS_LABELS) as AppointmentStatus[]
const STATUS_ICON = { all: 'list', booked: 'calendar', arrived: 'arrived', ongoing: 'doctor', reviewed: 'check', cancelled: 'cross' } as const

/**
 * A bill on the day list: its printer, then its amount, green when settled and red when money is owed. The printer
 * prints that bill straight away; the amount opens the patient's window at the day's bills.
 */
function BillChip({ id, billNo, lab, other, total, due, movedToIpd, onOpen }: { id: number; billNo: string; lab?: string; other?: boolean; total: number; due: number; movedToIpd?: number | null; onOpen: () => void }) {
  return (
    <span className={`bill-unit ${due > 0 ? 'unpaid' : 'paid'}`}>
      <a className="bill-print" href={`/bills/${id}/print`} target="_blank" rel="noreferrer" title={`Print bill ${billNo}`} aria-label={`Print bill ${billNo}`}>
        <Icon name="print" size={15} />
      </a>
      <button className={`bill-chip ${due > 0 ? 'unpaid' : 'paid'}`} onClick={onOpen} title={`${lab ? `Lab ${lab} · ` : other ? 'Other services · ' : ''}${settlement(due, movedToIpd, total)}`}>
        {lab && <Icon name="flask" size={13} />}
        {other && <span>Other</span>}
        {rupees(total)}
      </button>
    </span>
  )
}

export function FrontDesk() {
  // Narrower than a laptop's list (a tablet, a phone), each patient is a card instead of a squeezed row.
  const [listBox, cards] = useListCards()
  // The day, filters and search open as the address has them, so Back from a patient and a refresh keep the view.
  const [params] = useSearchParams()
  const [date, setDate] = useState(() => dayIn(params) ?? today())
  const [status, setStatus] = useState<AppointmentStatus | ''>(() => (STATUSES as string[]).indexOf(params.get('status') ?? '') >= 0 ? (params.get('status') as AppointmentStatus) : '')
  const [query, setQuery] = useState(() => params.get('q') ?? '')
  const [list, setList] = useState<DayList | null>(null)
  const [walkIns, setWalkIns] = useState<WalkInBill[]>([])
  const [followUps, setFollowUps] = useState<FollowUp[]>([])
  // Advised to come back in the last 60 days and not seen since: the desk rings them.
  const [notReturned, setNotReturned] = useState<NotReturned[]>([])
  const [labTests, setLabTests] = useState<LabCatalogueTest[]>([])
  const [labPackages, setLabPackages] = useState<LabPackage[]>([])
  const [doctors, setDoctors] = useState<Doctor[]>([])
  const [services, setServices] = useState<Service[]>([])
  // Coming from a patient's page with "book" or "bill", the matching panel opens for that patient straight away.
  const location = useLocation()
  const navigate = useNavigate()
  const asked = location.state as ({ book?: Appointment['patient']; bill?: { id: number; name: string; uhid: string } } & Partial<DeskAsk>) | null
  /** The window the top bar asked for: a found patient is served, anyone else is added. */
  const walkIn = (ask: Partial<DeskAsk>): Panel => (ask.found ? { kind: 'walkin' } : { kind: 'walkin', add: true, typed: ask.typed })
  const [panel, setPanel] = useState<Panel>(() => (asked?.book ? { kind: 'new', preset: { patient: asked.book, doctorId: '', date: today() } } : asked?.bill ? { kind: 'patient', patient: asked.bill } : asked?.fresh ? walkIn(asked) : null))
  useEffect(() => {
    // Asked once: a refresh or coming back does not open the panel again.
    if (asked) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null })
  }, [asked, navigate, location.pathname, location.search])
  const [menu, setMenu] = useState<number | null>(null)
  const [menuAt, setMenuAt] = useState({ top: 0, left: 0 })
  const [notice, setNotice] = useState('')
  const [walkInPatient, setWalkInPatient] = useState<Patient | null>(asked?.found ?? null)
  // The top bar asking while this screen is already open: the window opens for that asking, once.
  const [freshSeen, setFreshSeen] = useState(asked?.fresh)
  if (asked?.fresh && asked.fresh !== freshSeen) {
    setFreshSeen(asked.fresh)
    setWalkInPatient(asked.found ?? null)
    setMenu(null)
    setPanel(walkIn(asked))
  }
  // Show only the people who still owe money.
  const [duesOnly, setDuesOnly] = useState(() => params.get('dues') === '1')
  // On a phone the filters are folded away until asked for; how many are set shows on the button that opens them.
  const [folded, setFolded] = useState(true)
  const filtersOn = [query, status].filter(Boolean).length
  const fold = folded ? 'phone-fold' : 'phone-fold open'
  // ?book=<patient> (from To do: "asked to come back, not come") opens the booking for that patient, once; the address
  // then lets it go, so a refresh does not open it again.
  const [bookFor] = useState(() => Number(params.get('book')) || null)
  useKeptInAddress({ book: '', day: date === today() ? '' : date, status, dues: duesOnly ? '1' : '', q: query })
  useEffect(() => {
    if (!bookFor) return
    api.get<Appointment['patient']>(`/patients/${bookFor}`).then((res) => setPanel({ kind: 'new', preset: { patient: res.data, doctorId: '', date: today() } })).catch(() => undefined)
  }, [bookFor])
  // The time the list was last fetched: waiting times are counted up to it.
  const [asOf, setAsOf] = useState(0)
  const filterBox = useRef<HTMLInputElement>(null)

  // How current the day's list is, for the day, filters and search chosen: a failed load says so over the list.
  const fresh = useFreshness(`${date}|${status}|${query}`)
  const { track } = fresh
  const load = useCallback(() => {
    void track(
      Promise.all([
        api.get<DayList>('/appointments', { params: { date, status: status || undefined, q: query || undefined }, ...shownOnScreen }).then((res) => {
          setList(res.data)
          setAsOf(Date.now())
        }),
        api.get<WalkInBill[]>('/front-desk/bills', { params: { date, q: query || undefined }, ...shownOnScreen }).then((res) => setWalkIns(res.data)),
      ]),
    )
    api.get<FollowUp[]>('/front-desk/follow-ups', { params: { date } }).then((res) => setFollowUps(res.data))
    api.get<NotReturned[]>('/front-desk/not-returned').then((res) => setNotReturned(res.data)).catch(() => undefined)
  }, [date, status, query, track])

  // At once when the screen opens; after a short pause when the day, a filter or the search changes.
  useLoadOnChange(load, 200)
  useEffect(() => {
    // Keep in step with the doctor's room: statuses and advice change there, not here.
    const refresh = setInterval(load, 30000)
    return () => clearInterval(refresh)
  }, [load])

  useEffect(() => {
    api.get<Doctor[]>('/doctors').then((res) => setDoctors(res.data))
    api.get<Service[]>('/services').then((res) => setServices(res.data))
    api.get<LabCatalogueTest[]>('/lab/tests', { params: { brief: 1 } }).then((res) => setLabTests(res.data))
    api.get<LabPackage[]>('/lab/packages').then((res) => setLabPackages(res.data))
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')
      if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        filterBox.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // The menu floats over the page, clear of the table's scrolling edge. It opens upward when
  // there is no room below, and closes as soon as the page moves or something else is clicked.
  const toggleMenu = (id: number, button: HTMLElement) => {
    if (menu === id) return setMenu(null)
    const box = button.getBoundingClientRect()
    const height = 330
    // In the middle of the row the list opens under the button, kept inside the screen.
    setMenuAt({ top: box.bottom + height > window.innerHeight ? Math.max(8, box.top - height) : box.bottom + 4, left: Math.max(8, Math.min(box.left, window.innerWidth - 240)) })
    setMenu(id)
  }

  useEffect(() => {
    if (menu === null) return
    const close = (e: Event) => {
      if (e.type === 'click' && (e.target as HTMLElement).closest('.menu, .menu-button')) return
      setMenu(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  const open = (next: Panel) => {
    setNotice('')
    setMenu(null)
    setPanel(next)
  }

  const changeStatus = async (appointment: Appointment, next: AppointmentStatus) => {
    // Cancelled is one pick away in the status box, beside the everyday ones: it is asked about, naming the visit.
    if (next === 'cancelled' && !(await ask({ title: `Cancel ${appointment.patient.name}’s appointment?`, sub: `${clock(appointment.scheduled_at)} · ${appointment.doctor.name}${appointment.token_no ? ` · token ${appointment.token_no}` : ''}`, body: 'It stays on the day’s list, marked as cancelled.', yes: 'Cancel the appointment', no: 'Keep it', danger: true }))) return
    await api.put(`/appointments/${appointment.id}`, { status: next })
    load()
  }

  // Billing for a visit: services and lab tests chosen in one place. With `advised`, the doctor's tests are put in ready.
  /** Tests the doctor advised that have no lab order yet: put ready in the bill whenever the patient is opened. */
  const toBill = (a: Appointment) => (a.consultation?.tests_advised && !billsOf(a).some((b) => b.lab_order) ? a.consultation.tests_advised : undefined)
  const charge = (a: Appointment, advised: string | undefined = toBill(a)) => open({ kind: 'patient', patient: a.patient, appointmentId: a.id, doctor: a.doctor.name, doctorId: a.doctor.id, advised })
  /**
   * The bill window for someone found from the top search. If they already have a visit on the day shown, what is
   * billed joins that visit (its bill, its doctor) as it would from their row, instead of a loose bill beside it.
   */
  const billFor = (patient: PatientShort): Panel => {
    const visit = (fresh.hideRows ? [] : (list?.data ?? [])).find((a) => a.patient.id === patient.id && a.status !== 'cancelled')
    return visit ? { kind: 'patient', patient, appointmentId: visit.id, doctor: visit.doctor.name, doctorId: visit.doctor.id, advised: toBill(visit) } : { kind: 'patient', patient }
  }
  /** How many lab tests are on these bills: the words of the link that shows how far the lab has got with them. */
  const testsWord = (bills: { lab_order: { items?: unknown[] } | null }[]) => {
    const orders = bills.filter((b) => b.lab_order)
    const tests = orders.reduce((sum, b) => sum + (b.lab_order?.items?.length ?? 0), 0)
    return orders.length === 0 ? null : tests > 0 ? `${tests} lab ${tests === 1 ? 'test' : 'tests'}` : 'Lab tests'
  }

  // A day's list that was loaded for another day, filter or search, and whose own one failed to load, is not this
  // day's: none of its rows, counts or money due are shown under this day.
  const dayList = fresh.hideRows ? null : list
  const dayWalkIns = fresh.hideRows ? [] : walkIns
  const total = dayList ? Object.values(dayList.counts).reduce((sum, n) => sum + (n ?? 0), 0) : 0
  // One patient, one row. A bill made without a visit (a lab order raised in the lab, or "+ New bill") joins the
  // patient's visit of the day when there is one, so the consultation and the tests sit side by side.
  const dayVisits = dayList?.data ?? []
  const joined = new Map<number, WalkInBill[]>()
  const loose = new Map<number, WalkInBill[]>()
  for (const bill of dayWalkIns) {
    const visit = dayVisits.find((a) => a.patient.id === bill.patient.id && a.status !== 'cancelled')
    if (visit) joined.set(visit.id, [...(joined.get(visit.id) ?? []), bill])
    // Someone with no visit today still gets one row for all their bills. Those have no visit status or doctor,
    // so they are hidden while a status tab or doctor filter is on.
    else if (!status) loose.set(bill.patient.id, [...(loose.get(bill.patient.id) ?? []), bill])
  }
  const billsOf = (a: Appointment) => [...a.bills, ...(joined.get(a.id) ?? [])]
  const visits = dayVisits
  const walkInRows = [...loose.values()]

  // Money still to collect on this day's list, and a way to see only those people.
  const owes = (bills: { due: number }[]) => bills.reduce((sum, b) => sum + b.due, 0)
  const owingVisits = visits.filter((a) => owes(billsOf(a)) > 0)
  const owingWalkIns = walkInRows.filter((bills) => owes(bills) > 0)
  const owing = owingVisits.length + owingWalkIns.length
  const owed = owingVisits.reduce((sum, a) => sum + owes(billsOf(a)), 0) + owingWalkIns.reduce((sum, bills) => sum + owes(bills), 0)
  const showDues = duesOnly && owing > 0
  const shownVisits = showDues ? owingVisits : visits
  const shownWalkIns = showDues ? owingWalkIns : walkInRows
  const madeOf = (b: WalkInBill) => (b.lab_order ? `${b.lab_order.items.length} lab test${b.lab_order.items.length === 1 ? '' : 's'} · ${b.lab_order.order_no}` : b.items.map((i) => i.description).join(', ') || 'Other services')
  const isToday = date === today()

  /** How long someone who has arrived has been waiting, in words short enough for a table cell. */
  const waited = (arrivedAt: string | null | undefined) => {
    if (!arrivedAt || !asOf) return null
    const minutes = Math.max(0, Math.round((asOf - new Date(arrivedAt.replace(' ', 'T')).getTime()) / 60000))
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
  }

  /**
   * "More" for a visit, in the middle of the row: what the doctor advised comes first (tests to bill, the next visit to
   * book, an admission), marked by a dot on the button, then the vitals, papers and the appointment itself.
   */
  const moreCell = (a: Appointment) => {
    const c = a.consultation
    const ordered = billsOf(a).some((b) => b.lab_order)
    const advised = Boolean((c?.tests_advised && !ordered) || c?.follow_up_on || c?.admit_advised_at || c?.refer_to)
    return (
      <td className="menu-cell">
        <button className={`icon-btn menu-button${advised ? ' has-advice' : ''}`} onClick={(e) => toggleMenu(a.id, e.currentTarget)} aria-haspopup="menu" aria-expanded={menu === a.id} aria-label={`More for ${a.patient.name}${advised ? ': the doctor advised something' : ''}`} title={advised ? 'More: the doctor advised something' : 'More'}>
          <Icon name="more" size={18} />
        </button>
        {menu === a.id && (
          <div className="menu" role="menu" style={{ top: menuAt.top, left: menuAt.left }}>
            {c?.tests_advised && (
              <button role="menuitem" className="advised" onClick={() => charge(a, c.tests_advised ?? undefined)} title={c.tests_advised}>
                <Icon name="flask" /> {ordered ? 'Tests advised: lab order made ✓' : 'Tests advised: make the lab order'}
              </button>
            )}
            {c?.follow_up_on && (
              <button role="menuitem" className="advised" onClick={() => open({ kind: 'new', preset: { patient: a.patient, doctorId: String(a.doctor.id), date: c.follow_up_on! } })}>
                <Icon name="comeBack" /> Book the next visit · {longDate(c.follow_up_on).slice(0, 6)}
              </button>
            )}
            {c?.admit_advised_at && (
              <Link role="menuitem" className="advised" to="/ipd" state={{ admit: a.patient }} title={c.admit_reason ?? undefined} onClick={() => setMenu(null)}>
                <Icon name="bed" /> Admission advised: admit
              </Link>
            )}
            {c?.refer_to && (
              <button role="menuitem" className="advised" disabled>
                Referred to {c.refer_to}
              </button>
            )}
            <button role="menuitem" onClick={() => open({ kind: 'vitals', appointment: a })}>
              <Icon name="pulse" /> Vitals
            </button>
            {/* This patient's lab orders only, under a banner naming them: never the whole lab's list. */}
            <Link role="menuitem" to={`/lab?patient=${a.patient.id}`} onClick={() => setMenu(null)}>
              <Icon name="flask" /> Lab tests and results
            </Link>
            {c ? (
              <a role="menuitem" href={`/visits/${a.id}/print`} target="_blank" rel="noreferrer" onClick={() => setMenu(null)}>
                <Icon name="paper" /> Prescription{c.medicines_count > 0 ? ` · ${c.medicines_count} medicines` : ''}
              </a>
            ) : (
              <button role="menuitem" disabled title="The doctor has not written one yet">
                <Icon name="paper" /> Prescription (not written yet)
              </button>
            )}
            <button role="menuitem" onClick={() => open({ kind: 'attachments', appointment: a })}>
              <Icon name="clip" /> Attachments
            </button>
            <button role="menuitem" onClick={() => open({ kind: 'edit', appointment: a })}>
              <Icon name="edit" /> Edit appointment
            </button>
            <button role="menuitem" onClick={() => charge(a)}>
              <Icon name="plus" /> Add services or lab tests
            </button>
          </div>
        )}
      </td>
    )
  }

  // The follow-ups or a patient's papers sit beside the list and take part of its width. Every other step, a bill and
  // its charges included, opens in a window over the list, which keeps its full width behind it.
  const beside = panel !== null && ['followups', 'attachments'].indexOf(panel.kind) >= 0
  // A phone folds the small tools away with the filters; a computer's screen has them, with the day, in the page's own bar.
  const phone = usePhone()
  const dayPicker = <DayStepper value={date} onChange={setDate} />
  // The search and the statuses: in the page's own bar on a computer's screen, so the card is all patients (the owner's
  // word, 2026-12-02); on a phone in the card, folded behind "Filters". In the bar a status is its sign and its count,
  // its name in the tip and for a screen reader; on a phone, where there is no tip, it keeps its word.
  const search = (
    <input ref={filterBox} className={`search ${phone ? fold : 'bar-search'}`} type="search" placeholder="Name, mobile or ID" title="Narrows the day's list to a patient, by name, mobile or ID. Press / to come back to this box." aria-label="Find in the day's list by name, mobile or ID" value={query} onChange={(e) => setQuery(e.target.value)} />
  )
  const statusChip = (key: AppointmentStatus | '', label: string, count: number) => (
    <button key={key || 'all'} className={`${key ? `st-${key}` : 'st-all'}${status === key ? ' active' : ''}`} onClick={() => setStatus(key)} title={`${label}: ${count}`} aria-label={`${label}: ${count}`} aria-pressed={status === key}>
      {phone ? label : <Icon name={STATUS_ICON[key || 'all']} size={16} />} <span>{count}</span>
    </button>
  )
  const statusChips = (
    <div className={`tabs flush ${phone ? fold : 'status-icons'}`} role="group" aria-label="Status of the visit">
      {statusChip('', 'All', total)}
      {STATUSES.map((s) => statusChip(s, STATUS_LABELS[s], dayList?.counts[s] ?? 0))}
    </div>
  )
  const duesChip = owing > 0 && (
    <button className={`dues-toggle ${showDues ? 'on' : ''}`} onClick={() => setDuesOnly(!showDues)} aria-pressed={showDues} title={showDues ? 'Show everyone again' : 'Show only the people who still owe money'}>
      {rupees(owed)} due · {owing}
      {showDues ? ' · show all' : ''}
    </button>
  )
  const tools = (
    <>
      <button className="btn ghost small-btn" onClick={load} title="Refresh: read the day's list again" aria-label="Refresh">
        <Icon name="refresh" /> <span className="tool-word">Refresh</span>
      </button>
      <button className="btn ghost small-btn" onClick={() => open({ kind: 'summary' })} title="Summary: the day in numbers, money by department and appointments by doctor" aria-label="Summary">
        <Icon name="chart" /> <span className="tool-word">Summary</span>
      </button>
      <button className="btn ghost small-btn" onClick={() => open({ kind: 'followups' })} title="Follow-ups: patients asked by a doctor to come back on this day" aria-label="Follow-ups">
        <Icon name="comeBack" /> <span className="tool-word">Follow-ups</span>
        {followUps.some((f) => !f.booked) && <span className="count">{followUps.filter((f) => !f.booked).length}</span>}
      </button>
      <Link className="btn ghost small-btn" to="/queue" target="_blank" title="Patient queue: the waiting room's screen, in a new tab" aria-label="Patient queue">
        <Icon name="screen" /> <span className="tool-word">Patient queue</span>
      </Link>
    </>
  )

  return (
    <>
    <FrontDeskTabs />
    {/* The page's own bar under the top bar, on a computer's screen: the day, stepped through with its arrows, and
        the desk's tools, each with its name. On a phone both are in the card, the tools folded away with the filters. */}
    {!phone && (
      <div className="page-bar no-print">
        {dayPicker}
        {search}
        {statusChips}
        {duesChip}
        <span className="toolbar minor page-tools">{tools}</span>
      </div>
    )}
    <div className="split">
      <section className="card">
        {/* Beside a panel the heading goes (the menu and the tabs above already say where this is) and the small tools
            join the buttons' row, so the list starts two rows higher instead of four. */}
        {/* On a phone only the day and the two ways to add stay in view; the search, the doctor, the chips and the small
            tools fold behind "Filters", so the day's patients start near the top of the screen. */}
        <h1 className="sr-only">Front Desk</h1>
        {phone && (
        <div className={`desk-bar${beside ? ' desk-beside' : ''}`}>
          <div className="toolbar desk-head">
            {phone && dayPicker}
            <button type="button" className={`btn ghost phone-only${folded ? '' : ' on'}`} onClick={() => setFolded(!folded)} aria-expanded={!folded}>
              Filters{filtersOn > 0 && <span className="count">{filtersOn}</span>}
            </button>
            {phone && search}
          </div>
          <div className="desk-filters">
            {phone && statusChips}
            {phone && duesChip}
          </div>
        </div>
        )}
        {phone && !beside && <div className={`toolbar minor ${fold}`}>{tools}</div>}

        {notice && <p className="notice">{notice}</p>}

        <FreshnessNote fresh={fresh} what="the day's list" onRetry={load} />
        <div ref={listBox} className={`table-wrap ${cards ? 'as-cards' : 'sticky-head'}`}>
          {/* Long names, doctors and services wrap inside their column, and "More" stays at the right edge, so the
              list fits the screen without scrolling sideways even with a panel open beside it. Narrower still, each
              patient is a card. */}
          <table className={`desk-table ${beside ? 'beside-panel' : ''}`}>
            <thead>
              <tr>
                <th>Patient</th>
                <th>Bills</th>
                <th className="menu-cell" aria-label="More" />
                <th>Time</th>
                <th>Status</th>
                <th className="doctor">Doctor and service</th>
              </tr>
            </thead>
            {/* A list loaded for another day or filter is dimmed while this one loads, and not shown if it fails. */}
            <tbody className={fresh.showingOther ? 'stale' : ''} aria-busy={fresh.showingOther}>
              {(fresh.hideRows ? [] : shownVisits).map((a) => (
                  <tr key={`a${a.id}`} className={`static ${a.status === 'cancelled' ? 'faded' : ''} ${a.status === 'reviewed' ? 'done' : ''}`}>
                    <td className="who">
                      <strong>
                        <button type="button" className="patient-link" onClick={() => charge(a)} title={`Open ${a.patient.name}: bill, payments, visits, lab and details`}>
                          {a.patient.name}
                        </button>
                      </strong>
                      <small className="muted block">
                        <Link className="link mono" to={`/patients/${a.patient.id}`} title="View patient dashboard">
                          {a.patient.uhid}
                        </Link>{' '}
                        · {a.patient.age_label} / {a.patient.gender.charAt(0).toUpperCase()} · {a.patient.mobile}
                      </small>
                    </td>
                    <td className="bills">
                      {a.is_follow_up && (
                        <span className="pill ok follow-up" title="A follow-up within the free days of a consultation with this doctor: not charged">
                          Follow-up · free
                        </span>
                      )}
                      {billsOf(a).map((b) => (
                          <BillChip key={b.id} id={b.id} billNo={b.bill_no} lab={b.lab_order?.order_no} other={b.kind === 'other'} total={b.total} due={b.due} movedToIpd={b.moved_to_ipd} onOpen={() => charge(a)} />
                        ))}
                      {/* With a bill on the row its amount opens the patient's window, where more is added: no second button. */}
                      {billsOf(a).length === 0 && (
                        <button className="bill-add" onClick={() => charge(a)} title={`Make a bill for ${a.patient.name}: services or lab tests, and the payment`}>
                          + Bill
                        </button>
                      )}
                      {testsWord(billsOf(a)) && (
                        <button type="button" className="link lab-link" onClick={() => open({ kind: 'labtests', patient: a.patient, appointmentId: a.id, doctor: a.doctor.name })} title="The tests, and how far the lab has got with each">
                          {testsWord(billsOf(a))}
                        </button>
                      )}
                    </td>
                    {moreCell(a)}
                    <td className="mono time">
                      <button type="button" className="time-link" onClick={() => open({ kind: 'edit', appointment: a })} title="Change this appointment: its time, day, doctor or service">
                        {clock(a.scheduled_at)}
                      </button>
                      <FromApp via={a.booked_via} />
                      <small className="muted block">
                        {a.token_no ? `Token ${a.token_no}` : ''}
                        {isToday && a.status === 'arrived' && waited(a.arrived_at) && <span className="waiting"> · waiting {waited(a.arrived_at)}</span>}
                      </small>
                    </td>
                    <td className="status-cell">
                      {/* The commonest thing the desk does to a booked patient is mark them as here: one click. */}
                      {isToday && a.status === 'booked' && (
                        <button className="btn primary small-btn" onClick={() => changeStatus(a, 'arrived')} title={`Mark ${a.patient.name} as arrived`}>
                          Arrived
                        </button>
                      )}
                      <select className={`status ${a.status}`} value={a.status} onChange={(e) => changeStatus(a, e.target.value as AppointmentStatus)} aria-label={`Status for ${a.patient.name}`}>
                        {STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {STATUS_LABELS[s]}
                          </option>
                        ))}
                      </select>
                      {a.status === 'ongoing' && a.awaiting_reports && <small className="muted block">Waiting for lab reports</small>}
                    </td>
                    <td className="doctor">
                      <DoctorLink id={a.doctor.id}>{a.doctor.name}</DoctorLink>
                      {a.service?.name && <small className="muted block">{a.service.name}</small>}
                    </td>
                  </tr>
                ))}
              {(fresh.hideRows ? [] : shownWalkIns).map((bills) => {
                // Everything billed today to someone who has no visit: one row, a chip for each bill.
                const { patient } = bills[0]
                return (
                  <tr key={`p${patient.id}`} className="static walkin">
                    <td className="who">
                      <strong>
                        <button type="button" className="patient-link" onClick={() => open({ kind: 'patient', patient })} title={`Open ${patient.name}: bill, payments, visits, lab and details`}>
                          {patient.name}
                        </button>
                      </strong>
                      <small className="muted block">
                        <Link className="link mono" to={`/patients/${patient.id}`} title="View patient dashboard">
                          {patient.uhid}
                        </Link>{' '}
                        · {patient.age_label} / {patient.gender.charAt(0).toUpperCase()} · {patient.mobile}
                      </small>
                    </td>
                    <td className="bills">
                      {bills.map((b) => (
                        <BillChip key={b.id} id={b.id} billNo={b.bill_no} lab={b.lab_order?.order_no} other={b.kind === 'other' && bills.length > 1} total={b.total} due={b.due} movedToIpd={b.moved_to_ipd} onOpen={() => open({ kind: 'patient', patient })} />
                      ))}
                      {testsWord(bills) && (
                        <button type="button" className="link lab-link" onClick={() => open({ kind: 'labtests', patient })} title="The tests, and how far the lab has got with each">
                          {testsWord(bills)}
                        </button>
                      )}
                      <small className="muted block">{bills.map(madeOf).join(' · ')}</small>
                    </td>
                    <td className="menu-cell" />
                    <td className="mono time">{stampTime(bills[0].created_at)}</td>
                    <td className="status-cell" />
                    <td className="doctor" />
                  </tr>
                )
              })}
              {list && !fresh.hideRows && shownVisits.length + shownWalkIns.length === 0 && (
                <tr className="empty">
                  <td colSpan={6}>
                    {query || status ? (
                      <>
                        Nobody matches this filter on {longDate(date)}.{' '}
                        <button className="link" onClick={() => { setQuery(''); setStatus('') }}>
                          Clear the filter
                        </button>
                      </>
                    ) : (
                      <>
                        No appointments or bills on {longDate(date)} yet.{' '}
                        <button className="link" onClick={() => open({ kind: 'new' })}>
                          Book the first appointment
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="muted small legend">
          <span className="bill-chip paid">₹</span> paid <span className="bill-chip unpaid">₹</span> money due. A name or an amount opens the patient: bills, payment, visits and lab. <Icon name="print" size={13} /> prints that bill. An orange dot on <Icon name="more" size={13} /> means the doctor advised something.
        </p>
      </section>

      {panel?.kind === 'new' && (
        <AppointmentForm
          key={panel.preset ? `${panel.preset.patient.id} ${panel.preset.date} ${doctors.length}` : 'new'}
          date={panel.preset?.date ?? date}
          patient={panel.preset?.patient}
          doctorId={panel.preset?.doctorId}
          status={panel.preset && panel.preset.date > today() ? 'booked' : undefined}
          time={panel.preset && panel.preset.date > today() ? '10:30' : undefined}
          doctors={doctors}
          services={services}
          onClose={() => setPanel(null)}
          onBooked={(a) => {
            setDate(a.scheduled_at.slice(0, 10))
            setStatus('')
            setNotice(`Appointment saved for ${a.patient.name} at ${clock(a.scheduled_at)}, token ${a.token_no}.`)
            // Go straight to the bill when money is still to be collected.
            const unpaid = a.bills.find((b) => b.due > 0)
            setPanel(unpaid ? { kind: 'bill', billId: unpaid.id } : null)
            load()
          }}
        />
      )}
      {panel?.kind === 'bill' && (
        <BillPanel
          key={panel.billId}
          billId={panel.billId}
          services={services}
          as="popup"
          onClose={() => setPanel(panel.back ?? null)}
          onChange={load}
          onAnotherBill={(bill) => open({ kind: 'patient', patient: bill.patient, appointmentId: bill.appointment?.id, doctor: bill.appointment?.doctor?.name, doctorId: bill.appointment?.doctor?.id })}
        />
      )}
      {panel?.kind === 'patient' && (
        <PatientWindow
          key={`${panel.patient.id}-${panel.appointmentId ?? 0}-${panel.advised ?? ''}-${date}`}
          patient={panel.patient}
          appointmentId={panel.appointmentId}
          doctor={panel.doctor}
          doctorId={panel.doctorId}
          doctors={doctors}
          advised={panel.advised}
          tab={panel.tab}
          date={date}
          services={services}
          tests={labTests.filter((t) => t.is_active !== false)}
          packages={labPackages.filter((p) => p.is_active !== false)}
          onClose={() => setPanel(null)}
          onChange={load}
          onOpenBill={(billId) => open({ kind: 'bill', billId, back: panel })}
          onBook={(doctorId) => open({ kind: 'new', preset: { patient: panel.patient as Appointment['patient'], doctorId: doctorId ?? '', date: today() } })}
        />
      )}
      {panel?.kind === 'labtests' && (
        <LabTestsWindow
          key={`${panel.patient.id}-${date}`}
          patient={panel.patient}
          date={date}
          onClose={() => setPanel(null)}
          onBill={() => open({ kind: 'patient', patient: panel.patient, appointmentId: panel.appointmentId, doctor: panel.doctor })}
        />
      )}
      {panel?.kind === 'followups' && (
        <SidePanel className="card panel" onClose={() => setPanel(null)}>
          <div className="panel-head">
            <h2>Follow-ups due {longDate(date)}</h2>
            <PanelClose />
          </div>
          <p className="muted small">Patients a doctor asked to come back on this day. Change the date at the top to see another day.</p>
          <ul className="history">
            {followUps.map((f) => (
              <li key={`${f.source ?? 'visit'}-${f.id}`}>
                <span>
                  <strong>
                    <PatientLink id={f.patient.id}>{f.patient.name}</PatientLink>
                  </strong>
                  <small className="muted block">
                    {f.patient.uhid} · {f.patient.mobile} · <DoctorLink id={f.doctor.id}>{f.doctor.name}</DoctorLink>
                  </small>
                  <small className="muted block">{f.source === 'discharge' ? `Went home from the ward ${longDate(f.completed_at)}` : `Seen ${longDate(f.completed_at)}`}</small>
                </span>
                {f.booked ? (
                  <span className="pill ok">Booked</span>
                ) : (
                  <button className="btn ghost small-btn" onClick={() => open({ kind: 'new', preset: { patient: f.patient, doctorId: String(f.doctor.id), date: f.follow_up_on } })}>
                    Book
                  </button>
                )}
              </li>
            ))}
            {followUps.length === 0 && <li className="muted when-loaded">No one is due on this day.</li>}
          </ul>

          <h3>Advised earlier, not come back{notReturned.length > 0 && <span className="count">{notReturned.length}</span>}</h3>
          <p className="muted small">Patients whose advised date passed in the last 60 days and who have not been seen since. Ring them and book a new date.</p>
          <ul className="history">
            {notReturned.map((n) => (
              <li key={`${n.source ?? 'visit'}-${n.id}`}>
                <span>
                  <strong>
                    <PatientLink id={n.patient.id}>{n.patient.name}</PatientLink>
                  </strong>
                  <small className="muted block">
                    {n.patient.uhid} · {n.patient.mobile}
                    {n.doctor ? <> · <DoctorLink id={n.doctor.id}>{n.doctor.name}</DoctorLink></> : ''}
                  </small>
                  <small className="muted block">
                    Was due {longDate(n.follow_up_on)} · {n.days_late} {n.days_late === 1 ? 'day' : 'days'} late
                    {n.source === 'discharge' ? ' · after discharge' : ''}
                    {n.diagnosis ? ` · ${n.diagnosis}` : ''}
                  </small>
                </span>
                {n.booked_for ? (
                  <span className="pill ok">Booked {longDate(n.booked_for)}</span>
                ) : (
                  <button className="btn ghost small-btn" onClick={() => open({ kind: 'new', preset: { patient: n.patient, doctorId: n.doctor ? String(n.doctor.id) : '', date } })}>
                    Book
                  </button>
                )}
              </li>
            ))}
            {notReturned.length === 0 && <li className="muted when-loaded">No one is overdue.</li>}
          </ul>
        </SidePanel>
      )}
      {panel?.kind === 'walkin' && (
        // Whoever has just walked up. Found in the top bar's search: an appointment or a bill for them. Not on file: their
        // details first (the New button, or "add as a new patient" under the search), then the same two ways on.
        <Popup
          title={walkInPatient ? 'Appointment or bill' : panel.add ? 'New patient' : 'Find or add a patient'}
          sub={walkInPatient ? 'Book an appointment for this patient, or make a bill: a dressing, an ECG, lab tests.' : 'Add the patient’s details. Then book an appointment or make a bill.'}
          onClose={() => setPanel(null)}
          foot={
            <>
              <button className="btn" disabled={!walkInPatient} onClick={() => walkInPatient && open(billFor(walkInPatient))}>
                Make a bill
              </button>
              <button className="btn primary" disabled={!walkInPatient} onClick={() => walkInPatient && open({ kind: 'new', preset: { patient: walkInPatient, doctorId: '', date } })}>
                Book an appointment
              </button>
            </>
          }
        >
          <PatientPicker key={`${freshSeen ?? 0}`} patient={walkInPatient} onChange={setWalkInPatient} recent adding={panel.add} typed={panel.typed} />
          {/* The found patient at a glance: whether this is a review, the last visits, dues. A review is booked in one press. */}
          {walkInPatient && (
            <PatientBrief patientId={walkInPatient.id} date={date} pickWord="Book with" onPickDoctor={(doctorId) => open({ kind: 'new', preset: { patient: walkInPatient, doctorId, date } })} />
          )}
        </Popup>
      )}
      {panel?.kind === 'vitals' && <VitalsPanel key={panel.appointment.id} appointment={panel.appointment} onClose={() => setPanel(null)} />}
      {panel?.kind === 'attachments' && <AttachmentsPanel key={panel.appointment.id} patient={panel.appointment.patient} appointmentId={panel.appointment.id} onClose={() => setPanel(null)} />}
      {panel?.kind === 'edit' && (
        <EditAppointmentPanel
          key={panel.appointment.id}
          appointment={panel.appointment}
          doctors={doctors}
          services={services}
          onClose={() => setPanel(null)}
          onSaved={() => {
            setNotice('Appointment updated.')
            setPanel(null)
            load()
          }}
        />
      )}
      {panel?.kind === 'summary' && <SummaryPanel date={date} onClose={() => setPanel(null)} />}
    </div>
    </>
  )
}
