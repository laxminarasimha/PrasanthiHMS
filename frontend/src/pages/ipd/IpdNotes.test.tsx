import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import type { AdmissionNote } from '../../types'
import { setUnsaved } from '../../unsaved'
import type { HandoverNow, NotesLook } from './handoverWords'
import { IpdNotes } from './IpdNotes'

const get = vi.fn()
const post = vi.fn()
const put = vi.fn()
const del = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), put: (...args: unknown[]) => put(...args), delete: (...args: unknown[]) => del(...args) },
  // As the real one: the first message of each field; a refusal with none, its message; no answer at all, one line.
  fieldErrors: (err: { response?: { data?: { errors?: Record<string, string[]>; message?: string } } }) =>
    err.response?.data?.errors
      ? Object.fromEntries(Object.entries(err.response.data.errors).map(([k, v]) => [k, v[0]]))
      : err.response
        ? { _: err.response.data?.message ?? 'Something went wrong. Please try again.' }
        : { _: 'No reply came back from the server, so this may or may not have been saved.' },
  shownOnScreen: { shownOnScreen: true },
}))

afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
  put.mockReset()
  del.mockReset()
  setUnsaved(null)
  vi.restoreAllMocks()
  delete (window.HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView
  delete (document as Partial<Document> & { visibilityState?: unknown }).visibilityState
})

// ---- A sample stay on the server's clock: 30 Nov, 7:40 PM, in the 8 PM handover's window. Made-up nurses and notes. ----

const NOW = '2026-11-30 19:40'
const URL = '/ipd/admissions/5/notes'
const NURSE_A = { id: 9, name: 'Sample Nurse A' }
const NURSE_B = { id: 10, name: 'Sample Nurse B' }
const MARK = 'a'.repeat(64)
const IN_THE_WINDOW: HandoverNow = { shift: { for: '2026-11-30 20:00', until: '2026-11-30 22:05' }, next: null, move: null, windows: '7 to 10 AM and 7 to 10 PM' }

const note = (over: Partial<AdmissionNote> = {}): AdmissionNote => ({
  id: 1,
  kind: 'nursing',
  noted_at: '2026-11-30 19:30',
  body: 'Sample: settled, comfortable.',
  details: null,
  author: NURSE_A,
  created_by: NURSE_A.id,
  mark: MARK,
  handover_actions: [],
  ...over,
})
const given = (over: Partial<AdmissionNote> = {}) => note({ id: 4, handover_for: '2026-11-30 20:00', handover_kind: 'shift', handover_at: '2026-11-30 19:31', handover_actions: ['take'], ...over })
const look = (notes: AdmissionNote[], over: Partial<NotesLook> = {}): { data: NotesLook } => ({ data: { notes, now: NOW, handover: IN_THE_WINDOW, pain_scale: 'nrs', ...over } })
/** A refusal as the server sends it: each field's words, or a message alone, and anything more (the choices after a bed move). */
const refusal = (errors: Record<string, string>, more: Record<string, unknown> = {}, message = 'The given data was invalid.') =>
  Object.assign(new Error('Request failed with status code 422'), {
    response: { status: 422, data: { message, ...(Object.keys(errors).length > 0 ? { errors: Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, [v]])) } : {}), ...more } },
  })

let goTo: ((to: string) => void) | null = null
/** Moves the address as a link or a notice does, while the tab is open. */
function Navigator() {
  const navigate = useNavigate()
  useEffect(() => {
    goTo = (to: string) => navigate(to)
  }, [navigate])
  return null
}
function Address() {
  return <p data-testid="address">{useLocation().search}</p>
}

const show = (props: Partial<Parameters<typeof IpdNotes>[0]> = {}, address = '/ipd/5?tab=notes') =>
  render(
    <MemoryRouter initialEntries={[address]}>
      <IpdNotes admissionId={5} canEdit open charts userId={NURSE_B.id} onWard {...props} />
      <Navigator />
      <Address />
      <AskHost />
    </MemoryRouter>,
  )
const card = (id: number) => document.getElementById(`note-${id}`) as HTMLElement
const save = (name = /^(Save note|Save the handover|Save changes)$/) => fireEvent.click(screen.getByRole('button', { name }))

