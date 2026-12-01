import { expect, test, type Page } from '@playwright/test'
import { openWithFakeServer } from './fakeServer'

/**
 * The inpatient final bill always prints on one page (the owner, 2026-11-30: "Final Bill i want a single page summary
 * ... pharmacy total is enough not detailed"). Each stay is printed to an A4 PDF in Chrome, on plain paper inside the
 * browser's margins and on the hospital's letterhead inside its own, and the pages are counted. All names are samples.
 */

type Line = Record<string, unknown>
let id = 1000
const charge = (description: string, amount: number, over: Line = {}): Line => ({
  id: ++id, description, category: null, charged_on: '2026-11-21', quantity: 1, unit_price: amount, discount: 0, amount,
  remarks: null, source_type: null, source_id: null, admission_bill_id: null, ...over,
})

/** A stay of `days`, as the hospital's own final bill had it, with `extra` more charges of their own names. */
function stay(days: number, pharmacyBills: number, extra: number) {
  id = 1000
  const lines: Line[] = []
  for (let day = 1; day <= days; day++) {
    const on = `2026-11-${String(day).padStart(2, '0')}`
    lines.push(charge(`Bed charge, day ${day} (AC Room · Bed 1)`, 3000, { category: 'Bed', source_type: 'bed', source_id: day, charged_on: on }))
    lines.push(charge('Doctor visiting charges', 600, { category: 'Doctor', charged_on: on }))
    lines.push(charge('Service charges', 400, { category: 'General', charged_on: on }))
  }
  lines.push(charge('Surgeon fee', 18000, { category: 'Surgery' }))
  lines.push(charge('Assistant surgeon fee', 8000, { category: 'Surgery' }))
  lines.push(charge('Anaesthetist fee', 8000, { category: 'Surgery' }))
  lines.push(charge('OT charges (disposables, gases, miscellaneous)', 12000, { category: 'Surgery' }))
  lines.push(charge('Nursing charges', 1000, { category: 'Nursing' }))
  for (let n = 1; n <= pharmacyBills; n++)
    lines.push(charge(`Pharmacy bill P${String(100 + n).padStart(5, '0')}`, 1300 + n, { category: 'Pharmacy', source_type: 'pharmacy', source_id: 500 + n, medicines: [] }))
  for (let n = 1; n <= 6; n++)
    lines.push(charge(`Lab order L000${70 + n} (bill B000${300 + n})`, 1800, { category: 'Lab', source_type: 'bill', source_id: 300 + n, tests: ['CBP', 'Serum creatinine'] }))
  for (let n = 1; n <= extra; n++) lines.push(charge(`Sample procedure number ${n} with a long name for the bill`, 350 + n))
  const total = Math.round(lines.reduce((sum, l) => sum + (l.amount as number), 0) * 100) / 100
  return {
    id: 5, ipd_no: 'IP00005', status: 'discharged', admitted_at: '2026-11-01 09:00', discharged_at: `2026-11-${String(days).padStart(2, '0')} 11:00`,
    reason: 'Sample surgery', attendant_name: null, attendant_phone: null, discharge_summary: null, bill_approved_at: null, gst_no: null,
    total, discount: 1000, net: total - 1000, paid: 100000, due: total - 1000 - 100000,
    patient: {
      id: 3, uhid: '2026110003', title: 'Mr', name: 'Sample Venkata Ramana Murthy', gender: 'male', age: 41, age_label: '41y', mobile: '9000000003',
      address: 'Flat 12, Sample Residency, Ramalayam Street, Satyanarayana Puram', city: 'Sample Town 520011', blood_group: null,
    },
    doctor: { id: 2, name: 'Dr Sample Rao', signature_text: 'Dr Sample Rao, MS' }, bed: { id: 7, ward: 'AC Room', bed_no: '1' }, payer: null,
    charges: lines, bills: [],
    payments: [
      { id: 1, type: 'advance', amount: 50000, mode: 'cash', reference: null, created_at: '2026-11-01T04:00:00Z', receiver: null },
      { id: 2, type: 'payment', amount: 50000, mode: 'upi', reference: null, created_at: '2026-11-09T04:00:00Z', receiver: null },
    ],
    pharmacy_bills: [],
  }
}

const preferences = (letterhead: boolean) => ({
  print_on_letterhead: letterhead, letterhead_top_mm: 50, letterhead_bottom_mm: 25, bill_heading: 'side', bill_heading_size: 'small',
  bill_logo_size: 'medium', ipd_print_medicines: true, bill_paper_size: 'a4', print_gstin: true,
})

