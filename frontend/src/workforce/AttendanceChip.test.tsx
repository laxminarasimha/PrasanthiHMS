import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttendanceChip } from './AttendanceChip'

const get = vi.fn()
const post = vi.fn()
let userId = 500
vi.mock('../api', () => ({ api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args) }, fieldErrors: (err: { message?: string }) => ({ _: err.message ?? '' }) }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { id: userId, name: 'Dr. Asha Sample', abilities: { 'wf:self:view': true } } }) }))

const day = (over: Record<string, unknown> = {}) => ({ data: { employee: { id: 5, name: 'Asha Sample' }, self_check_in: true, regular: false, here: true, open: null, done: [], ...over } })
const pad = (n: number) => String(n).padStart(2, '0')
const now = new Date()
const spell = { id: 9, employee_id: 5, work_date: '2026-11-25', check_in: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`, check_out: null, state: 'open' }
const show = () =>
  render(
    <MemoryRouter initialEntries={['/doctor/results']}>
      <AttendanceChip />
    </MemoryRouter>,
  )

beforeEach(() => {
  userId += 1
})
afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
})

describe('the attendance clock in the top bar', () => {
  it('says “Check in” on any screen, and checks the person in from its small window', async () => {
    get.mockResolvedValueOnce(day()).mockResolvedValue(day({ open: spell }))
    post.mockResolvedValue({ data: spell })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'My attendance: Not checked in' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check in' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/workforce/me/punch'))
    await screen.findByRole('button', { name: /^My attendance: Checked in at/ })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is not shown without a staff record, or where staff do not mark their own attendance', async () => {
    for (const answer of [{ data: { employee: null } }, day({ self_check_in: false })]) {
      userId += 1
      get.mockResolvedValue(answer)
      const shown = show()
      await waitFor(() => expect(get).toHaveBeenCalled())
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(screen.queryByRole('button')).toBeNull()
      shown.unmount()
      get.mockReset()
    }
  })

  it('says to join the hospital Wi-Fi when check-in is kept to it', async () => {
    get.mockResolvedValue(day({ here: false }))
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'My attendance: Not checked in' }))
    expect(screen.getByText(/Connect your phone to the hospital Wi-Fi to check in/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Check in' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
