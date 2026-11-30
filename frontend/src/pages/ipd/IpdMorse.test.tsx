import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpdMorse } from './IpdMorse'
import type { MorsePartProps, MorseScale, MorseScore, Scores } from './nursingTypes'

const get = vi.fn()
const post = vi.fn()
const remove = vi.fn()
vi.mock('../../api', async () => {
  const real = await vi.importActual<typeof import('../../api')>('../../api')
  return {
    api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), delete: (...args: unknown[]) => remove(...args), put: vi.fn() },
    fieldErrors: real.fieldErrors,
    shownOnScreen: { shownOnScreen: true },
  }
})

/** The booklet's scale, as the server sends it. Made-up staff and scores throughout. */
const SCALE: MorseScale = {
  items: [
    { key: 'falls', label: 'History of Falls', answers: [{ key: 'yes', label: 'Yes', points: 25 }, { key: 'no', label: 'No', points: 0 }] },
    { key: 'secondary', label: 'Secondary Diagnosis', answers: [{ key: 'yes', label: 'Yes', points: 15 }, { key: 'no', label: 'No', points: 0 }] },
    {
      key: 'aid',
      label: 'Ambulatory Aid',
      answers: [
        { key: 'furniture', label: 'Furniture', points: 30 },
        { key: 'crutches', label: 'Crutches/Cane/Walker', points: 15 },
        { key: 'none', label: 'None / Bedrest / Wheel Chair', points: 0 },
      ],
    },
    { key: 'iv', label: 'IV / Heparin Lock', answers: [{ key: 'yes', label: 'Yes', points: 20 }, { key: 'no', label: 'No', points: 0 }] },
    {
      key: 'gait',
      label: 'Gait / Transferring',
      answers: [
        { key: 'impaired', label: 'Impaired', points: 20 },
        { key: 'weak', label: 'Weak', points: 10 },
        { key: 'normal', label: 'Normal / Bedrest / Immobile', points: 0 },
      ],
    },
    { key: 'mental', label: 'Mental Status', answers: [{ key: 'forgets', label: 'Forgets Limitations', points: 15 }, { key: 'oriented', label: 'Oriented to Own Ability', points: 0 }] },
  ],
  bands: [
    { key: 'low', from: 0, to: 24, label: 'Low Risk' },
    { key: 'moderate', from: 25, to: 44, label: 'Moderate Risk' },
    { key: 'high', from: 45, to: null, label: 'High Risk' },
  ],
}
const LOW: MorseScore = {
  id: 5,
  scored_at: '2026-11-29 08:10',
  items: [
    { key: 'falls', answer: 'no', points: 0 },
    { key: 'secondary', answer: 'yes', points: 15 },
    { key: 'aid', answer: 'none', points: 0 },
    { key: 'iv', answer: 'no', points: 0 },
    { key: 'gait', answer: 'normal', points: 0 },
    { key: 'mental', answer: 'oriented', points: 0 },
  ],
  total: 15,
  band: 'low',
  occasion: 'admission',
  remarks: null,
  by: { id: 3, name: 'Sample Nurse A' },
  removable: false,
}
const HIGH: MorseScore = { ...LOW, id: 6, scored_at: '2026-11-29 09:00', total: 50, band: 'high', occasion: 'moved', by: { id: 4, name: 'Sample Nurse B' }, remarks: 'Sample remark' }
const scoresOf = (over: Partial<Scores> = {}): Scores => ({ scale: SCALE, scores: [LOW], hints: {}, confirm_no: {}, due: null, open: true, now: '2026-11-29 09:30', ...over })
const answer = (data: Scores) => Promise.resolve({ data })
/** A promise the test answers when it chooses. */
function later<T>() {
  let settle: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    settle = done
  })
  return { promise, settle }
}

