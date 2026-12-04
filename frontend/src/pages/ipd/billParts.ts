import type { Admission, AdmissionCharge } from '../../types'

/**
 * The inpatient bill as separate bills (the owner, 2026-11-30: "pharmacy bills ... as separate bills and other bills
 * like break up of all other services"). A stay's charges print as:
 *   - the final bill on one page, as the hospital's own final bill (the owner the same day: "Final Bill i want a single
 *     page summary ... pharmacy total is enough not detailed ... all others we will give as separate bills"): one line
 *     for each charge, the pharmacy bills one total, then the discount, payments and what is due;
 *   - each pharmacy bill on the IPD bill, on its own, as the counter made it (not joined by day: the owner's choice);
 *   - one services bill: every other charge grouped by its kind, each kind with its lines and its own total;
 *   - every charge in one long list, the bill as it printed before.
 * Each separate bill shows its own charges and total only; the stay's payments stay on the final bill and the long one.
 * Nothing is numbered or saved: these are read from the case as it stands.
 */

/** A pharmacy bill on the IPD bill as the counter made it (`GET /ipd/admissions/{id}?pharmacy_bills=1`). */
export type PharmacyBillFacts = {
  id: number
  bill_no: string
  sold_at: string | null
  doctor: string | null
  subtotal: number
  discount: number
  round_off: number
  total: number
  /** The GST the prices include. */
  tax: number
  /** Medicines taken back, at what they were billed. */
  returned: number
  /** Money taken at the pharmacy counter itself, less refunds. */
  paid: number
  ipd_transfer: number
  deleted: boolean
  items: {
    name: string
    batch: string | null
    expiry: string | null
    quantity: number
    returned: number
    rate: number
    discount_percent: number
    gst_percent: number
    amount: number
  }[]
}

/** One pharmacy bill of the stay, printed as a bill of its own. */
export type PharmacyBill = {
  /** The pharmacy bill's own id: what it is ticked by. */
  id: number
  /** Its number as the counter gave it, or the line's words when the bill itself could not be read. */
  name: string
  /** When it was made: the counter's time, or the day of its line on the IPD bill. */
  at: string
  facts: PharmacyBillFacts | null
  /** Its lines on the IPD bill: the bill, and any medicines taken back from it after it came there. */
  lines: AdmissionCharge[]
  /** Medicines taken back after it came to the IPD bill: the day and the amount that came off. */
  returns: { on: string; amount: number }[]
  /** What it puts on the IPD bill now: its lines added up. */
  onIpd: number
}

/** One kind of charge on the services bill: its lines, in the order of the bill, and what they come to. */
export type ServiceKind = {
  key: string
  label: string
  lines: AdmissionCharge[]
  total: number
}

/** The kind every charge with no kind of its own goes under. */
export const OTHER_KIND = { key: 'other', label: 'Other charges' }
/** The daily bed charges, first on a hospital's bill. */
export const BED_KIND = { key: 'bed', label: 'Bed charges' }

/** The parts that can be ticked, in the order they print: the final bill on its one page first, the long bill last. */
export const BILL_PARTS = ['summary', 'services', 'pharmacy', 'whole', 'added'] as const
export type BillPart = (typeof BILL_PARTS)[number]

export const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * What has been added to the stay since a bill was last given on paper (the owner, 2026-12-04, as on the front desk's
 * bills: "individual bill for only the things which we haven't given print"). `fresh` are the charges no print has
 * carried yet; `given` those already on a paper; `last` when a paper was last given. Until a first bill has been
 * printed nothing counts as added: everything is still to be given, and that is the bill itself.
 */
export function addedSince(charges: AdmissionCharge[]): { fresh: AdmissionCharge[]; given: AdmissionCharge[]; last: string | null; total: number } {
  const given = charges.filter((c) => c.printed_at)
  const fresh = given.length === 0 ? [] : charges.filter((c) => !c.printed_at)
  const last = given.reduce<string | null>((latest, c) => (latest === null || c.printed_at! > latest ? c.printed_at! : latest), null)
  return { fresh, given, last, total: round2(fresh.reduce((sum, c) => sum + c.amount, 0)) }
}

/**
 * The charges a print of these parts puts on paper: every charge for the final bill and the long list, otherwise the
 * charges of the kinds, pharmacy bills and added lines that are ticked.
 */
