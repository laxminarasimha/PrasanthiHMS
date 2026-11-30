import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { today } from '../format'
import { DayStepper } from './DayStepper'

afterEach(cleanup)

describe('the day of a list', () => {
  it('steps a day back or on with its arrows, across the end of a month and of a year', () => {
    const onChange = vi.fn()
    const view = render(<DayStepper value="2026-12-31" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'The day after' }))
    expect(onChange).toHaveBeenLastCalledWith('2027-01-01')
    view.rerender(<DayStepper value="2026-03-01" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'The day before' }))
    expect(onChange).toHaveBeenLastCalledWith('2026-02-28')
  })

  it('offers Today only while another day is shown, and goes back to it', () => {
    const onChange = vi.fn()
    const view = render(<DayStepper value={today()} onChange={onChange} />)
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull()
    view.rerender(<DayStepper value="2026-01-15" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(onChange).toHaveBeenLastCalledWith(today())
  })

  it('stays put while the list is being searched across every day', () => {
    render(<DayStepper value="2026-01-15" onChange={vi.fn()} disabled />)
    expect((screen.getByRole('button', { name: 'The day after' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull()
  })
})