function Address() {
  const at = useLocation()
  return <p data-testid="address">{at.pathname + at.search}</p>
}
const openPart = (props: Partial<MorsePartProps> = {}, address = '/ipd/7?tab=charts&part=morse') => {
  const told = vi.fn()
  render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route
          path="/ipd/:id"
          element={
            <>
              <IpdMorse admissionId={7} url="/ipd/admissions/7/chart" write userId={3} fromLink={false} onFallRisk={told} {...props} />
              <Address />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  )
  return told
}
const item = (label: string) => within(screen.getByRole('group', { name: new RegExp(`^${label.replace(/[/()]/g, '\\$&')}`) }))
/** Answers all six in the window, a Low score. */
const answerAll = () => {
  for (const [label, chip] of [
    ['History of Falls', 'No · 0'],
    ['Secondary Diagnosis', 'Yes · 15'],
    ['Ambulatory Aid', 'None / Bedrest / Wheel Chair · 0'],
    ['IV / Heparin Lock', 'No · 0'],
    ['Gait / Transferring', 'Normal / Bedrest / Immobile · 0'],
    ['Mental Status', 'Oriented to Own Ability · 0'],
  ])
    fireEvent.click(item(label).getByRole('button', { name: chip }))
}
const visible = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
  remove.mockReset()
  vi.restoreAllMocks()
})

