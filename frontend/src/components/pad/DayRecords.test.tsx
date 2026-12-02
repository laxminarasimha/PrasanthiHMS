import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { boughtOn, readDayRecords, type DaySale } from '../../dayRecords'
import { EarlierDays, LabOfDay, PharmacyOfDay } from './DayRecords'

afterEach(cleanup)

const sales: DaySale[] = [
  { id: 1, bill_no: 'P00001', at: '2026-11-30 10:40', from_prescription: false, medicines: [{ name: 'Sample Tablet 500mg', quantity: 10 }, { name: 'Sample Syrup', quantity: 1 }] },
  { id: 2, bill_no: 'P00002', at: '2026-11-30 17:05', from_prescription: true, medicines: [{ name: 'sample tablet 500mg ', quantity: 5 }] },
]

describe('what the lab and the pharmacy did on the day of a visit', () => {
  it('takes only a full answer as the day’s records', () => {
    expect(readDayRecords({ message: 'Not found' })).toBeNull()
    expect(readDayRecords(null)).toBeNull()
    expect(readDayRecords({ day: '2026-11-30', lab: [], pharmacy: [], earlier: [] })).not.toBeNull()
  })

  it('counts a medicine bought on two bills once', () => {
    expect(boughtOn(sales)).toEqual([{ name: 'Sample Tablet 500mg', quantity: 15 }, { name: 'Sample Syrup', quantity: 1 }])
  })

  it('shows the day’s tests by themselves, with how far each has got', () => {
    render(<LabOfDay dayWord="today" orders={[{ id: 3, order_no: 'L00003', at: '2026-11-30 09:00', from_pad: false, tests: [{ name: 'CBP', stage: 'approved', outside: false, abnormal: 2 }, { name: 'TSH', stage: 'booked', outside: true, abnormal: 0 }, { name: 'Widal', stage: 'collected', outside: false, abnormal: 0 }] }]} />)
    expect(screen.getByLabelText('Tests at our lab today').textContent).toContain('booked at the front desk or the lab')
    expect(screen.getByText('reported · 2 outside the normal range')).toBeTruthy()
    expect(screen.getByText('sent to an outside lab')).toBeTruthy()
    expect(screen.getByText('result awaited')).toBeTruthy()
  })

  it('puts a pharmacy medicine on the prescription only when it is added, and offers none where the visit is only read', () => {
    const onAdd = vi.fn()
    const { rerender } = render(<PharmacyOfDay sales={sales} dayWord="today" has={(name) => name.trim().toLowerCase() === 'sample syrup'} onAdd={onAdd} />)
    expect(screen.getAllByText('On the prescription')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Add Sample Tablet 500mg to the prescription' }))
    expect(onAdd).toHaveBeenCalledWith(['Sample Tablet 500mg'])
    // Only one medicine is still to add, so there is no "add all".
    expect(screen.queryByText(/^Add all/)).toBeNull()

    rerender(<PharmacyOfDay sales={sales} dayWord="on 30 Nov 2026" has={() => false} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/billed from a prescription on the pad/)).toBeTruthy()
  })

  it('shows the earlier days at a review, and continues what was bought then', () => {
    const onContinue = vi.fn()
    render(
      <EarlierDays
        visitDay="2026-11-30"
        has={() => false}
        onContinue={onContinue}
        days={[
          { day: '2026-11-29', doctors: ['Dr Sample Rao'], written: false, lab: [], pharmacy: sales },
          { day: '2026-11-02', doctors: [], written: false, lab: [{ id: 3, order_no: 'L00003', at: '2026-11-02 09:00', from_pad: false, tests: [{ name: 'CBP', stage: 'reported', outside: false, abnormal: 0 }] }], pharmacy: [] },
        ]}
      />,
    )
    expect(screen.getByText(/the day before · Dr Sample Rao · nothing written on the pad/)).toBeTruthy()
    expect(screen.getByText(/28 days before · no visit that day/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue all 2' }))
    expect(onContinue).toHaveBeenCalledWith(['Sample Tablet 500mg', 'Sample Syrup'])
  })
})
