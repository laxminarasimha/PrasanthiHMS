import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect, type ReactElement } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Admission, AdmissionCharge } from '../../types'
import {
  BED_KIND,
  choiceParams,
  fitScale,
  issuedOn,
  kindOf,
  kindsInOrder,
  movedLines,
  orderLines,
  OTHER_KIND,
  pharmacyBills,
  readChoice,
  serviceKinds,
  stayDays,
  summaryLines,
  tickOne,
  tickPart,
  type PharmacyBillFacts,
} from './billParts'
import { IpdBillsPrint } from './IpdBillsPrint'
import { IpdPrint } from './IpdPrint'

/** The server's made-up answers, by address; the case asked with its pharmacy bills is its own address. */
let answers: Record<string, unknown> = {}
const get = vi.fn((url: string, config?: { params?: Record<string, unknown> }) => {
  const key = config?.params?.pharmacy_bills ? `${url}?pharmacy_bills=1` : url
  return key in answers ? Promise.resolve({ data: answers[key] }) : Promise.reject(Object.assign(new Error(`No answer for ${key}`), { response: { status: 404 } }))
})
/** What the server answers a change, by address; anything else is answered with its address. Every change goes through `post`. */
let replies: Record<string, unknown> = {}
const post = vi.fn((url: string, _body?: unknown) => Promise.resolve({ data: url in replies ? replies[url] : url }))
vi.mock('../../api', () => ({
  api: {
    get: (url: string, config?: { params?: Record<string, unknown> }) => get(url, config),
    post: (url: string, body?: unknown) => post(url, body),
    put: (url: string, body?: unknown) => post(url, body),
    delete: (url: string) => post(url),
  },
  shownOnScreen: { shownOnScreen: true },
  fieldErrors: () => ({}),
}))
/** Who is printing: billing staff who cannot change Setup, unless a test says otherwise. */
let signedIn = { id: 4, name: 'Sample Biller', role: 'frontdesk', can_manage_setup: false }
vi.mock('../../auth', () => ({ useAuth: () => ({ user: signedIn }) }))

// ---- A made-up stay: three days, bed, services, lab, consultants, two pharmacy bills and a return ----

let lineId = 100
const line = (over: Partial<AdmissionCharge>): AdmissionCharge => ({
  id: ++lineId,
  description: 'Charge',
  category: null,
  charged_on: '2026-11-24',
  quantity: 1,
  unit_price: 0,
  discount: 0,
  amount: 0,
  remarks: null,
  source_type: null,
  source_id: null,
  admission_bill_id: null,
  ...over,
})
const charges = (): AdmissionCharge[] => {
  lineId = 100
  return [
    line({ description: 'Bed charge, day 1 (General Ward · Bed 2)', category: 'Bed', source_type: 'bed', source_id: 1, unit_price: 2000, amount: 2000 }),
    line({ description: 'Doctor visit', category: 'Doctor', unit_price: 800, amount: 800 }),
    line({
      description: 'Pharmacy bill P00041',
      category: 'Pharmacy',
      source_type: 'pharmacy',
      source_id: 41,
      unit_price: 1240,
      amount: 1240,
      medicines: [
        { name: 'Sample Ceftriaxone 1g Injection', batch: 'CF-221', quantity: 10, returned: 2, rate: 60, amount: 600 },
        { name: 'Sample Pantoprazole 40mg Injection', batch: 'PZ-118', quantity: 8, returned: 0, rate: 80, amount: 640 },
      ],
    }),
    line({ description: 'Nursing charges', category: 'Nursing', unit_price: 500, amount: 500 }),
    line({ description: 'Bed charge, day 2 (General Ward · Bed 2)', category: 'Bed', source_type: 'bed', source_id: 2, unit_price: 2000, amount: 2000, charged_on: '2026-11-25' }),
    line({ description: 'Doctor visit', category: 'Doctor', unit_price: 800, amount: 800, charged_on: '2026-11-25' }),
    line({ description: 'Surgeon charges', category: 'Surgery', unit_price: 10000, amount: 10000, charged_on: '2026-11-25' }),
    line({ description: 'OT charges', category: 'surgery ', unit_price: 4000, amount: 4000, charged_on: '2026-11-25' }),
    line({ description: 'Lab order L00007 (bill B00031)', category: 'Lab', source_type: 'bill', source_id: 31, unit_price: 600, amount: 600, charged_on: '2026-11-25', tests: ['CBP', 'ESR'] }),
    line({
      description: 'Consultant visit · Dr Sample Surgeon (first visit)',
      category: 'Consultant visit',
      source_type: 'consultant_visit',
      source_id: 3,
      unit_price: 1000,
      amount: 1000,
      charged_on: '2026-11-25',
    }),
    line({ description: 'Nursing charges', category: 'Nursing', unit_price: 500, discount: 100, amount: 400, charged_on: '2026-11-25' }),
    line({
      description: 'Pharmacy bill P00045',
      category: 'Pharmacy',
      source_type: 'pharmacy',
      source_id: 45,
      unit_price: 300,
      amount: 300,
      charged_on: '2026-11-25',
      medicines: [{ name: 'Sample Paracetamol 650mg Tablet', batch: 'PC-9', quantity: 16, returned: 0, rate: 20, amount: 320 }],
    }),
    line({ description: 'Bed charge, day 3 (General Ward · Bed 2)', category: 'Bed', source_type: 'bed', source_id: 3, unit_price: 2000, amount: 2000, charged_on: '2026-11-26' }),
    line({ description: 'Doctor visit', category: 'Doctor', unit_price: 800, amount: 800, charged_on: '2026-11-26' }),
    line({
      description: 'Consultant visit · Dr Sample Surgeon (later visit)',
      category: 'Consultant visit',
      source_type: 'consultant_visit',
      source_id: 4,
      unit_price: 500,
      amount: 500,
      charged_on: '2026-11-26',
    }),
    line({ description: 'Medicines returned (pharmacy bill P00041)', category: 'Pharmacy', source_type: 'pharmacy_return', source_id: 41, unit_price: -120, amount: -120, charged_on: '2026-11-26' }),
    line({ description: 'Ambulance', unit_price: 800, amount: 800, charged_on: '2026-11-26' }),
    // Filled in by hand with the "Fill in bed charges" link: words only, no kind.
    line({ description: 'Bed charges: General Ward bed 2', quantity: 2, unit_price: 2000, amount: 4000, charged_on: '2026-11-26' }),
    line({ description: 'Nursing charges', category: 'Nursing', unit_price: 500, amount: 500, charged_on: '2026-11-26' }),
  ]
}
const facts = (): PharmacyBillFacts[] => [
  {
    id: 41,
    bill_no: 'P00041',
    sold_at: '2026-11-24 10:15',
    doctor: 'Dr Sample Physician',
    subtotal: 1240,
    discount: 0,
    round_off: 0,
    total: 1240,
    tax: 132.86,
    returned: 120,
    paid: 0,
    ipd_transfer: 1120,
    deleted: false,
    items: [
      { name: 'Sample Ceftriaxone 1g Injection', batch: 'CF-221', expiry: '2027-06-30', quantity: 10, returned: 2, rate: 60, discount_percent: 0, gst_percent: 12, amount: 600 },
      { name: 'Sample Pantoprazole 40mg Injection', batch: 'PZ-118', expiry: '2027-03-31', quantity: 8, returned: 0, rate: 80, discount_percent: 0, gst_percent: 12, amount: 640 },
    ],
  },
  {
    id: 45,
    bill_no: 'P00045',
    sold_at: '2026-11-25 18:30',
    doctor: null,
    subtotal: 320,
    discount: 0,
    round_off: 0,
    total: 320,
    tax: 34.29,
    returned: 0,
    paid: 20,
    ipd_transfer: 300,
    deleted: false,
    items: [{ name: 'Sample Paracetamol 650mg Tablet', batch: 'PC-9', expiry: '2028-01-31', quantity: 16, returned: 0, rate: 20, discount_percent: 0, gst_percent: 12, amount: 320 }],
  },
]
const TOTAL = 32120
const admission = (over: Partial<Admission> = {}): Admission => ({
  id: 5,
  ipd_no: 'IP00005',
  status: 'admitted',
  admitted_at: '2026-11-24 09:00',
  discharged_at: null,
  reason: 'Fever',
  attendant_name: null,
  attendant_phone: null,
  discharge_summary: null,
  bill_approved_at: null,
  total: TOTAL,
  discount: 500,
  net: TOTAL - 500,
  paid: 25000,
  due: TOTAL - 500 - 25000,
  patient: {
    id: 3,
    uhid: 'PH00012',
    title: 'Mr',
    name: 'Sample Ravi Kumar',
    gender: 'male',
    age: 45,
    age_label: '45y',
    mobile: '9000000001',
    address: '1 Sample Street',
    city: 'Sample Town',
    blood_group: null,
  },
  doctor: { id: 2, name: 'Dr Sample Physician', signature_text: 'Dr Sample Physician, MD' },
  bed: { id: 7, ward: 'General Ward', bed_no: '2' },
  charges: charges(),
  bills: [],
  payments: [
    { id: 1, type: 'advance', amount: 20000, mode: 'cash', reference: null, created_at: '2026-11-24T04:00:00Z', receiver: null },
    { id: 2, type: 'payment', amount: 5000, mode: 'upi', reference: null, created_at: '2026-11-26T04:00:00Z', receiver: null },
  ],
  ...over,
})