describe('the notes of a stay', () => {
  it('reads the notes with the server’s time and what a handover now is for, and offers a nursing note first to the ward', async () => {
    get.mockResolvedValue(look([given(), note({ id: 2, kind: 'clinical', noted_at: '2026-11-30 11:00', body: 'Sample: review.', author: { id: 4, name: 'Dr Sample' } })]))
    show()
    expect(await screen.findByText('Handover for 8 PM · given 7:31 PM by Sample Nurse A · not taken yet')).toBeTruthy()
    expect(get).toHaveBeenCalledWith(URL, { params: { with: 'handover' }, shownOnScreen: true })
    const adds = screen.getAllByRole('button', { name: /^\+ / }).map((b) => b.textContent)
    expect(adds).toEqual(['+ Nursing note', '+ Clinical note', '+ OT note'])
    // The handovers, by themselves.
    fireEvent.click(screen.getByRole('button', { name: 'Handovers 1' }))
    expect(screen.queryByText('Sample: review.')).toBeNull()
    expect(screen.getAllByRole('button', { name: /^\+ / }).map((b) => b.textContent)).toEqual(['+ Handover note'])
  })

  it('offers a clinical note first, and no handover or observations, to a login that does not chart', async () => {
    get.mockResolvedValue(look([], { handover: null, pain_scale: null }))
    show({ charts: false, onWard: false })
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^\+ / }).map((b) => b.textContent)).toEqual(['+ Clinical note', '+ Nursing note', '+ OT note']))
    fireEvent.click(screen.getByRole('button', { name: '+ Nursing note' }))
    expect(screen.queryByLabelText('This is my handover')).toBeNull()
    expect(screen.queryByRole('button', { name: /Observations/ })).toBeNull()
    expect(screen.getByLabelText('Patient fell')).toBeTruthy()
    expect(screen.getByLabelText('Date and time')).toBeTruthy()
  })

  it('says a failed load, tries again, and says a refused delete on its card', async () => {
    get.mockRejectedValueOnce(new Error('Network Error'))
    show()
    expect(await screen.findByText('The notes could not be loaded.')).toBeTruthy()
    expect(screen.queryByText('Loading notes…')).toBeNull()
    get.mockResolvedValue(look([note()]))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Sample: settled, comfortable.')).toBeTruthy()

    del.mockRejectedValueOnce(refusal({}, {}, 'This note could not be deleted.'))
    fireEvent.click(within(card(1)).getByRole('button', { name: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the note' }))
    expect(await within(card(1)).findByText('This note could not be deleted.')).toBeTruthy()
    expect(del).toHaveBeenCalledWith(`${URL}/1`)
  })
})

describe('links from To do and the Ward view', () => {
  it('singles out the note a link names, also when a second link comes while the tab is open, and lets go of the key', async () => {
    const scrolled = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrolled
    get.mockResolvedValue(look([note({ id: 1 }), given({ id: 2, noted_at: '2026-11-30 19:00' })]))
    show({}, '/ipd/5?tab=notes&note=2')
    await waitFor(() => expect(card(2).className).toContain('asked'))
    await waitFor(() => expect(scrolled.mock.contexts).toContain(card(2)))
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('?tab=notes'))

    // A handover given a moment ago on another phone: its link comes while the tab is open, and the list is read for it.
    const reads = get.mock.calls.length
    get.mockResolvedValue(look([given({ id: 3, noted_at: '2026-11-30 19:39', handover_at: '2026-11-30 19:39' }), note({ id: 1 }), given({ id: 2, noted_at: '2026-11-30 19:00' })]))
    act(() => goTo?.('/ipd/5?tab=notes&note=3'))
    await waitFor(() => expect(card(3)?.className).toContain('asked'))
    expect(get.mock.calls.length).toBeGreaterThan(reads)
    expect(card(2).className).not.toContain('asked')
    await waitFor(() => expect(scrolled.mock.contexts).toContain(card(3)))
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('?tab=notes'))
  })

  it('reads the list again for a note named by the first link that comes while the tab is open', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    get.mockResolvedValue(look([note({ id: 1 })]))
    show()
    expect(await screen.findByText('Sample: settled, comfortable.')).toBeTruthy()
    const reads = get.mock.calls.length
    get.mockResolvedValue(look([given({ id: 3, noted_at: '2026-11-30 19:39' }), note({ id: 1 })]))
    act(() => goTo?.('/ipd/5?tab=notes&note=3'))
    await waitFor(() => expect(card(3)?.className).toContain('asked'))
    expect(get.mock.calls.length).toBeGreaterThan(reads)
  })

  it('opens the handover form from ?write=handover with its text first and the cursor in it, and saves no time of its own', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    get.mockResolvedValue(look([]))
    post.mockResolvedValueOnce({ data: [given({ id: 7, created_by: NURSE_B.id, author: NURSE_B, handover_at: '2026-11-30 19:41', handover_actions: ['take_back'] })] })
    show({}, '/ipd/5?tab=notes&write=handover')
    const text = (await screen.findByLabelText('Handover note')) as HTMLTextAreaElement
    await waitFor(() => expect(document.activeElement).toBe(text))
    expect(Number(text.getAttribute('rows'))).toBeGreaterThanOrEqual(6)
    expect((screen.getByLabelText('This is my handover') as HTMLInputElement).checked).toBe(true)
    expect(await screen.findByText('For the 8 PM handover')).toBeTruthy()
    // Observations fold away on a handover, and SBAR is offered, never forced.
    expect(screen.getByRole('button', { name: '+ Observations (BP, pulse, temperature…)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'SBAR layout' }))
    expect(text.value).toBe('Situation: \nBackground: \nAssessment: \nRecommendation: ')
    fireEvent.change(text, { target: { value: 'Sample: settled; drain to be emptied at 9.' } })
    save()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    // "Now" is the server's: the note goes with no time, and nothing is ticked or filled for the nurse.
    expect(post.mock.calls[0]).toEqual([URL, { kind: 'nursing', body: 'Sample: settled; drain to be emptied at 9.', details: {}, handover: true }])
    expect(await screen.findByText(/Saved: Handover for 8 PM, given by you\./)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to the ward’s handovers' }).getAttribute('href')).toBe('/ipd?view=ward&show=handover')
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('?tab=notes'))
  })

  it('offers her own note of this window, to be given instead of writing another', async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    const mine = note({ id: 6, created_by: NURSE_B.id, author: NURSE_B, noted_at: '2026-11-30 19:25', handover_actions: ['give'] })
    get.mockResolvedValue(look([mine]))
    post.mockResolvedValueOnce({ data: [given({ id: 6, created_by: NURSE_B.id, author: NURSE_B, noted_at: '2026-11-30 19:25', handover_actions: ['take_back'] })] })
    show({}, '/ipd/5?tab=notes&write=handover')
    fireEvent.click(await screen.findByRole('button', { name: 'Give your 7:25 PM note as the handover' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith(`${URL}/6/handover`, {}))
    expect(screen.queryByLabelText('Handover note')).toBeNull()
  })
})

describe('Taken', () => {
  it('is sent once with the fingerprint the screen showed, and a look asked before it never undoes it', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    get.mockResolvedValueOnce(look([given()]))
    show()
    const taken = await screen.findByRole('button', { name: 'Taken' })

    // The page is shown again: a look goes out, and is answered only after the Taken, with the note as it was.
    let answer: (value: unknown) => void = () => undefined
    get.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    const takenNow = given({ taker: NURSE_B, taken_by: NURSE_B.id, taken_at: '2026-11-30 19:41', handover_actions: ['untake'] })
    post.mockResolvedValueOnce({ data: [takenNow] })
    get.mockResolvedValue(look([takenNow]))
    fireEvent.click(taken)
    fireEvent.click(taken)
    expect(await screen.findByText('Handover for 8 PM · given 7:31 PM by Sample Nurse A · taken by you at 7:41 PM')).toBeTruthy()
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0]).toEqual([`${URL}/4/taken`, { mark: MARK }])
    await act(async () => {
      answer(look([given()]))
    })
    expect(screen.getByText('Handover for 8 PM · given 7:31 PM by Sample Nurse A · taken by you at 7:41 PM')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Taken' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Not mine: take back' })).toBeTruthy()
  })

  it('says a refusal on the card and reads the notes again', async () => {
    get.mockResolvedValue(look([given()]))
    show()
    const words = 'This note was changed at 7:42 PM by Sample Nurse A after your screen showed it: read it again.'
    post.mockRejectedValueOnce(refusal({ mark: words }))
    const reads = get.mock.calls.length
    fireEvent.click(await screen.findByRole('button', { name: 'Taken' }))
    expect(await within(card(4)).findByText(words)).toBeTruthy()
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads))
  })

  it('is taken back by its taker only after saying so, and a handover by its giver', async () => {
    get.mockResolvedValue(look([given({ taker: NURSE_B, taken_by: NURSE_B.id, taken_at: '2026-11-30 19:41', handover_actions: ['untake'] })]))
    del.mockResolvedValueOnce({ data: [given()] })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Not mine: take back' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Take back my Taken' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith(`${URL}/4/taken`))
  })

  it('asks after a bed move which handover an earlier note is given for, in the server’s words', async () => {
    get.mockResolvedValue(look([note({ id: 6, created_by: NURSE_B.id, author: NURSE_B, handover_actions: ['give'] })]))
    show()
    post.mockRejectedValueOnce(refusal({ handover_kind: 'The patient moved to ICU · Bed 2 at 7:35 PM. Is this note for the 8 PM handover, or for the move?' }, { choices: { shift: 'For the 8 PM handover', move: 'For the move to ICU · Bed 2' } }))
    fireEvent.click(await screen.findByRole('button', { name: 'Give as my handover' }))
    const moved = given({ id: 6, handover_kind: 'move', handover_for: '2026-11-30 19:41', created_by: NURSE_B.id, author: NURSE_B, handover_actions: ['take_back'] })
    post.mockResolvedValueOnce({ data: [moved] })
    get.mockResolvedValue(look([moved]))
    fireEvent.click(await within(card(6)).findByRole('button', { name: 'For the move to ICU · Bed 2' }))
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(`${URL}/6/handover`, { handover_kind: 'move' }))
    expect(await screen.findByText(/^Handover for a bed move, 7:41 PM/)).toBeTruthy()
  })
})

