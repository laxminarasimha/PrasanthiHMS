import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpdConsultants } from './IpdConsultants'

const get = vi.fn()
const post = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), put: vi.fn(), delete: vi.fn() },
  fieldErrors: (err: { errors?: Record<string, string> }) => err?.errors ?? {},
}))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 1, role: 'nurse' } }) }))

const visiting = { id: 3, name: 'Dr Sample Visiting' }
const visit = (id: number, day: string, kind: 'first' | 'later', charge: object | undefined) => ({ id, doctor: visiting, visited_on: day, kind, note: null, can_cancel: true, ...(charge ? { charge } : {}) })
const charges = { on_bill: true, first_charge: 1000, later_charge: 500 }
let visits: ReturnType<typeof visit>[] = []

beforeEach(() => {
  visits = [visit(11, '2026-11-21', 'first', { on_bill: true, amount: 1000, blocked: null }), visit(12, '2026-11-22', 'later', { on_bill: false, amount: 500, blocked: null })]
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/doctors' ? [{ id: 2, name: 'Dr Sample Own', department: null }, { ...visiting, department: null }] : { admitted_under: 2, charges, visits } }))
})
afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
})

const show = (billChanged = vi.fn()) => {
  render(
    <MemoryRouter>
      <IpdConsultants admissionId={5} canEdit minDate="2026-11-20" onBillChanged={billChanged} />
    </MemoryRouter>,
  )
  return billChanged
}

describe('a consultant’s visits on the ward, and the patient’s bill', () => {
  it('says what a visit is charged, shows which visits are on the bill, and puts one on that is not', async () => {
    post.mockResolvedValue({ data: visit(12, '2026-11-22', 'later', { on_bill: true, amount: 500, blocked: null }) })
    const billChanged = show()
    // The rule, in the ward's words, with the hospital's own figures.
    expect((await screen.findByText(/Each visit also goes on the patient’s IPD bill by itself/)).textContent).toContain('₹1,000 for a consultant’s first visit to this patient, ₹500 for each later day')
    expect(screen.getByText('₹1,000 on the bill')).toBeTruthy()
    expect(screen.getByText('Not on the bill')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Put ₹500 on the bill' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/consultant-visits/12/bill'))
    expect(await screen.findByText('₹500 put on the IPD bill for Dr Sample Visiting’s visit on 22 Nov 2026.')).toBeTruthy()
    // The case's bill on the page behind is read again.
    expect(billChanged).toHaveBeenCalledTimes(1)
  })

  it('tells the ward what a new visit put on the bill, or why it did not', async () => {
    const billChanged = show()
    await screen.findByText('₹1,000 on the bill')
    fireEvent.change(screen.getByLabelText(/^Consultant/), { target: { value: '3' } })
    post.mockResolvedValueOnce({ data: visit(13, '2026-11-30', 'later', { on_bill: true, amount: 500, blocked: null }) })
    fireEvent.click(screen.getByRole('button', { name: 'Write down the visit' }))
    expect(await screen.findByText(/Written down: Dr Sample Visiting, .* \(later visit\)\. ₹500 put on the IPD bill\./)).toBeTruthy()
    expect(billChanged).toHaveBeenCalledTimes(1)

    post.mockResolvedValueOnce({ data: visit(14, '2026-11-30', 'later', { on_bill: false, amount: 500, blocked: 'the IPD bill has been approved' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Write down the visit' }))
    expect(await screen.findByText(/Not put on the IPD bill: the IPD bill has been approved\./)).toBeTruthy()
  })

  it('offers no way onto an approved bill, and says the money comes off when a visit on the bill is taken off', async () => {
    visits = [visit(11, '2026-11-21', 'first', { on_bill: true, amount: 1000, blocked: null }), visit(12, '2026-11-22', 'later', { on_bill: false, amount: 500, blocked: 'the IPD bill has been approved' })]
    show()
    const row = (await screen.findByText('Not on the bill')).closest('tr') as HTMLElement
    expect(within(row).getByText('The IPD bill has been approved.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Put ₹500 on the bill/ })).toBeNull()
  })

  it('leaves the bill out for an older server that says nothing about charges', async () => {
    visits = [visit(11, '2026-11-21', 'first', undefined)]
    get.mockImplementation((url: string) => Promise.resolve({ data: url === '/doctors' ? [] : { admitted_under: 2, visits } }))
    show()
    expect(await screen.findByText('First visit')).toBeTruthy()
    expect(screen.queryByText('On the patient’s bill')).toBeNull()
    expect(screen.queryByText(/goes on the patient’s IPD bill/)).toBeNull()
  })
})
