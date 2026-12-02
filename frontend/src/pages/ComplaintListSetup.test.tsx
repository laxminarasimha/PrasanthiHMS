import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setHospitalComplaints } from '../complaintList'
import { ComplaintListSetup } from './ComplaintListSetup'

const get = vi.fn()
const put = vi.fn()
vi.mock('../api', () => ({ api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a) }, fieldErrors: () => ({ say: 'x' }) }))

afterEach(() => {
  cleanup()
  get.mockReset()
  put.mockReset()
  setHospitalComplaints(null)
  vi.restoreAllMocks()
})

const opened = async (list = { complaints: [] as unknown[], hidden: [] as string[] }) => {
  get.mockResolvedValue({ data: list })
  put.mockImplementation((_url: string, sent: unknown) => Promise.resolve({ data: sent }))
  render(<ComplaintListSetup />)
  await screen.findByRole('heading', { name: 'Complaint list' })
}

describe('Setup → Complaint list', () => {
  it('rewords a built-in complaint, keeping only what was changed', async () => {
    await opened()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Fever' }))
    const form = screen.getByRole('group', { name: 'Edit Fever' })
    // The name of a built-in complaint is not changed here; its question and answers are shown ready to edit.
    expect((within(form).getByLabelText('Complaint') as HTMLInputElement).disabled).toBe(true)
    expect((within(form).getByLabelText(/^Usual answers/) as HTMLTextAreaElement).value).toContain('high grade')
    fireEvent.change(within(form).getByLabelText('What to ask the patient'), { target: { value: 'How many days? Chills?' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    expect(put).toHaveBeenCalledWith('/complaint-list', { complaints: [{ name: 'Fever', system: 'General', ask: 'How many days? Chills?', say: [] }], hidden: [] })
    expect(await screen.findByText('Reworded')).toBeTruthy()
    expect(screen.getByText('Ask: How many days? Chills?')).toBeTruthy()

    // Back to the built-in wording: nothing of it is kept any more.
    fireEvent.click(screen.getByRole('button', { name: 'Use the built-in wording for Fever' }))
    await waitFor(() => expect(put).toHaveBeenLastCalledWith('/complaint-list', { complaints: [], hidden: [] }))
  })

  it('adds a complaint of the hospital’s own, and refuses one already listed', async () => {
    await opened()
    fireEvent.click(screen.getByRole('button', { name: '+ Add a complaint' }))
    const form = screen.getByRole('group', { name: 'Add a complaint' })
    fireEvent.change(within(form).getByLabelText('Complaint'), { target: { value: 'fever' } })
    fireEvent.change(within(form).getByLabelText('System it is listed under'), { target: { value: 'General' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(within(form).getByText('This complaint is already in the list. Edit that one.')).toBeTruthy()
    expect(put).not.toHaveBeenCalled()

    fireEvent.change(within(form).getByLabelText(/^Complaint/), { target: { value: ' Heel pain ' } })
    fireEvent.change(within(form).getByLabelText(/^Usual answers/), { target: { value: 'first steps\n\n after long standing ' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/complaint-list', { complaints: [{ name: 'Heel pain', system: 'General', ask: null, say: ['first steps', 'after long standing'] }], hidden: [] }))
    expect(await screen.findByText('Added by us')).toBeTruthy()
  })

  it('takes a built-in complaint off the list and puts it back; one of the hospital’s own is removed after a yes', async () => {
    await opened({ complaints: [{ name: 'Heel pain', system: 'Bones and joints', ask: null, say: [] }], hidden: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Take Fever off the list' }))
    await waitFor(() => expect(put).toHaveBeenLastCalledWith('/complaint-list', { complaints: [{ name: 'Heel pain', system: 'Bones and joints', ask: null, say: [] }], hidden: ['Fever'] }))
    fireEvent.click(await screen.findByRole('button', { name: 'Put Fever back on the list' }))
    await waitFor(() => expect(put).toHaveBeenLastCalledWith('/complaint-list', expect.objectContaining({ hidden: [] })))

    const yes = vi.spyOn(window, 'confirm').mockReturnValue(true)
    await waitFor(() => expect((screen.getByRole('button', { name: 'Remove Heel pain' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Heel pain' }))
    await waitFor(() => expect(put).toHaveBeenLastCalledWith('/complaint-list', { complaints: [], hidden: [] }))
    expect(yes).toHaveBeenCalled()
  })
})