export function chargesOnPaper(choice: BillChoice, charges: AdmissionCharge[], pharmacy: PharmacyBill[], kinds: ServiceKind[]): number[] {
  const has = (part: BillPart) => choice.parts.indexOf(part) !== -1
  if (has('summary') || has('whole')) return charges.map((c) => c.id)
  const ids: number[] = []
  const put = (c: AdmissionCharge) => {
    if (ids.indexOf(c.id) === -1) ids.push(c.id)
  }
  if (has('services')) for (const kind of kinds) if (choice.kinds.indexOf(kind.key) !== -1) kind.lines.forEach(put)
  if (has('pharmacy')) for (const bill of pharmacy) if (choice.sales.indexOf(bill.id) !== -1) bill.lines.forEach(put)
  if (has('added')) addedSince(charges).fresh.forEach(put)
  return ids
}
const sum = (lines: Pick<AdmissionCharge, 'amount'>[]) => round2(lines.reduce((total, line) => total + line.amount, 0))

/** A line that stands for a pharmacy bill, or for medicines taken back from one: these print as the pharmacy bill. */
export const isPharmacyLine = (c: Pick<AdmissionCharge, 'source_type' | 'source_id'>) => (c.source_type === 'pharmacy' || c.source_type === 'pharmacy_return') && c.source_id != null

/**
 * The kind a charge is listed under on the break-up: its category as the service list gives it, the same whatever its
 * capitals. A bed charge filled in by hand has none (the "Fill in bed charges" link writes the words only), so a charge
 * whose words begin "Bed charge" goes under bed charges; any other charge with none goes under Other charges.
 */
export function kindOf(c: Pick<AdmissionCharge, 'category' | 'description'>): {
  key: string
  label: string
} {
  const category = (c.category ?? '').trim()
  const bed = category ? category.toLowerCase() === 'bed' : /^bed charges?\b/i.test(c.description.trim())
  if (bed) return BED_KIND
  if (category) return { key: category.toLowerCase(), label: category }
  return OTHER_KIND
}

/**
 * The pharmacy bills on the IPD bill, oldest first, each with its lines there. A bill the counter's own record did not
 * come with (a case read from a server a release behind) is still listed, with its lines alone.
 */
export function pharmacyBills(charges: AdmissionCharge[], facts: PharmacyBillFacts[] = []): PharmacyBill[] {
  const byId = new Map<number, PharmacyBill>()
  for (const line of charges) {
    if (!isPharmacyLine(line)) continue
    const id = line.source_id as number
    let bill = byId.get(id)
    if (!bill) {
      const known = facts.find((f) => f.id === id) ?? null
      bill = {
        id,
        name: known ? known.bill_no : line.description,
        at: known?.sold_at ?? line.charged_on,
        facts: known,
        lines: [],
        returns: [],
        onIpd: 0,
      }
      byId.set(id, bill)
    }
    bill.lines.push(line)
    if (line.source_type === 'pharmacy_return') bill.returns.push({ on: line.charged_on, amount: round2(-line.amount) })
    // The bill's own line names it when its record did not come.
    else if (!bill.facts) bill.name = line.description
  }
  const bills = [...byId.values()]
  for (const bill of bills) bill.onIpd = sum(bill.lines)
  return bills.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : x.id - y.id))
}

/**
 * Every charge that is not a pharmacy bill, grouped by its kind: bed charges first, as on a hospital's bill, Other
 * charges last, the rest in the order they first came on the bill. Each kind keeps its lines in the bill's own order.
 */
export function serviceKinds(charges: AdmissionCharge[]): ServiceKind[] {
  const byKey = new Map<string, ServiceKind>()
  for (const line of charges) {
    if (isPharmacyLine(line)) continue
    const { key, label } = kindOf(line)
    let kind = byKey.get(key)
    if (!kind) {
      kind = { key, label, lines: [], total: 0 }
      byKey.set(key, kind)
    }
    kind.lines.push(line)
  }
  const kinds = [...byKey.values()]
  for (const kind of kinds) kind.total = sum(kind.lines)
  return firstsFirst(kinds)
}

/** Bed charges first and Other charges last; the rest keep the order they came in (a Map keeps it). */
function firstsFirst<T extends { key: string }>(list: T[]): T[] {
  const rank = (item: T) => (item.key === BED_KIND.key ? 0 : item.key === OTHER_KIND.key ? 2 : 1)
  return list
    .map((item, at) => ({ item, at }))
    .sort((x, y) => rank(x.item) - rank(y.item) || x.at - y.at)
    .map(({ item }) => item)
}