describe('the nursing note form', () => {
  it('asks the time of a fall, never fills it in, and takes the note’s time only when tapped', async () => {
    get.mockResolvedValue(look([]))
    post.mockResolvedValueOnce({ data: [note({ id: 8, fell_at: '2026-11-30 19:40' })] })
    show()
    fireEvent.click(await screen.findByRole('button', { name: '+ Nursing note' }))
    await waitFor(() => expect(screen.getByLabelText('Nursing note')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Nursing note'), { target: { value: 'Sample: found on the floor beside the bed.' } })
    fireEvent.click(screen.getByLabelText('Patient fell'))
    expect((screen.getByLabelText('When the patient fell') as HTMLInputElement).value).toBe('')
    save()
    expect(await screen.findByText('Enter the time of the fall, or tap “At the note’s time”.')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'At the note’s time' }))
    expect((screen.getByLabelText('When the patient fell') as HTMLInputElement).value).toBe('2026-11-30T19:40')
    save()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toEqual({ kind: 'nursing', body: 'Sample: found on the floor beside the bed.', details: {}, fell: true, fell_at: '2026-11-30 19:40' })
  })

  it('charts readings taken now with the note, and asks before recording the same figures again, its yes after a second', async () => {
    get.mockResolvedValue(look([]))
    show()
    fireEvent.click(await screen.findByRole('button', { name: '+ Nursing note' }))
    fireEvent.click(screen.getByRole('button', { name: '+ Observations (BP, pulse, temperature…)' }))
    expect(screen.getByText(/Intake and output are recorded on the chart’s TPR and I\/O form/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/^Pulse/), { target: { value: '88' } })
    const words = 'P 88 was recorded at 7:35 PM by Sample Nurse A. Record this round too only if it was measured again.'
    const charted = note({ id: 9, body: null, figures: { vital_id: 30, at: '2026-11-30 19:41', readable: true, pulse: 88 } })
    post.mockRejectedValueOnce(refusal({ 'round.confirm_repeat': words })).mockResolvedValueOnce({ data: [charted] })
    save()
    expect(await screen.findByText(words)).toBeTruthy()
    // Figures alone, no words: the note is saved for them, at the server's time.
    expect(post.mock.calls[0][1]).toEqual({ kind: 'nursing', body: null, details: {}, round: { pulse: 88 } })
    const yes = screen.getByRole('button', { name: 'Yes, record these too' }) as HTMLButtonElement
    expect(yes.disabled).toBe(true)
    await waitFor(() => expect(yes.disabled).toBe(false), { timeout: 2000 })
    get.mockResolvedValue(look([charted]))
    fireEvent.click(yes)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls[1][1]).toEqual({ kind: 'nursing', body: null, details: {}, round: { pulse: 88, confirm_repeat: true } })
    expect(await screen.findByText('On the chart at 7:41 PM · P 88')).toBeTruthy()
  })

  it('shows a refusal of a reading beside its box, and keeps every word', async () => {
    get.mockResolvedValue(look([]))
    show()
    fireEvent.click(await screen.findByRole('button', { name: '+ Nursing note' }))
    fireEvent.change(screen.getByLabelText('Nursing note'), { target: { value: 'Sample: restless.' } })
    fireEvent.click(screen.getByRole('button', { name: '+ Observations (BP, pulse, temperature…)' }))
    fireEvent.change(screen.getByLabelText(/^Pulse/), { target: { value: '240' } })
    post.mockRejectedValueOnce(refusal({ 'round.pulse': 'The pulse field must be between 20 and 250.' }))
    save()
    expect(await screen.findByText('The pulse field must be between 20 and 250.')).toBeTruthy()
    expect((screen.getByLabelText('Nursing note') as HTMLTextAreaElement).value).toBe('Sample: restless.')
    // A lost reply: it may or may not be in; the words stay, and the notes are read again.
    post.mockRejectedValueOnce(new Error('Network Error'))
    const reads = get.mock.calls.length
    save()
    expect(await screen.findByText('No reply came back, so this note may or may not be saved: check the notes below before saving it again.')).toBeTruthy()
    expect((screen.getByLabelText('Nursing note') as HTMLTextAreaElement).value).toBe('Sample: restless.')
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads))
  })

  it('makes the nurse choose the shift’s handover or the bed move after a move in the window', async () => {
    get.mockResolvedValue(look([], { handover: { ...IN_THE_WINDOW, move: { at: '2026-11-30 19:35', to: 'ICU · Bed 2' } } }))
    post.mockResolvedValueOnce({ data: [] })
    show()
    fireEvent.click(await screen.findByRole('button', { name: '+ Nursing note' }))
    fireEvent.change(screen.getByLabelText('Nursing note'), { target: { value: 'Sample: moved to ICU, handed over.' } })
    fireEvent.click(screen.getByLabelText('This is my handover'))
    expect(screen.getByText('The patient moved to ICU · Bed 2 at 7:35 PM. Is this note for the 8 PM handover, or for the move?')).toBeTruthy()
    save()
    expect(await screen.findByText('Choose which handover this note is for.')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'For the move to ICU · Bed 2' }))
    save()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toMatchObject({ handover: true, handover_kind: 'move' })
  })

  it('corrects a note with its old boxes sent back, its figures shown but not changed, and lands on its text', async () => {
    const scrolled = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrolled
    const old = note({ id: 5, body: 'Sample: comfortable.', details: { bp: '130/80', intake: '1500' }, figures: { vital_id: 30, at: '2026-11-30 19:00', readable: true, pulse: 84 } })
    get.mockResolvedValue(look([old]))
    put.mockResolvedValueOnce({ data: [old] })
    show()
    await waitFor(() => expect(card(5)).toBeTruthy())
    fireEvent.click(within(card(5)).getByRole('button', { name: 'Edit' }))
    const text = screen.getByLabelText('Nursing note') as HTMLTextAreaElement
    await waitFor(() => expect(document.activeElement).toBe(text))
    expect(scrolled.mock.contexts).toContain(text)
    expect(screen.getByText('On the chart at 7:00 PM · P 84 · corrected on the chart, not here')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Observations/ })).toBeNull()
    expect((screen.getByLabelText('BP') as HTMLInputElement).value).toBe('130/80')
    fireEvent.change(text, { target: { value: 'Sample: comfortable. Seen by the duty doctor.' } })
    save()
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    // The boxes go back whole (they are replaced as a whole); the fall, not touched here, is not sent.
    expect(put.mock.calls[0]).toEqual([`${URL}/5`, { kind: 'nursing', body: 'Sample: comfortable. Seen by the duty doctor.', details: { bp: '130/80', intake: '1500' }, noted_at: '2026-11-30 19:30' }])
  })
})
