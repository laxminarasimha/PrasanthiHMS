import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from './components/AskHost'
import { leaveThen, setUnsaved } from './unsaved'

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
