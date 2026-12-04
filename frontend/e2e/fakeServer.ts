import type { Page } from '@playwright/test'

/**
 * Made-up answers for the screens the visual tests open, so every run draws the same thing on any computer and no
 * server or database is needed. All names are samples. Anything not listed here answers with an empty list.
 */
export const TODAY = '2026-11-30'

export const user = {
  id: 1, name: 'Sample Admin', email: 'admin@example.test', role: 'admin', role_label: 'Admin', can_manage_staff: true, can_consult: true,
  can_view_clinical: true, can_run_lab: true, can_approve_lab: true, can_run_pharmacy: true, can_view_pharmacy: true, can_manage_setup: true,
  can_set_prices: true, can_export: true, abilities: { canEnterEarlierDays: true }, can_front_desk: true, can_file_past_records: true, can_ipd: true,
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
    consultation: { id: 21, completed_at: null, tests_advised: null, follow_up_on: '2026-12-07', refer_to: null, medicines_count: 2 },
    bills: [
      { id: 31, bill_no: 'B000031', kind: 'appointment', total: 500, paid: 500, due: 0, moved_to_ipd: null, lab_order: null },
      { id: 33, bill_no: 'B000033', kind: 'lab', total: 900, paid: 0, due: 900, moved_to_ipd: null, lab_order: { id: 41, order_no: 'L000041', items: [{ id: 51 }, { id: 52 }, { id: 53 }] } },
    ],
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

/** A lab order with every test reported, as the results window and the printed report show it. Made-up. */
const val = (id: number, parameter: string, value: string, unit: string, range: string, flag: 'high' | 'low' | null = null, method: string | null = null) => ({ id, parameter, is_heading: false, unit, reference_range: range, method, value, flag, previous: null })
const head = (id: number, parameter: string) => ({ id, parameter, is_heading: true, unit: null, reference_range: null, method: null, value: null, flag: null })
const reported = (id: number, name: string, department: string, sample: string, results: unknown[], more: Record<string, unknown> = {}) => ({
  id, test_name: name, department, sample_type: sample, price: 300, remarks: null, kind: 'values', package_name: null, report_text: null, template_version: 1,
  stage: 'reported', collected_at: `${TODAY} 08:40`, reported_at: `${TODAY} 10:55`, approved_at: null, reporter: { id: 9, name: 'Sample Technician', signature_text: null }, approver: null, results, ...more,
})
export const reportedOrder = {
  id: 43, order_no: 'L000043', status: 'reported', ordered_at: `${TODAY} 08:30`, referred_by: 'Dr Sample Rao', patient: people[1],
  bill: { id: 35, bill_no: 'B000035', total: 1500, paid: 1500, due: 0 },
  items: [
    reported(61, 'Complete Blood Picture', 'Haematology', 'EDTA blood', [
      val(601, 'Haemoglobin', '10.9', 'g/dL', '13.0 - 17.0', 'low', 'Photometry'), val(602, 'Total WBC count', '7,330', 'cells/cu mm', '4,000 - 11,000'),
      head(603, 'Differential count'), val(604, 'Neutrophils', '60', '%', '40 - 75'), val(605, 'Lymphocytes', '23', '%', '20 - 40'), val(606, 'Eosinophils', '16', '%', '1 - 6', 'high'), val(607, 'Monocytes', '1', '%', '2 - 10', 'low'),
      head(608, 'Red cell indices'), val(609, 'RBC count', '4.9', 'million/cu mm', '4.5 - 5.5'), val(610, 'PCV', '33', '%', '40 - 50', 'low'), val(611, 'MCV', '67', 'fL', '83 - 101', 'low'),
      val(612, 'Platelet count', '2.4', 'lakhs/cu mm', '1.5 - 4.1'),
    ], { remarks: 'Microcytic hypochromic picture. Suggest iron studies.' }),
    reported(62, 'Fasting Blood Sugar', 'Biochemistry', 'Fluoride plasma', [val(621, 'Fasting blood sugar', '142', 'mg/dL', '70 - 100', 'high', 'GOD-POD')]),
    reported(63, 'Liver Function Test', 'Biochemistry', 'Serum', [
      val(631, 'Total bilirubin', '0.8', 'mg/dL', '0.2 - 1.2'), val(632, 'Direct bilirubin', '0.2', 'mg/dL', '0.0 - 0.3'), val(633, 'SGOT (AST)', '34', 'U/L', 'Up to 40'), val(634, 'SGPT (ALT)', '58', 'U/L', 'Up to 41', 'high'),
      val(635, 'Alkaline phosphatase', '96', 'U/L', '40 - 129'), val(636, 'Total protein', '7.1', 'g/dL', '6.4 - 8.3'), val(637, 'Albumin', '4.2', 'g/dL', '3.5 - 5.2'),
    ]),
    reported(64, 'Complete Urine Examination', 'Clinical Pathology', 'Urine', [
      head(641, 'Physical'), val(642, 'Colour', 'Pale yellow', '', 'Pale yellow'), val(643, 'Appearance', 'Clear', '', 'Clear'),
      head(644, 'Chemical'), val(645, 'Albumin', 'Nil', '', 'Nil'), val(646, 'Sugar', 'Present (+)', '', 'Nil', 'high'),
      head(647, 'Microscopy'), val(648, 'Pus cells', '2 - 3', '/HPF', '0 - 5'), val(649, 'Epithelial cells', '1 - 2', '/HPF', '0 - 5'),
    ]),
  ],
}
/** A small report of the kind given by itself: sugars, HbA1c and TSH, each with the lab's note on how to read it. */
export const sugarOrder = {
  id: 44, order_no: 'L000044', status: 'reported', ordered_at: `${TODAY} 07:50`, referred_by: 'Dr Sample Rao', patient: people[1],
  bill: { id: 36, bill_no: 'B000036', total: 900, paid: 900, due: 0 },
  items: [
    reported(71, 'Fasting Blood Sugar - FBS', 'Biochemistry', 'Fluoride plasma', [val(711, 'Fasting blood sugar', '118', 'mg/dL', '70 - 100', 'high', 'GOD-POD')], { interpretation: 'After at least 8 hours without food:\nBelow 100 mg/dL: normal\n100 – 125 mg/dL: impaired fasting glucose (prediabetes)\n126 mg/dL or above: diabetes' }),
    reported(72, 'Glycosylated Haemoglobin - HbA1c', 'Biochemistry', 'EDTA blood', [val(721, 'HbA1c', '6.1', '%', 'Below 5.7', 'high', 'HPLC'), val(722, 'Estimated average glucose', '128', 'mg/dL', '')], { interpretation: 'Below 5.7 %: normal\n5.7 – 6.4 %: prediabetes (increased risk of diabetes)\n6.5 % or above: diabetes\nHbA1c reflects the average blood sugar of the last 2 – 3 months.' }),
    reported(73, 'Thyroid Stimulating Hormone - TSH', 'Hormones', 'Serum', [val(731, 'TSH', '2.4', 'µIU/mL', '0.4 - 4.0', null, 'CLIA')], { interpretation: 'Adults: 0.4 – 4.0 µIU/mL is the usual reference interval.\nAbove the interval: suggests an underactive thyroid.\nBelow the interval: suggests an overactive thyroid.' }),
  ],
}
/** The same patient's blood picture and sugar on three days, for the results-by-date sheet. */
const onDay = (id: number, day: string, hb: string, hbFlag: 'low' | null, sugar: string, sugarFlag: 'high' | null) => ({
  id, order_no: `L0000${id}`, status: 'reported', ordered_at: `${day} 08:00`, referred_by: null, patient: people[1], bill: null,
  items: [
    { ...reported(id * 10, 'Complete Blood Picture', 'Haematology', 'EDTA blood', [val(id * 100 + 1, 'Haemoglobin', hb, 'g/dL', '13.0 - 17.0', hbFlag), val(id * 100 + 2, 'Platelet count', '2.4', 'lakhs/cu mm', '1.5 - 4.1')]), reported_at: `${day} 10:30` },
    { ...reported(id * 10 + 1, 'Fasting Blood Sugar', 'Biochemistry', 'Fluoride plasma', [val(id * 100 + 3, 'Fasting blood sugar', sugar, 'mg/dL', '70 - 100', sugarFlag)]), reported_at: `${day} 10:30` },
  ],
})
export const ordersByDate = [onDay(47, TODAY, '11.8', 'low', '104', 'high'), onDay(46, '2026-11-20', '10.9', 'low', '142', 'high'), onDay(45, '2026-11-05', '9.6', 'low', '96', null)]
/** An admin's To do: a few tasks of their own and waiting work from several parts of the hospital. Made-up. */
const waitingRows = (n: number, text: (i: number) => string, detail: string, to: string) => Array.from({ length: n }, (_, i) => ({ text: text(i + 1), detail, to }))
export const todoScreen = {
  today: TODAY, can_give: true,
  tasks: [
    { id: 1, title: 'Ring the oxygen supplier', notes: 'Two cylinders short last week', assigned_to: 1, created_by: 1, due_on: '2026-11-28', important: true, repeats: 'none', done_at: null, done_note: null },
    { id: 2, title: 'Check the crash cart', notes: null, assigned_to: 1, created_by: 1, due_on: TODAY, important: false, repeats: 'weekly', done_at: null, done_note: null },
    { id: 3, title: 'Renew the fire licence', notes: null, assigned_to: 1, created_by: 1, due_on: null, important: false, repeats: 'none', done_at: null, done_note: null },
  ],
  done: [],
  waiting: [
    { key: 'front_desk', label: 'Front desk', items: [
      { key: 'unbilled', label: 'Visits not billed', help: 'Seen today with no bill.', to: '/front-desk', urgent: false, count: 3, rows: waitingRows(3, (i) => `Sample Patient ${i}`, 'Dr Sample Rao · 10:15 AM', '/front-desk?q=2026110001') },
      { key: 'dues', label: 'Bills with money due', help: '', to: '/front-desk/bills', urgent: false, count: 2, rows: waitingRows(2, (i) => `B00002${i} · Sample Walk In`, '₹300 due', '/front-desk/bills?open=22') },
    ] },
    { key: 'lab', label: 'Lab', items: [
      { key: 'collect', label: 'Samples not collected', help: '', to: '/lab', urgent: true, count: 2, rows: waitingRows(2, (i) => `L00004${i} · Sample Lakshmi Devi`, 'Waiting 40 min', '/lab?open=41') },
      { key: 'enter', label: 'Results to enter', help: '', to: '/lab', urgent: false, count: 12, rows: waitingRows(12, (i) => `L0000${50 + i} · Sample Patient ${i}`, 'Lipid Profile', '/lab?open=42'), more: 3 },
    ] },
    { key: 'pharmacy', label: 'Pharmacy', items: [
      { key: 'expiring', label: 'Medicines expiring soon', help: 'Within 60 days.', to: '/pharmacy/inventory', urgent: false, count: 14, rows: [] },
      { key: 'invoices', label: 'Stockist bills to pay', help: '', to: '/pharmacy/purchases', urgent: false, count: 2, rows: waitingRows(2, (i) => `Sample Stockist ${i}`, '₹12,400 due', '/pharmacy/purchases?invoice=5') },
    ] },
  ],
}
export const labSettings = {
  lab_name: '', lab_address: '', technician_1: 'Sample Technician', technician_2: '', letterhead_top_mm: 40, letterhead_bottom_mm: 20, each_test_on_new_page: false, allow_print_without_payment: true,
  print_sample_date: true, print_approved_date: true, approval_required: false, tabular_print: false, departments: ['Haematology', 'Biochemistry', 'Clinical Pathology', 'Serology'], group_by_department: true,
  department_on_new_page: false, print_method: true, print_end_mark: true, print_template_version: false, print_outside_lab: true, label_width_mm: 50, label_height_mm: 25, label_barcode: true, report_note: '',
  technician_1_signature: null, technician_2_signature: null,
  critical_values: [{ name: 'Haemoglobin', match: 'haemoglobin, hemoglobin', low: 5, high: 20, unit: 'g/dL' }, { name: 'Potassium', match: 'potassium', low: 2.5, high: 6.5, unit: 'mmol/L' }],
}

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

// One patient's day and past, as the patient's window reads them (the same for whoever is opened).
export const dayBills = {
  date: TODAY, patient: people[0], total: 1400, paid: 500, due: 900, deposit_balance: 200,
  bills: [
    { id: 31, bill_no: 'B000031', kind: 'appointment', order_no: null, lab_order_id: null, created_at: `${TODAY} 09:55`, appointment_id: 11, doctor: 'Dr Sample Rao', subtotal: 500, discount: 0, tax: 0, total: 500, paid: 500, due: 0, moved_to_ipd: 0, cancelled_at: null, cancel_reason: null, items: [{ id: 1, description: 'Consultation', quantity: 1, unit_price: 500, discount: 0, amount: 500 }], payments: [{ type: 'payment', mode: 'cash', amount: 500 }], tests: [] },
    {
      // One test carries a discount of its own, so the Disc. column shows both an amount and the way to give one.
      id: 33, bill_no: 'B000033', kind: 'lab', order_no: 'L000041', lab_order_id: 41, created_at: `${TODAY} 10:10`, appointment_id: 11, doctor: 'Dr Sample Rao', subtotal: 900, discount: 0, tax: 0, total: 900, paid: 0, due: 900, moved_to_ipd: 0, cancelled_at: null, cancel_reason: null,
      discount_reason: 'Staff or staff family', discount_allowed_by: 'Dr Sample Rao',
      items: [{ id: 2, description: 'Complete Blood Picture', quantity: 1, unit_price: 300, discount: 0, gst_percent: 0, amount: 300 }, { id: 3, description: 'Fasting Blood Sugar', quantity: 1, unit_price: 300, discount: 0, gst_percent: 0, amount: 300 }, { id: 4, description: 'Thyroid Profile (T3, T4, TSH)', quantity: 1, unit_price: 350, discount: 50, gst_percent: 0, amount: 300 }],
      payments: [],
      tests: [{ id: 51, name: 'Complete Blood Picture', stage: 'approved', price: 300 }, { id: 52, name: 'Fasting Blood Sugar', stage: 'collected', price: 300 }, { id: 53, name: 'Thyroid Profile (T3, T4, TSH)', stage: 'booked', price: 300 }],
    },
  ],
}
export const overview = {
  patient: { ...people[0], date_of_birth: '1970-06-01', dob_estimated: true, mobile_alt: null, email: null, blood_group: 'B+', preferred_language: null, address: '12 Sample Street', city: 'Sample Town', pincode: '500001', care_of: null, allergies: 'Penicillin' },
  outstanding: 900, deposit_balance: 0, deposits: [],
  visits: [
    { id: 11, scheduled_at: `${TODAY} 10:00`, status: 'ongoing', booked_via: null, doctor: doctors[0], service: { name: 'Consultation' }, consultation: { id: 21, diagnosis: null, completed_at: null } },
    { id: 9, scheduled_at: '2026-11-02 11:15', status: 'reviewed', booked_via: null, doctor: doctors[0], service: { name: 'Consultation' }, consultation: { id: 19, diagnosis: 'Sample viral fever', completed_at: '2026-11-02 11:40' } },
  ],
  bills: [
    { id: 33, bill_no: 'B000033', kind: 'lab', total: 900, paid: 0, due: 900, moved_to_ipd: null, created_at: '2026-11-30T04:40:00.000000Z', cancelled_at: null, lab_order: { order_no: 'L000041' } },
    { id: 31, bill_no: 'B000031', kind: 'appointment', total: 500, paid: 500, due: 0, moved_to_ipd: null, created_at: '2026-11-30T04:25:00.000000Z', cancelled_at: null, lab_order: null },
    { id: 20, bill_no: 'B000020', kind: 'appointment', total: 500, paid: 500, due: 0, moved_to_ipd: null, created_at: '2026-11-02T05:45:00.000000Z', cancelled_at: null, lab_order: null },
  ],
  lab_orders: [{ id: 41, order_no: 'L000041', status: 'partial', ordered_at: `${TODAY} 10:10`, items: [{ id: 51, test_name: 'Complete Blood Picture' }, { id: 52, test_name: 'Fasting Blood Sugar' }, { id: 53, test_name: 'Thyroid Profile (T3, T4, TSH)' }] }],
  pharmacy_bills: [], admissions: [], attachments: [],
}
const received = [
  { id: 71, at: `${TODAY} 09:56`, bill_id: 31, bill_no: 'B000031', kind: 'appointment', type: 'payment', mode: 'cash', amount: 500, reference: null, received_by: 'Sample Desk' },
  { id: 60, at: '2026-11-02 11:16', bill_id: 20, bill_no: 'B000020', kind: 'appointment', type: 'payment', mode: 'upi', amount: 500, reference: 'UPI 1234', received_by: 'Sample Desk' },
]

// What the desk can add to a bill: a service, two lab tests and a package, from the price list and the lab's list.
const priceList = [
  { id: 9, code: null, name: 'ECG', type: 'other', price: 300, gst_percent: 0, priority: 0, doctor_id: null, is_active: true },
  // One doctor with a consultation fee of their own, and the hospital's shared consultation for a doctor with none.
  { id: 10, code: null, name: 'OPD consultation', type: 'appointment', price: 500, gst_percent: 0, priority: 1, doctor_id: 2, doctor: { id: 2, name: 'Dr Sample Rao' }, is_doctor_fee: true, is_active: true },
  { id: 11, code: null, name: 'Consultation', type: 'appointment', price: 200, gst_percent: 0, priority: 2, doctor_id: null, is_active: true },
]
const labTests = [
  { id: 61, code: 'LIP', name: 'Lipid Profile', kind: 'values', default_comment: null, department: 'Biochemistry', sample_type: 'Blood', price: 450, print_order: 1, is_active: true, version: 1 },
  { id: 62, code: 'HBA', name: 'HbA1c', kind: 'values', default_comment: null, department: 'Biochemistry', sample_type: 'Blood', price: 400, print_order: 2, is_active: true, version: 1 },
]
const labPackages = [{ id: 5, name: 'Sample Diabetes Check', price: 700, is_active: true, tests: [{ id: 62, name: 'HbA1c', price: 400 }] }]

// A patient at a glance, where an appointment is given: someone within the free days of a consultation, asked back
// today, with money due and an advance; and someone never seen (the walk-in).
const briefOf = (patientId: number) =>
  patientId === 4
    ? { date: TODAY, days: 15, reviews: [], asked_back: null, on_day: [], last_visits: [], visits: 0, stay: null, outstanding: 0, deposit_balance: 0 }
    : {
        date: TODAY, days: 15,
        reviews: [{ doctor: doctors[0], since: '2026-11-20', until: '2026-12-05' }],
        asked_back: { doctor: doctors[0], on: TODAY, advised_on: '2026-11-20' },
        on_day: [],
        last_visits: [
          { id: 9, at: '2026-11-20 11:15', doctor: doctors[0], service: 'OPD consultation', status: 'reviewed', is_follow_up: false },
          { id: 8, at: '2026-11-02 11:15', doctor: doctors[0], service: 'OPD consultation', status: 'reviewed', is_follow_up: false },
          { id: 7, at: '2026-09-14 10:00', doctor: doctors[1], service: null, status: 'reviewed', is_follow_up: true },
        ],
        visits: 6, stay: null, outstanding: 900, deposit_balance: 200,
      }

// A visit open in the doctor's pad: nothing written yet today, and one earlier visit to bring things over from.
export const lastVisit = {
  id: 71, weight_kg: 68, height_cm: 162, bp_systolic: 138, bp_diastolic: 86, pulse: 78, temperature_f: 98.4, spo2: 98, resp_rate: 16,
  quick_notes: null, complaints: 'Giddiness on getting up, for one week', history: 'Hypertension for six years', past_medication: 'Amlodipine 5 mg once a day',
  general_exam: { pallor: 'absent', edema: 'absent' }, general_exam_notes: null, findings: 'CVS: S1 S2 heard. RS: clear.', diagnosis: 'Essential hypertension',
  diagnosis_codes: [{ code: 'I10', name: 'Essential (primary) hypertension' }], assessment_plan: 'Continue the same medicine; home BP chart', refer_to: null, tests_advised: null,
  advice: 'Less salt. Walk for thirty minutes a day.', follow_up_on: null, completed_at: '2026-11-02T05:40:00.000000Z', doctor: doctors[0], amendments: [], investigations: [],
  medicines: [
    { id: 81, medicine: 'Amlodipine 5mg Tablet', dose: '1 tablet', frequency: '1-0-0', timing: 'After food', duration: '30 days', quantity: 30, instructions: null },
    { id: 82, medicine: 'Pantoprazole 40mg Tablet', dose: '1 tablet', frequency: '1-0-0', timing: 'Before food', duration: '10 days', quantity: 10, instructions: null },
  ],
}
export const padVisit = {
  appointment: { id: 12, scheduled_at: `${TODAY} 10:15`, status: 'arrived', notes: null, booked_via: null },
  patient: { ...people[1], allergies: null, blood_group: null }, doctor: { ...doctors[0], department: 'General Medicine', signature_text: null },
  service: { id: 1, name: 'Consultation' }, consultation: null, locked: false,
}
/** A finished visit with every part written, as the printed prescription shows it. Made-up. */
export const writtenVisit = {
  ...padVisit,
  appointment: { ...padVisit.appointment, status: 'reviewed', is_follow_up: false },
  rx_print: { print_language: 'en', translations: [], capitalize_name: false, print: { letterhead: false, margin_top_mm: 12, margin_bottom_mm: 12, margin_side_mm: 12, font_size_pt: 11, show_mobile: true, show_patient_id: true, sections: {}, columns: {} } },
  patient: { ...padVisit.patient, allergies: 'Sulfa drugs' },
  consultation: {
    ...lastVisit, id: 91, completed_at: `${TODAY}T05:10:00.000000Z`,
    complaints: 'Cough × 5 days · Frequency: At night · Severity: Moderate\nFever × 3 days · Frequency: On and off\nGiddiness on getting up',
    history: 'Cough: productive, sputum yellow, worse at night\nFever: low grade, evening rise, relieved by paracetamol\nPast illnesses: Hypertension for six years\nPersonal history: Non-smoker',
    past_medication: 'Amlodipine 5 mg once a day',
    general_exam: { pallor: 'absent', icterus: 'absent', edema: 'absent' }, general_exam_notes: 'Febrile to touch',
    findings: 'CVS: S1 S2 heard, no murmur\nRS: Scattered crepitations at the right base\nP/A: NAD',
    investigations: [{ name: 'Haemoglobin', result: '12.4 g/dL', date: TODAY }, { name: 'Chest X-ray', result: 'Right lower zone haziness', date: TODAY }],
    diagnosis: 'Acute bronchitis\nEssential hypertension', diagnosis_codes: [{ code: 'J20.9', name: 'Acute bronchitis' }, { code: 'I10', name: 'Essential hypertension' }],
    assessment_plan: 'Antibiotic for five days; continue the BP medicine; review with the reports',
    tests_advised: 'Sputum for AFB — by Friday\nHbA1c',
    advice: 'Drink plenty of warm fluids\nSteam inhalation twice a day\nCome at once if breathless or the fever goes above 102 °F',
    refer_to: null, follow_up_on: '2026-12-10', admit_advised_at: null, admit_reason: null,
    medicines: [
      { id: 91, medicine: 'Sample Azithromycin 500mg Tablet', dose: '1 tablet', frequency: '1-0-0', timing: 'After food', duration: '5 days', quantity: 5, instructions: null },
      { id: 92, medicine: 'Sample Cough Syrup', dose: '10 ml', frequency: '1-1-1', timing: 'After food', duration: '5 days', quantity: 1, instructions: 'Shake well before use' },
      { id: 93, medicine: 'Sample Paracetamol 650mg Tablet', dose: '1 tablet', frequency: 'SOS', timing: 'After food', duration: '3 days', quantity: 6, instructions: 'Only when the fever is above 100 °F' },
      { id: 94, medicine: 'Amlodipine 5mg Tablet', dose: '1 tablet', frequency: '1-0-0', timing: 'After food', duration: 'To continue', quantity: 30, instructions: null },
      { id: 95, medicine: 'Sample Pantoprazole 40mg Tablet', dose: '1 tablet', frequency: '1-0-0', timing: 'Before food', duration: '5 days', quantity: 5, instructions: null },
    ],
  },
}
export const padLibrary = {
  doctor_id: doctors[0].id, phrases: [], rx_groups: [], templates: [], medicine_defaults: [], has_seal: false, pad_hidden_sections: [], pad_sections: [],
  pad_section_order: ['quick_notes', 'vitals', 'complaints', 'history', 'past_medication', 'general_exam', 'systemic_exam', 'diagnosis', 'assessment_plan', 'tests', 'results', 'prescription', 'advice', 'follow_up'],
  rx_settings: { frequencies: ['1-0-1', '1-0-0', '0-0-1'], timings: ['After food', 'Before food'], print_language: 'en', translations: [], capitalize_name: false },
}

const answers: Record<string, unknown> = {
  '/api/appointments/12/consultation': padVisit,
  [`/api/patients/${people[1].id}/consultations`]: [lastVisit],
  '/api/doctor/library': padLibrary,
  [`/api/patients/${people[1].id}/health`]: { sections: [], can_edit: false },
  '/api/front-desk/day-bills': dayBills,
  '/api/services': priceList,
  '/api/lab/tests': labTests,
  '/api/lab/packages': labPackages,
  '/api/front-desk/payments': received,
  '/api/patients/1/overview': overview,
  '/api/me': user,
  '/api/doctors': doctors,
  '/api/appointments': { data: appointments, counts: { ongoing: 1, arrived: 1, booked: 1 } },
  // The day as the calendar reads it: the hospital's hours and slots, nobody away, the same visits.
  '/api/appointments/calendar': { settings: { slot_minutes: 15, slot_limit: 0, morning_start: '09:00', morning_end: '13:00', evening_start: '17:00', evening_end: '20:00' }, blocks: [], data: appointments },
  '/api/doctor/queue': queue,
  '/api/todo': todoScreen,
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
    // Looking a patient up by name finds the sample people; the check for a mobile number already on file finds no one.
    if (path === '/api/patients') {
      const q = (new URL(route.request().url()).searchParams.get('q') ?? '').toLowerCase()
      return route.fulfill({ json: { data: q ? people.filter((p) => p.name.toLowerCase().includes(q)) : [] } })
    }
    // Consultations billed with no visit, as All bills lists them: one a doctor's own, one the hospital's shared.
    if (path === '/api/bills' && new URL(route.request().url()).searchParams.get('loose')) {
      const loose = (id: number, at: string, total: number, paid: number, consultation: unknown, who: number) => ({ id, bill_no: `B0000${id}`, kind: 'other', total, paid, due: total - paid, moved_to_ipd: null, created_at: at, cancelled_at: null, patient: people[who], appointment: null, lab_order: null, consultation })
      return route.fulfill({
        json: [
          loose(27, '2026-11-26T05:10:00.000000Z', 500, 500, { name: 'OPD consultation', amount: 500, doctor: doctors[0] }, 1),
          loose(22, '2026-11-12T05:35:00.000000Z', 500, 200, { name: 'Consultation', amount: 200, doctor: null }, 3),
        ],
      })
    }
    // The ICD-10 list, searched while a diagnosis is typed.
    if (path === '/api/icd-codes') return route.fulfill({ json: [{ code: 'G43.9', name: 'Migraine, unspecified' }, { code: 'G43.0', name: 'Migraine without aura' }, { code: 'G44.2', name: 'Tension-type headache' }] })
    const brief = path.match(/^\/api\/patients\/(\d+)\/brief$/)
    if (brief) return route.fulfill({ json: briefOf(Number(brief[1])) })
    return route.fulfill({ json: path in answers ? answers[path] : [] })
  })
  await page.addInitScript(() => localStorage.setItem('hms_token', 'visual-test'))
}
