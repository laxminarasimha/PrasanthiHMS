import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, useLocation, useSearchParams } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import { dayIn, useKeptInAddress } from './rangeInAddress'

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