describe('the fall-risk part', () => {
  it('shows the latest score, why one is due, every score, and tells the case header after reading them', async () => {
    get.mockImplementation(() => answer(scoresOf({ scores: [HIGH, LOW], due: { why: 'Due again: moved to ICU · Bed 2 at 9:00 AM', occasion: 'moved' } })))
    const told = openPart()
    expect(await screen.findByText(/Scored Today 9:00 AM by Sample Nurse B/)).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/ipd/admissions/7/chart/scores', { shownOnScreen: true })
    expect(screen.getByText('High Risk · 50')).toBeTruthy()
    expect(screen.getByText('Due again: moved to ICU · Bed 2 at 9:00 AM')).toBeTruthy()
    expect(screen.getByText('After a bed move')).toBeTruthy()
    expect(screen.getByText('At admission')).toBeTruthy()
    expect(screen.getByText('Sample remark')).toBeTruthy()
    expect(screen.getAllByText(/History of Falls: No 0 · Secondary Diagnosis: Yes 15/)).toHaveLength(2)
    expect(told).toHaveBeenLastCalledWith({ band: 'high', total: 50, scored_at: '2026-11-29 09:00' })
  })

  it('tells the header there is none, never low, for a stay not scored yet', async () => {
    get.mockImplementation(() => answer(scoresOf({ scores: [], due: { why: 'Not assessed since admission at 8:00 AM', occasion: 'admission' } })))
    const told = openPart()
    expect(await screen.findByText('No fall-risk score yet this stay.')).toBeTruthy()
    expect(told).toHaveBeenLastCalledWith(null)
  })

  it('asks all six answers, sends only what was chosen, and tells the header the new score', async () => {
    get.mockImplementation(() => answer(scoresOf({ due: { why: 'Due again: last scored yesterday at 8:10 AM (daily)', occasion: 'daily' } })))
    post.mockImplementation(() => answer(scoresOf({ scores: [HIGH, LOW] })))
    const told = openPart()
    fireEvent.click(await screen.findByRole('button', { name: 'Assess now' }))
    const window = screen.getByRole('dialog', { name: 'Assess fall risk (Morse)' })
    // The window's second line says what made it due: the occasion is the server's, never asked.
    expect(within(window).getByText('Due again: last scored yesterday at 8:10 AM (daily)')).toBeTruthy()
    // Nothing is chosen for the nurse, and nothing is sent while any item is unanswered.
    expect(within(window).queryAllByRole('button', { pressed: true })).toEqual([])
    fireEvent.click(within(window).getByRole('button', { name: 'Save score' }))
    for (const label of ['History of Falls', 'Secondary Diagnosis', 'Ambulatory Aid', 'IV / Heparin Lock', 'Gait / Transferring', 'Mental Status']) expect(within(window).getByText(`Answer ${label}.`)).toBeTruthy()
    expect(post).not.toHaveBeenCalled()

    answerAll()
    expect(within(window).queryByText('Answer History of Falls.')).toBeNull()
    fireEvent.change(within(window).getByLabelText('Remarks'), { target: { value: 'Sample remark' } })
    fireEvent.click(within(window).getByRole('button', { name: 'Save score' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/ipd/admissions/7/chart/scores', {
      answers: { falls: 'no', secondary: 'yes', aid: 'none', iv: 'no', gait: 'normal', mental: 'oriented' },
      remarks: 'Sample remark',
    })
    expect(told).toHaveBeenLastCalledWith({ band: 'high', total: 50, scored_at: '2026-11-29 09:00' })
    expect(screen.getByText('High Risk · 50')).toBeTruthy()
  })

  it('shows what was recorded under its item, never chosen, and asks once before a No that it bears on', async () => {
    get.mockImplementation(() =>
      answer(
        scoresOf({
          hints: { falls: 'Fell at 2:40 AM (a nursing note) · last score: No', iv: 'Recorded running: Sample saline 500 ml, started 9:00 AM' },
          confirm_no: { falls: 'A fall was recorded at 2:40 AM on 29 Nov. Answer No?' },
        }),
      ),
    )
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    openPart()
    fireEvent.click(await screen.findByRole('button', { name: 'Assess now' }))
    expect(screen.getByText('Fell at 2:40 AM (a nursing note) · last score: No')).toBeTruthy()
    expect(screen.getByText('Recorded running: Sample saline 500 ml, started 9:00 AM')).toBeTruthy()
    expect(screen.queryAllByRole('button', { pressed: true })).toEqual([])

    // Asked; "Go back" leaves it unanswered.
    fireEvent.click(item('History of Falls').getByRole('button', { name: 'No · 0' }))
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(String(confirm.mock.calls[0][0])).toContain('A fall was recorded at 2:40 AM on 29 Nov. Answer No?')
    expect(item('History of Falls').getByRole('button', { name: 'No · 0' }).getAttribute('aria-pressed')).toBe('false')
    // Asked again, answered No: it stands, and is not asked again in this window.
    confirm.mockReturnValue(true)
    fireEvent.click(item('History of Falls').getByRole('button', { name: 'No · 0' }))
    await waitFor(() => expect(item('History of Falls').getByRole('button', { name: 'No · 0' }).getAttribute('aria-pressed')).toBe('true'))
    fireEvent.click(item('History of Falls').getByRole('button', { name: 'Yes · 25' }))
    fireEvent.click(item('History of Falls').getByRole('button', { name: 'No · 0' }))
    await waitFor(() => expect(item('History of Falls').getByRole('button', { name: 'No · 0' }).getAttribute('aria-pressed')).toBe('true'))
    expect(confirm).toHaveBeenCalledTimes(2)
    // A No with nothing recorded against it is not asked.
    fireEvent.click(item('IV / Heparin Lock').getByRole('button', { name: 'No · 0' }))
    expect(item('IV / Heparin Lock').getByRole('button', { name: 'No · 0' }).getAttribute('aria-pressed')).toBe('true')
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('says a refusal in the window, keeps the answers, and reads the scores again', async () => {
    get.mockImplementation(() => answer(scoresOf()))
    post.mockImplementation(() => Promise.reject({ response: { status: 422, data: { errors: { admission: ['This patient is no longer admitted, so the chart is closed.'] } } } }))
    openPart()
    fireEvent.click(await screen.findByRole('button', { name: 'Assess now' }))
    answerAll()
    fireEvent.click(screen.getByRole('button', { name: 'Save score' }))
    expect(await screen.findByText('This patient is no longer admitted, so the chart is closed.')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Assess fall risk (Morse)' })).toBeTruthy()
    expect(item('Mental Status').getByRole('button', { name: 'Oriented to Own Ability · 0' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  })

  it('never lets a look asked before a score put back the scores from before it (A34)', async () => {
    const stale = later<{ data: Scores }>()
    get.mockImplementationOnce(() => answer(scoresOf())).mockImplementationOnce(() => stale.promise)
    post.mockImplementation(() => answer(scoresOf({ scores: [HIGH, LOW] })))
    const told = openPart()
    fireEvent.click(await screen.findByRole('button', { name: 'Assess now' }))
    // The two-minute look goes out, then the score is saved and answered before the look is.
    visible()
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    answerAll()
    fireEvent.click(screen.getByRole('button', { name: 'Save score' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('High Risk · 50')).toBeTruthy()
    stale.settle({ data: scoresOf() })
    await new Promise((done) => setTimeout(done, 20))
    expect(screen.getByText('High Risk · 50')).toBeTruthy()
    expect(told).toHaveBeenLastCalledWith({ band: 'high', total: 50, scored_at: '2026-11-29 09:00' })
  })

  it('opens the window once from a link with assess=1, then lets go of the key', async () => {
    get.mockImplementation(() => answer(scoresOf()))
    openPart({ fromLink: true }, '/ipd/7?tab=charts&part=morse&assess=1')
    expect(await screen.findByRole('dialog', { name: 'Assess fall risk (Morse)' })).toBeTruthy()
    expect(screen.getByTestId('address').textContent).toBe('/ipd/7?tab=charts&part=morse')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    const reads = get.mock.calls.length
    visible()
    await waitFor(() => expect(get).toHaveBeenCalledTimes(reads + 1))
    await new Promise((done) => setTimeout(done, 20))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('lets go of assess=1 without a window for a login that only reads the chart', async () => {
    get.mockImplementation(() => answer(scoresOf()))
    openPart({ write: false }, '/ipd/7?tab=charts&part=morse&assess=1')
    await screen.findByText(/Scored Today 8:10 AM/)
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('/ipd/7?tab=charts&part=morse'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Assess now' })).toBeNull()
  })

  it('brings its first action into view once when a link named it, and never for a tap', async () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    get.mockImplementation(() => answer(scoresOf()))
    openPart({ fromLink: true })
    await screen.findByRole('button', { name: 'Assess now' })
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1))
    cleanup()
    scroll.mockClear()
    openPart({ fromLink: false })
    await screen.findByRole('button', { name: 'Assess now' })
    expect(scroll).not.toHaveBeenCalled()
  })

  it('removes a score made by mistake by its maker, asked first, and tells the header', async () => {
    get.mockImplementation(() => answer(scoresOf({ scores: [{ ...HIGH, removable: true }, LOW] })))
    remove.mockImplementation(() => answer(scoresOf({ scores: [LOW] })))
    const told = openPart()
    const buttons = await screen.findAllByRole('button', { name: 'Remove' })
    // Only the maker's own, made today, while admitted: the server says which.
    expect(buttons).toHaveLength(1)
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false)
    fireEvent.click(buttons[0])
    await new Promise((done) => setTimeout(done, 10))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(buttons[0])
    await waitFor(() => expect(remove).toHaveBeenCalledWith('/ipd/admissions/7/chart/scores/6'))
    await waitFor(() => expect(told).toHaveBeenLastCalledWith({ band: 'low', total: 15, scored_at: '2026-11-29 08:10' }))
    expect(screen.queryByText('High Risk · 50')).toBeNull()
  })

  it('says a score was already removed, and reads the scores again', async () => {
    get.mockImplementation(() => answer(scoresOf({ scores: [{ ...HIGH, removable: true }] })))
    remove.mockImplementation(() => Promise.reject({ response: { status: 422, data: { errors: { entry: ['This score has already been removed.'] } } } }))
    openPart()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('This score has already been removed.')).toBeTruthy()
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  })

  it('reads only, for a closed stay', async () => {
    get.mockImplementation(() => answer(scoresOf({ open: false })))
    openPart({ write: false })
    expect(await screen.findByText('The patient is no longer admitted: the scores can be read, not added to.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Assess now' })).toBeNull()
  })

  it('says when the scores could not be loaded, and tries again', async () => {
    get.mockImplementationOnce(() => Promise.reject({ message: 'Network Error' })).mockImplementation(() => answer(scoresOf()))
    openPart()
    expect(await screen.findByText('The fall-risk scores could not be loaded.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: 'Assess now' })).toBeTruthy()
  })
})
