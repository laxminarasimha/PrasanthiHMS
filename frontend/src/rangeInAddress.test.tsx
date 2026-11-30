import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, useLocation, useSearchParams } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dayIn, useAskedRecord, useBringIntoView, useKeptInAddress, useLandOn } from './rangeInAddress'

afterEach(cleanup)

/** A day list as the screens have it: its own state, read from the address once, written back as it changes. */
function DayList() {
  const [params] = useSearchParams()
  const [day, setDay] = useState(() => dayIn(params) ?? '2026-11-29')
  const [query, setQuery] = useState(() => params.get('q') ?? '')
  useKeptInAddress({ open: '', day: day === '2026-11-29' ? '' : day, q: query })
  const where = useLocation()
  return (
    <>
      <input aria-label="Day" value={day} onChange={(e) => setDay(e.target.value)} />
      <input aria-label="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
      <output>{where.search}</output>
    </>
  )
}
const address = () => screen.getByRole('status').textContent

describe('a screen’s choices kept in its address', () => {
  it('opens on what the address holds, takes out a one-time choice, and keeps what it does not know about', () => {
    render(
      <MemoryRouter initialEntries={['/front-desk?day=2026-11-12&open=7&tab=x']}>
        <DayList />
      </MemoryRouter>,
    )
    expect((screen.getByLabelText('Day') as HTMLInputElement).value).toBe('2026-11-12')
    expect(address()).toBe('?day=2026-11-12&tab=x')
  })

  it('writes each change, and leaves out what is at its usual value', () => {
    render(
      <MemoryRouter initialEntries={['/front-desk']}>
        <DayList />
      </MemoryRouter>,
    )
    expect(address()).toBe('')
    act(() => {
      fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2026-11-12' } })
    })
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'colt' } })
    expect(address()).toBe('?day=2026-11-12&q=colt')
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2026-11-29' } })
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: '' } })
    expect(address()).toBe('')
  })

  it('does not take a day it cannot read', () => {
    expect(dayIn(new URLSearchParams('day=12-11-2026'))).toBeNull()
    expect(dayIn(new URLSearchParams('day=2026-11-12'))).toBe('2026-11-12')
  })
})

/** A list as the screens have it: a To do card names one row, which is marked and brought into view. */
function Requests() {
  const asked = useAskedRecord('request')
  useBringIntoView(asked ? `leave-${asked}` : null, true)
  const where = useLocation()
  return (
    <>
      <table>
        <tbody>
          {[4, 5, 6].map((id) => (
            <tr key={id} id={`leave-${id}`} className={id === asked ? 'asked' : ''}>
              <td>Request {id}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <output>{where.search}</output>
    </>
  )
}

describe('a record named by a To do card', () => {
  it('is marked and brought into view once, and the address lets it go', async () => {
    const scrolled = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrolled
    render(
      <MemoryRouter initialEntries={['/workforce/leave?show=pending&request=5']}>
        <Requests />
      </MemoryRouter>,
    )
    expect(screen.getByText('Request 5').closest('tr')!.className).toBe('asked')
    expect(screen.getByText('Request 4').closest('tr')!.className).toBe('')
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(scrolled.mock.contexts[0]).toBe(screen.getByText('Request 5').closest('tr'))
    expect(screen.getByRole('status').textContent).toBe('?show=pending')
  })
})


/** A part of the chart as the parts have it: its form brought into view when a link named the part and its data came. */
function Part({ named, ready }: { named: boolean; ready: boolean }) {
  const form = useLandOn<HTMLFormElement>(named, ready)
  const [typed, setTyped] = useState('')
  return ready ? (
    <form ref={form} aria-label="Round">
      <input aria-label="Pulse" value={typed} onChange={(e) => setTyped(e.target.value)} />
    </form>
  ) : (
    <p>Loading chart…</p>
  )
}

describe('a place named by a link', () => {
  it('is brought into view once its data has come, and only once: typing there never moves the page', () => {
    const scrolled = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrolled
    const { rerender } = render(<Part named ready={false} />)
    expect(scrolled).not.toHaveBeenCalled()
    rerender(<Part named ready />)
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(scrolled.mock.contexts[0]).toBe(screen.getByRole('form', { name: 'Round' }))
    expect(scrolled.mock.calls[0]).toEqual([{ block: 'center' }])
    fireEvent.change(screen.getByLabelText('Pulse'), { target: { value: '84' } })
    rerender(<Part named ready />)
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  it('is left where it is when it was reached by a tap', () => {
    const scrolled = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrolled
    render(<Part named={false} ready />)
    expect(scrolled).not.toHaveBeenCalled()
  })
})