/** One line of the final bill: a charge of the stay and what it came to, with its rate and how many when every line of it had the same. */
export type SummaryLine = {
  /** What names the line in the order kept for every bill (IpdBillOrder on the server): the charge's words, or its kind. */
  key: string
  label: string
  rate: number | null
  quantity: number | null
  amount: number
  /** The kinds of its charges on the break-up of services (none for the pharmacy bills, which are not on it). */
  kinds: string[]
}

/** The line the lab's bills come to on the final bill, by the hospital's own word for it; a charge typed with that name joins it. */
const INVESTIGATIONS = { key: 'name:investigations', label: 'Investigations' }

/**
 * The final bill's lines, as the hospital's own final bill had them (one line for each charge, "Doctor visit, 800 × 5
 * days"): a charge typed or taken from the service list is one line for each name; the lines the app writes itself
 * (bed charges, front desk bills, consultants' visits) one for each kind, as their words differ line by line; the lab's
 * bills one line, Investigations; the pharmacy bills one line together, their total alone (each is printed apart).
 * They add up to the stay's charges, the figure the bill's money starts from.
 */
export function summaryLines(charges: AdmissionCharge[]): SummaryLine[] {
  const groups = new Map<string, { label: string; lines: AdmissionCharge[] }>()
  for (const line of charges) {
    const kind = kindOf(line)
    const [key, label] = isPharmacyLine(line)
      ? ['pharmacy', 'Pharmacy charges']
      : line.source_type && kind.key === 'lab'
        ? [INVESTIGATIONS.key, INVESTIGATIONS.label]
        : line.source_type || kind.key === BED_KIND.key
          ? [`kind:${kind.key}`, kind.label]
          : [`name:${line.description.trim().toLowerCase()}`, line.description.trim()]
    const group = groups.get(key) ?? { label: key === INVESTIGATIONS.key ? INVESTIGATIONS.label : label, lines: [] }
    group.lines.push(line)
    groups.set(key, group)
  }
  const lines: SummaryLine[] = []
  groups.forEach((group, key) => {
    const amount = sum(group.lines)
    if (key === 'pharmacy') {
      lines.push({ key, label: group.label, rate: null, quantity: null, amount, kinds: [] })
      return
    }
    const kinds = group.lines.map((line) => kindOf(line).key).filter((kind, i, all) => all.indexOf(kind) === i)
    // A rate and a count are shown only when they make the amount: every line at the same rate, none with a discount.
    const rate = group.lines[0].unit_price
    const quantity = round2(group.lines.reduce((total, line) => total + line.quantity, 0))
    const plain = group.lines.every((line) => line.unit_price === rate && !(line.discount > 0)) && round2(rate * quantity) === amount
    lines.push({
      key: key === `kind:${BED_KIND.key}` ? BED_KIND.key : key,
      label: group.label,
      rate: plain ? rate : null,
      quantity: plain ? quantity : null,
      amount,
      kinds,
    })
  })
  return firstsFirst(lines)
}

/**
 * The order of the final bill's lines (the owner, 2026-12-01: "there should be an option to change the order of
 * services we are giving in the bill"). Staff move a line up or down on the print page with the arrows beside it; the
 * moves stay in the page's address, for that print. Someone who can change Setup keeps the order for every bill: the
 * server makes the same moves in the order kept so far (IpdBillOrder), and every final bill then comes in it, with the
 * kinds on the break-up of services in the same order. Printing itself still saves nothing.
 */
export type LineMove = { line: string; way: 'up' | 'down' }

/**
 * The lines in an order: those it names first, in its order, the rest after them as they came (a line it does not
 * name yet: a service the order was kept without). Names of lines not on this bill are passed over.
 */
export function orderLines<T extends { key: string }>(lines: T[], order: string[]): T[] {
  const rank = (line: T) => {
    const at = order.indexOf(line.key)
    return at === -1 ? order.length : at
  }
  return lines
    .map((line, at) => ({ line, at }))
    .sort((x, y) => rank(x.line) - rank(y.line) || x.at - y.at)
    .map(({ line }) => line)
}

