import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Todo } from './Todo'

const get = vi.fn()
vi.mock('../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  fieldErrors: () => ({ _: 'Something went wrong. Please try again.' }),
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { id: 9, name: 'Sample Nurse', role: 'nurse' } }) }))

afterEach(() => {
  cleanup()
  get.mockReset()
})

const bed = (n: number) => ({ text: `Ward A · Bed ${n} · Sample Patient ${n}`, detail: 'Due 2 PM: Inj Sample 1 g · Due 2 PM: Tab Sample 500 mg · Due 2 PM: Syp Sample', to: `/ipd/${n}?tab=charts&part=medicines` })

/** The nurse's To do, as the server answers it: one IPD line whose count is the medicines, with a row per bed. */
const screenWith = (item: Record<string, unknown>) => ({
  today: '2026-11-29',
  can_give: false,
  waiting: [{ key: 'ipd', label: 'Inpatients', items: [{ key: 'medicines_due', label: 'Medicines due now or overdue', help: 'Due from an hour before the time on the chart.', to: '/ipd?view=ward', urgent: false, ...item }] }],
  tasks: [],
  done: [],
})

/** Shows the To do with this answer and opens its line; the rows under it, with the link to the screen. */
const openLine = async (answer: ReturnType<typeof screenWith>) => {
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/todo' ? answer : [] }))
  render(
    <MemoryRouter>
      <Todo />
    </MemoryRouter>,
  )
  fireEvent.click(await screen.findByRole('button', { name: /Medicines due now or overdue/ }))
  return screen.getByText('Open the screen to do this').closest('.todo-rows') as HTMLElement
}

describe('the To do line of waiting work', () => {
  it('says no "and N more" when every row is shown, though it counts more medicines than beds', async () => {
    // Two beds with three medicines each: six to give, both beds listed.
    const rows = await openLine(screenWith({ count: 6, rows: [bed(1), bed(2)], more: 0 }))
    expect(within(rows).getAllByRole('link').map((a) => a.textContent)).toEqual(['Ward A · Bed 1 · Sample Patient 1', 'Ward A · Bed 2 · Sample Patient 2', 'Open the screen to do this'])
    expect(rows.textContent).not.toMatch(/more/)
  })

  it('says how many rows were left out, as the server counted them', async () => {
    // Ten beds with four medicines each: forty to give, eight beds listed and two left out.
    const rows = await openLine(screenWith({ count: 40, rows: [1, 2, 3, 4, 5, 6, 7, 8].map(bed), more: 2 }))
    expect(within(rows).getByText(/^and 2 more\./)).toBeTruthy()
  })

  it('says nothing of rows left out when the server does not say', async () => {
    const rows = await openLine(screenWith({ count: 9, rows: [bed(1)] }))
    expect(rows.textContent).not.toMatch(/more/)
  })
})
