import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { AskHost } from './AskHost'
import { Popup } from './Popup'
import { PanelClose, SidePanel } from './SidePanel'

afterEach(() => {
  const back = screen.queryAllByRole('button').find((b) => b.textContent === 'Keep typing')
  if (back) fireEvent.click(back)
  cleanup()
})

/** A list with a side panel, as the screens have it: a row opens a bill beside the list. */
function List({ withWindow = false }: { withWindow?: boolean }) {
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState(0)
  return (
    <>
      <input type="search" aria-label="Find a bill" />
      <button type="button" onClick={() => setOpen(true)}>
        Bill B00012
      </button>
      {open && (
        <SidePanel
          as="form"
          className="card panel"
          onClose={() => setOpen(false)}
          onSubmit={(e) => {
            e.preventDefault()
            setSent((n) => n + 1)
          }}
        >
          <div className="panel-head">
            <h2>Bill B00012</h2>
            <PanelClose />
          </div>
          <label>
            Amount <input />
          </label>
          <button type="submit">Collect payment</button>
          {sent > 0 && <p>Payment taken</p>}
          {withWindow && (
            <Popup title="Bills of the day" onClose={() => undefined}>
              <p>The bills</p>
            </Popup>
          )}
        </SidePanel>
      )}
      <AskHost />
    </>
  )
}

const openBill = async () => {
  const row = screen.getByRole('button', { name: 'Bill B00012' })
  row.focus()
  fireEvent.click(row)
  await screen.findByRole('heading', { name: 'Bill B00012' })
  return row
}
const panel = () => document.querySelector('.card.panel') as HTMLElement

describe('a side panel beside a list', () => {
  it('takes the keyboard when opened, closes on Escape, and gives the keyboard back to the row that opened it', async () => {
    render(<List />)
    const row = await openBill()
    await waitFor(() => expect(document.activeElement).toBe(panel()))
    fireEvent.keyDown(panel(), { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
    expect(document.activeElement).toBe(row)
  })

  it('asks before Escape or Close loses what was typed, and not once it has been sent', async () => {
    render(<List />)
    await openBill()
    const amount = screen.getByLabelText('Amount')
    fireEvent.input(amount, { target: { value: '500' } })
    fireEvent.keyDown(amount, { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())
    expect(panel()).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await screen.findByText('Close without saving?')
    fireEvent.click(screen.getByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())

    // Sent: the panel stays open with the payment taken, and Escape closes it without asking.
    fireEvent.click(screen.getByRole('button', { name: 'Collect payment' }))
    await screen.findByText('Payment taken')
    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
  })

  it('leaves Escape to the list’s own search box, and to a window open over the page', async () => {
    const { unmount } = render(<List />)
    await openBill()
    const search = screen.getByLabelText('Find a bill')
    search.focus()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(panel()).not.toBeNull()
    unmount()

    render(<List withWindow />)
    await openBill()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(panel()).not.toBeNull()
  })

  it('does not take the keyboard from a box being typed in elsewhere', async () => {
    function Found() {
      const [query, setQuery] = useState('')
      return (
        <>
          <input aria-label="Find a bill" value={query} onChange={(e) => setQuery(e.target.value)} />
          {query === 'B00012' && (
            <SidePanel className="card panel" onClose={() => setQuery('')}>
              <h2>Bill B00012</h2>
            </SidePanel>
          )}
        </>
      )
    }
    render(<Found />)
    const box = screen.getByLabelText('Find a bill')
    box.focus()
    fireEvent.change(box, { target: { value: 'B00012' } })
    await screen.findByRole('heading', { name: 'Bill B00012' })
    expect(document.activeElement).toBe(box)
  })
})