const plainPaper = {
  print_on_letterhead: false,
  letterhead_top_mm: 40,
  letterhead_bottom_mm: 20,
  bill_heading: 'side',
  bill_heading_size: 'small',
  bill_logo_size: 'medium',
  ipd_print_medicines: true,
  bill_paper_size: 'a4',
  print_gstin: true,
}
const shared = {
  '/clinic': { name: 'Sample Hospital', tagline: null, address: '1 Sample Road', phone: null, phone_alt: null, email: null, footer: null, logo: null },
  '/billing-preferences': plainPaper,
}

const sum = (amounts: number[]) => Math.round(amounts.reduce((total, n) => total + n, 0) * 100) / 100

describe('the parts of an inpatient bill', () => {
  it('lists each pharmacy bill once, oldest first, with the medicines taken back from it and what it puts on the IPD bill', () => {
    const bills = pharmacyBills(charges(), facts())
    expect(bills.map((b) => [b.id, b.name, b.at, b.onIpd])).toEqual([
      [41, 'P00041', '2026-11-24 10:15', 1120],
      [45, 'P00045', '2026-11-25 18:30', 300],
    ])
    expect(bills[0].lines.map((l) => l.source_type)).toEqual(['pharmacy', 'pharmacy_return'])
    expect(bills[0].returns).toEqual([{ on: '2026-11-26', amount: 120 }])
    expect(bills[1].returns).toEqual([])
    // Without the counter's own record, each is still listed, named and dated by its line.
    expect(pharmacyBills(charges()).map((b) => [b.name, b.at, b.facts])).toEqual([
      ['Pharmacy bill P00041', '2026-11-24', null],
      ['Pharmacy bill P00045', '2026-11-25', null],
    ])
  })

  it('groups every other charge by its kind, bed charges first and other charges last, each with its own total', () => {
    const kinds = serviceKinds(charges())
    expect(kinds.map((k) => [k.label, k.lines.length, k.total])).toEqual([
      ['Bed charges', 4, 10000],
      ['Doctor', 3, 2400],
      ['Nursing', 3, 1400],
      ['Surgery', 2, 14000],
      ['Lab', 1, 600],
      ['Consultant visit', 2, 1500],
      ['Other charges', 1, 800],
    ])
    // The pharmacy bills are not among them; together they make the whole stay.
    expect(sum(kinds.map((k) => k.total)) + sum(pharmacyBills(charges()).map((b) => b.onIpd))).toBe(TOTAL)
  })

  it('names a kind by its category, whatever its capitals, and a bed charge typed in by hand as a bed charge', () => {
    expect(kindOf({ category: ' Lab ', description: 'Lab order' })).toEqual({ key: 'lab', label: 'Lab' })
    expect(kindOf({ category: 'BED', description: 'Room' })).toEqual(BED_KIND)
    expect(kindOf({ category: null, description: 'Bed charges: AC Room bed 1' })).toEqual(BED_KIND)
    expect(kindOf({ category: null, description: 'Bed charge for the attendant' })).toEqual(BED_KIND)
    expect(kindOf({ category: '', description: 'Dressing' })).toEqual(OTHER_KIND)
    expect(kindOf({ category: null, description: 'Bedside physiotherapy' })).toEqual(OTHER_KIND)
  })

  it('sums the stay up as the hospital’s final bill did: one line for each charge, the pharmacy one total, a rate and a count only where they make the amount', () => {
    const lines = summaryLines(charges())
    expect(lines.map((l) => [l.label, l.rate, l.quantity, l.amount])).toEqual([
      ['Bed charges', 2000, 5, 10000],
      ['Doctor visit', 800, 3, 2400],
      // Both pharmacy bills and the medicines taken back: their total alone (the owner: "pharmacy total is enough").
      ['Pharmacy charges', null, null, 1420],
      // One of the three had a discount: 500 × 3 would not make 1400.
      ['Nursing charges', null, null, 1400],
      ['Surgeon charges', 10000, 1, 10000],
      ['OT charges', 4000, 1, 4000],
      // The lab's bills, by the hospital's own word for them.
      ['Investigations', 600, 1, 600],
      // A first and a later visit, at different rates.
      ['Consultant visit', null, null, 1500],
      ['Ambulance', 800, 1, 800],
    ])
    expect(lines.filter((l) => /P000/.test(l.label))).toEqual([])
    expect(sum(lines.map((l) => l.amount))).toBe(TOTAL)

    // A charge typed with that name joins the lab's line, whatever its capitals.
    const typed = [line({ description: ' investigations ', category: 'Lab', unit_price: 300, amount: 300 }), ...charges()]
    expect(summaryLines(typed).filter((l) => /investigations/i.test(l.label)).map((l) => [l.label, l.amount])).toEqual([['Investigations', 900]])
  })

  it('puts the final bill’s lines in the order kept for every bill, lines it does not name after them, and the break-up’s kinds the same way', () => {
    const usual = summaryLines(charges())
    expect(usual.map((l) => l.key)).toEqual([
      'bed',
      'name:doctor visit',
      'pharmacy',
      'name:nursing charges',
      'name:surgeon charges',
      'name:ot charges',
      'name:investigations',
      'kind:consultant visit',
      'name:ambulance',
    ])
    // Each line knows the kinds of its charges on the break-up: a bed charge typed by hand is a bed charge.
    expect(usual.map((l) => l.kinds)).toEqual([['bed'], ['doctor'], [], ['nursing'], ['surgery'], ['surgery'], ['lab'], ['consultant visit'], ['other']])

    // The order kept names an X-ray this stay did not have, and not the ambulance: that comes last, as it came.
    const kept = ['name:nursing charges', 'bed', 'name:doctor visit', 'name:x-ray', 'kind:consultant visit', 'name:surgeon charges', 'name:ot charges', 'name:investigations', 'pharmacy']
    const lines = orderLines(usual, kept)
    expect(lines.map((l) => l.label)).toEqual(['Nursing charges', 'Bed charges', 'Doctor visit', 'Consultant visit', 'Surgeon charges', 'OT charges', 'Investigations', 'Pharmacy charges', 'Ambulance'])
    expect(orderLines(usual, [])).toEqual(usual)
    // The break-up's kinds where their first line is; Other charges last all the same.
    expect(kindsInOrder(serviceKinds(charges()), lines).map((k) => k.label)).toEqual(['Nursing', 'Bed charges', 'Doctor', 'Consultant visit', 'Surgery', 'Lab', 'Other charges'])

    // A move changes a line round with the one above or below it; a move past either end, or of a line not there, does nothing.
    const up = (line: string) => ({ line, way: 'up' as const })
    expect(movedLines(['a', 'b', 'c'], [up('c'), up('c'), up('c'), up('x'), { line: 'a', way: 'down' }])).toEqual(['c', 'b', 'a'])
    expect(movedLines(['a', 'b'], [])).toEqual(['a', 'b'])
  })

  it('draws the final bill smaller on paper only when it would not fit on its one page, with a little to spare', () => {
    expect(fitScale(800, 1000)).toBe(1)
    expect(fitScale(970, 1000)).toBe(1)
    expect(fitScale(1200, 1000)).toBe(0.8)
    expect(fitScale(1000, 1000)).toBe(0.97)
    // Never smaller than this, however long; and a bill not laid out (a test, or not shown yet) is left as it is.
    expect(fitScale(50000, 1000)).toBe(0.3)
    expect(fitScale(0, 1000)).toBe(1)
  })

  it('keeps the choice in the address: the final bill on one page alone when nothing is said, a part with nothing in it left out', () => {
    const pharmacy = pharmacyBills(charges(), facts())
    const kinds = serviceKinds(charges())
    const read = (query: string) => readChoice(new URLSearchParams(query), pharmacy, kinds)
    expect(read('')).toEqual({ parts: ['summary'], sales: [], kinds: [], apart: false, issued: null, moves: [] })
    expect(read('show=pharmacy,summary&sale=45&sale=99')).toEqual({ parts: ['summary', 'pharmacy'], sales: [45], kinds: [], apart: false, issued: null, moves: [] })
    expect(read('show=services&apart=1').kinds).toEqual(kinds.map((k) => k.key))
    expect(read('show=')).toEqual({ parts: [], sales: [], kinds: [], apart: false, issued: null, moves: [] })
    // The final bill's lines moved for this print, in the order moved; anything else said as a move is left out.
    const moves = read('move=up:name:nursing charges&move=down:bed&move=sideways:bed&move=up:').moves
    expect(moves).toEqual([
      { line: 'name:nursing charges', way: 'up' },
      { line: 'bed', way: 'down' },
    ])
    expect(choiceParams({ ...read(''), moves }, pharmacy, kinds).toString()).toBe('show=summary&move=up%3Aname%3Anursing+charges&move=down%3Abed')
    // The day printed as Issued, when it is not today: kept as asked, a day in any other form left out.
    expect(read('issued=2026-11-25').issued).toBe('2026-11-25')
    expect(read('issued=25-11-2026').issued).toBeNull()
    expect(choiceParams({ ...read('issued=2026-11-25'), parts: ['summary', 'pharmacy'], sales: [45] }, pharmacy, kinds).toString()).toBe('show=summary%2Cpharmacy&sale=45&issued=2026-11-25')
    expect(readChoice(new URLSearchParams('show=whole,pharmacy,services'), [], []).parts).toEqual(['whole'])

    // Ticking a part ticks all of it; unticking its last bill unticks it; all ticked again is said as the part alone.
    let choice = tickPart(read(''), 'pharmacy', true, pharmacy, kinds)
    expect(choiceParams(choice, pharmacy, kinds).toString()).toBe('show=summary%2Cpharmacy')
    choice = tickOne(choice, 'pharmacy', 41, false, pharmacy, kinds)
    expect(choiceParams(choice, pharmacy, kinds).toString()).toBe('show=summary%2Cpharmacy&sale=45')
    expect(readChoice(choiceParams(choice, pharmacy, kinds), pharmacy, kinds)).toEqual(choice)
    choice = tickOne(choice, 'pharmacy', 45, false, pharmacy, kinds)
    expect(choice.parts).toEqual(['summary'])
    choice = tickOne(choice, 'services', 'lab', true, pharmacy, kinds)
    expect(choiceParams(choice, pharmacy, kinds).toString()).toBe('show=summary%2Cservices&kind=lab')
    choice = tickPart(choice, 'services', true, pharmacy, kinds)
    expect(choiceParams({ ...choice, apart: true }, pharmacy, kinds).toString()).toBe('show=summary%2Cservices&apart=1')
    // The long list prints last, after the bills given apart.
    expect(tickPart(choice, 'whole', true, pharmacy, kinds).parts).toEqual(['summary', 'services', 'whole'])
  })

  it('prints as Issued today, or an earlier day of the stay chosen for bills handed over later; never before the admission or after today', () => {
    const at = (asked: string | null) => issuedOn(asked, '2026-11-24 09:00', '2026-11-30')
    expect(at(null)).toEqual({ day: '2026-11-30', ok: true })
    expect(at('2026-11-26')).toEqual({ day: '2026-11-26', ok: true })
    expect(at('2026-11-24')).toEqual({ day: '2026-11-24', ok: true })
    // Before the admission, after today, or no such day: today is printed, and the page says so.
    expect(at('2026-11-23')).toEqual({ day: '2026-11-30', ok: false })
    expect(at('2026-12-01')).toEqual({ day: '2026-11-30', ok: false })
    expect(at('2026-02-31')).toEqual({ day: '2026-11-30', ok: false })
  })

  it('counts days of stay as the bed is charged: 24 hours from admission, part of a day whole', () => {
    expect(stayDays('2026-11-24 09:00', '2026-11-24 18:00')).toBe(1)
    expect(stayDays('2026-11-24 09:00', '2026-11-26 09:00')).toBe(2)
    expect(stayDays('2026-11-24 09:00', '2026-11-26 10:00')).toBe(3)
    expect(stayDays('2026-11-24 09:00', null, new Date('2026-11-26T12:00:00'))).toBe(3)
  })
})