/** Opens the bills page on a made-up stay and paper, and waits until the final bill is drawn and measured. */
async function openStay(page: Page, admission: ReturnType<typeof stay>, letterhead: boolean, query = '') {
  await openWithFakeServer(page)
  await page.route('**/api/ipd/admissions/5**', (route) => route.fulfill({ json: admission }))
  await page.route('**/api/billing-preferences', (route) => route.fulfill({ json: preferences(letterhead) }))
  await page.route('**/api/clinic', (route) =>
    route.fulfill({ json: { name: 'Sample Hospital', tagline: null, address: '1 Sample Road, Sample Town', phone: '0000 000 000', phone_alt: null, email: null, footer: null, logo: null } }),
  )
  await page.goto(`/ipd/5/print${query}`)
  await expect(page.locator('section.final-bill')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/** The pages of an A4 PDF of the page as Chrome prints it: inside the browser's margins, or the letterhead's own. */
async function pages(page: Page, letterhead: boolean) {
  const pdf = await page.pdf(letterhead ? { format: 'A4', preferCSSPageSize: true } : { format: 'A4', margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' } })
  return (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length
}

const fit = (page: Page) => page.locator('section.final-bill').evaluate((node) => Number(getComputedStyle(node).getPropertyValue('--fit') || 1))

test.describe('the inpatient final bill', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  for (const letterhead of [false, true]) {
    const paper = letterhead ? 'on letterhead' : 'on plain paper'

    test(`a stay as the hospital's own final bill had it prints on one page at full size, ${paper}`, async ({ page }) => {
      await openStay(page, stay(10, 14, 0), letterhead)
      // One line for each charge, the pharmacy bills one total: no bill numbers, medicines or tests.
      const final = page.locator('section.final-bill')
      await expect(final.locator('tbody tr')).toHaveCount(10)
      await expect(final).toContainText('Pharmacy charges')
      await expect(final).not.toContainText('P00101')
      expect(await fit(page)).toBe(1)
      expect(await pages(page, letterhead)).toBe(1)
    })

    test(`a stay with fifty-odd lines is drawn smaller and still prints on one page, ${paper}`, async ({ page }) => {
      await openStay(page, stay(28, 40, 45), letterhead)
      expect(await fit(page)).toBeLessThan(1)
      expect(await pages(page, letterhead)).toBe(1)
    })
  }

  test('on a phone the page to choose and print reads without spilling sideways', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await openStay(page, stay(10, 14, 0), false)
    await expect(page.getByText('Final bill on one page')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })

  test('lines in the order kept for every bill, and moved for this print, print as they show, on one page, without the arrows', async ({ page }) => {
    // The order kept names three lines; the pharmacy is moved up one for this print.
    const kept = { ...stay(10, 14, 0), bill_order: ['name:nursing charges', 'bed', 'name:doctor visiting charges'] }
    await openStay(page, kept, false, '?move=up%3Apharmacy')
    const final = page.locator('section.final-bill')
    expect(await final.locator('tbody tr td:nth-child(2)').allTextContents()).toEqual([
      'Nursing charges',
      'Bed charges',
      'Doctor visiting charges',
      'Service charges',
      'Surgeon fee',
      'Assistant surgeon fee',
      'Anaesthetist fee',
      'Pharmacy charges',
      'OT charges (disposables, gases, miscellaneous)',
      'Investigations',
    ])
    await expect(final.locator('.bill-order')).toContainText('Lines moved for this print')
    await expect(final.locator('td.line-move').first()).toBeVisible()
    // On paper: the same lines, no arrows and no note about them, on one page.
    await page.emulateMedia({ media: 'print' })
    await expect(final.locator('.bill-order')).toBeHidden()
    await expect(final.locator('td.line-move').first()).toBeHidden()
    await expect(final.locator('th.line-move')).toBeHidden()
    expect(await pages(page, false)).toBe(1)
  })

  test('the final bill is its own first page; the bills given apart follow on pages of their own', async ({ page }) => {
    await openStay(page, stay(10, 3, 0), false, '?show=summary,services,pharmacy')
    const sheets = await page.locator('section[data-sheet]').count()
    expect(sheets).toBe(5)
    // The final bill (1) + the break-up of services (at least 1) + three pharmacy bills (1 each).
    expect(await pages(page, false)).toBeGreaterThanOrEqual(5)
  })
})
