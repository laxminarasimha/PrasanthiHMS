import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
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
    fireEvent.click(back())
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('does not close on a press alone: the rest of a tap cannot land on the page under the cover', () => {
    const close = vi.fn()
    render(
      <Popup title="Summary of the day" onClose={close}>
        <p>Figures</p>
      </Popup>,
    )
    // Pressed outside, let go inside (or the other way round, selecting words): not a click outside.
    fireEvent.mouseDown(back())
    expect(close).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Figures'))
    fireEvent.mouseDown(screen.getByText('Figures'))
    fireEvent.click(back())
    expect(close).not.toHaveBeenCalled()
  })

  it('keeps the page behind still and out of reach while it is open', () => {
    const root = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'root' }))
    try {
      const view = render(
        <Popup title="Summary of the day" onClose={() => undefined}>
          <p>Figures</p>
        </Popup>,
      )
      expect(root.hasAttribute('inert')).toBe(true)
      expect(root.getAttribute('aria-hidden')).toBe('true')
      expect(document.documentElement.classList.contains('window-open')).toBe(true)
      view.unmount()
      expect(root.hasAttribute('inert')).toBe(false)
      expect(document.documentElement.classList.contains('window-open')).toBe(false)
    } finally {
      root.remove()
    }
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
    fireEvent.click(back())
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

  it('does not count typing in a smaller window opened from inside it as its own', () => {
    const close = vi.fn()
    function Two() {
      const [inner, setInner] = useState(true)
      return (
        <Popup title="The patient’s bills" onClose={close}>
          <p>Lines</p>
          {inner && (
            <Popup title="Discount on ECG" onClose={() => undefined} foot={<button type="button" onClick={() => setInner(false)}>Save discount</button>}>
              <input aria-label="Discount" />
            </Popup>
          )}
        </Popup>
      )
    }
    render(<Two />)
    // Typed in the small window, which then saves and goes.
    fireEvent.input(screen.getByLabelText('Discount'), { target: { value: '50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save discount' }))
    expect(screen.queryByLabelText('Discount')).toBeNull()
    // Nothing was typed in the window behind: a click outside closes it at once, with no nudge and no question.
    fireEvent.mouseDown(back())
    fireEvent.click(back())
    expect(close).toHaveBeenCalledTimes(1)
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

  it('keeps the keyboard inside: Tab goes round its own buttons and boxes, never to the page behind', async () => {
    render(
      <>
        <button type="button">On the page</button>
        <Popup title="Collect payment" onClose={() => {}} onSubmit={(e) => e.preventDefault()} foot={<button type="submit">Collect</button>}>
          <label>
            Amount <input />
          </label>
        </Popup>
      </>,
    )
    const amount = screen.getByLabelText('Amount')
    await waitFor(() => expect(document.activeElement).toBe(amount))
    const collect = screen.getByRole('button', { name: 'Collect' })
    collect.focus()
    // From the last control, Tab goes back to the first (the Close button at the top), not to the page.
    fireEvent.keyDown(collect, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(collect)
    // With the keyboard somehow on the page behind, Tab brings it back in.
    screen.getByRole('button', { name: 'On the page' }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }))
  })

  it('puts the page behind out of reach while open, and gives the keyboard back to its opener on closing', async () => {
    const page = document.createElement('div')
    page.id = 'root'
    document.body.appendChild(page)
    function Page() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Summary
          </button>
          {open && (
            <Popup title="Summary of the day" onClose={() => setOpen(false)}>
              <p>Figures</p>
            </Popup>
          )}
        </>
      )
    }
    render(<Page />, { container: page })
    const opener = screen.getByRole('button', { name: 'Summary' })
    opener.focus()
    fireEvent.click(opener)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Summary of the day' })))
    expect(page.hasAttribute('inert')).toBe(true)
    expect(page.getAttribute('aria-hidden')).toBe('true')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Figures')).toBeNull())
    expect(page.hasAttribute('inert')).toBe(false)
    expect(page.hasAttribute('aria-hidden')).toBe(false)
    expect(document.activeElement).toBe(opener)
    page.remove()
  })

  it('asks before Close loses what was typed, but not for a search, nor once it has been sent', async () => {
    const close = vi.fn()
    render(
      <>
        <Popup title="Bills for Ramesh" onClose={close} onSubmit={(e) => e.preventDefault()} foot={<button type="submit">Collect</button>}>
          <input type="search" aria-label="Find a service" />
          <label>
            Amount <input />
          </label>
        </Popup>
        <AskHost />
      </>,
    )
    fireEvent.input(screen.getByLabelText('Find a service'), { target: { value: 'ecg' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(close).toHaveBeenCalledTimes(1)

    fireEvent.input(screen.getByLabelText('Amount'), { target: { value: '500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())
    expect(close).toHaveBeenCalledTimes(1)

    // Sent: the window stays open with the payment taken, and closes without asking.
    fireEvent.click(screen.getByRole('button', { name: 'Collect' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('asks while the window says its work is not saved, also after a send it refused', async () => {
    const close = vi.fn()
    render(
      <>
        <Popup title="New order" onClose={close} onSubmit={(e) => e.preventDefault()} unsaved foot={<button type="submit">Save order</button>}>
          <label>
            Medicine <input />
          </label>
        </Popup>
        <AskHost />
      </>,
    )
    fireEvent.input(screen.getByLabelText('Medicine'), { target: { value: 'Inj Sample 1 g' } })
    // Sent, and refused by the form: the window still holds the work.
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }))
    fireEvent.mouseDown(back())
    fireEvent.click(back())
    expect(screen.getByRole('dialog', { name: 'New order' }).className).toContain('nudge')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())
    expect(close).not.toHaveBeenCalled()
  })

  it('cannot be closed while a save from it is on its way', async () => {
    const close = vi.fn()
    const { rerender } = render(
      <Popup title="New order" onClose={close} busy>
        <label>
          Medicine <input />
        </label>
      </Popup>,
    )
    const closeButton = screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement
    expect(closeButton.disabled).toBe(true)
    fireEvent.click(closeButton)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.mouseDown(back())
    fireEvent.click(back())
    expect(close).not.toHaveBeenCalled()

    // Answered: it closes as before.
    rerender(
      <Popup title="New order" onClose={close}>
        <label>
          Medicine <input />
        </label>
      </Popup>,
    )
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
  })
})