// ---- The page ----

async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }
}
let address = ''
function Address() {
  const location = useLocation()
  useEffect(() => {
    address = `${location.pathname}${location.search}`
  })
  return null
}
async function open(path: string, route = '/ipd/:id/print', element: ReactElement = <IpdBillsPrint />) {
  const page = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path={route}
          element={
            <>
              {element}
              <Address />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  )
  await settle()
  return page.container
}
const sheets = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('section[data-sheet]')]
const titles = (root: HTMLElement) => sheets(root).map((s) => s.querySelector('h2')?.textContent)
/** A table's rows as printed: the cells shown on screen only (the arrows that move a line) are not on paper. */
const rows = (table: Element | null) => [...(table?.querySelectorAll('tbody tr') ?? [])].map((tr) => [...tr.querySelectorAll('td:not(.no-print)')].map((td) => td.textContent?.trim() ?? ''))
const tick = (root: HTMLElement, label: string) => {
  const found = [...root.querySelectorAll<HTMLLabelElement>('.bill-tick, .bill-picks label')].find((l) => l.querySelector('strong, span')?.textContent?.trim().indexOf(label) === 0)
  if (!found) throw new Error(`No tick "${label}"`)
  return found.querySelector('input') as HTMLInputElement
}
const click = async (input: HTMLInputElement) => {
  fireEvent.click(input)
  await settle()
}
/** The arrow that moves a line of the final bill up or down. */
const arrow = (root: HTMLElement, label: string, way: 'up' | 'down') => {
  const found = root.querySelector<HTMLButtonElement>(`button[aria-label="Move ${label} ${way}"]`)
  if (!found) throw new Error(`No arrow for "${label}"`)
  return found
}
const button = (root: HTMLElement, words: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === words)
const press = async (b: HTMLButtonElement) => {
  fireEvent.click(b)
  await settle()
}
/** What the summary's money says, line by line. */
const money = (sheet: Element) => [...sheet.querySelectorAll('.bill-summary dt')].map((dt) => `${dt.textContent?.trim()} ${dt.nextElementSibling?.textContent?.trim()}`)

