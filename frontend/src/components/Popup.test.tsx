import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from './AskHost'
import { Popup } from './Popup'

afterEach(cleanup)

const back = () => document.querySelector('.modal-back:last-of-type') as HTMLElement

describe('a window over the page', () => {
  it('closes on a click outside while nothing has been typed in it', () => {
    const close = vi.fn()
    render(
      <Popup title="Summary of the day" onClose={close}>
        <p>Figures</p>
      </Popup>,
    )
    fireEvent.mouseDown(back())
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('keeps what was typed: a click outside only nudges, and Escape asks first', async () => {
    const close = vi.fn()
    render(
      <>
        <Popup title="New appointment" onClose={close} onSubmit={(e) => e.preventDefault()}>
          <label>
            Notes <input />
          </label>
        </Popup>
        <AskHost />
      </>,
    )
    const notes = screen.getByLabelText('Notes')
    fireEvent.input(notes, { target: { value: 'Wants the morning slot' } })
    fireEvent.mouseDown(back())
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'New appointment' }).className).toContain('nudge')

    fireEvent.keyDown(notes, { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())
    expect(close).not.toHaveBeenCalled()

    fireEvent.keyDown(notes, { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  })

  it('closes only the window on top when Escape is pressed with two open', () => {
    const under = vi.fn()
    const over = vi.fn()
    render(
      <>
        <Popup title="Payroll for November" onClose={under}>
          <p>Lines</p>
        </Popup>
        <Popup title="Type your password again" onClose={over}>
          <p>Why</p>
        </Popup>
      </>,
    )
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(over).toHaveBeenCalledTimes(1)
    expect(under).not.toHaveBeenCalled()
  })

  it('opens at its top when asked to, not at a box to type in at its foot', async () => {
    render(
      <Popup title="Bills for Ramesh" focus="window" onClose={() => {}} actions={<button type="button">Print all</button>}>
        <p>The bills</p>
        <label>
          Amount <input />
        </label>
      </Popup>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Bills for Ramesh' })
    await waitFor(() => expect(document.activeElement).toBe(dialog))
    expect(screen.getByRole('button', { name: 'Print all' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  })
})
