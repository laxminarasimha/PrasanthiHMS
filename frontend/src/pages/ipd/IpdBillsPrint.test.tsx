import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect, type ReactElement } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Admission, AdmissionCharge } from '../../types'
import { BED_KIND, choiceParams, kindOf, OTHER_KIND, pharmacyBills, readChoice, serviceKinds, stayDays, summaryLines, tickOne, tickPart, type PharmacyBillFacts } from './billParts'
import { IpdBillsPrint } from './IpdBillsPrint'
import { IpdPrint } from './IpdPrint'

/** The server's made-up answers, by address; the case asked with its pharmacy bills is its own address. */
let answers: Record<string, unknown> = {}
const get = vi.fn((url: string, config?: { params?: Record<string, unknown> }) => {
  const key = config?.params?.pharmacy_bills ? `${url}?pharmacy_bills=1` : url
  return key in answers ? Promise.resolve({ data: answers[key] }) : Promise.reject(Object.assign(new Error(`No answer for ${key}`), { response: { status: 404 } }))
})
const post = vi.fn((url: string) => Promise.resolve({ data: url }))
vi.mock('../../api', () => ({
  api: { get: (url: string, config?: { params?: Record<string, unknown> }) => get(url, config), post: (url: string) => post(url), put: (url: string) => post(url), delete: (url: string) => post(url) },
  shownOnScreen: { shownOnScreen: true },
  fieldErrors: () => ({}),
}))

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

  it('sums the stay up as the hospital’s final bill did: one line for each charge, a rate and a count only where they make the amount', () => {
    const lines = summaryLines(charges())
    expect(lines.map((l) => [l.label, l.rate, l.quantity, l.amount])).toEqual([
      ['Bed charges', 2000, 5, 10000],
      ['Doctor visit', 800, 3, 2400],
      ['Pharmacy', null, null, 1420],
      // One of the three had a discount: 500 × 3 would not make 1400.
      ['Nursing charges', null, null, 1400],
      ['Surgeon charges', 10000, 1, 10000],
      ['OT charges', 4000, 1, 4000],
      ['Lab', 600, 1, 600],
      // A first and a later visit, at different rates.
      ['Consultant visit', null, null, 1500],
      ['Ambulance', 800, 1, 800],
    ])
    expect(lines[2].detail).toBe('2 bills: P00041, P00045')
    expect(sum(lines.map((l) => l.amount))).toBe(TOTAL)
  })

  it('keeps the choice in the address: the whole bill alone when nothing is said, a part with nothing in it left out', () => {
    const pharmacy = pharmacyBills(charges(), facts())
    const kinds = serviceKinds(charges())
    const read = (query: string) => readChoice(new URLSearchParams(query), pharmacy, kinds)
    expect(read('')).toEqual({ parts: ['whole'], sales: [], kinds: [], apart: false })
    expect(read('show=pharmacy,summary&sale=45&sale=99')).toEqual({ parts: ['summary', 'pharmacy'], sales: [45], kinds: [], apart: false })
    expect(read('show=services&apart=1').kinds).toEqual(kinds.map((k) => k.key))
    expect(read('show=')).toEqual({ parts: [], sales: [], kinds: [], apart: false })
    expect(readChoice(new URLSearchParams('show=whole,pharmacy,services'), [], []).parts).toEqual(['whole'])

    // Ticking a part ticks all of it; unticking its last bill unticks it; all ticked again is said as the part alone.
    let choice = tickPart(read(''), 'pharmacy', true, pharmacy, kinds)
    expect(choiceParams(choice, pharmacy, kinds).toString()).toBe('show=whole%2Cpharmacy')
    choice = tickOne(choice, 'pharmacy', 41, false, pharmacy, kinds)
    expect(choiceParams(choice, pharmacy, kinds).toString()).toBe('show=whole%2Cpharmacy&sale=45')
    expect(readChoice(choiceParams(choice, pharmacy, kinds), pharmacy, kinds)).toEqual(choice)
    choice = tickOne(choice, 'pharmacy', 45, false, pharmacy, kinds)
    expect(choice.parts).toEqual(['whole'])
    choice = tickOne(choice, 'services', 'lab', true, pharmacy, kinds)
    expect(choiceParams(choice, pharmacy, kinds).toString()).toBe('show=whole%2Cservices&kind=lab')
    choice = tickPart(choice, 'services', true, pharmacy, kinds)
    expect(choiceParams({ ...choice, apart: true }, pharmacy, kinds).toString()).toBe('show=whole%2Cservices&apart=1')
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
const rows = (table: Element | null) => [...(table?.querySelectorAll('tbody tr') ?? [])].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim() ?? ''))
const tick = (root: HTMLElement, label: string) => {
  const found = [...root.querySelectorAll<HTMLLabelElement>('.bill-tick, .bill-picks label')].find((l) => l.querySelector('strong, span')?.textContent?.trim().indexOf(label) === 0)
  if (!found) throw new Error(`No tick "${label}"`)
  return found.querySelector('input') as HTMLInputElement
}
const click = async (input: HTMLInputElement) => {
  fireEvent.click(input)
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
    answers = { ...shared, '/ipd/admissions/5?pharmacy_bills=1': { ...admission(), pharmacy_bills: facts() }, '/ipd/admissions/5': admission() }
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    get.mockClear()
    post.mockClear()
  })

  it('opens with the whole bill alone, printed as it always was, asks for the pharmacy bills, and neither prints nor saves anything by itself', async () => {
    const root = await open('/ipd/5/print')
    expect(get.mock.calls.filter(([url]) => url === '/ipd/admissions/5').map(([, config]) => config)).toEqual([{ params: { pharmacy_bills: 1 }, shownOnScreen: true }])
    expect(titles(root)).toEqual(['Inpatient interim bill'])
    expect(tick(root, 'Whole bill').checked).toBe(true)
    expect(['Summary', 'Break-up of services', 'Pharmacy bills'].map((label) => tick(root, label).checked)).toEqual([false, false, false])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(window.print).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()

    // The whole bill reads exactly as the bill printed on its own does.
    const alone = await open('/ipd/5/whole', '/ipd/:id/whole', <IpdPrint />)
    const body = (sheet: Element) =>
      [...sheet.children].filter((child) => child.tagName !== 'HEADER' && child.tagName !== 'FOOTER' && !child.classList.contains('no-print')).map((child) => child.outerHTML)
    expect(body(sheets(root)[0])).toEqual(body(alone.querySelector('.receipt') as Element))
    expect(body(sheets(root)[0]).length).toBeGreaterThan(4)
  })

  it('prints the summary, the break-up and each pharmacy bill ticked, each on a page of its own, in that order', async () => {
    const root = await open('/ipd/5/print?show=whole,summary,services,pharmacy')
    expect(titles(root)).toEqual(['Inpatient interim bill', 'Inpatient interim bill: summary', 'Break-up of services', 'Pharmacy bill', 'Pharmacy bill'])
    expect(sheets(root).map((s) => s.className)).toEqual(['', 'new-sheet', 'new-sheet', 'new-sheet', 'new-sheet'])
    expect(root.querySelector('.bills-bar')?.textContent).toContain('5 bills to print, each on a new page.')

    // The summary: the stay's charges, one line each, adding up to the bill's money below them.
    const summary = sheets(root)[1]
    expect(rows(summary.querySelector('table'))).toEqual([
      ['1', 'Bed charges', '₹2,000', '5', '₹10,000'],
      ['2', 'Doctor visit', '₹800', '3', '₹2,400'],
      ['3', 'Pharmacy2 bills: P00041, P00045', '', '', '₹1,420'],
      ['4', 'Nursing charges', '', '', '₹1,400'],
      ['5', 'Surgeon charges', '₹10,000', '1', '₹10,000'],
      ['6', 'OT charges', '₹4,000', '1', '₹4,000'],
      ['7', 'Lab', '₹600', '1', '₹600'],
      ['8', 'Consultant visit', '', '', '₹1,500'],
      ['9', 'Ambulance', '₹800', '1', '₹800'],
    ])
    expect(money(summary)).toEqual(['Charges ₹32,120', 'Discount −₹500', 'Bill total ₹31,620', 'Paid ₹25,000', 'Due ₹6,620'])
    expect(summary.querySelector('.receipt-payments')?.textContent).toBe('Advance ₹20,000 by Cash · Paid ₹5,000 by UPI / Mobile')
    // As the hospital's own final bill: the address, the days of stay and the day it is issued.
    const meta = summary.querySelector('.receipt-meta')?.textContent ?? ''
    expect(meta).toContain('1 Sample Street, Sample Town')
    expect(meta).toContain('Still admitted (3 days so far)')
    expect(meta).toContain('Issued: 26 Nov 2026')
    expect(summary.querySelector('.signature')?.textContent).toBe('Dr Sample Physician, MD')

    // The break-up: each kind under its band with its total, then the total of them all; no payments.
    const breakUp = sheets(root)[2]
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
    const [first, second] = sheets(root).slice(3)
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
    await click(tick(root, 'Summary'))
    expect(address).toBe('/ipd/5/print?show=whole%2Csummary')
    await click(tick(root, 'Whole bill'))
    expect(titles(root)).toEqual(['Inpatient interim bill: summary'])

    await click(tick(root, 'Pharmacy bills'))
    expect(['P00041', 'P00045'].map((bill) => tick(root, bill).checked)).toEqual([true, true])
    await click(tick(root, 'P00041'))
    expect(address).toBe('/ipd/5/print?show=summary%2Cpharmacy&sale=45')
    expect(titles(root)).toEqual(['Inpatient interim bill: summary', 'Pharmacy bill'])
    expect(sheets(root)[1].textContent).toContain('P00045')

    await click(tick(root, 'Lab'))
    expect(tick(root, 'Break-up of services').checked).toBe(true)
    expect(titles(root)).toEqual(['Inpatient interim bill: summary', 'Break-up of services', 'Pharmacy bill'])
    // A kind printed alone: no band of its own, its total the bill's.
    expect(sheets(root)[1].querySelector('tr.bill-group')).toBeNull()
    expect(sheets(root)[1].querySelector('dl.totals')?.textContent).toBe('Total₹600')

    await click(tick(root, 'Break-up of services'))
    await click(tick(root, 'Break-up of services'))
    await click(tick(root, 'Each kind on a page of its own'))
    expect(address).toBe('/ipd/5/print?show=summary%2Cservices%2Cpharmacy&sale=45&apart=1')
    expect(titles(root)).toEqual([
      'Inpatient interim bill: summary',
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
    for (const label of ['Summary', 'Break-up of services', 'Pharmacy bills']) await click(tick(root, label))
    expect(sheets(root)).toEqual([])
    expect(root.querySelector('.bills-bar')?.textContent).toContain('Tick what to print.')
    expect(window.print).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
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

  it('says so when the case cannot be read', async () => {
    answers = { ...shared }
    const root = await open('/ipd/5/print')
    expect(root.textContent).toBe('The bill could not be opened. Close this tab and open it again from the case.')
  })
})