describe('the inpatient bills print', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-26T12:00:00'))
    vi.spyOn(window, 'print').mockImplementation(() => undefined)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    answers = { ...shared, '/ipd/admissions/5?pharmacy_bills=1': { ...admission(), pharmacy_bills: facts(), bill_order: [] }, '/ipd/admissions/5': admission() }
    replies = {}
    signedIn = { id: 4, name: 'Sample Biller', role: 'frontdesk', can_manage_setup: false }
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    get.mockClear()
    post.mockClear()
  })

  it('opens with the final bill on one page alone, asks for the bills given apart, and neither prints nor saves anything by itself', async () => {
    const root = await open('/ipd/5/print')
    expect(get.mock.calls.filter(([url]) => url === '/ipd/admissions/5').map(([, config]) => config)).toEqual([{ params: { pharmacy_bills: 1, bill_order: 1 }, shownOnScreen: true }])
    expect(titles(root)).toEqual(['Inpatient interim bill'])
    expect(sheets(root)[0].className).toBe('final-bill')
    expect(tick(root, 'Interim bill on one page').checked).toBe(true)
    expect(['Break-up of services', 'Pharmacy bills', 'Every charge'].map((label) => tick(root, label).checked)).toEqual([false, false, false])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(window.print).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()

    // Every charge in one long list reads exactly as the bill printed on its own does.
    const long = await open('/ipd/5/print?show=whole')
    expect(titles(long)).toEqual(['Inpatient interim bill: every charge'])
    const alone = await open('/ipd/5/whole', '/ipd/:id/whole', <IpdPrint />)
    const body = (sheet: Element) =>
      [...sheet.children].filter((child) => child.tagName !== 'HEADER' && child.tagName !== 'FOOTER' && !child.classList.contains('no-print')).map((child) => child.outerHTML)
    expect(body(sheets(long)[0])).toEqual(body(alone.querySelector('.receipt') as Element))
    expect(body(sheets(long)[0]).length).toBeGreaterThan(4)
  })

  it('prints a bill of only what was added since the last print, and tells the server what went on paper when it prints', async () => {
    // Nothing printed yet: there is nothing "added", and the tick says why.
    const first = await open('/ipd/5/print?show=added')
    expect(titles(first)).toEqual([])
    expect(tick(first, 'Only what was added').disabled).toBe(true)
    expect(first.textContent).toContain('No bill of this stay has been printed yet')
    // Printing the final bill notes every charge, once.
    const whole = await open('/ipd/5/print')
    const every = admission().charges!.map((c) => c.id)
    fireEvent(window, new Event('beforeprint'))
    fireEvent(window, new Event('beforeprint'))
    expect(post.mock.calls).toEqual([['/ipd/admissions/5/charges/printed', { charge_ids: every }]])
    expect(titles(whole)).toEqual(['Inpatient interim bill'])
    cleanup()
    post.mockClear()

    // The morning's bill was printed; two charges came after it.
    const stay = admission()
    const plain = stay.charges!.filter((c) => !c.source_type)
    const late = plain.slice(-2)
    const charges = stay.charges!.map((c) => (late.indexOf(c) === -1 ? { ...c, printed_at: '2026-11-25 09:15:00' } : c))
    answers['/ipd/admissions/5?pharmacy_bills=1'] = { ...stay, charges, pharmacy_bills: facts(), bill_order: [] }
    const root = await open('/ipd/5/print?show=added')
    expect(titles(root)).toEqual(['Bill for added services'])
    expect(tick(root, 'Only what was added').checked).toBe(true)
    expect(root.textContent).toContain('added after the bill printed on 25 Nov 2026, 9:15 AM')
    const sheet = sheets(root)[0]
    expect(rows(sheet.querySelector('table')).map((r) => r[1])).toEqual(late.map((c) => c.description))
    expect(sheet.querySelector('dl.totals')?.textContent).toContain('Added services')
    expect(money(sheet).some((line) => line.indexOf('Balance due') === 0 || line.indexOf('Due') === 0 || line.indexOf('Advance') === 0)).toBe(true)
    fireEvent(window, new Event('beforeprint'))
    expect(post.mock.calls).toEqual([['/ipd/admissions/5/charges/printed', { charge_ids: late.map((c) => c.id) }]])

    // With the final bill ticked as well, both print, the final bill first, and every charge is noted.
    await click(tick(root, 'Interim bill on one page'))
    expect(titles(root)).toEqual(['Inpatient interim bill', 'Bill for added services'])
    expect(address).toBe('/ipd/5/print?show=summary%2Cadded')
  })

  it('prints the final bill, the break-up, each pharmacy bill and the long list ticked, each on a page of its own, in that order', async () => {
    const root = await open('/ipd/5/print?show=whole,summary,services,pharmacy')
    expect(titles(root)).toEqual(['Inpatient interim bill', 'Break-up of services', 'Pharmacy bill', 'Pharmacy bill', 'Inpatient interim bill: every charge'])
    expect(sheets(root).map((s) => s.className)).toEqual(['final-bill', 'new-sheet', 'new-sheet', 'new-sheet', 'new-sheet'])
    expect(root.querySelector('.bills-bar')?.textContent).toContain('5 bills to print, each on a new page.')

    // The final bill: the stay's charges, one line each, the pharmacy one total, adding up to the bill's money below them.
    const summary = sheets(root)[0]
    expect(rows(summary.querySelector('table'))).toEqual([
      ['1', 'Bed charges', '₹2,000', '5', '₹10,000'],
      ['2', 'Doctor visit', '₹800', '3', '₹2,400'],
      ['3', 'Pharmacy charges', '', '', '₹1,420'],
      ['4', 'Nursing charges', '', '', '₹1,400'],
      ['5', 'Surgeon charges', '₹10,000', '1', '₹10,000'],
      ['6', 'OT charges', '₹4,000', '1', '₹4,000'],
      ['7', 'Investigations', '₹600', '1', '₹600'],
      ['8', 'Consultant visit', '', '', '₹1,500'],
      ['9', 'Ambulance', '₹800', '1', '₹800'],
    ])
    expect(money(summary)).toEqual(['Charges ₹32,120', 'Discount −₹500', 'Bill total ₹31,620', 'Paid ₹25,000', 'Due ₹6,620'])
    expect(summary.querySelector('.receipt-payments')?.textContent).toBe('Advance ₹20,000 by Cash · Paid ₹5,000 by UPI / Mobile')
    // No pharmacy bill numbers, medicines, dates of charges or tests: those are on the bills given apart.
    expect(summary.textContent).not.toMatch(/\bP\d{5}\b|Ceftriaxone|CBP/)
    // As the hospital's own final bill: who and when in two columns, the address across them, and two signatures.
    const facts = [...summary.querySelectorAll('.final-meta dt')].map((dt) => `${dt.textContent}: ${dt.nextElementSibling?.textContent}`)
    expect(facts).toEqual(
      expect.arrayContaining([
        'Patient: Mr Sample Ravi Kumar',
        'Age / sex: 45y / M',
        'Patient ID: PH00012',
        'Phone: 9000000001',
        'Doctor: Dr Sample Physician',
        'Discharge: Still admitted',
        'Days of stay: 3 so far',
        'Issued: 26 Nov 2026',
        'Address: 1 Sample Street, Sample Town',
      ]),
    )
    expect(summary.querySelector('.final-sign')?.textContent).toBe('Authorised signatureBilling')
    expect(summary.querySelector('.signature')).toBeNull()

    // The break-up: each kind under its band with its total, then the total of them all; no payments.
    const breakUp = sheets(root)[1]
    const bands = [...breakUp.querySelectorAll('tr.bill-group')].map((tr) => tr.textContent)
    expect(bands).toEqual(['Bed charges', 'Doctor', 'Nursing', 'Surgery', 'Lab', 'Consultant visit', 'Other charges'])
    expect([...breakUp.querySelectorAll('tr.bill-group-foot')].map((tr) => tr.textContent)).toEqual([
      'Bed charges: total₹10,000',
      'Doctor: total₹2,400',
      'Nursing: total₹1,400',
      'Surgery: total₹14,000',
      'Lab: total₹600',
      'Consultant visit: total₹1,500',
      'Other charges: total₹800',
    ])
    expect(breakUp.querySelector('dl.totals')?.textContent).toBe('Total₹30,700')
    expect(breakUp.textContent).toContain('CBP, ESR')
    expect(breakUp.textContent).toContain('less ₹100')
    expect(breakUp.querySelector('.bill-summary')).toBeNull()
    expect(breakUp.querySelector('.receipt-payments')).toBeNull()
    expect(breakUp.textContent).not.toContain('Pharmacy bill P000')

    // Each pharmacy bill as the counter made it: batch, expiry, GST, what came back, and what it puts on the IPD bill.
    const [first, second] = sheets(root).slice(2, 4)
    expect(first.querySelector('.receipt-meta .right')?.textContent).toContain('Bill no: P00041')
    expect(first.querySelector('.receipt-meta .right')?.textContent).toContain('24 Nov 2026 10:15 AM')
    expect(rows(first.querySelector('table'))).toEqual([
      ['1', 'Sample Ceftriaxone 1g Injection', 'CF-221', 'Jun 2027', '102 returned', '₹60', '', '12', '₹600'],
      ['2', 'Sample Pantoprazole 40mg Injection', 'PZ-118', 'Mar 2027', '8', '₹80', '', '12', '₹640'],
    ])
    expect(money(first)).toEqual(['Charges ₹1,240', 'Bill total ₹1,240', 'Medicines returned −₹120on 26 Nov 2026', 'On the IPD bill ₹1,120'])
    expect(first.textContent).toContain('Includes GST of ₹132.86')
    expect(money(second)).toEqual(['Charges ₹320', 'Bill total ₹320', 'Paid at the pharmacy ₹20', 'On the IPD bill ₹300'])
    expect(second.querySelector('.receipt-meta')?.textContent).toContain('Doctor: Dr Sample Physician')
    // A pharmacy bill carries no stay's payments, and no doctor's signature.
    expect(first.querySelector('.receipt-payments')?.textContent).not.toContain('Advance')
    expect(first.querySelector('.signature')).toBeNull()

    // The separate bills add up to the whole stay.
    expect(sum([30700, 1120, 300])).toBe(TOTAL)
    expect(post).not.toHaveBeenCalled()
  })

  it('prints only what is ticked, keeps the ticks in the address, and can give each kind a page of its own', async () => {
    const root = await open('/ipd/5/print')
    await click(tick(root, 'Every charge'))
    expect(address).toBe('/ipd/5/print?show=summary%2Cwhole')
    expect(titles(root)).toEqual(['Inpatient interim bill', 'Inpatient interim bill: every charge'])
    await click(tick(root, 'Every charge'))
    expect(titles(root)).toEqual(['Inpatient interim bill'])

    await click(tick(root, 'Pharmacy bills'))
    expect(['P00041', 'P00045'].map((bill) => tick(root, bill).checked)).toEqual([true, true])
    await click(tick(root, 'P00041'))
    expect(address).toBe('/ipd/5/print?show=summary%2Cpharmacy&sale=45')
    expect(titles(root)).toEqual(['Inpatient interim bill', 'Pharmacy bill'])
    expect(sheets(root)[1].textContent).toContain('P00045')

    await click(tick(root, 'Lab'))
    expect(tick(root, 'Break-up of services').checked).toBe(true)
    expect(titles(root)).toEqual(['Inpatient interim bill', 'Break-up of services', 'Pharmacy bill'])
    // A kind printed alone: no band of its own, its total the bill's.
    expect(sheets(root)[1].querySelector('tr.bill-group')).toBeNull()
    expect(sheets(root)[1].querySelector('dl.totals')?.textContent).toBe('Total₹600')

    await click(tick(root, 'Break-up of services'))
    await click(tick(root, 'Break-up of services'))
    await click(tick(root, 'Each kind on a page of its own'))
    expect(address).toBe('/ipd/5/print?show=summary%2Cservices%2Cpharmacy&sale=45&apart=1')
    expect(titles(root)).toEqual([
      'Inpatient interim bill',
      'Break-up of services: Bed charges',
      'Break-up of services: Doctor',
      'Break-up of services: Nursing',
      'Break-up of services: Surgery',
      'Break-up of services: Lab',
      'Break-up of services: Consultant visit',
      'Break-up of services: Other charges',
      'Pharmacy bill',
    ])

    // Nothing ticked: nothing to print, and the page says so.
    for (const label of ['Interim bill on one page', 'Break-up of services', 'Pharmacy bills']) await click(tick(root, label))
    expect(sheets(root)).toEqual([])
    expect(root.querySelector('.bills-bar')?.textContent).toContain('Tick what to print.')
    expect(window.print).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('prints an earlier day as Issued on the final bill and the break-up, kept in the address as the ticks change', async () => {
    answers['/ipd/admissions/5?pharmacy_bills=1'] = { ...admission({ status: 'discharged', discharged_at: '2026-11-25 11:00' }), pharmacy_bills: facts() }
    const root = await open('/ipd/5/print?show=summary,services')
    const issuedFact = () => [...sheets(root)[0].querySelectorAll('.final-meta dt')].find((dt) => dt.textContent === 'Issued')?.nextElementSibling?.textContent
    const day = root.querySelector<HTMLInputElement>('#bill-issued') as HTMLInputElement
    const button = (words: string) => [...root.querySelectorAll<HTMLButtonElement>('.bill-issued button')].find((b) => b.textContent?.indexOf(words) === 0)
    // Today unless chosen, no earlier than the admission.
    expect(issuedFact()).toBe('26 Nov 2026')
    expect([day.value, day.min, day.max]).toEqual(['2026-11-26', '2026-11-24', '2026-11-26'])
    expect(button('Today')).toBeUndefined()

    // The bills are handed over a day after the patient left: the day of discharge is one click.
    fireEvent.click(button('Day of discharge') as HTMLButtonElement)
    await settle()
    expect(address).toBe('/ipd/5/print?show=summary%2Cservices&issued=2026-11-25')
    expect(issuedFact()).toBe('25 Nov 2026')
    expect(sheets(root)[1].querySelector('.receipt-meta')?.textContent).toContain('Issued: 25 Nov 2026')
    expect(button('Day of discharge')).toBeUndefined()

    // Any other day of the stay can be typed; ticking another bill keeps it; Today puts it back.
    fireEvent.change(day, { target: { value: '2026-11-24' } })
    await settle()
    await click(tick(root, 'Pharmacy bills'))
    expect(address).toBe('/ipd/5/print?show=summary%2Cservices%2Cpharmacy&issued=2026-11-24')
    expect(issuedFact()).toBe('24 Nov 2026')
    fireEvent.click(button('Today') as HTMLButtonElement)
    await settle()
    expect(address).toBe('/ipd/5/print?show=summary%2Cservices%2Cpharmacy')
    expect(issuedFact()).toBe('26 Nov 2026')
    expect(post).not.toHaveBeenCalled()
  })

  it('prints today as Issued, and says so, when the day in the address is not a day of the stay', async () => {
    const root = await open('/ipd/5/print?issued=2026-11-20')
    expect([...sheets(root)[0].querySelectorAll('.final-meta dt')].find((dt) => dt.textContent === 'Issued')?.nextElementSibling?.textContent).toBe('26 Nov 2026')
    expect(root.querySelector('.bill-issued .form-error')?.textContent).toBe('That day is not between the admission and today, so today is printed.')
  })

  it('gives a stay with no pharmacy bills nothing to tick for them, and prints a pharmacy bill whose record did not come from its lines', async () => {
    const plain = charges().filter((c) => c.category !== 'Pharmacy')
    answers['/ipd/admissions/5?pharmacy_bills=1'] = { ...admission({ charges: plain, total: TOTAL - 1420 }), pharmacy_bills: [] }
    let root = await open('/ipd/5/print')
    expect(tick(root, 'Pharmacy bills').disabled).toBe(true)
    expect(root.querySelector('.bills-bar')?.textContent).toContain('No pharmacy bills on this bill.')
    cleanup()

    // A server a release behind sends no pharmacy bills: each is printed from its lines, the medicines under them.
    answers['/ipd/admissions/5?pharmacy_bills=1'] = admission()
    root = await open('/ipd/5/print?show=pharmacy&sale=41')
    expect(titles(root)).toEqual(['Pharmacy bill'])
    const sheet = sheets(root)[0]
    expect(sheet.querySelector('.receipt-meta .right')?.textContent).toContain('Bill no: P00041')
    expect(rows(sheet.querySelector('table')).map((r) => r[1])).toEqual([
      'Pharmacy bill P00041',
      'Sample Ceftriaxone 1g Injection (2 returned)',
      'Sample Pantoprazole 40mg Injection',
      'Medicines returned (pharmacy bill P00041)',
    ])
    expect(sheet.querySelector('dl.totals')?.textContent).toBe('On the IPD bill₹1,120')
  })

  it('moves the final bill’s lines for this print with the arrows beside them, keeps the moves in the address, and the break-up follows', async () => {
    const root = await open('/ipd/5/print?show=summary,services')
    const labels = () => rows(sheets(root)[0].querySelector('table')).map((r) => `${r[0]} ${r[1]}`)
    const usual = ['1 Bed charges', '2 Doctor visit', '3 Pharmacy charges', '4 Nursing charges', '5 Surgeon charges', '6 OT charges', '7 Investigations', '8 Consultant visit', '9 Ambulance']
    const bands = () => [...sheets(root)[1].querySelectorAll('tr.bill-group')].map((tr) => tr.textContent)
    const picks = () => [...root.querySelectorAll('.bill-picks label')].map((l) => l.querySelector('span')?.firstChild?.textContent?.trim()).slice(0, 7)
    const bar = () => sheets(root)[0].querySelector('.bill-order')
    expect(labels()).toEqual(usual)
    expect(bar()?.textContent).toBe('Move a line with ↑ ↓ beside it.')
    // The arrows are on screen only: the first line cannot go up, nor the last down.
    expect(arrow(root, 'Bed charges', 'up').disabled).toBe(true)
    expect(arrow(root, 'Ambulance', 'down').disabled).toBe(true)
    expect(arrow(root, 'Bed charges', 'up').closest('td')?.className).toBe('line-move no-print')
    expect(bar()?.className).toBe('bill-order no-print')

    // The consultant's visits up past the investigations, and the pharmacy down to the end.
    await press(arrow(root, 'Consultant visit', 'up'))
    for (let i = 0; i < 6; i++) await press(arrow(root, 'Pharmacy charges', 'down'))
    expect(labels()).toEqual(['1 Bed charges', '2 Doctor visit', '3 Nursing charges', '4 Surgeon charges', '5 OT charges', '6 Consultant visit', '7 Investigations', '8 Ambulance', '9 Pharmacy charges'])
    expect(address).toContain('&move=up%3Akind%3Aconsultant+visit&move=down%3Apharmacy&move=down%3Apharmacy')
    // The break-up's kinds, and their ticks, in the same order.
    expect(bands()).toEqual(['Bed charges', 'Doctor', 'Nursing', 'Surgery', 'Consultant visit', 'Lab', 'Other charges'])
    expect(picks()).toEqual(['Bed charges', 'Doctor', 'Nursing', 'Surgery', 'Consultant visit', 'Lab', 'Other charges'])
    // Staff who cannot change Setup move the lines for this print only.
    expect(bar()?.textContent).toContain('Lines moved for this print only. Someone who can change Setup can keep the order for every bill.')
    expect(button(root, 'Keep this order for every bill')).toBeUndefined()

    // A reload keeps the moves; ticking another bill keeps them; Undo takes back the last.
    cleanup()
    const again = await open(address)
    expect(rows(sheets(again)[0].querySelector('table')).map((r) => r[1]).slice(5)).toEqual(['Consultant visit', 'Investigations', 'Ambulance', 'Pharmacy charges'])
    await click(tick(again, 'Every charge'))
    expect(address).toContain('show=summary%2Cservices%2Cwhole&move=up')
    await press(button(again, 'Undo') as HTMLButtonElement)
    expect(rows(sheets(again)[0].querySelector('table')).map((r) => r[1]).slice(5)).toEqual(['Consultant visit', 'Investigations', 'Pharmacy charges', 'Ambulance'])
    // Put them back: the usual order, nothing moved in the address.
    await press(button(again, 'Put them back') as HTMLButtonElement)
    expect(rows(sheets(again)[0].querySelector('table')).map((r) => `${r[0]} ${r[1]}`)).toEqual(usual)
    expect(address).toBe('/ipd/5/print?show=summary%2Cservices%2Cwhole')
    // A line moved down and up again is where it started: nothing is said in the address.
    await press(arrow(again, 'Doctor visit', 'down'))
    await press(arrow(again, 'Doctor visit', 'up'))
    expect(address).toBe('/ipd/5/print?show=summary%2Cservices%2Cwhole')
    // The long list stays by date, and nothing was saved.
    expect(rows(sheets(again)[2].querySelector('table'))[0][1]).toContain('Bed charge, day 1')
    expect(post).not.toHaveBeenCalled()
  })

  it('keeps the order for every bill when someone who can change Setup asks, and every bill comes in it from then on', async () => {
    signedIn = { id: 1, name: 'Dr Sample Owner', role: 'admin', can_manage_setup: true }
    const root = await open('/ipd/5/print?show=summary,pharmacy')
    const names = () => rows(sheets(root)[0].querySelector('table')).map((r) => r[1])
    await press(arrow(root, 'Nursing charges', 'up'))
    await press(arrow(root, 'Ambulance', 'up'))
    const moved = ['Bed charges', 'Doctor visit', 'Nursing charges', 'Pharmacy charges', 'Surgeon charges', 'OT charges', 'Investigations', 'Ambulance', 'Consultant visit']
    expect(names()).toEqual(moved)
    expect(sheets(root)[0].querySelector('.bill-order')?.textContent).toContain('Lines moved for this print.')
    expect(window.confirm).not.toHaveBeenCalled()

    // Kept: the server is sent the lines as they stood and the moves; what it keeps comes back.
    const keptOrder = ['bed', 'name:doctor visit', 'name:nursing charges', 'pharmacy', 'name:surgeon charges', 'name:ot charges', 'name:investigations', 'name:ambulance', 'kind:consultant visit']
    replies['/billing-preferences/ipd-bill-order'] = { ipd_bill_order: keptOrder }
    await click(tick(root, 'P00045'))
    await press(button(root, 'Keep this order for every bill') as HTMLButtonElement)
    expect(post.mock.calls).toEqual([
      [
        '/billing-preferences/ipd-bill-order',
        {
          lines: ['bed', 'name:doctor visit', 'pharmacy', 'name:nursing charges', 'name:surgeon charges', 'name:ot charges', 'name:investigations', 'kind:consultant visit', 'name:ambulance'],
          moves: [
            { line: 'name:nursing charges', way: 'up' },
            { line: 'name:ambulance', way: 'up' },
          ],
        },
      ],
    ])
    // The lines stay where they were put, now as the order kept; the address keeps its other ticks and no moves.
    expect(names()).toEqual(moved)
    expect(address).toBe('/ipd/5/print?show=summary%2Cpharmacy&sale=41')
    expect(sheets(root)[0].querySelector('.bill-order')?.textContent).toBe('The lines are in the order kept for every bill. Move a line with ↑ ↓ beside it.Use the usual order')

    // Another case opened afterwards comes with the kept order and prints in it.
    cleanup()
    answers['/ipd/admissions/5?pharmacy_bills=1'] = { ...admission(), pharmacy_bills: facts(), bill_order: keptOrder }
    const next = await open('/ipd/5/print')
    expect(rows(sheets(next)[0].querySelector('table')).map((r) => r[1])).toEqual(moved)

    // Back to the usual order for every bill, after a yes.
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    await press(button(next, 'Use the usual order') as HTMLButtonElement)
    expect(post).toHaveBeenCalledTimes(1)
    await press(button(next, 'Use the usual order') as HTMLButtonElement)
    expect(post).toHaveBeenLastCalledWith('/billing-preferences/ipd-bill-order')
    expect(rows(sheets(next)[0].querySelector('table')).map((r) => r[1])).toEqual(['Bed charges', 'Doctor visit', 'Pharmacy charges', 'Nursing charges', 'Surgeon charges', 'OT charges', 'Investigations', 'Consultant visit', 'Ambulance'])
    expect(sheets(next)[0].querySelector('.bill-order')?.textContent).toBe('Move a line with ↑ ↓ beside it.')
    expect(window.print).not.toHaveBeenCalled()
  })

  it('says so when the case cannot be read', async () => {
    answers = { ...shared }
    const root = await open('/ipd/5/print')
    expect(root.textContent).toBe('The bill could not be opened. Close this tab and open it again from the case.')
  })
})
