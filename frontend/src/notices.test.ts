import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ARRIVED, TAPPED, getsNotices, inWords, noticesFor, ownPage, useNotice, useOpenFromNotice } from './notices'
import { setUnsaved } from './unsaved'
import { AskHost } from './components/AskHost'
import type { User } from './types'

const person = (over: Partial<User> = {}) => ({ id: 7, name: 'Sample Nurse', role: 'nurse', ...over }) as User
const arrive = (kind: string) => window.dispatchEvent(new CustomEvent(ARRIVED, { detail: kind }))
const tap = (url: unknown) => window.dispatchEvent(new CustomEvent(TAPPED, { detail: url }))

afterEach(() => {
  cleanup()
  setUnsaved(null)
  vi.useRealTimers()
})

describe('who is offered notices', () => {
  it('follows what the server says this person can be sent', () => {
    expect(getsNotices(person({ notices: ['task', 'leave'] }))).toBe(true)
    expect(getsNotices(person({ role: 'doctor', notices: [] }))).toBe(false)
    expect(getsNotices(null)).toBe(false)
  })

  it('counts a doctor in, and nobody else, while the details on the device are from before the server listed them', () => {
    expect(getsNotices(person({ role: 'doctor' }))).toBe(true)
    expect(noticesFor(person({ role: 'doctor' }))).toEqual(['new appointments and patients arriving', 'lab results ready to see', 'medical representatives waiting', 'tasks given to you'])
    expect(getsNotices(person({ role: 'frontdesk' }))).toBe(false)
  })

  it('says each kind in words, leaving out the test notice and any kind it does not know', () => {
    expect(noticesFor(person({ notices: ['leave', 'test', 'something_new', 'expense', 'stock_count', 'summary'] }))).toEqual([
      'your leave being decided',
      'your expenses being approved or turned down',
      'stock counts handed in for approval',
      'discharge summaries ready for your approval',
    ])
    // A doctor's list as the server now sends it, in its order.
    expect(noticesFor(person({ role: 'doctor', notices: ['appointment', 'lab', 'rep', 'admitted', 'task', 'leave', 'expense', 'summary', 'test'] }))).toEqual([
      'new appointments and patients arriving',
      'lab results ready to see',
      'medical representatives waiting',
      'patients admitted under you',
      'tasks given to you',
      'your leave being decided',
      'your expenses being approved or turned down',
      'discharge summaries ready for your approval',
    ])
    // A nurse's list: STAT orders on the ward come first, as the server lists them.
    expect(noticesFor(person({ notices: ['stat', 'task', 'leave', 'test'] }))).toEqual(['STAT medicines ordered on the ward', 'tasks given to you', 'your leave being decided'])
    expect(inWords(['tasks given to you'])).toBe('tasks given to you')
    expect(inWords(['a', 'b'])).toBe('a and b')
    expect(inWords(['a', 'b', 'c'])).toBe('a, b and c')
    expect(inWords([])).toBe('')
  })
})

describe('a screen loading again when a notice arrives', () => {
  it('loads once for its own kinds, gathering those that come together, and not for others', () => {
    vi.useFakeTimers()
    const load = vi.fn()
    renderHook(() => useNotice(['appointment', 'lab', 'rep'], load))

    arrive('task')
    arrive('leave')
    vi.advanceTimersByTime(1000)
    expect(load).not.toHaveBeenCalled()

    arrive('appointment')
    arrive('lab')
    vi.advanceTimersByTime(1000)
    expect(load).toHaveBeenCalledTimes(1)

    arrive('rep')
    vi.advanceTimersByTime(1000)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('loads for any kind when asked to, and stops listening when the screen closes', () => {
    vi.useFakeTimers()
    const load = vi.fn()
    const screen = renderHook(() => useNotice('any', load))
    arrive('expense')
    vi.advanceTimersByTime(1000)
    expect(load).toHaveBeenCalledTimes(1)

    screen.unmount()
    arrive('task')
    vi.advanceTimersByTime(1000)
    expect(load).toHaveBeenCalledTimes(1)
  })
})

describe('a notice tapped while the app is open', () => {
  const inRouter = ({ children }: { children: ReactNode }) => createElement(MemoryRouter, { initialEntries: ['/doctor'] }, children)
  const openApp = () =>
    renderHook(
      () => {
        useOpenFromNotice()
        return useLocation()
      },
      { wrapper: inRouter },
    )

  it('goes to the page it is about', () => {
    const app = openApp()
    act(() => tap('/ipd/12?tab=summary'))
    expect(app.result.current.pathname + app.result.current.search).toBe('/ipd/12?tab=summary')
  })

  it('never goes anywhere outside the app', () => {
    const app = openApp()
    for (const url of ['//elsewhere.example/x', '/\\elsewhere.example', 'https://elsewhere.example/', 'todo', 42, null]) act(() => tap(url))
    expect(app.result.current.pathname).toBe('/doctor')
    expect(ownPage('/todo')).toBe(true)
    expect(ownPage('//elsewhere.example')).toBe(false)
  })

  it('asks first, in the app’s own box, when something typed is not saved; staying keeps the person where they are', async () => {
    const app = openApp()
    render(createElement(AskHost))
    setUnsaved('The visit notes are not saved yet. Leave without saving them?')
    const browser = vi.spyOn(window, 'confirm')
    act(() => tap('/todo'))
    expect(await screen.findByText('Leave without saving them?')).toBeTruthy()
    expect(screen.getByText('The visit notes are not saved yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving them?')).toBeNull())
    expect(app.result.current.pathname).toBe('/doctor')

    act(() => tap('/todo'))
    fireEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    await waitFor(() => expect(app.result.current.pathname).toBe('/todo'))
    expect(browser).not.toHaveBeenCalled()
  })
})
