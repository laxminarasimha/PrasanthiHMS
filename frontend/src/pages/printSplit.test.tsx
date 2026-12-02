import { act, cleanup, render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api'
import { ClinicFooter, ClinicHeader } from '../components/ClinicHeader'
import { keepPrintPrefsFresh } from '../printPaper'
import type { Admission, DischargeSummary, FormRecord, LabOrder, LabOrderItem, LabSettings } from '../types'
import { DocumentPrint } from './DocumentPrint'
import { FormPrint } from './FormPrint'
import { LabReportPrint } from './LabReportPrint'
import { IpdChartPrint } from './ipd/IpdChartPrint'
import { IpdPrint } from './ipd/IpdPrint'
import { IpdSummaryPrint } from './ipd/IpdSummaryPrint'

/*
 * The single prints as they are, before they are split into a body (shared with the case-sheet print) and a page
 * around it. Each case keeps what the page shows, its outer classes, when the print dialog opens and a fingerprint of
 * its whole markup. The split must leave every one of them as it is; a deliberate change to a print changes its
 * fingerprint here, in the same commit, with a word on why.
 */

let answers: Record<string, unknown> = {}
const get = vi.fn((url: string) => (url in answers ? Promise.resolve({ data: answers[url] }) : Promise.reject(Object.assign(new Error(`No answer for ${url}`), { response: { status: 404 } }))))
vi.mock('../api', () => ({
  api: { get: (url: string) => get(url), post: () => Promise.resolve({ data: null }) },
  fieldErrors: () => ({}),
}))

/** A short fingerprint of a page's whole markup. */
function fingerprint(html: string) {
  let hash = 0x811c9dc5
  for (let i = 0; i < html.length; i++) {
    hash ^= html.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

const clinic = { name: 'Sample Hospital', tagline: 'Sample tagline', address: '1 Sample Road, Sampletown', phone: '0000 111111', phone_alt: null, email: 'desk@sample.test', footer: 'Sample footer line', gstin: '00SAMPLE0000Z0', logo: null, letterhead_header: null, letterhead_footer: null }
const plainPaper = { print_on_letterhead: false, letterhead_top_mm: 40, letterhead_bottom_mm: 20, bill_heading: 'side', bill_heading_size: 'small', bill_logo_size: 'medium', ipd_print_medicines: true, bill_paper_size: 'a4', print_gstin: true }

const doctor = { id: 2, name: 'Dr Sample Rao', department: 'General Medicine', signature_text: 'Dr Sample Rao, MD' }
const patient = { id: 3, uhid: 'PH00012', title: 'Mr', name: 'Sample Ravi Kumar', gender: 'male', age: 45, age_label: '45y', mobile: '9000000001', address: '12 Sample Street', city: 'Sampletown', blood_group: 'B+' }
const admission = (over: Partial<Admission> = {}): Admission => ({
  id: 5,
  ipd_no: 'IP00005',
  status: 'admitted',
  admitted_at: '2026-11-24 09:00',
  discharged_at: null,
  reason: 'Fever',
  attendant_name: 'Sample Attendant',
  attendant_phone: '9000000002',
  discharge_summary: null,
  bill_approved_at: null,
  total: 4600,
  discount: 100,
  net: 4500,
  paid: 1000,
  due: 3500,
  patient,
  doctor,
  bed: { id: 1, ward: 'General Ward', bed_no: '3', daily_charge: 1500 },
  ...over,
})

describe('the discharge summary print', () => {
  const summary = (over: Partial<DischargeSummary> = {}): DischargeSummary => ({
    id: 3,
    diagnosis: 'Sample fever',
    complaints: 'Fever for three days',
    course: 'Settled with fluids',
    condition_at_discharge: 'Stable',
    medicines: [{ medicine: 'Sample Paracetamol 500', dose: '1 tab', frequency: 'TDS', timing: 'After food', duration: '5 days', instructions: 'Only for fever' }],
    advice: 'Rest and plenty of fluids',
    tests_requested: 'Sample blood count before the review',
    follow_up_on: '2026-12-05',
    approved_at: '2026-11-28 11:00',
    approver: { id: 2, name: 'Dr Sample Rao', signature_text: 'Dr Sample Rao, MD' },
    ...over,
  })
  const discharged = admission({ status: 'discharged', discharged_at: '2026-11-28 11:30' })

  it('prints an approved summary with the approver’s signature, 800 ms after it arrives', async () => {
    answers = { ...shared, '/ipd/admissions/5': discharged, '/ipd/admissions/5/summary': summary(), '/users/2/signature': new Blob(['sample']) }
    const page = await open('/ipd/5/summary/print', '/ipd/:id/summary/print', <IpdSummaryPrint />)
    await printsAfter(800)
    expect(page.outer()).toBe('receipt prescription')
    page.shows('Discharge summary', 'Mr Sample Ravi Kumar', '45y / M · Patient ID: PH00012', 'IPD no: IP00005', 'Doctor: Dr Sample Rao', 'Discharged: 28 Nov 2026 11:30 AM', 'Final diagnosis', 'Sample fever', 'Presenting complaints', 'Sample Paracetamol 500', 'Only for fever', 'Advice on discharge', 'Tests requested', 'Review on', '05 Dec 2026', 'Dr Sample Rao, MD', 'Sample footer line')
    expect(page.root.querySelector('h2')?.textContent).toBe('Discharge summary')
    expect(page.root.querySelector('.signature img')?.getAttribute('src')).toBe('blob:sample')
    expect(page.print()).toBe('d989bcfe')
  })

  it('marks a draft as not yet approved and signs it as the case doctor', async () => {
    answers = { ...shared, '/ipd/admissions/5': discharged, '/ipd/admissions/5/summary': summary({ approved_at: null, approver: null }) }
    const page = await open('/ipd/5/summary/print', '/ipd/:id/summary/print', <IpdSummaryPrint />)
    await printsAfter(800)
    expect(page.root.querySelector('h2')?.textContent).toBe('Discharge summary (draft, not yet approved)')
    expect(page.root.querySelector('.signature')?.textContent).toBe('Dr Sample Rao, MD')
    expect(page.print()).toBe('b9eba9f7')
  })

  it('says so when no summary is written yet (the print dialog still opens, as it always has)', async () => {
    answers = { ...shared, '/ipd/admissions/5': discharged, '/ipd/admissions/5/summary': summary({ id: null }) }
    const page = await open('/ipd/5/summary/print', '/ipd/:id/summary/print', <IpdSummaryPrint />)
    await printsAfter(800)
    expect(page.root.textContent).toBe('The discharge summary has not been written yet.')
  })
})

describe('the inpatient chart print', () => {
  const who = { name: 'Sample Nurse' }
  const chart = {
    vitals: [
      { id: 2, recorded_at: '2026-11-25 08:00', temperature_f: 99.1, pulse: 88, bp_systolic: 122, bp_diastolic: 80, resp_rate: 18, spo2: 98, blood_sugar: 140, pain_score: 2, notes: 'Comfortable', recorder: who },
      { id: 1, recorded_at: '2026-11-24 10:00', temperature_f: 101.2, pulse: 104, bp_systolic: null, bp_diastolic: null, resp_rate: null, spo2: 96, blood_sugar: null, pain_score: null, notes: null, recorder: who },
    ],
    orders: [
      { id: 8, kind: 'medicine', title: 'Sample Ceftriaxone 1 g', dose: '1 g', route: 'IV', frequency: 'BD', instructions: null, started_at: '2026-11-24 10:30', stopped_at: null, orderer: { name: 'Dr Sample Rao' }, stopper: null, doses: [{ id: 31, given_at: '2026-11-25 08:30', status: 'given', remarks: null, giver: who }, { id: 30, given_at: '2026-11-24 20:30', status: 'held', remarks: 'Sample reason', giver: who }] },
      { id: 7, kind: 'nursing', title: 'Sponging', dose: null, route: null, frequency: 'SOS', instructions: 'When above 101 °F', started_at: '2026-11-24 09:30', stopped_at: '2026-11-25 09:00', orderer: { name: 'Dr Sample Rao' }, stopper: { name: 'Dr Sample Rao' }, doses: [] },
    ],
    fluids: [
      { id: 41, recorded_at: '2026-11-25 07:00', direction: 'out', kind: 'Urine', amount_ml: 400, notes: null, recorder: who },
      { id: 40, recorded_at: '2026-11-24 14:00', direction: 'in', kind: 'IV fluid', amount_ml: 500, notes: 'Sample saline', recorder: who },
    ],
    fluid_days: [
      { date: '2026-11-25', in: 0, out: 400, balance: -400 },
      { date: '2026-11-24', in: 500, out: 0, balance: 500 },
    ],
  }

  it('prints observations, orders with their doses and fluids, oldest first, 700 ms after they arrive', async () => {
    answers = { ...shared, '/ipd/admissions/5': admission(), '/ipd/admissions/5/chart': chart }
    const page = await open('/ipd/5/chart/print', '/ipd/:id/chart/print', <IpdChartPrint />)
    await printsAfter(700)
    expect(page.outer()).toBe('receipt prescription chart-print')
    page.shows('Inpatient chart', 'Admitted: 24 Nov 2026 9:00 AM', 'Still admitted · General Ward · Bed 3', 'Observations', '122/80', 'Comfortable', 'Orders and medicines given', 'Sample Ceftriaxone 1 g', '1 g · IV · BD', 'Ordered 24 Nov 2026 10:30 AM by Dr Sample Rao', '; stopped 25 Nov 2026 9:00 AM by Dr Sample Rao', 'Held', 'Sample reason', 'Intake and output', 'Sample saline', '-400', '+500')
    const times = [...page.root.querySelectorAll('section:first-of-type tbody tr td:first-child')].map((td) => td.textContent)
    expect(times).toEqual(['24 Nov 2026 10:00 AM', '25 Nov 2026 8:00 AM'])
    expect(page.print()).toBe('f8b1d15e')
  })

  it('names the room with the bed where the hospital numbers rooms', async () => {
    answers = { ...shared, '/ipd/admissions/5': admission({ bed: { id: 1, ward: 'General Ward', room: '12', bed_no: '3' } }), '/ipd/admissions/5/chart': chart }
    const page = await open('/ipd/5/chart/print', '/ipd/:id/chart/print', <IpdChartPrint />)
    await printsAfter(700)
    page.shows('Still admitted · General Ward · Room 12 · Bed 3')
  })

  it('names the doctor a telephone order came from, who took it down and whether it is confirmed, and the amount given of a dose decided at each time', async () => {
    const phoned = {
      id: 9,
      kind: 'medicine',
      title: 'Inj Sample Insulin',
      dose: null,
      route: 'SC',
      frequency: 'TDS',
      instructions: 'Sample sliding scale',
      started_at: '2026-11-25 21:40',
      stopped_at: null,
      orderer: who,
      stopper: null,
      slots: ['06:00', '14:00', '22:00'],
      prn: null,
      stat: null,
      planned_stop_on: null,
      dose_each_time: true,
      telephone_doctor_id: 2,
      telephone_doctor: { name: 'Dr Sample Rao' },
      confirmed_at: null,
      confirmed_by: null,
      confirmer: null,
      doses: [{ id: 33, given_at: '2026-11-25 22:05', status: 'given', remarks: null, giver: who, slot: '22:00', slot_on: '2026-11-25', dose_given: '8 units' }],
    }
    const confirmed = { ...phoned, id: 10, title: 'Inj Sample Ondansetron', dose: '4 mg', route: 'IV', frequency: 'STAT', instructions: null, slots: [], stat: true, dose_each_time: false, started_at: '2026-11-25 21:45', confirmed_at: '2026-11-26 09:00', confirmed_by: 2, confirmer: { name: 'Dr Sample Rao' }, doses: [] }
    answers = { ...shared, '/ipd/admissions/5': admission(), '/ipd/admissions/5/chart': { ...chart, orders: [phoned, confirmed, ...chart.orders] } }
    const page = await open('/ipd/5/chart/print', '/ipd/:id/chart/print', <IpdChartPrint />)
    await printsAfter(700)
    // The nurse who took a telephone order down is never printed as the one who ordered it; the older orders keep their words.
    expect([...page.root.querySelectorAll('.print-order small')].map((line) => line.textContent)).toEqual([
      'Ordered 24 Nov 2026 9:30 AM by Dr Sample Rao; stopped 25 Nov 2026 9:00 AM by Dr Sample Rao',
      'Ordered 24 Nov 2026 10:30 AM by Dr Sample Rao',
      'T.O. from Dr Sample Rao, 25 Nov 2026 9:40 PM (taken by Sample Nurse; not yet confirmed)',
      'T.O. from Dr Sample Rao, 25 Nov 2026 9:45 PM (taken by Sample Nurse; confirmed by Dr Sample Rao 26 Nov 2026 9:00 AM)',
    ])
    // The amount sits with the word in the dose's own row: no column is added.
    const insulin = [...page.root.querySelectorAll('.print-order')][2]
    expect([...insulin.querySelectorAll('tbody tr td')].map((td) => td.textContent)).toEqual(['25 Nov 2026 10:05 PM', 'Given · 8 units', '', 'Sample Nurse'])
    // A fixture of its own for the telephone order and the amount given (case sheet stage 2): the first fixture's
    // fingerprint above is unchanged, since a chart without them prints exactly as before.
    expect(page.print()).toBe('03587d78')
  })

  it('says who it is for when the chart cannot be read', async () => {
    answers = { ...shared, '/ipd/admissions/5': admission() }
    const page = await open('/ipd/5/chart/print', '/ipd/:id/chart/print', <IpdChartPrint />)
    await neverPrints()
    expect(page.root.textContent).toBe('The chart could not be opened. It is for doctors and nurses.')
  })
})

describe('the certificate and letter print', () => {
  const certificate = {
    id: 7,
    kind: 'medical',
    doc_no: 'MC00007',
    title: 'Medical certificate',
    addressed_to: 'Whom it may concern',
    body: 'This is to certify that Mr Sample Ravi Kumar was under treatment here.\nHe may rest for a week.',
    issued_on: '2026-11-26',
    cancelled_at: null,
    cancel_reason: null,
    doctor,
    patient: { uhid: 'PH00012', name: 'Sample Ravi Kumar', title: 'Mr', gender: 'male', age_label: '45y', mobile: '9000000001', address: '12 Sample Street', city: 'Sampletown' },
  }

  it('prints the letter with the doctor’s signature and seal, 800 ms after it arrives', async () => {
    answers = { ...shared, '/documents/7': certificate, '/users/2/signature': new Blob(['sample']), '/users/2/seal': new Blob(['sample']) }
    const page = await open('/documents/7/print', '/documents/:id/print', <DocumentPrint />)
    await printsAfter(800)
    expect(page.outer()).toBe('receipt prescription letter ')
    page.shows('Medical certificate', 'To: Whom it may concern', 'Patient: Mr Sample Ravi Kumar', '45y / M · Patient ID: PH00012', 'No: MC00007', 'Date: 26 Nov 2026', 'He may rest for a week.')
    expect(page.root.querySelectorAll('.signature img')).toHaveLength(2)
    expect(page.root.querySelector('.signature img.seal')).toBeTruthy()
    expect(page.print()).toBe('c4fb17f8')
  })

  it('names the doctor and department where there is no seal', async () => {
    answers = { ...shared, '/documents/7': certificate }
    const page = await open('/documents/7/print', '/documents/:id/print', <DocumentPrint />)
    await printsAfter(800)
    expect(page.root.querySelector('.signature')?.textContent).toBe('Dr Sample Rao, MDGeneral Medicine')
    expect(page.print()).toBe('3aeb8843')
  })

  it('shows a cancelled paper with its reason and never sends it to the printer', async () => {
    answers = { ...shared, '/documents/7': { ...certificate, cancelled_at: '2026-11-27 10:00', cancel_reason: 'Sample wrong date' } }
    const page = await open('/documents/7/print', '/documents/:id/print', <DocumentPrint />)
    await neverPrints()
    expect(page.outer()).toBe('receipt prescription letter cancelled')
    page.shows('CANCELLED on 27 Nov 2026: Sample wrong date')
    expect(page.print()).toBe('29165c4e')
  })

  it('says so when the paper cannot be opened', async () => {
    answers = { ...shared }
    const page = await open('/documents/7/print', '/documents/:id/print', <DocumentPrint />)
    await neverPrints()
    expect(page.root.textContent).toBe('This document could not be opened.')
  })

  it('sends an admission paper to the admission pages of its stay, and never prints it alone', async () => {
    const declaration = { ...certificate, id: 12, kind: 'declaration', doc_no: 'DC00012', title: 'Declaration by patient / attendant', doctor: null, admission_id: 5 }
    answers = { ...shared, '/documents/12': declaration }
    const AdmissionPages = () => <p>Admission pages of case {useParams().id}</p>
    const { container } = render(
      <MemoryRouter initialEntries={['/documents/12/print']}>
        <Routes>
          <Route path="/documents/:id/print" element={<DocumentPrint />} />
          <Route path="/ipd/:id/admission-pages/print" element={<AdmissionPages />} />
        </Routes>
      </MemoryRouter>,
    )
    await settle()
    await neverPrints()
    expect(container.textContent).toBe('Admission pages of case 5')
  })

  // A cancelled admission paper is no longer on the admission pages of its stay, which print only the live papers.
  const cancelledPaper = (kind: 'declaration' | 'general', over: Record<string, unknown> = {}) => ({
    ...certificate,
    id: 12,
    kind,
    doc_no: kind === 'declaration' ? 'DC00012' : 'GC00012',
    title: kind === 'declaration' ? 'Declaration by patient / attendant' : 'General consent',
    addressed_to: null,
    body:
      kind === 'declaration'
        ? '[x] 1. I hold a sample health policy issued by Sample Old Insurer.\n[x] 2. I undertake to pay the bill in full if the sample TPA does not.\n[ ] 3. I am on credit with ____________.\n[ ] 4. I pay the bill myself.\n\nSample closing of the declaration.'
        : '1. Sample opening of the consent:\n a. Sample investigations.\n2. Sample rules of the hospital.\n\nSample closing of the consent.\n\nSigned by Sample Son (Son) for the patient · explained by Sample Explainer',
    issued_on: '2026-11-24',
    cancelled_at: '2026-11-25 10:00',
    cancel_reason: 'Sample wrong insurer',
    doctor: null,
    admission_id: 5,
    language: 'en',
    issuer: { id: 9, name: 'Sample Desk' },
    ...over,
  })
  /** The document print, with the admission pages it may send a paper on to. */
  async function paperPrint() {
    const AdmissionPages = () => <p>Admission pages of case {useParams().id}</p>
    const { container } = render(
      <MemoryRouter initialEntries={['/documents/12/print']}>
        <Routes>
          <Route path="/documents/:id/print" element={<DocumentPrint />} />
          <Route path="/ipd/:id/admission-pages/print" element={<AdmissionPages />} />
        </Routes>
      </MemoryRouter>,
    )
    await settle()
    return container
  }

  it('shows a cancelled admission paper for the record, with its stamp, its own words and who issued it, and never prints it', async () => {
    const post = vi.spyOn(api, 'post')
    answers = { ...shared, '/documents/12': cancelledPaper('declaration') }
    const root = await paperPrint()
    await neverPrints()
    window.dispatchEvent(new Event('beforeprint'))
    expect(root.firstElementChild?.className).toBe('receipt prescription letter cancelled')
    for (const text of ['CANCELLED on 25 Nov 2026: Sample wrong insurer', 'Declaration by patient / attendant', 'Patient: Mr Sample Ravi Kumar', 'No: DC00012', 'Date: 24 Nov 2026']) expect(root.textContent).toContain(text)
    expect(root.querySelector('.letter-body')?.textContent).toBe(cancelledPaper('declaration').body)
    // No doctor signs an admission paper: no empty signature, and no signature picture is asked for.
    expect(root.querySelector('.signature')?.textContent).toBe('Issued by Sample Desk')
    expect(get.mock.calls.filter(([url]) => url.startsWith('/users/'))).toEqual([])
    expect(post).not.toHaveBeenCalled()
    expect(fingerprint(root.innerHTML)).toBe('4ffe988f')
  })

  it('shows a cancelled general consent the same way, and leaves out who issued it when that is not known', async () => {
    answers = { ...shared, '/documents/12': cancelledPaper('general', { issuer: null }) }
    const root = await paperPrint()
    await neverPrints()
    expect(root.firstElementChild?.className).toBe('receipt prescription letter cancelled')
    expect(root.textContent).toContain('No: GC00012')
    expect(root.querySelector('.letter-body')?.textContent).toContain('explained by Sample Explainer')
    expect(root.querySelector('.signature')).toBeNull()
  })
})

describe('the filled-in form print', () => {
  const record: FormRecord = {
    id: 9,
    name: 'Sample admission checklist',
    fields: [
      { id: 'h', label: 'On arrival', type: 'heading', options: null },
      { id: 'c', label: 'Complaint', type: 'text', options: null },
      { id: 'k', label: 'Consent read out', type: 'checkbox', options: null },
      { id: 'n', label: 'Belongings listed', type: 'checkbox', options: null },
      { id: 'd', label: 'Next review', type: 'date', options: null },
      { id: 's', label: 'Signature of nurse', type: 'signature', options: null },
    ],
    values: { c: 'Sample fever', k: true, d: '2026-11-30' },
    created_at: '2026-11-24 09:40',
    patient: { id: 3, uhid: 'PH00012', name: 'Sample Ravi Kumar', title: 'Mr', gender: 'male', age_label: '45y' },
    admission: { id: 5, ipd_no: 'IP00005', doctor: { id: 2, name: 'Dr Sample Rao' } },
  }

  it('prints every answer and a line for each signature, 500 ms after it arrives', async () => {
    answers = { ...shared, '/forms/9': record }
    const page = await open('/forms/9/print', '/forms/:id/print', <FormPrint />)
    await printsAfter(500)
    expect(page.outer()).toBe('receipt prescription')
    page.shows('Sample admission checklist', 'IPD no: IP00005', 'Doctor: Dr Sample Rao', 'Date: 24 Nov 2026', 'On arrival', 'Complaint: Sample fever', 'Consent read out: Yes', 'Belongings listed: No', 'Next review: 30 Nov 2026', 'Signature of nurse')
    expect(page.root.querySelectorAll('.lab-signatures .sign-line')).toHaveLength(1)
    expect(page.print()).toBe('5f8c3d2a')
  })
})

describe('the lab report print', () => {
  const approver = { id: 7, name: 'Dr Sample Pathologist', signature_text: 'Dr Sample Pathologist, MD' }
  const reporter = { id: 6, name: 'Sample Technician', signature_text: null }
  const item = (over: Partial<LabOrderItem>): LabOrderItem => ({
    id: 21,
    test_name: 'Complete blood picture',
    department: 'Haematology',
    sample_type: 'Blood',
    price: 300,
    remarks: null,
    kind: 'values',
    package_name: null,
    report_text: null,
    stage: 'approved',
    collected_at: '2026-11-25 08:10',
    reported_at: '2026-11-25 10:00',
    approved_at: '2026-11-25 10:30',
    reporter,
    approver,
    results: [
      { id: 1, parameter: 'Haemoglobin', is_heading: false, unit: 'g/dL', reference_range: '13 - 17', method: 'Sample method', value: '11.2', flag: 'low' },
      { id: 2, parameter: 'Differential count', is_heading: true, unit: null, reference_range: null, method: null, value: null, flag: null },
      { id: 3, parameter: 'Neutrophils', is_heading: false, unit: '%', reference_range: '40 - 75', method: null, value: '62', flag: null },
    ],
    ...over,
  })
  const sugar = item({ id: 22, test_name: 'Blood sugar (fasting)', department: 'Biochemistry', sample_type: 'Plasma', results: [{ id: 4, parameter: 'Glucose, fasting', is_heading: false, unit: 'mg/dL', reference_range: '70 - 100', method: null, value: '98', flag: null }] })
  const culture = item({ id: 23, test_name: 'Urine culture', department: 'Microbiology', sample_type: 'Urine', kind: 'text', stage: 'collected', reported_at: null, approved_at: null, reporter: null, approver: null, results: [] })
  const lipids = item({ id: 24, test_name: 'Lipid profile', department: 'Biochemistry', remarks: 'Sample fasting sample', collected_at: '2026-11-25 08:15', results: [{ id: 5, parameter: 'Total cholesterol', is_heading: false, unit: 'mg/dL', reference_range: 'Below 200', method: null, value: '232', flag: 'high' }] })
  const order = (over: Partial<LabOrder> = {}): LabOrder => ({
    id: 11,
    order_no: 'LB00011',
    status: 'partial',
    ordered_at: '2026-11-25 08:00',
    referred_by: 'Dr Sample Rao',
    patient: { id: 3, uhid: 'PH00012', name: 'Sample Ravi Kumar', title: 'Mr', gender: 'male', age: 45, age_label: '45y', mobile: '9000000001' },
    items: [item({}), sugar, culture],
    bill: { id: 4, bill_no: 'B00004', total: 600, paid: 600, due: 0 },
    ...over,
  })
  const settings = (over: Partial<LabSettings> = {}): LabSettings => ({
    lab_name: 'Sample Laboratory',
    lab_address: '1 Sample Road',
    technician_1: 'Sample Technician',
    technician_2: null,
    letterhead_top_mm: 35,
    letterhead_bottom_mm: 15,
    each_test_on_new_page: false,
    allow_print_without_payment: false,
    print_sample_date: true,
    print_approved_date: true,
    approval_required: true,
    tabular_print: false,
    departments: ['Haematology', 'Biochemistry', 'Microbiology'],
    group_by_department: true,
    department_on_new_page: false,
    print_method: true,
    print_end_mark: true,
    print_template_version: false,
    print_outside_lab: false,
    label_width_mm: 50,
    label_height_mm: 25,
    label_barcode: false,
    report_note: 'Sample note at the foot',
    technician_1_signature: null,
    technician_2_signature: null,
    ...over,
  })
  const lab = (extra: Record<string, unknown> = {}, labSettings = settings()) => ({ ...shared, '/lab/settings': labSettings, '/lab/orders/11': order(), '/users/7/signature': new Blob(['sample']), ...extra })
  const report = (query = '') => open(`/lab/orders/11/print${query}`, '/lab/orders/:id/print', <LabReportPrint />)

  it('prints the approved tests by department, with what is still pending, 800 ms after they arrive', async () => {
    answers = lab()
    const page = await report()
    await printsAfter(800)
    expect(page.outer()).toBe('receipt prescription lab-report to-foot')
    page.shows('Sample Laboratory', 'Laboratory report', 'Mr Sample Ravi Kumar', 'LB00011', '45y / Male', 'Dr Sample Rao', 'Haematology', 'Haemoglobin', 'Sample method', '11.2▼ L', 'Differential count', 'Biochemistry', 'Glucose, fasting', '1 test in this order is still pending and will follow.', 'Results outside the reference interval are in bold red', 'End of report', 'Sample note at the foot', 'Sample Technician', 'Dr Sample Pathologist, MD', 'Approved by')
    expect(page.root.textContent).not.toContain('Urine culture')
    expect(page.root.querySelector('.lab-signatures .right img')?.getAttribute('src')).toBe('blob:sample')
    expect(page.print()).toBe('28a4e465')
  })

  it('leaves room for the lab’s letterhead with ?letterhead=1', async () => {
    answers = lab()
    const page = await report('?letterhead=1')
    await printsAfter(800)
    expect(page.root.querySelector('style')?.textContent).toBe('@media print { @page { size: A4; margin: 35mm 12mm 15mm; } }')
    page.shows('Space left for the letterhead (35 mm)')
    expect(page.root.querySelector('h2.lab-title')?.textContent).toBe('Laboratory report')
    expect(page.root.querySelector('header')).toBeNull()
    expect(page.root.textContent).not.toContain('Sample footer line')
    expect(page.print()).toBe('d63e43a8')
  })

  it('puts everything in one table with ?tabular=1', async () => {
    answers = lab()
    const page = await report('?tabular=1')
    await printsAfter(800)
    expect(page.root.querySelectorAll('table.lab-values')).toHaveLength(1)
    expect([...page.root.querySelectorAll('tr.lab-dept-row')].map((tr) => tr.textContent)).toEqual(['Haematology', 'Biochemistry'])
    expect(page.print()).toBe('31bbc205')
  })

  it('prints only the tests named with ?items=', async () => {
    answers = lab()
    const page = await report('?items=22')
    await printsAfter(800)
    page.shows('Glucose, fasting', '1 test in this order is still pending')
    expect(page.root.textContent).not.toContain('Haemoglobin')
    expect(page.print()).toBe('a6eb4ab5')
  })

  it('prints the same patient’s other orders as one report with ?with=', async () => {
    answers = lab({ '/lab/orders/12': order({ id: 12, order_no: 'LB00012', ordered_at: '2026-11-25 08:05', referred_by: 'Dr Sample Other', items: [lipids] }) })
    const page = await report('?with=12')
    await printsAfter(800)
    page.shows('LB00011, LB00012', 'Dr Sample Rao, Dr Sample Other', 'Total cholesterol', '232▲ H', 'Comment: Sample fasting sample', '1 test of these orders is still pending and will follow.')
    expect(page.print()).toBe('3cf6fdc8')
  })

  it('starts each department on a new page, saying again whose report it is', async () => {
    answers = lab({}, settings({ department_on_new_page: true }))
    const page = await report()
    await printsAfter(800)
    expect([...page.root.querySelectorAll('section')].map((s) => s.className)).toEqual(['', 'new-page'])
    expect(page.root.querySelectorAll('.lab-patient')).toHaveLength(2)
    expect(page.print()).toBe('b76da1c9')
  })

  it('waits for the bill to be paid', async () => {
    answers = lab({ '/lab/orders/11': order({ bill: { id: 4, bill_no: 'B00004', total: 600, paid: 100, due: 500 } }) })
    const page = await report()
    await neverPrints()
    expect(page.root.textContent).toBe('The bill for this order has to be paid before the report can be printed.')
  })

  it('names the orders whose bills are unpaid when several are printed as one', async () => {
    answers = lab({ '/lab/orders/12': order({ id: 12, order_no: 'LB00012', items: [lipids], bill: { id: 5, bill_no: 'B00005', total: 400, paid: 0, due: 400 } }) })
    const page = await report('?with=12')
    await neverPrints()
    expect(page.root.textContent).toBe('The bill for LB00012 has to be paid before these reports can be printed.')
  })

  it('says so when nothing is approved yet, or reported yet where approval is not needed', async () => {
    const waiting = order({ items: [item({ approved_at: null, approver: null, stage: 'reported' }), culture] })
    answers = lab({ '/lab/orders/11': waiting })
    const approved = await report()
    await neverPrints()
    expect(approved.root.textContent).toBe('No test here has been approved yet.')
    cleanup()

    answers = lab({ '/lab/orders/11': order({ items: [culture] }) }, settings({ approval_required: false }))
    const reported = await report()
    await neverPrints()
    expect(reported.root.textContent).toBe('No test here has been marked as reported yet.')
  })

  it('refuses to put two patients on one report (the print dialog still opens over the message, as it always has)', async () => {
    answers = lab({ '/lab/orders/13': order({ id: 13, order_no: 'LB00013', patient: { ...order().patient, id: 99, name: 'Sample Other Patient' }, items: [lipids] }) })
    const page = await report('?with=13')
    await printsAfter(800)
    expect(page.root.textContent).toBe('These orders belong to different patients, so they cannot be printed as one report.')
  })
})

describe('the inpatient bill print', () => {
  const billed = admission({
    payer: { id: 8, name: 'Sample Company' },
    gst_no: '00PATIENT000Z0',
    charges: [
      { id: 51, description: 'Bed charge, day 1 (General Ward · Bed 3)', category: 'Bed', charged_on: '2026-11-24', quantity: 1, unit_price: 1500, discount: 0, amount: 1500, remarks: null, admission_bill_id: null },
      { id: 52, description: 'Pharmacy bill PB00031', category: 'Pharmacy', charged_on: '2026-11-25', quantity: 1, unit_price: 3100, discount: 100, amount: 3000, remarks: null, admission_bill_id: null, medicines: [{ name: 'Sample Ceftriaxone 1 g', batch: 'S1', quantity: 2, returned: 0, rate: 1550, amount: 3100 }] },
    ],
    payments: [{ id: 61, type: 'advance', amount: 1000, mode: 'cash', reference: null, created_at: '2026-11-24T04:00:00Z', receiver: null }],
  })

  it('prints the interim bill with the bed, on plain paper, 300 ms after it arrives', async () => {
    answers = { ...shared, '/ipd/admissions/5': billed }
    const page = await open('/ipd/5/print', '/ipd/:id/print', <IpdPrint />)
    await printsAfter(300)
    expect(page.outer()).toBe('receipt prescription')
    page.shows('Inpatient interim bill', 'Patient\'s GSTIN: 00PATIENT000Z0', 'Bill to: Sample Company', 'General Ward · Bed 3', 'Hospital GSTIN: 00SAMPLE0000Z0', 'Sample Ceftriaxone 1 g', 'Advance ₹1,000 by Cash', 'Bill total', 'Due', 'Sample footer line')
    // Changed on purpose: the money at the foot is the shared bill summary now (Charges, Discount, Bill total,
    // Paid, Due), read the same as the front desk's and the pharmacy's bills.
    expect(page.print()).toBe('3f771108')
  })

  it('leaves room for the hospital’s letterhead when bills go on it', async () => {
    answers = { ...shared, '/billing-preferences': { ...plainPaper, print_on_letterhead: true }, '/ipd/admissions/5': billed }
    const page = await open('/ipd/5/print', '/ipd/:id/print', <IpdPrint />)
    await printsAfter(300)
    expect(page.root.querySelector('style')?.textContent).toBe('@media print { @page { margin: 40mm 12mm 20mm; } }')
    page.shows('Space left for the letterhead (40 mm)')
    expect(page.root.querySelector('header')?.className).toBe('on-letterhead')
    // Changed on purpose, as above: the shared bill summary at the foot.
    expect(page.print()).toBe('b743a659')
  })

  it('names the room with the bed where the hospital numbers rooms', async () => {
    answers = { ...shared, '/ipd/admissions/5': { ...billed, bed: { id: 1, ward: 'General Ward', room: '12', bed_no: '3' } } }
    const page = await open('/ipd/5/print', '/ipd/:id/print', <IpdPrint />)
    await printsAfter(300)
    expect(page.root.querySelector('.receipt-meta .right')?.textContent).toContain('Still admittedGeneral Ward · Room 12 · Bed 3')
  })
})

describe('a print of many sheets', () => {
  it('asks once for the hospital’s details and print preferences while that answer is on its way, and afresh after', async () => {
    answers = { ...shared }
    const sheets = render(
      <>
        {[1, 2, 3].map((n) => (
          <ClinicHeader key={n}>
            <h2>Sheet {n}</h2>
          </ClinicHeader>
        ))}
        <ClinicFooter />
      </>,
    )
    await settle()
    expect(get.mock.calls.filter(([url]) => url === '/clinic')).toHaveLength(1)
    expect(get.mock.calls.filter(([url]) => url === '/billing-preferences')).toHaveLength(1)
    expect(sheets.container.querySelectorAll('h1')).toHaveLength(3)
    expect(sheets.container.textContent).toContain('Sample footer line')

    await Promise.all([keepPrintPrefsFresh(), keepPrintPrefsFresh()])
    expect(get.mock.calls.filter(([url]) => url === '/billing-preferences')).toHaveLength(2)
  })
})

const shared = { '/clinic': clinic, '/billing-preferences': plainPaper }

beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: () => 'blob:sample' })
})

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
  vi.spyOn(window, 'print').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockClear()
})

/** Lets every answer arrive and every page settle, without moving the clock on. */
async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }
}

async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** The print dialog opens once, exactly `ms` after the page has what it needs, and never again. */
async function printsAfter(ms: number) {
  await wait(ms - 1)
  expect(window.print).not.toHaveBeenCalled()
  await wait(1)
  expect(window.print).toHaveBeenCalledTimes(1)
  await wait(5000)
  await settle()
  expect(window.print).toHaveBeenCalledTimes(1)
}

async function neverPrints() {
  await wait(5000)
  await settle()
  expect(window.print).not.toHaveBeenCalled()
}

async function open(path: string, route: string, element: ReactElement) {
  const { container } = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={route} element={element} />
      </Routes>
    </MemoryRouter>,
  )
  await settle()
  return {
    root: container,
    outer: () => container.firstElementChild?.className,
    shows: (...texts: string[]) => texts.forEach((text) => expect(container.textContent).toContain(text)),
    print: () => fingerprint(container.innerHTML),
  }
}
