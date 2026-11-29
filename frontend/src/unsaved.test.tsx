import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from './components/AskHost'
import { TAPPED, useOpenFromNotice } from './notices'
import { leaveThen, setUnsaved, useUnsaved } from './unsaved'

afterEach(() => {
  setUnsaved(null)
  cleanup()
  window.history.replaceState(null, '', '/')
})

function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Link to="/todo">To do</Link>} />
        <Route path="/todo" element={<p>The to do list</p>} />
      </Routes>
      <AskHost />
    </BrowserRouter>
  )
}

describe('leaving with something typed and not saved', () => {
  it('asks in the app’s own box before a link is followed, and follows it only on "leave"', async () => {
    const browser = vi.spyOn(window, 'confirm')
    render(<App />)
    setUnsaved('This pharmacy bill is not saved yet. Leave without saving it?')

    fireEvent.click(screen.getByText('To do'))
    expect(await screen.findByText('Leave without saving it?')).toBeTruthy()
    expect(screen.getByText('This pharmacy bill is not saved yet.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Leave without saving' }).className).toContain('danger')
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving it?')).toBeNull())
    expect(window.location.pathname).toBe('/')

    fireEvent.click(screen.getByText('To do'))
    fireEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByText('The to do list')).toBeTruthy()
    expect(window.location.pathname).toBe('/todo')
    expect(browser).not.toHaveBeenCalled()
  })

  it('goes straight ahead when nothing would be lost', () => {
    const step = vi.fn()
    leaveThen(step)
    expect(step).toHaveBeenCalledTimes(1)
  })
})

/** A note being written on a case, which is the same screen at /ipd/7 and at /ipd/7?tab=notes. */
function Note() {
  const [text, setText] = useState('')
  useUnsaved(text.trim() !== '', 'This note is not saved yet. Leave without saving it?')
  const at = useLocation()
  return (
    <>
      <label>
        Note <textarea value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <Link to="/ipd/7?tab=notes">Notes</Link>
      <Link to="/todo">To do</Link>
      <p data-testid="where">{at.pathname + at.search}</p>
    </>
  )
}
function Ward() {
  useOpenFromNotice()
  return (
    <Routes>
      <Route path="/ipd/7" element={<Note />} />
      <Route path="/todo" element={<p>The to do list</p>} />
    </Routes>
  )
}
const openWard = () => {
  window.history.replaceState(null, '', '/ipd/7')
  render(
    <BrowserRouter>
      <Ward />
      <AskHost />
    </BrowserRouter>,
  )
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Patient febrile overnight' } })
}
const tap = (url: string) => act(() => void window.dispatchEvent(new CustomEvent(TAPPED, { detail: url })))

describe('"leave" that leaves what was typed on the screen', () => {
  it('says again that it is not saved: a notice for the screen already shown, its address written another way', async () => {
    openWard()
    tap('/ipd/7?tab=notes')
    fireEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/ipd/7?tab=notes'))
    expect((screen.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('Patient febrile overnight')

    // The note is still there, so the next way out still asks, and staying keeps it.
    tap('/todo')
    expect(await screen.findByText('This note is not saved yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving it?')).toBeNull())
    expect(screen.getByTestId('where').textContent).toBe('/ipd/7?tab=notes')
    expect((screen.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('Patient febrile overnight')
  })

  it('does the same for a link, and lets the warning go once the screen is left', async () => {
    openWard()
    fireEvent.click(screen.getByText('Notes'))
    fireEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/ipd/7?tab=notes'))

    fireEvent.click(screen.getByText('To do'))
    fireEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByText('The to do list')).toBeTruthy()
    // Gone from the screen, the note holds nothing back any more.
    const step = vi.fn()
    leaveThen(step)
    expect(step).toHaveBeenCalledTimes(1)
  })
})
