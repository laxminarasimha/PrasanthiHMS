import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { today } from '../format'
import type { Appointment } from '../types'
import { FrontDesk } from './FrontDesk'

const get = vi.fn()
vi.mock('../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  shownOnScreen: { shownOnScreen: true },
  fieldErrors: () => ({}),
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'frontdesk', can_front_desk: true, can_ipd: true } }) }))

const doctor = { id: 2, name: 'Dr Sample Rao' }
const visit: Appointment = {
  id: 1, scheduled_at: `${today()} 10:45`, duration_minutes: 15, status: 'arrived', token_no: 1, notes: null, booked_via: null,
  patient: { id: 1, uhid: 'PH000001', name: 'Sample Mother', gender: 'female', age: 56, age_label: '56y', title: null, mobile: '9000000001' },
  doctor, service: null, bills: [],
}

/** Where the screen's address is: the day, filters and search the front desk keeps in it. */
function Where() {
  const at = useLocation()
  return <output data-testid="where">{at.pathname + at.search}</output>
}

let root: HTMLElement
beforeEach(() => {
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/appointments' ? { data: [visit], counts: { arrived: 1 } } : url === '/doctors' ? [doctor] : [] }))
  root = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'root' }))
})
afterEach(() => {
  cleanup()
  root.remove()
  get.mockReset()
})

const where = () => screen.getByTestId('where').textContent

describe('the front desk’s New appointment and New bill windows', () => {
  it.each([
    ['+ New appointment', 'New appointment'],
    ['+ New bill', 'New bill'],
  ])('%s: the page behind is out of reach and still, Escape closes it, the keyboard goes back, the filters stay', async (button, title) => {
    render(
      <MemoryRouter initialEntries={['/front-desk?status=arrived&q=Sample']}>
        <FrontDesk />
        <Where />
      </MemoryRouter>,
      { container: root },
    )
    await waitFor(() => expect(screen.getAllByText('Sample Mother').length).toBeGreaterThan(0))
    const before = where()
    expect(before).toContain('status=arrived')
    expect(before).toContain('q=Sample')

    const opener = screen.getByRole('button', { name: button })
    opener.focus()
    fireEvent.click(opener)
    const box = await screen.findByRole('dialog', { name: title })
    expect(box.getAttribute('aria-modal')).toBe('true')
    // Drawn over the page, not inside it, and the page is inert, hidden from screen readers and does not scroll.
    expect(root.contains(box)).toBe(false)
    expect(root.hasAttribute('inert')).toBe(true)
    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(document.documentElement.classList.contains('window-open')).toBe(true)
    // The keyboard is in the window: its first box to type in.
    await waitFor(() => expect(box.contains(document.activeElement)).toBe(true))

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: title })).toBeNull())
    expect(root.hasAttribute('inert')).toBe(false)
    expect(document.documentElement.classList.contains('window-open')).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: button }))
    // The day list's address, its filters and search, are as they were.
    expect(where()).toBe(before)
  })
})
