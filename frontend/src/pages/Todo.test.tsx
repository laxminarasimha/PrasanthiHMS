import { cleanup, render, screen } from '@testing-library/react'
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

/** Shows the To do with this answer: the cards of its one kind of waiting work, each a link to what it opens. */
const cardsOf = async (answer: ReturnType<typeof screenWith>) => {
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/todo' ? answer : [] }))
  render(
    <MemoryRouter>
      <Todo />
    </MemoryRouter>,
  )
  const group = (await screen.findByRole('heading', { name: /^Inpatients/ })).parentElement as HTMLElement
  return Array.from(group.querySelectorAll<HTMLAnchorElement>('li.todo-card > a'))
}
const said = (card: HTMLAnchorElement) => card.querySelector('strong')?.textContent

describe('the To do cards of waiting work', () => {
  it('ends in no "and N more" card when every row is shown, though it counts more medicines than beds', async () => {
    // Two beds with three medicines each: six to give, both beds listed, each card opening that patient's chart.
    const cards = await cardsOf(screenWith({ count: 6, rows: [bed(1), bed(2)], more: 0 }))
    expect(cards.map(said)).toEqual(['Ward A · Bed 1 · Sample Patient 1', 'Ward A · Bed 2 · Sample Patient 2'])
    expect(cards.map((a) => a.getAttribute('href'))).toEqual(['/ipd/1?tab=charts&part=medicines', '/ipd/2?tab=charts&part=medicines'])
  })

  it('says how many rows were left out, as the server counted them, on a card for the Ward view', async () => {
    // Twenty-seven beds with two medicines each: fifty-four to give, twenty-five beds listed and two left out.
    const cards = await cardsOf(screenWith({ count: 54, rows: Array.from({ length: 25 }, (_, i) => bed(i + 1)), more: 2 }))
    expect(cards).toHaveLength(26)
    const last = cards[cards.length - 1]
    expect(said(last)).toBe('and 2 more')
    expect(last.getAttribute('href')).toBe('/ipd?view=ward')
  })

  it('says nothing of rows left out when the server does not say', async () => {
    const cards = await cardsOf(screenWith({ count: 9, rows: [bed(1)] }))
    expect(cards.map(said)).toEqual(['Ward A · Bed 1 · Sample Patient 1'])
  })
})
