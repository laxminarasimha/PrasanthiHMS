import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from './AskHost'
import { BillPanel } from './BillPanel'

const get = vi.fn()
const post = vi.fn()
const del = vi.fn()
vi.mock('../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), put: vi.fn(), delete: (...args: unknown[]) => del(...args) },
  fieldErrors: () => ({ _: 'Not saved' }),
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { id: 1, name: 'Sample Desk', can_front_desk: true, can_delete_bills: true } }) }))

const patient = { id: 3, uhid: 'PH000003', name: 'Sample Patient', gender: 'female', age: 40, age_label: '40y', title: null, mobile: null, address: null, city: null }
const bill = (over: Record<string, unknown> = {}) => ({
  id: 5,
  bill_no: 'B00005',
  kind: 'other',
  lab_order: null,
  subtotal: 800,
  tax: 0,
  discount: 0,
  total: 800,
  paid: 300,
  due: 500,
  created_at: '2026-11-30 10:00:00',
  items: [{ id: 9, description: 'Dressing', quantity: 2, unit_price: 400, discount: 0, gst_percent: 0, amount: 800, tax: 0 }],
  payments: [{ id: 21, type: 'payment', amount: 300, mode: 'cash', reference: null, created_at: '2026-11-30 10:05:00', receiver: null }],
  cancelled_at: null,
  deposit_balance: 0,
  patient,
  appointment: null,
  ...over,
})

afterEach(() => {
  const back = screen.queryAllByRole('button').find((b) => ['Go back', 'Keep it', 'Keep the bill'].indexOf(b.textContent ?? '') >= 0)
  if (back) fireEvent.click(back)
  cleanup()
  get.mockReset()
  post.mockReset()
  del.mockReset()
})

function open() {
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/bills/5' ? bill() : { default_payment_mode: 'cash', pay_timing: 'before', ipd_prefix: 'IP' } }))
  render(
    <MemoryRouter>
      <BillPanel billId={5} services={[]} onClose={() => undefined} onChange={() => undefined} />
      <AskHost />
    </MemoryRouter>,
  )
  return screen.findByText('Dressing')
}
const button = (name: string) => screen.getByRole('button', { name })

describe('the bill window’s steps that take something away', () => {
  it('names the charge before removing it, starts on Keep it, and removes nothing until asked to', async () => {
    await open()
    fireEvent.click(button('Remove'))
    await screen.findByText('Remove this charge from bill B00005?')
    expect(screen.getByText('Sample Patient · PH000003')).toBeTruthy()
    expect(screen.getByText('Dressing × 2, ₹800, comes off the bill.')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(button('Keep it')))
    fireEvent.click(button('Keep it'))
    await waitFor(() => expect(screen.queryByText('Remove this charge from bill B00005?')).toBeNull())
    expect(del).not.toHaveBeenCalled()

    del.mockResolvedValue({ data: bill({ items: [], subtotal: 0, total: 0, due: 0 }) })
    fireEvent.click(button('Remove'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove charge' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith('/bills/5/items/9'))
  })

  it('asks before money goes back, saying how much, to whom and how', async () => {
    await open()
    fireEvent.click(button('Give a refund instead'))
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '100' } })
    fireEvent.click(button('Refund ₹100'))
    await screen.findByText('Refund ₹100 to Sample Patient?')
    expect(screen.getByText('Bill B00005 · by Cash')).toBeTruthy()
    fireEvent.click(button('Go back'))
    await waitFor(() => expect(screen.queryByText('Refund ₹100 to Sample Patient?')).toBeNull())
    expect(post).not.toHaveBeenCalled()

    post.mockResolvedValue({ data: bill({ paid: 200, due: 600 }) })
    fireEvent.click(button('Refund ₹100'))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Refund ₹100' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toMatchObject({ type: 'refund', amount: '100', mode: 'cash' })
  })

  it('takes a payment once, however quickly it is sent twice', async () => {
    await open()
    let answer: (value: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const form = button('Collect payment').closest('form')!
    fireEvent.submit(form)
    fireEvent.submit(form)
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Saving…' }).length).toBe(2))
    expect(post).toHaveBeenCalledTimes(1)
    answer({ data: bill({ paid: 800, due: 0 }) })
    await waitFor(() => expect(button('Collect payment')).toBeTruthy())
  })

  it('cancels a bill only after a last question naming it and the money that goes back', async () => {
    await open()
    fireEvent.click(screen.getByText('Cancel this bill'))
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'entered for the wrong patient' } })
    fireEvent.click(button('Cancel bill and refund ₹300'))
    await screen.findByText('Cancel bill B00005?')
    expect(screen.getByText('Sample Patient · PH000003 · ₹800')).toBeTruthy()
    expect(screen.getByText(/₹300 is given back by Cash\. This cannot be undone\./)).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(button('Keep the bill')))
    fireEvent.click(button('Keep the bill'))
    await waitFor(() => expect(screen.queryByText('Cancel bill B00005?')).toBeNull())
    expect(post).not.toHaveBeenCalled()

    post.mockResolvedValue({ data: bill({ cancelled_at: '2026-11-30 11:00:00', cancel_reason: 'entered for the wrong patient' }) })
    fireEvent.click(button('Cancel bill and refund ₹300'))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel bill and refund ₹300' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/bills/5/cancel', { reason: 'entered for the wrong patient', refund_mode: 'cash' }))
  })
})
