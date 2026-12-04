import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { api, fieldErrors, shownOnScreen } from '../../api'
import { useAuth } from '../../auth'
import { HospitalGstin, PaperBar, PaperFooter, PaperMargins, SheetHeader } from '../../components/PrintPaper'
import { ADMISSION_STATUS, bedName, clock, expiryLabel, fullName, longDate, rupees, today } from '../../format'
import { usePrintPaper, type Paper } from '../../printPaper'
import { ask } from '../../questions'
import { useSendOnce } from '../../sendOnce'
import type { Admission } from '../../types'
import {
  addedSince,
  chargesOnPaper,
  choiceParams,
  count,
  fitScale,
  issuedOn,
  kindsInOrder,
  movedLines,
  orderLines,
  pharmacyBills,
  readChoice,
  round2,
  sameOrder,
  serviceKinds,
  stayDays,
  summaryLines,
  tickOne,
  tickPart,
  type BillChoice,
  type BillPart,
  type LineMove,
  type PharmacyBill,
  type PharmacyBillFacts,
  type ServiceKind,
  type SummaryLine,
  wholeBillTitle,
} from './billParts'
import { ChargeRow, StayMeta, StayMoney, WholeBillBody } from './IpdPrint'

/** The case as the print reads it: with each pharmacy bill on it in full, and the order its final bill's lines are kept in. */
type CaseWithBills = Admission & { pharmacy_bills?: PharmacyBillFacts[]; bill_order?: string[] }
/** One bill of the print: its heading, the word after the hospital's name, and what goes under them. */
type Sheet = { key: string; title: string; suffix?: string; body: ReactNode }

/**
 * An inpatient's bills, to choose and print (the owner, 2026-11-30): the final bill on one page with one line for each
 * charge and the pharmacy bills as one total (what prints when nothing else is chosen), the break-up of services by
 * kind, each pharmacy bill on its own as the counter made it, and every charge in one long list as the bill printed
 * before. Any of them, one or several, each on a page of its own; the choice stays in the address. The final bill's
 * lines can be moved up and down for the print, and the order kept for every bill by someone who can change Setup
 * (see LineMove). It only reads the case, and never opens the print window by itself: the Print button does.
 *
 * When it does print, it tells the server which charges went on paper, so that the next paper can be of only what was
 * added since (the owner, 2026-12-04: as on the front desk's bills, now for inpatients): "Only what was added since
 * the last print" is one more bill to tick, with the added charges, what they come to and the stay's money under them.
 */
