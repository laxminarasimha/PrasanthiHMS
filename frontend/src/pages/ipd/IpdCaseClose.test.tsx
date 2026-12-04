import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import type { Admission, AdmissionCharge } from '../../types'
import { addedSince, chargesOnPaper, readChoice } from './billParts'
import { IpdCase } from './IpdCase'

const get = vi.fn()
const post = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), put: vi.fn(), delete: vi.fn() },
  fieldErrors: () => ({ _: 'Something went wrong. Please try again.' }),
  shownOnScreen: { shownOnScreen: true },
}))
let user: Record<string, unknown> = {}
vi.mock('../../auth', () => ({ useAuth: () => ({ user }) }))
vi.mock('./IpdNotes', () => ({ IpdNotes: () => <p>The notes</p> }))
vi.mock('./IpdCharts', () => ({ IpdCharts: () => <p>The chart</p> }))
vi.mock('./AdmissionPapersCard', () => ({ AdmissionPapersCard: () => null }))

afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
})

const charge = (id: number, description: string, amount: number, printed_at: string | null = null): AdmissionCharge =>
  ({ id, description, category: null, charged_on: '2026-12-02', quantity: 1, unit_price: amount, discount: 0, amount, remarks: null, printed_at }) as AdmissionCharge
const stay = (over: Partial<Admission> = {}): Admission =>
  ({
    id: 7,
    ipd_no: 'IPD-0007',
    status: 'discharged',
    admitted_at: '2026-12-01 18:00',
    discharged_at: '2026-12-03 11:00',
    reason: null,
    attendant_name: null,
    attendant_phone: null,
    discharge_summary: null,
    bill_approved_at: null,
    total: 2600,
    discount: 0,
    net: 2600,
    paid: 2000,
    due: 600,
    patient: { id: 107, uhid: 'PH000007', name: 'Seven Sample', gender: 'female', age: 50, age_label: '50y', title: null, mobile: '9000000000', address: null, city: null, blood_group: null, allergies: null },
    doctor: { id: 3, name: 'Dr Sample Rao' },
    bed: null,
    charges: [charge(1, 'Bed charges', 1600, '2026-12-02 09:00:00'), charge(2, 'Doctor visit', 500, '2026-12-02 09:00:00'), charge(3, 'ECG', 300), charge(4, 'Dressing', 200)],
    bills: [],
    payments: [],
    ...over,
  }) as unknown as Admission

const open = (answer: Admission, as: Record<string, unknown>, unpaid: unknown[] = []) => {
  user = as
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/ipd/admissions/7' ? answer : url === '/ipd/admissions/7/outstanding' ? unpaid : url === '/patients/107/health' ? { allergies: null, sections: [] } : [] }))
  return render(
    <MemoryRouter initialEntries={['/ipd/7?tab=bill']}>
      <Routes>
        <Route path="/ipd/:id" element={<IpdCase />} />
      </Routes>
      <AskHost />
    </MemoryRouter>,
  )
}
const steps = () => [...document.querySelectorAll('.close-steps li')].map((li) => `${li.classList.contains('done') ? '✓' : '○'} ${li.querySelector('strong')?.textContent}`)
const desk = { id: 9, name: 'Sample Desk', role: 'frontdesk', can_ipd: true }
const doctor = { id: 3, name: 'Dr Sample Rao', role: 'doctor', can_ipd: true, can_approve_ipd: true }

describe('what was added since the last print', () => {
  it('is nothing until a first bill has been printed, then the charges no paper has carried', () => {
    const lines = stay().charges!
    expect(addedSince(lines.map((c) => ({ ...c, printed_at: null })))).toEqual({ fresh: [], given: [], last: null, total: 0 })
    const added = addedSince(lines)
    expect([added.fresh.map((c) => c.description), added.given.length, added.last, added.total]).toEqual([['ECG', 'Dressing'], 2, '2026-12-02 09:00:00', 500])
  })

  it('notes on paper every charge for the final bill or the long list, otherwise only the charges of what is ticked', () => {
    const lines = stay().charges!
    const kinds = [{ key: 'other', label: 'Other charges', lines: [lines[1], lines[2]], total: 800 }]
    const choice = (said: string) => readChoice(new URLSearchParams(said), [], kinds)
    expect(chargesOnPaper(choice('show=summary'), lines, [], kinds)).toEqual([1, 2, 3, 4])
    expect(chargesOnPaper(choice('show=added'), lines, [], kinds)).toEqual([3, 4])
    expect(chargesOnPaper(choice('show=services,added'), lines, [], kinds)).toEqual([2, 3, 4])
    expect(chargesOnPaper(choice('show='), lines, [], kinds)).toEqual([])
  })
})

describe('closing an inpatient case', () => {
  it('offers a bill of only what was added since the last print, beside Print bills', async () => {
    open(stay(), desk)
    const link = (await screen.findByText('Print added only (2)')) as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('/ipd/7/print?show=added')
    expect(link.title).toContain('ECG, Dressing')
    cleanup()
    open(stay({ charges: stay().charges!.map((c) => ({ ...c, printed_at: null })) }), desk)
    await screen.findByText('Print bills')
    expect(screen.queryByText(/Print added only/)).toBeNull()
  })

  it('shows the steps left after discharge, and leaves finalising to those who approve IPD bills', async () => {
    open(stay(), desk, [{ type: 'bill', id: 4, label: 'Front desk bill B00004', category: 'OPD', date: '2026-12-02', due: 150 }])
    expect(await screen.findByText('Bills open')).toBeTruthy()
    await waitFor(() => expect(steps()).toEqual(['✓ Patient has left', '○ Other bills of the stay', '○ Bills finalised', '○ Case closes when the bills are final']))
    expect(document.querySelector('.close-steps')?.textContent).toContain('1 unpaid, ₹150')
    expect(document.querySelector('.close-steps')?.textContent).toContain('₹600 is still due')
    expect(screen.queryByText('Finalise the bills and close the case')).toBeNull()
    expect(screen.getByText(/finalised by a doctor or the owner/)).toBeTruthy()
  })

  it('finalises the bills and closes the case in one asked step', async () => {
    open(stay(), doctor)
    post.mockResolvedValue({ data: stay({ bill_approved_at: '2026-12-04 10:00', bill_approver: { id: 3, name: 'Dr Sample Rao' } } as Partial<Admission>) })
    fireEvent.click(await screen.findByText('Finalise the bills and close the case'))
    expect(await screen.findByText('Finalise the bills and close Seven Sample’s case?')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Finalise and close' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/7/approve-bill', { approved: true }))
    expect(await screen.findByText('Case closed', { selector: '.pill' })).toBeTruthy()
    expect(steps()).toEqual(['✓ Patient has left', '✓ Other bills of the stay', '✓ Bills finalised', '○ Case closed'])
    expect(screen.queryByText('Finalise the bills and close the case')).toBeNull()
  })

  it('has no closing steps while the patient is still admitted', async () => {
    open(stay({ status: 'admitted', discharged_at: null }), doctor)
    await screen.findByText('Print bills')
    expect(document.querySelector('.close-steps')).toBeNull()
    expect(screen.queryByText('Bills open')).toBeNull()
  })
})
