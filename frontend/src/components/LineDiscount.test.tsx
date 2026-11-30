import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from './AskHost'
import type { Day } from './dayBillsData'
import { DayLines } from './DayBills'

const put = vi.fn()
vi.mock('../api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn(), put: (...args: unknown[]) => put(...args), delete: vi.fn() },
  fieldErrors: (err: { errors?: Record<string, string> }) => err?.errors ?? {},
}))
const user = { role: 'frontdesk', can_front_desk: true, can_delete_bills: false }
vi.mock('../auth', () => ({ useAuth: () => ({ user }) }))

const patient = { id: 7, uhid: 'PH000007', title: null, name: 'Sample Mother', gender: 'female', age_label: '56y', mobile: '9000000007' }
const bill = (over: Partial<Day['bills'][number]> = {}): Day['bills'][number] => ({
  id: 31, bill_no: 'B000031', kind: 'lab', order_no: 'L000041', created_at: '2026-11-30 10:05', appointment_id: null, doctor: null, subtotal: 780, discount: 0, tax: 0, total: 780, paid: 0, due: 780, moved_to_ipd: 0,
  cancelled_at: null, cancel_reason: null, discount_reason: null, discount_allowed_by: null,
  items: [{ id: 1, description: 'CBP', quantity: 2, unit_price: 350, discount: 0, gst_percent: 0, amount: 700 }, { id: 2, description: 'FBS', quantity: 1, unit_price: 80, discount: 0, gst_percent: 0, amount: 80 }],
  payments: [],
  ...over,
})
const dayOf = (b: Day['bills'][number]): Day => ({ date: '2026-11-30', patient, bills: [b], total: b.total, paid: b.paid, due: b.due, deposit_balance: 0 })

afterEach(() => {
  cleanup()
  put.mockReset()
})

const show = (b: Day['bills'][number], changed = vi.fn()) =>
  render(
    <>
      <DayLines day={dayOf(b)} patientName="Sample Mother" onOpenBill={vi.fn()} onChange={changed} />
      <AskHost />
    </>,
  )
const type = (box: HTMLElement, label: string, value: string) => fireEvent.change(within(box).getByLabelText(label), { target: { value } })