/** The lines' names after the moves made on the page: each move changes a line round with the one above or below it. */
export function movedLines(keys: string[], moves: LineMove[]): string[] {
  const order = keys.slice()
  for (const move of moves) {
    const at = order.indexOf(move.line)
    const to = move.way === 'up' ? at - 1 : at + 1
    if (at === -1 || to < 0 || to >= order.length) continue
    order[at] = order[to]
    order[to] = move.line
  }
  return order
}

export const sameOrder = (x: string[], y: string[]) => x.length === y.length && x.every((key, i) => key === y[i])

/**
 * The kinds on the break-up of services in the order of the final bill's lines: each where its first line is. Other
 * charges stay last, the place for what has no kind of its own.
 */
export function kindsInOrder(kinds: ServiceKind[], lines: SummaryLine[]): ServiceKind[] {
  const rank = (kind: ServiceKind) => {
    if (kind.key === OTHER_KIND.key) return lines.length + 1
    const at = lines.findIndex((line) => line.kinds.indexOf(kind.key) !== -1)
    return at === -1 ? lines.length : at
  }
  return kinds
    .map((kind, at) => ({ kind, at }))
    .sort((x, y) => rank(x.kind) - rank(y.kind) || x.at - y.at)
    .map(({ kind }) => kind)
}

/**
 * How much smaller the final bill is drawn on paper so that it fits on its one page: 1 when it fits as it is. `height`
 * is the bill as laid out at the page's width, `room` the page's height inside its margins, both in the same unit.
 * Rounded down, and a little to spare, so a bill that only just fits is never pushed onto a second page by rounding.
 */
export function fitScale(height: number, room: number): number {
  if (!(height > 0) || !(room > 0)) return 1
  const spare = room * 0.97
  return height <= spare ? 1 : Math.max(0.3, Math.floor((spare / height) * 100) / 100)
}

/** The heading of the bill of the whole stay so far (interim while the patient is in, final after), or of a numbered bill. */
export const wholeBillTitle = (a: Pick<Admission, 'status'>, bill?: Pick<NonNullable<Admission['bills']>[number], 'bill_no'>) =>
  bill ? 'Inpatient bill' : `Inpatient ${a.status === 'admitted' ? 'interim bill' : 'final bill'}`

/** Days of stay, as the bed is charged: 24 hours from the admission, part of a day counted whole, at least one. */
export function stayDays(admittedAt: string, dischargedAt: string | null, now = new Date()): number {
  const end = dischargedAt ? new Date(dischargedAt.replace(' ', 'T')) : now
  return Math.max(1, Math.ceil((end.getTime() - new Date(admittedAt.replace(' ', 'T')).getTime()) / 86400000))
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * What is ticked to print: the parts, the pharmacy bills and the kinds chosen, whether each kind has a page of its own,
 * the day printed as Issued when it is not today (YYYY-MM-DD, as asked: see issuedOn), and the final bill's lines
 * moved for this print, in the order moved.
 */
export type BillChoice = {
  parts: BillPart[]
  sales: number[]
  kinds: string[]
  apart: boolean
  issued: string | null
  moves: LineMove[]
}

/** A day written as YYYY-MM-DD that is a real day of the calendar (read as UTC, so the hospital's own time zone cannot shift it). */
function isDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const at = new Date(`${day}T00:00:00Z`)
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day
}

/**
 * The day printed as Issued on the final bill and the break-up of services: today, or an earlier day chosen for bills
 * handed over after the patient has gone (the owner, 2026-11-30: "some times we give those bills a few days later the
 * patient got discharged . so i also want an option to change the date of issued on . to previous dates"). Never before
 * the day of admission and never after today: a day outside that is not taken (`ok` false), and today is printed.
 * Nothing is saved; it is the print's own choice, like the ticks.
 */
export function issuedOn(asked: string | null, admittedAt: string, todayIs: string): { day: string; ok: boolean } {
  if (!asked) return { day: todayIs, ok: true }
  const ok = isDay(asked) && asked >= admittedAt.slice(0, 10) && asked <= todayIs
  return { day: ok ? asked : todayIs, ok }
}

/**
 * The choice kept in the page's address, so a reload or a second print keeps it: `show` names the parts (the final bill
 * on one page alone when nothing is said: the owner's "single page summary"), `sale` and `kind` each pharmacy bill and
 * kind when only some are ticked (none said: all of them), `apart` a page for each kind, `issued` the day printed as
 * Issued when it is not today, `move` each move of a final bill's line ("up:" or "down:" and the line's name). A part
 * with nothing to print is left out.
 */
