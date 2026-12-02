import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabOrder } from '../types'
import { LabResultsTable } from './LabResultsTable'

const line = (id: number, parameter: string, value: string | null, flag: 'high' | 'low' | null = null, more: object = {}) => ({ id, parameter, is_heading: false, unit: 'mg/dL', reference_range: '70 - 110', method: null, value, flag, ...more })
const order = (id: number, day: string, items: object[]) => ({ id, order_no: `L0000${id}`, status: 'completed', ordered_at: `${day} 09:00`, items }) as unknown as LabOrder
const item = (id: number, test: string, day: string | null, results: object[]) => ({ id, test_name: test, reported_at: day ? `${day} 11:00` : null, results })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-02T10:30:00+05:30'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the lab’s results as a sheet in the visit pad', () => {
  it('puts each reading in a row and each day in a column, newest first, and marks what is outside its range', () => {
    render(
      <LabResultsTable
        orders={[
          order(1, '2026-11-20', [item(1, 'Fasting Blood Sugar', '2026-11-20', [line(1, 'Fasting Blood Sugar', '98')])]),
          order(2, '2026-12-02', [
            item(2, 'Fasting Blood Sugar', '2026-12-02', [line(2, 'Fasting Blood Sugar', '142', 'high')]),
            item(3, 'Complete Blood Picture', '2026-12-02', [line(3, 'Differential count', null, null, { is_heading: true }), line(4, 'Haemoglobin', '9.8', 'low', { unit: 'g/dL', reference_range: '12 - 15' }), line(5, 'Platelets', '')]),
            // Not reported yet: nothing of it shows.
            item(4, 'Lipid Profile', null, [line(6, 'Cholesterol', null)]),
          ]),
        ]}
      />,
    )
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Test', 'Units', 'Today', '20 Nov 2026', 'Range'])
    const sugar = screen.getAllByRole('row').find((r) => r.textContent?.startsWith('Fasting Blood Sugar'))!
    expect(within(sugar).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Fasting Blood Sugar', 'mg/dL', '142 ↑', '98', '70 - 110'])
    expect(within(sugar).getByText('142 ↑').className).toContain('out')
    // A reading under its test's name; headings and empty lines are left out.
    const hb = screen.getAllByRole('row').find((r) => r.textContent?.includes('Haemoglobin'))!
    expect(within(hb).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Complete Blood PictureHaemoglobin', 'g/dL', '9.8 ↓', '', '12 - 15'])
    expect(screen.queryByText('Differential count')).toBeNull()
    expect(screen.queryByText('Platelets')).toBeNull()
    expect(screen.queryByText('Cholesterol')).toBeNull()
    expect(screen.getByText('2 outside the range')).toBeTruthy()
  })

  it('shows the latest three days until the earlier ones are asked for, and nothing at all before the lab has reported', () => {
    const days = ['2026-11-01', '2026-11-10', '2026-11-20', '2026-12-02']
    const view = render(<LabResultsTable orders={days.map((d, i) => order(i + 1, d, [item(i + 1, 'Fasting Blood Sugar', d, [line(i + 1, 'Fasting Blood Sugar', String(90 + i))])]))} />)
    expect(screen.getAllByRole('columnheader')).toHaveLength(6)
    fireEvent.click(screen.getByRole('button', { name: 'Earlier days too (1)' }))
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toContain('01 Nov 2026')
    view.unmount()
    const { container } = render(<LabResultsTable orders={[order(9, '2026-12-02', [item(9, 'Lipid Profile', null, [])])]} />)
    expect(container.textContent).toBe('')
  })
})
