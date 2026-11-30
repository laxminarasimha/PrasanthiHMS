import type { Page } from '@playwright/test'

/**
 * Made-up answers for the screens the visual tests open, so every run draws the same thing on any computer and no
 * server or database is needed. All names are samples. Anything not listed here answers with an empty list.
 */
export const TODAY = '2026-11-30'

const user = {
  id: 1, name: 'Sample Admin', email: 'admin@example.test', role: 'admin', role_label: 'Admin', can_manage_staff: true, can_consult: true,
  can_view_clinical: true, can_run_lab: true, can_approve_lab: true, can_run_pharmacy: true, can_view_pharmacy: true, can_manage_setup: true,
  can_set_prices: true, can_export: true, abilities: {}, can_front_desk: true, can_file_past_records: true, can_ipd: true,
  can_chart_ipd: true, can_view_reports: true, can_approve_ipd: true, can_delete_bills: true, can_audit_pharmacy: true, can_change_price: true,
  can_record_expenses: true, backup_alert: null, notices: [], branch: null,
}

const doctors = [
  { id: 2, name: 'Dr Sample Rao' },
  { id: 3, name: 'Dr Sample Iyer' },
]
const patient = (id: number, name: string, gender: 'male' | 'female', age: number) => ({
  id, uhid: `20261100${String(id).padStart(2, '0')}`, name, gender, age, age_label: `${age}y`, title: null, mobile: `90000000${String(id).padStart(2, '0')}`,
})
const people = [
  patient(1, 'Sample Lakshmi Devi', 'female', 56),
  patient(2, 'Sample Venkata Ramana Murthy', 'male', 71),
  patient(3, 'Sample Child Tester', 'female', 6),
  patient(4, 'Sample Walk In', 'male', 38),
]

const appointments = [
  {
    id: 11, scheduled_at: `${TODAY} 10:00`, duration_minutes: 15, status: 'ongoing', token_no: 1, arrived_at: `${TODAY} 09:52`, notes: null, booked_via: null,
    patient: people[0], doctor: doctors[0], service: { id: 1, name: 'Consultation' },
    consultation: { id: 21, completed_at: null, tests_advised: null, follow_up_on: null, refer_to: null, medicines_count: 0 },
    bills: [{ id: 31, bill_no: 'B000031', kind: 'appointment', total: 500, paid: 500, due: 0, moved_to_ipd: null, lab_order: null }],
  },
  {
    id: 12, scheduled_at: `${TODAY} 10:15`, duration_minutes: 15, status: 'arrived', token_no: 2, arrived_at: `${TODAY} 10:05`, notes: null, booked_via: 'app',
    patient: people[1], doctor: doctors[0], service: { id: 1, name: 'Consultation' }, consultation: null,
    bills: [{ id: 32, bill_no: 'B000032', kind: 'appointment', total: 500, paid: 0, due: 500, moved_to_ipd: null, lab_order: null }],
  },
  {
    id: 13, scheduled_at: `${TODAY} 11:30`, duration_minutes: 15, status: 'booked', token_no: 3, arrived_at: null, notes: null, booked_via: null,
    patient: people[2], doctor: doctors[1], service: { id: 2, name: 'Follow-up visit' }, consultation: null, bills: [],
  },
]

const queue = appointments.map((a) => ({
  id: a.id, scheduled_at: a.scheduled_at, booked_via: a.booked_via, arrived_at: a.arrived_at, status: a.status, is_follow_up: a.id === 13,
  patient: { ...a.patient, blood_group: null, allergies: null }, doctor: a.doctor, service: a.service,
  consultation: a.consultation ? { id: a.consultation.id, completed_at: null } : null, token_no: a.token_no, vitals_ready: a.id === 12,
  visits: a.id === 11 ? 4 : 0, last_visit: a.id === 11 ? '2026-11-02' : null,
}))

const labItem = (id: number, name: string, stage: string) => ({
  id, test_name: name, department: 'Biochemistry', sample_type: 'Blood', price: 300, remarks: null, kind: 'values', package_name: null, report_text: null,
  stage, collected_at: stage === 'booked' ? null : `${TODAY} 10:20`, reported_at: null, approved_at: null,
})
const labOrders = [
  {
    id: 41, order_no: 'L000041', status: 'pending', ordered_at: `${TODAY} 10:10`, referred_by: 'Dr Sample Rao', patient: people[0],
    items: [labItem(51, 'Complete Blood Picture', 'booked'), labItem(52, 'Fasting Blood Sugar', 'booked'), labItem(53, 'Thyroid Profile (T3, T4, TSH)', 'booked')],
    bill: { id: 33, bill_no: 'B000033', total: 900, paid: 900, due: 0 },
  },
  {
    id: 42, order_no: 'L000042', status: 'partial', ordered_at: `${TODAY} 09:40`, referred_by: null, patient: people[3],
    items: [labItem(54, 'Lipid Profile', 'collected')], bill: { id: 34, bill_no: 'B000034', total: 300, paid: 0, due: 300 },
  },
]

const medicines = ['Paracetamol 650mg Tablet', 'Amoxicillin and Potassium Clavulanate 625mg Tablet', 'Pantoprazole 40mg Tablet', 'Cetirizine 10mg Tablet', 'Ondansetron 4mg Injection', 'Metformin 500mg Sustained Release Tablet', 'Normal Saline 500ml IV Fluid', 'Azithromycin 500mg Tablet']
const stock = Array.from({ length: 24 }, (_, i) => {
  const name = medicines[i % medicines.length]
  return {
    id: 100 + i, medicine_id: 200 + (i % medicines.length), batch_no: `SMP${String(1000 + i)}`, expiry: i % 7 === 0 ? '2027-01-31' : '2028-06-30',
    units_per_pack: 10, packs: 10, free_packs: 0, pack_price: 45 + i, pack_mrp: 60 + i, unit_mrp: 6 + i / 10, discount_percent: 0, gst_percent: 12,
    units_received: 100, units_in_stock: 100 - i * 3, rack_no: `R${(i % 4) + 1}`, box_no: `B${(i % 3) + 1}`,
    medicine: { id: 200 + (i % medicines.length), name, reorder_level: 40, type: 'Tablet', composition: i % 2 ? 'Sample composition 500mg' : null, manufacturer: 'Sample Pharma' },
    medicine_units: 300, invoice: i % 5 === 0 ? null : { id: 60 + i, invoice_no: `INV-${2400 + i}` },
  }
})

const answers: Record<string, unknown> = {
  '/api/me': user,
  '/api/doctors': doctors,
  '/api/appointments': { data: appointments, counts: { ongoing: 1, arrived: 1, booked: 1 } },
  '/api/doctor/queue': queue,
  '/api/lab/orders': labOrders,
  '/api/pharmacy/inventory': { counts: { zero: 3 } },
  '/api/pharmacy/stock': stock,
}

/** Signs in as the sample admin, answers the app's server calls, and fixes the clock at a morning in the clinic. */
export async function openWithFakeServer(page: Page) {
  await page.clock.setFixedTime(new Date(`${TODAY}T10:30:00+05:30`))
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() !== 'GET') return route.fulfill({ status: 403, json: { message: 'The visual tests only look.' } })
    return route.fulfill({ json: path in answers ? answers[path] : [] })
  })
  await page.addInitScript(() => localStorage.setItem('hms_token', 'visual-test'))
}