export function readChoice(params: URLSearchParams, pharmacy: PharmacyBill[], kinds: ServiceKind[]): BillChoice {
  const said = params.get('show')
  const named = said === null ? ['summary'] : said.split(',')
  const sales = pharmacy.map((b) => b.id)
  const keys = kinds.map((k) => k.key)
  const pickedSales = params
    .getAll('sale')
    .map(Number)
    .filter((id) => sales.indexOf(id) !== -1)
  const pickedKinds = params.getAll('kind').filter((key) => keys.indexOf(key) !== -1)
  const parts = BILL_PARTS.filter((part) => {
    if (named.indexOf(part) === -1) return false
    if (part === 'pharmacy') return sales.length > 0
    if (part === 'services') return keys.length > 0
    return true
  })
  return {
    parts,
    sales: parts.indexOf('pharmacy') === -1 ? [] : pickedSales.length > 0 ? sales.filter((id) => pickedSales.indexOf(id) !== -1) : sales,
    kinds: parts.indexOf('services') === -1 ? [] : pickedKinds.length > 0 ? keys.filter((key) => pickedKinds.indexOf(key) !== -1) : keys,
    apart: params.get('apart') === '1',
    issued: /^\d{4}-\d{2}-\d{2}$/.test(params.get('issued') ?? '') ? params.get('issued') : null,
    moves: params
      .getAll('move')
      .map((said) => /^(up|down):([\s\S]+)$/.exec(said))
      .filter((found): found is RegExpExecArray => found !== null)
      .map((found) => ({ line: found[2], way: found[1] as LineMove['way'] })),
  }
}

/** The address for a choice: what readChoice reads back. All of a part's bills or kinds ticked are said as the part alone. */
export function choiceParams(choice: BillChoice, pharmacy: PharmacyBill[], kinds: ServiceKind[]): URLSearchParams {
  const params = new URLSearchParams()
  params.set('show', choice.parts.join(','))
  if (choice.parts.indexOf('pharmacy') !== -1 && choice.sales.length < pharmacy.length) for (const id of choice.sales) params.append('sale', String(id))
  if (choice.parts.indexOf('services') !== -1 && choice.kinds.length < kinds.length) for (const key of choice.kinds) params.append('kind', key)
  if (choice.apart) params.set('apart', '1')
  if (choice.issued) params.set('issued', choice.issued)
  for (const move of choice.moves) params.append('move', `${move.way}:${move.line}`)
  return params
}

/** Ticks or unticks a whole part: all of its bills or kinds, or none. */
export function tickPart(choice: BillChoice, part: BillPart, on: boolean, pharmacy: PharmacyBill[], kinds: ServiceKind[]): BillChoice {
  const parts = BILL_PARTS.filter((p) => (p === part ? on : choice.parts.indexOf(p) !== -1))
  return {
    ...choice,
    parts,
    sales: part === 'pharmacy' ? (on ? pharmacy.map((b) => b.id) : []) : choice.sales,
    kinds: part === 'services' ? (on ? kinds.map((k) => k.key) : []) : choice.kinds,
  }
}

/** Ticks or unticks one pharmacy bill or one kind; its part is ticked while any of them is. */
export function tickOne(choice: BillChoice, part: 'pharmacy' | 'services', one: number | string, on: boolean, pharmacy: PharmacyBill[], kinds: ServiceKind[]): BillChoice {
  if (part === 'pharmacy') {
    const id = Number(one)
    const sales = pharmacy.map((b) => b.id).filter((s) => (s === id ? on : choice.sales.indexOf(s) !== -1))
    return {
      ...choice,
      sales,
      parts: BILL_PARTS.filter((p) => (p === 'pharmacy' ? sales.length > 0 : choice.parts.indexOf(p) !== -1)),
    }
  }
  const key = String(one)
  const chosen = kinds.map((k) => k.key).filter((k) => (k === key ? on : choice.kinds.indexOf(k) !== -1))
  return {
    ...choice,
    kinds: chosen,
    parts: BILL_PARTS.filter((p) => (p === 'services' ? chosen.length > 0 : choice.parts.indexOf(p) !== -1)),
  }
}