export function IpdBillsPrint() {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const { user } = useAuth()
  const paper = usePrintPaper()
  const [a, setA] = useState<CaseWithBills | null>(null)
  const [error, setError] = useState('')
  // The order kept for every bill once it has been changed here; until then, the one that came with the case.
  const [keptNow, setKeptNow] = useState<string[] | null>(null)
  const [orderTrouble, setOrderTrouble] = useState('')
  const [keeping, once] = useSendOnce()
  // The address as it is now, for a step that ends after a reply: a tick changed meanwhile must not be undone.
  const address = useRef(params)
  useEffect(() => {
    address.current = params
  }, [params])
  const finalBill = useRef<HTMLElement>(null)
  useOnePage(finalBill, paper, [a, params.toString()])
  // The case as it is shown, for the moment the page prints: the charges on the bills ticked then are noted as given
  // on paper. Once for each set of charges, and a refusal changes nothing here.
  const shown = useRef<CaseWithBills | null>(null)
  useEffect(() => {
    shown.current = a
  }, [a])
  const noted = useRef('')
  useEffect(() => {
    const note = () => {
      const now = shown.current
      if (!now) return
      const all = now.charges ?? []
      const bills = pharmacyBills(all, now.pharmacy_bills)
      const sorts = serviceKinds(all)
      const ids = chargesOnPaper(readChoice(address.current, bills, sorts), all, bills, sorts)
      if (ids.length === 0 || noted.current === ids.join(',')) return
      noted.current = ids.join(',')
      api.post(`/ipd/admissions/${now.id}/charges/printed`, { charge_ids: ids }).catch(() => undefined)
    }
    window.addEventListener('beforeprint', note)
    return () => window.removeEventListener('beforeprint', note)
  }, [])

  useEffect(() => {
    let live = true
    api
      .get<CaseWithBills>(`/ipd/admissions/${id}`, {
        params: { pharmacy_bills: 1, bill_order: 1 },
        ...shownOnScreen,
      })
      .then(
        (res) => live && setA(res.data),
        () => live && setError('The bill could not be opened. Close this tab and open it again from the case.'),
      )
    return () => {
      live = false
    }
  }, [id])

  if (error) return <p className="form-error">{error}</p>
  if (!a || String(a.id) !== id) return <p className="loading">Loading bill…</p>

  const charges = a.charges ?? []
  const pharmacy = pharmacyBills(charges, a.pharmacy_bills)
  const kinds = serviceKinds(charges)
  const choice = readChoice(params, pharmacy, kinds)
  const choose = (next: BillChoice) => setParams(choiceParams(next, pharmacy, kinds), { replace: true })
  const has = (part: BillPart) => choice.parts.indexOf(part) !== -1
  const added = addedSince(charges)
  const issuedDay = issuedOn(choice.issued, a.admitted_at, today())
  const issued = issuedDay.day
  // Today is said by leaving the day out of the address.
  const issueOn = (day: string) => choose({ ...choice, issued: day && day !== today() ? day : null })
  const leftOn = a.discharged_at ? a.discharged_at.slice(0, 10) : null

  // The final bill's lines: in the order kept for every bill, then as moved for this print. The break-up's kinds follow.
  const kept = keptNow ?? a.bill_order ?? []
  const usual = summaryLines(charges)
  const start = orderLines(usual, kept).map((line) => line.key)
  const lines = orderLines(usual, movedLines(start, choice.moves))
  const moved = !sameOrder(lines.map((line) => line.key), start)
  const kindsShown = kept.length > 0 || moved ? kindsInOrder(kinds, lines) : kinds
  // Moves that come back to where the lines started leave nothing in the address.
  const moveTo = (moves: LineMove[]) => choose({ ...choice, moves: sameOrder(movedLines(start, moves), start) ? [] : moves })
  const dropMoves = () => {
    const next = new URLSearchParams(address.current)
    next.delete('move')
    setParams(next, { replace: true })
  }
  const trouble = (e: unknown) => setOrderTrouble(Object.values(fieldErrors(e))[0] ?? 'Something went wrong. Please try again.')
  const keepOrder = () => {
    setOrderTrouble('')
    once(() => api.put<{ ipd_bill_order: string[] }>('/billing-preferences/ipd-bill-order', { lines: start, moves: choice.moves })).then((res) => {
      if (!res) return
      setKeptNow(res.data.ipd_bill_order)
      dropMoves()
    }, trouble)
  }
  const usualOrder = async () => {
    const sure = await ask({
      title: 'Use the usual order on every bill?',
      body: 'Bed charges first, then the other lines in the order they came on the bill. The order kept now is let go.',
      yes: 'Use the usual order',
    })
    if (!sure) return
    setOrderTrouble('')
    once(() => api.delete('/billing-preferences/ipd-bill-order')).then((res) => {
      if (!res) return
      setKeptNow([])
      dropMoves()
    }, trouble)
  }
  const order: LineOrder = {
    move: (line, way) => {
      setOrderTrouble('')
      moveTo(choice.moves.concat([{ line, way }]))
    },
    busy: keeping,
    bar: (
      <LineOrderBar
        moved={moved}
        kept={kept.length > 0}
        canKeep={Boolean(user?.can_manage_setup)}
        busy={keeping}
        trouble={orderTrouble}
        onKeep={keepOrder}
        onUndo={() => moveTo(choice.moves.slice(0, -1))}
        onPutBack={() => moveTo([])}
        onUsual={() => void usualOrder()}
      />
    ),
  }

  // The bills ticked, in the order they print.
  const sheets: Sheet[] = []
  if (has('summary'))
    sheets.push({
      key: 'summary',
      title: wholeBillTitle(a),
      body: <FinalBillBody a={a} issued={issued} lines={lines} order={order} />,
    })
  if (has('added') && added.fresh.length > 0)
    sheets.push({
      key: 'added',
      title: 'Bill for added services',
      body: <AddedBody a={a} paper={paper} added={added} />,
    })
  if (has('services')) {
    const chosen = kindsShown.filter((k) => choice.kinds.indexOf(k.key) !== -1)
    if (choice.apart)
      for (const kind of chosen)
        sheets.push({
          key: `services-${kind.key}`,
          title: `Break-up of services: ${kind.label}`,
          body: <BreakUpBody a={a} paper={paper} kinds={[kind]} issued={issued} />,
        })
    else
      sheets.push({
        key: 'services',
        title: 'Break-up of services',
        body: <BreakUpBody a={a} paper={paper} kinds={chosen} issued={issued} />,
      })
  }
  if (has('pharmacy'))
    for (const bill of pharmacy.filter((b) => choice.sales.indexOf(b.id) !== -1))
      sheets.push({
        key: `pharmacy-${bill.id}`,
        title: `Pharmacy bill${bill.facts?.deleted ? ' (deleted)' : ''}`,
        suffix: 'Pharmacy',
        body: <PharmacyBillBody a={a} paper={paper} bill={bill} />,
      })
  if (has('whole'))
    sheets.push({
      key: 'whole',
      title: `${wholeBillTitle(a)}: every charge`,
      body: <WholeBillBody a={a} paper={paper} />,
    })

  const servicesTotal = round2(kinds.reduce((total, k) => total + k.total, 0))
  const pharmacyTotal = round2(pharmacy.reduce((total, b) => total + b.onIpd, 0))

  return (
    <div className={`receipt prescription bills-print${paper.letterhead ? ' on-letterhead-paper' : ''}`}>
      <PaperMargins paper={paper} />
      <div className="bills-bar no-print">
        <h1>Print bills</h1>
        <p className="muted">
          {fullName(a.patient)} · {a.ipd_no} · admitted {longDate(a.admitted_at)}
        </p>
        <PartTick
          checked={has('summary')}
          onChange={(on) => choose(tickPart(choice, 'summary', on, pharmacy, kinds))}
          label={`${a.status === 'admitted' ? 'Interim' : 'Final'} bill on one page`}
          note="One line for each charge (rate × days where it applies), the pharmacy as one total, then the discount, payments and what is due. Always one page."
        />
        <PartTick
          checked={has('added') && added.fresh.length > 0}
          disabled={added.fresh.length === 0}
          onChange={(on) => choose(tickPart(choice, 'added', on, pharmacy, kinds))}
          label="Only what was added since the last print"
          note={
            added.given.length === 0
              ? 'No bill of this stay has been printed yet. After one is, what is added later can be printed here on its own.'
              : added.fresh.length === 0
                ? `Nothing has been added since the bill printed on ${longDate(added.last!)}, ${clock(added.last!)}.`
                : `${count(added.fresh.length, 'charge')}, ${rupees(added.total)}: added after the bill printed on ${longDate(added.last!)}, ${clock(added.last!)}. Only these, then the stay’s total, payments and what is due.`
          }
        />
        <PartTick
          checked={has('services')}
          disabled={kinds.length === 0}
          onChange={(on) => choose(tickPart(choice, 'services', on, pharmacy, kinds))}
          label="Break-up of services"
          note={kinds.length === 0 ? 'No charges other than pharmacy bills.' : `${count(kinds.length, 'kind')}, ${rupees(servicesTotal)}: each kind with its charges and its own total.`}
        >
          {kinds.length > 0 && (
            <div className="bill-picks">
              {kindsShown.map((k) => (
                <label key={k.key}>
                  <input type="checkbox" checked={choice.kinds.indexOf(k.key) !== -1} onChange={(e) => choose(tickOne(choice, 'services', k.key, e.target.checked, pharmacy, kinds))} />
                  <span>
                    {k.label}{' '}
                    <span className="muted">
                      · {count(k.lines.length, 'charge')} · {rupees(k.total)}
                    </span>
                  </span>
                </label>
              ))}
              {kinds.length > 1 && (
                <label className="apart">
                  <input type="checkbox" checked={choice.apart} onChange={(e) => choose({ ...choice, apart: e.target.checked })} />
                  <span>Each kind on a page of its own</span>
                </label>
              )}
            </div>
          )}
        </PartTick>
        <PartTick
          checked={has('pharmacy')}
          disabled={pharmacy.length === 0}
          onChange={(on) => choose(tickPart(choice, 'pharmacy', on, pharmacy, kinds))}
          label="Pharmacy bills"
          note={pharmacy.length === 0 ? 'No pharmacy bills on this bill.' : `${count(pharmacy.length, 'bill')}, ${rupees(pharmacyTotal)}: each on its own, as the pharmacy made it.`}
        >
          {pharmacy.length > 0 && (
            <div className="bill-picks">
              {pharmacy.map((b) => (
                <label key={b.id}>
                  <input type="checkbox" checked={choice.sales.indexOf(b.id) !== -1} onChange={(e) => choose(tickOne(choice, 'pharmacy', b.id, e.target.checked, pharmacy, kinds))} />
                  <span>
                    {b.name.replace(/^Pharmacy bill /, '')}{' '}
                    <span className="muted">
                      · {when(b)} · {rupees(b.onIpd)}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </PartTick>
        <PartTick
          checked={has('whole')}
          onChange={(on) => choose(tickPart(choice, 'whole', on, pharmacy, kinds))}
          label="Every charge, one long list"
          note="Every charge with its date, the medicines under each pharmacy bill, payments and what is due: the bill as it printed before."
        />
        <div className="bill-issued">
          <label htmlFor="bill-issued">
            <strong>Issued on</strong>
          </label>
          <input id="bill-issued" type="date" value={issued} min={a.admitted_at.slice(0, 10)} max={today()} onChange={(e) => issueOn(e.target.value)} />
          {leftOn && leftOn !== issued && (
            <button type="button" className="link" onClick={() => issueOn(leftOn)}>
              Day of discharge, {longDate(leftOn)}
            </button>
          )}
          {issued !== today() && (
            <button type="button" className="link" onClick={() => issueOn(today())}>
              Today
            </button>
          )}
          <small className="muted">The day printed as Issued on the final bill and the break-up. An earlier day is for bills handed over after the patient has gone.</small>
          {!issuedDay.ok && <small className="form-error">That day is not between the admission and today, so today is printed.</small>}
        </div>
        <p className="muted small">{sheets.length === 0 ? 'Tick what to print.' : sheets.length === 1 ? 'One bill to print.' : `${count(sheets.length, 'bill')} to print, each on a new page.`}</p>
      </div>
      <PaperBar paper={paper} />
      {sheets.map((sheet, i) => (
        <section
          key={sheet.key}
          ref={sheet.key === 'summary' ? finalBill : undefined}
          className={[i > 0 && 'new-sheet', sheet.key === 'summary' && 'final-bill'].filter(Boolean).join(' ') || undefined}
          data-sheet
        >
          <SheetHeader paper={paper} suffix={sheet.suffix}>
            <h2>{sheet.title}</h2>
          </SheetHeader>
          {sheet.body}
          <PaperFooter paper={paper} />
        </section>
      ))}
    </div>
  )
}

/** When a pharmacy bill was made: the counter's day and time, or the day of its line when the bill itself did not come. */
const when = (b: PharmacyBill) => (b.facts?.sold_at ? `${longDate(b.facts.sold_at)}, ${clock(b.facts.sold_at)}` : longDate(b.at))

/** One choice of what to print, with what it holds in small type and, under it, its own bills or kinds to tick. */
function PartTick({
  checked,
  disabled,
  onChange,
  label,
  note,
  children,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
  label: string
  note: string
  children?: ReactNode
}) {
  return (
    <div className="bill-part">
      <label className="bill-tick">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span>
          <strong>{label}</strong>
          <small className="muted">{note}</small>
        </span>
      </label>
      {children}
    </div>
  )
}

/**
 * The charges added since a bill was last given on paper: only these, each with its date, what they come to, and
 * under them the whole stay's money, so the paper also says what is due now.
 */
function AddedBody({ a, paper, added }: { a: Admission; paper: Paper; added: ReturnType<typeof addedSince> }) {
  return (
    <>
      <StayMeta
        a={a}
        paper={paper}
        right={
          added.last && (
            <>
              Added since the bill of
              <br />
              {longDate(added.last)}, {clock(added.last)}
              <br />
            </>
          )
        }
      />
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Charge</th>
            <th className="num">Qty</th>
            <th className="num">Rate</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {added.fresh.map((c) => (
            <ChargeRow key={c.id} c={c} medicines={paper.ipdMedicines} />
          ))}
        </tbody>
      </table>
      <dl className="totals">
        <dt className="strong">Added services</dt>
        <dd className="strong">{rupees(added.total)}</dd>
      </dl>
      <p className="receipt-payments">
        <strong>{a.status === 'admitted' ? 'Whole stay so far' : 'Whole stay'}</strong>
      </p>
      <StayMoney a={a} />
      <Signature a={a} />
    </>
  )
}

/** The doctor's name or signature line at the foot of a bill, as on the whole bill. */
function Signature({ a }: { a: Admission }) {
  return (
    <div className="signature">
      <strong>{a.doctor.signature_text || a.doctor.name}</strong>
    </div>
  )
}

/** The page the bills print on: A4, inside the browser's own margins on plain paper or the letterhead's (as PaperMargins sets them). */
const A4 = { width: 210, height: 297, plainMargin: 10.2, letterheadSides: 12 }

/**
 * Keeps the final bill on its one page on paper (the owner: "a single page summary"): the bill is laid out out of sight
 * at the page's width, measured against the page's height inside its margins, and drawn that much smaller in print when
 * it would not fit (`fitScale`; `zoom: var(--fit)` in print only). Measured again just before printing, when the logo
 * and the fonts are in. A bill that fits is printed as it is.
 */
function useOnePage(sheet: RefObject<HTMLElement | null>, paper: Paper, when: unknown[]) {
  const top = paper.letterhead ? paper.top : A4.plainMargin
  const bottom = paper.letterhead ? paper.bottom : A4.plainMargin
  const sides = paper.letterhead ? A4.letterheadSides : A4.plainMargin
  useLayoutEffect(() => {
    const fit = () => {
      const node = sheet.current
      if (!node) return
      const px = 96 / 25.4
      const box = document.createElement('div')
      box.className = node.closest('.receipt')?.className ?? 'receipt'
      box.setAttribute('aria-hidden', 'true')
      Object.assign(box.style, {
        position: 'absolute',
        left: '-10000px',
        top: '0',
        width: `${(A4.width - 2 * sides) * px}px`,
        maxWidth: 'none',
        minHeight: '0',
        padding: '0',
        display: 'flow-root',
        visibility: 'hidden',
      })
      const copy = node.cloneNode(true) as HTMLElement
      copy.className = ''
      copy.querySelectorAll('.no-print').forEach((part) => part.remove())
      box.appendChild(copy)
      document.body.appendChild(box)
      const height = box.getBoundingClientRect().height
      box.remove()
      node.style.setProperty('--fit', String(fitScale(height, (A4.height - top - bottom) * px)))
    }
    fit()
    let live = true
    document.fonts?.ready.then(() => live && fit())
    window.addEventListener('beforeprint', fit)
    return () => {
      live = false
      window.removeEventListener('beforeprint', fit)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, top, bottom, sides, ...when])
}

/** A line of facts on the final bill: what it is, and its value. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  )
}

/** Moving the final bill's lines on screen: what a move does, whether a step is on its way, and the note above the lines. */
type LineOrder = { move: (line: string, way: LineMove['way']) => void; busy: boolean; bar: ReactNode }

/**
 * Above the final bill's lines on screen, never on paper: how the lines are ordered, and once one has been moved, to
 * keep the order for every bill (someone who can change Setup), undo the last move or put them all back.
 */
function LineOrderBar({
  moved,
  kept,
  canKeep,
  busy,
  trouble,
  onKeep,
  onUndo,
  onPutBack,
  onUsual,
}: {
  moved: boolean
  kept: boolean
  canKeep: boolean
  busy: boolean
  trouble: string
  onKeep: () => void
  onUndo: () => void
  onPutBack: () => void
  onUsual: () => void
}) {
  return (
    <div className="bill-order no-print" role="group" aria-label="Order of the lines">
      {moved ? (
        <>
          <span>
            <strong>Lines moved for this print{canKeep ? '.' : ' only.'}</strong>
            {!canKeep && <span className="muted"> Someone who can change Setup can keep the order for every bill.</span>}
          </span>
          {canKeep && (
            <button type="button" className="btn primary small-btn" disabled={busy} onClick={onKeep}>
              {busy ? 'Keeping…' : 'Keep this order for every bill'}
            </button>
          )}
          <button type="button" className="link" disabled={busy} onClick={onUndo}>
            Undo
          </button>
          <button type="button" className="link" disabled={busy} onClick={onPutBack}>
            Put them back
          </button>
        </>
      ) : (
        <>
          <span className="muted">{kept ? 'The lines are in the order kept for every bill. Move a line with ↑ ↓ beside it.' : 'Move a line with ↑ ↓ beside it.'}</span>
          {kept && canKeep && (
            <button type="button" className="link" disabled={busy} onClick={onUsual}>
              Use the usual order
            </button>
          )}
        </>
      )}
      {trouble && <span className="form-error">{trouble}</span>}
    </div>
  )
}

/**
 * The final bill on one page, as the hospital's own final bill (its sheet "Inpatient final bill"): who and when in two
 * columns, one line for each charge with its rate and days (or how many) where every line of it was the same, the
 * pharmacy bills one total, then the bill's money and the two signatures, authorised and billing. The break-up of
 * services and each pharmacy bill are given apart. On screen each line has arrows to move it (`order`).
 */
function FinalBillBody({ a, issued, lines, order }: { a: Admission; issued: string; lines: SummaryLine[]; order?: LineOrder }) {
  const days = stayDays(a.admitted_at, a.discharged_at)
  const sex = a.patient.gender ? a.patient.gender.charAt(0).toUpperCase() : ''
  const address = [a.patient.address, a.patient.city].filter(Boolean).join(', ')
  return (
    <>
      <div className="final-meta">
        <dl>
          <Fact label="IPD no">
            <strong>{a.ipd_no}</strong>
          </Fact>
          <Fact label="Patient">
            <strong>{fullName(a.patient)}</strong>
          </Fact>
          <Fact label="Age / sex">{[a.patient.age_label, sex].filter(Boolean).join(' / ')}</Fact>
          <Fact label="Patient ID">{a.patient.uhid}</Fact>
          <Fact label="Phone">{a.patient.mobile}</Fact>
          <Fact label="Doctor">{a.doctor.name}</Fact>
          {a.payer && <Fact label="Bill to">{a.payer.name}</Fact>}
          {a.gst_no && <Fact label="Patient's GSTIN">{a.gst_no}</Fact>}
        </dl>
        <dl>
          <Fact label="Admitted">
            {longDate(a.admitted_at)}, {clock(a.admitted_at)}
          </Fact>
          {a.discharged_at ? (
            <Fact label={ADMISSION_STATUS[a.status]}>
              {longDate(a.discharged_at)}, {clock(a.discharged_at)}
            </Fact>
          ) : (
            <Fact label="Discharge">Still admitted</Fact>
          )}
          <Fact label="Days of stay">
            {days}
            {a.discharged_at ? '' : ' so far'}
          </Fact>
          {a.bed && <Fact label="Bed">{bedName(a.bed)}</Fact>}
          <Fact label="Issued">{longDate(issued)}</Fact>
        </dl>
        {address && (
          <dl className="wide">
            <Fact label="Address">{address}</Fact>
          </dl>
        )}
      </div>
      {order && lines.length > 1 && order.bar}
      <table className="final-lines">
        <thead>
          <tr>
            <th className="num">S. no</th>
            <th>Particulars</th>
            <th className="num">Rate</th>
            <th className="num">Days / qty</th>
            <th className="num">Amount</th>
            {order && lines.length > 1 && (
              <th className="line-move no-print">
                <span className="sr-only">Move</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, i) => (
            <tr key={line.key}>
              <td className="num">{i + 1}</td>
              <td>{line.label}</td>
              <td className="num">{line.rate === null ? '' : rupees(line.rate)}</td>
              <td className="num">{line.quantity === null ? '' : line.quantity}</td>
              <td className="num">{rupees(line.amount)}</td>
              {order && lines.length > 1 && (
                <td className="line-move no-print">
                  <button
                    type="button"
                    className="btn ghost small-btn"
                    disabled={order.busy || i === 0}
                    onClick={() => order.move(line.key, 'up')}
                    aria-label={`Move ${line.label} up`}
                    title="Move up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn ghost small-btn"
                    disabled={order.busy || i === lines.length - 1}
                    onClick={() => order.move(line.key, 'down')}
                    aria-label={`Move ${line.label} down`}
                    title="Move down"
                  >
                    ↓
                  </button>
                </td>
              )}
            </tr>
          ))}
          {lines.length === 0 && (
            <tr>
              <td colSpan={5}>No charges yet.</td>
            </tr>
          )}
        </tbody>
      </table>
      {/* The money and the signatures go together, never the signatures alone. */}
      <div className="bill-end">
        <StayMoney a={a} />
        <div className="final-sign">
          <span>Authorised signature</span>
          <span>Billing</span>
        </div>
      </div>
    </>
  )
}

/**
 * The break-up of services: each kind's charges, by date, under its name and with its own total, then the total of
 * them all. A kind printed on its own page has no band or subtotal of its own: its total is the bill's. Charges and
 * totals only; the stay's discount and payments are on the summary and the whole bill.
 */
function BreakUpBody({ a, paper, kinds, issued }: { a: Admission; paper: Paper; kinds: ServiceKind[]; issued: string }) {
  const alone = kinds.length === 1
  return (
    <>
      <StayMeta a={a} paper={paper} issued={issued} />
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Charge</th>
            <th className="num">Qty</th>
            <th className="num">Rate</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        {kinds.map((kind) => (
          <tbody key={kind.key}>
            {!alone && (
              <tr className="bill-group">
                <td colSpan={5}>
                  <strong>{kind.label}</strong>
                </td>
              </tr>
            )}
            {kind.lines.map((c) => (
              <ChargeRow key={c.id} c={c} medicines={false} />
            ))}
            {!alone && (
              <tr className="bill-group-foot">
                <td colSpan={4} className="num">
                  {kind.label}: total
                </td>
                <td className="num">
                  <strong>{rupees(kind.total)}</strong>
                </td>
              </tr>
            )}
          </tbody>
        ))}
      </table>
      <div className="bill-end">
        <dl className="totals">
          <dt className="strong">Total</dt>
          <dd className="strong">{rupees(round2(kinds.reduce((total, k) => total + k.total, 0)))}</dd>
        </dl>
        <Signature a={a} />
      </div>
    </>
  )
}

/**
 * A pharmacy bill on the IPD bill, printed on its own as the counter made it: its number and time, each medicine with
 * batch, expiry, discount and GST, and its own figures down to what it puts on the IPD bill. A bill whose own record
 * did not come is printed from its lines on the IPD bill, with the medicines under them.
 */
function PharmacyBillBody({ a, paper, bill }: { a: Admission; paper: Paper; bill: PharmacyBill }) {
  const f = bill.facts
  const sex = a.patient.gender ? a.patient.gender.charAt(0).toUpperCase() : ''
  return (
    <>
      <div className="receipt-meta">
        <div>
          <strong>{fullName(a.patient)}</strong>
          <br />
          {[a.patient.age_label, sex].filter(Boolean).join(' / ')} · Patient ID: {a.patient.uhid}
          <br />
          Mobile: {a.patient.mobile}
          <br />
          Doctor: {f?.doctor || a.doctor.name}
        </div>
        <div className="right">
          Bill no: <strong>{f ? f.bill_no : bill.name.replace(/^Pharmacy bill /, '')}</strong>
          <br />
          {f?.sold_at ? `${longDate(f.sold_at)} ${clock(f.sold_at)}` : longDate(bill.at)}
          <br />
          IPD no: {a.ipd_no}
          <HospitalGstin paper={paper} />
        </div>
      </div>
      {f ? <PharmacyItems f={f} bill={bill} /> : <PharmacyLines bill={bill} />}
    </>
  )
}

/** The pharmacy bill's medicines and figures, from the counter's own record. */
function PharmacyItems({ f, bill }: { f: PharmacyBillFacts; bill: PharmacyBill }) {
  // Whatever of the bill is neither taken back, paid at the counter nor on the IPD bill is still owed at the pharmacy.
  const dueThere = round2(f.total - f.returned - f.paid - bill.onIpd)
  const apart = f.returned > 0 || f.paid > 0 || dueThere > 0
  const backOn = bill.returns.map((r) => longDate(r.on)).filter((day, i, all) => all.indexOf(day) === i)
  return (
    <>
      <div className="bill-wrap">
        <table>
          <thead>
            <tr>
              <th className="num">#</th>
              <th>Medicine</th>
              <th>Batch</th>
              <th>Expiry</th>
              <th className="num">Qty</th>
              <th className="num">Price</th>
              <th className="num">Disc %</th>
              <th className="num">GST %</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {f.items.map((item, i) => (
              <tr key={i}>
                <td className="num">{i + 1}</td>
                <td>{item.name}</td>
                <td>{item.batch}</td>
                <td>{item.expiry ? expiryLabel(item.expiry) : ''}</td>
                <td className="num">
                  {item.quantity}
                  {item.returned > 0 && <small className="block">{item.returned} returned</small>}
                </td>
                <td className="num">{rupees(item.rate)}</td>
                <td className="num">{item.discount_percent || ''}</td>
                <td className="num">{item.gst_percent}</td>
                <td className="num">{rupees(item.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="bill-end">
        <dl className="totals bill-summary">
          <dt>Charges</dt>
          <dd>{rupees(f.subtotal)}</dd>
          {f.discount > 0 && (
            <>
              <dt>Discount</dt>
              <dd>−{rupees(f.discount)}</dd>
            </>
          )}
          {f.round_off !== 0 && (
            <>
              <dt>Round off</dt>
              <dd>
                {f.round_off > 0 ? '+' : '−'}
                {rupees(Math.abs(f.round_off))}
              </dd>
            </>
          )}
          <dt className="strong sum-line">Bill total</dt>
          <dd className="strong sum-line">{rupees(f.total)}</dd>
          {f.returned > 0 && (
            <>
              <dt>Medicines returned</dt>
              <dd>
                −{rupees(f.returned)}
                {backOn.length > 0 && <small className="muted block">on {backOn.join(', ')}</small>}
              </dd>
            </>
          )}
          {f.paid > 0 && (
            <>
              <dt>Paid at the pharmacy</dt>
              <dd>{rupees(f.paid)}</dd>
            </>
          )}
          {dueThere > 0 && (
            <>
              <dt>Due at the pharmacy</dt>
              <dd>{rupees(dueThere)}</dd>
            </>
          )}
          {apart && (
            <>
              <dt className="strong sum-line">On the IPD bill</dt>
              <dd className="strong sum-line">{rupees(bill.onIpd)}</dd>
            </>
          )}
        </dl>
        {f.tax > 0 && (
          <p className="receipt-payments">
            Includes GST of {rupees(f.tax)} (CGST {rupees(Math.round(f.tax * 50) / 100)} + SGST {rupees(Math.round(f.tax * 50) / 100)}).
          </p>
        )}
      </div>
    </>
  )
}

/** A pharmacy bill printed from its lines on the IPD bill alone, the medicines under them, when its own record did not come. */
function PharmacyLines({ bill }: { bill: PharmacyBill }) {
  return (
    <>
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Charge</th>
            <th className="num">Qty</th>
            <th className="num">Rate</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {bill.lines.map((c) => (
            <ChargeRow key={c.id} c={c} medicines />
          ))}
        </tbody>
      </table>
      <dl className="totals">
        <dt className="strong">On the IPD bill</dt>
        <dd className="strong">{rupees(bill.onIpd)}</dd>
      </dl>
    </>
  )
}
