/**
 * The words for a patient's money, the same on every screen that shows it: the front desk, the pharmacy's sales and
 * IPD, in their lists, tiles and bill summaries (live test 2026-11-30: "financial terminology differs across Front
 * Desk, Pharmacy and IPD"). A supplier's account (purchases, stockists) and a single receipt keep their own words.
 *
 *   Billed    what the bills come to, after discounts (and medicines taken back)
 *   Paid      money taken on them (refunds are shown as their own line or column, Refunded)
 *   Refunded  money given back
 *   Due       still to be paid
 *   Advance   paid beyond the bill: held for the patient, to be used or given back
 *
 * Not used for this: Amount (a line's amount only), Collected, Received, Balance, Balance due, Outstanding, Net bill.
 */
export const MONEY_WORDS = ['Billed', 'Paid', 'Refunded', 'Due', 'Advance'] as const

/** Words that once said the same as the ones above, kept off the screens that show a patient's money. */
export const OTHER_MONEY_WORDS = ['Collected', 'Received', 'Balance', 'Balance due', 'Outstanding', 'Net bill', 'Bill amount', 'Billed (net of returns)']

/** The screens that show a patient's money. */
export const PATIENT_MONEY_SCREENS = [
  'pages/FrontDesk.tsx',
  'pages/AllBills.tsx',
  'components/DayBills.tsx',
  'components/FrontDeskPanels.tsx',
  'components/BillPanel.tsx',
  'components/BillSummary.tsx',
  'components/PatientWindow.tsx',
  'components/LabTestsWindow.tsx',
  'pages/pharmacy/Bills.tsx',
  'pages/pharmacy/Billing.tsx',
  'components/PharmacyDay.tsx',
  'pages/ipd/Ipd.tsx',
  'pages/ipd/IpdCase.tsx',
  'pages/ipd/IpdPrint.tsx',
  'pages/ipd/IpdBillsPrint.tsx',
]