describe('the discount on a line already on a bill', () => {
  it('is given from the line’s own cell, for a lab test as for a service, with its reason asked once', async () => {
    const changed = vi.fn()
    put.mockResolvedValue({ data: {} })
    show(bill(), changed)

    fireEvent.click(screen.getByRole('button', { name: 'Give a discount on CBP' }))
    const box = await screen.findByRole('dialog', { name: 'Discount on CBP' })
    // Two at ₹350: the discount is of the whole line, and nothing is sent until an amount is typed.
    expect(within(box).getByText(/2 × ₹350/)).toBeTruthy()
    expect((within(box).getByRole('button', { name: 'Save discount' }) as HTMLButtonElement).disabled).toBe(true)

    // Typed as a percentage, it shows the rupees it comes to; more than the line cannot be saved.
    fireEvent.click(within(box).getByRole('button', { name: '%' }))
    type(box, 'Discount on CBP in percent', '10')
    expect(within(box).getByText('= ₹70')).toBeTruthy()
    expect(within(box).getByText('₹630')).toBeTruthy()
    type(box, 'Discount on CBP in percent', '120')
    expect((within(box).getByRole('button', { name: 'Save discount' }) as HTMLButtonElement).disabled).toBe(true)
    type(box, 'Discount on CBP in percent', '10')

    // The first discount on a bill says why and who allowed it.
    fireEvent.change(within(box).getByPlaceholderText('Why it is given'), { target: { value: 'Staff family' } })
    fireEvent.change(within(box).getByPlaceholderText('Who allowed it'), { target: { value: 'Dr Sample Rao' } })
    fireEvent.click(within(box).getByRole('button', { name: 'Save discount' }))

    await waitFor(() => expect(put).toHaveBeenCalledWith('/bills/31/items/1', { line_discount: 70, discount_reason: 'Staff family', discount_allowed_by: 'Dr Sample Rao' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discount on CBP' })).toBeNull())
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('shows what is already given, keeps the bill’s reason, and takes the discount off again', async () => {
    put.mockResolvedValue({ data: {} })
    const discounted = bill({ subtotal: 680, total: 680, due: 680, discount_reason: 'Staff family', discount_allowed_by: 'Dr Sample Rao' })
    discounted.items[0] = { ...discounted.items[0], discount: 100, amount: 600 }
    show(discounted)

    // The amount in the cell is the way in; a line with none says "Add".
    const cell = screen.getByRole('button', { name: 'Discount on CBP: ₹100. Change it' })
    expect(cell.textContent).toBe('₹100')
    expect(screen.getByRole('button', { name: 'Give a discount on FBS' }).textContent).toBe('Add')
    fireEvent.click(cell)
    const box = await screen.findByRole('dialog', { name: 'Discount on CBP' })
    expect((within(box).getByLabelText('Discount on CBP in rupees') as HTMLInputElement).value).toBe('100')
    // The reason is on the bill already: shown, not asked again.
    expect(within(box).getByText('Discount on this bill: Staff family · allowed by Dr Sample Rao')).toBeTruthy()
    expect(within(box).queryByPlaceholderText('Why it is given')).toBeNull()

    type(box, 'Discount on CBP in rupees', '')
    fireEvent.click(within(box).getByRole('button', { name: 'Take the discount off' }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/bills/31/items/1', { line_discount: 0 }))
  })

  it('gives back what was paid above the new amount, asked first, by the way it was paid', async () => {
    put.mockResolvedValue({ data: {} })
    show(bill({ paid: 780, due: 0, payments: [{ type: 'payment', mode: 'upi', amount: 780 }], discount_reason: 'Camp or offer', discount_allowed_by: 'Dr Sample Rao' }))

    fireEvent.click(screen.getByRole('button', { name: 'Give a discount on FBS' }))
    const box = await screen.findByRole('dialog', { name: 'Discount on FBS' })
    type(box, 'Discount on FBS in rupees', '30')
    expect((within(box).getByLabelText('Refund mode') as HTMLSelectElement).value).toBe('upi')
    fireEvent.click(within(box).getByRole('button', { name: 'Save and refund ₹30' }))

    // Money going back is asked once more, and nothing is sent on "Go back".
    const sure = await screen.findByRole('alertdialog', { name: 'Save the discount and refund ₹30?' })
    fireEvent.click(within(sure).getByRole('button', { name: 'Go back' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(put).not.toHaveBeenCalled()

    fireEvent.click(within(box).getByRole('button', { name: 'Save and refund ₹30' }))
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Save the discount and refund ₹30?' })).getByRole('button', { name: 'Save and refund ₹30' }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/bills/31/items/2', { line_discount: 30, refund_excess: true, refund_mode: 'upi' }))
  })

  it('is not offered on a bill that has gone onto an IPD bill, nor on a cancelled one', () => {
    show(bill({ moved_to_ipd: 780 }))
    expect(screen.queryByRole('button', { name: 'Give a discount on CBP' })).toBeNull()
    cleanup()
    show(bill({ cancelled_at: '2026-11-30 11:00', cancel_reason: 'Entered twice' }))
    expect(screen.queryByRole('button', { name: 'Give a discount on CBP' })).toBeNull()
  })

  it('says why the server refused, and stays open with what was typed', async () => {
    put.mockRejectedValue({ errors: { line_discount: 'This bill belongs to a day that is closed.' } })
    show(bill({ discount_reason: 'Camp or offer', discount_allowed_by: 'Dr Sample Rao' }))
    fireEvent.click(screen.getByRole('button', { name: 'Give a discount on FBS' }))
    const box = await screen.findByRole('dialog', { name: 'Discount on FBS' })
    type(box, 'Discount on FBS in rupees', '30')
    fireEvent.click(within(box).getByRole('button', { name: 'Save discount' }))
    expect(await within(box).findByText('This bill belongs to a day that is closed.')).toBeTruthy()
    expect((within(box).getByLabelText('Discount on FBS in rupees') as HTMLInputElement).value).toBe('30')
  })
})
