import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import type { Admission, Bed } from '../../types'
import { BedBoard } from './BedBoard'
import { HOLD_MS } from './bedDrag'

const put = vi.fn()
const post = vi.fn()
vi.mock('../../api', () => ({
  api: { get: vi.fn(), post: (...args: unknown[]) => post(...args), put: (...args: unknown[]) => put(...args), delete: vi.fn() },
  fieldErrors: (err: { response?: { data?: { errors?: Record<string, string[]>; message?: string } } }) =>
    err.response?.data?.errors ? Object.fromEntries(Object.entries(err.response.data.errors).map(([k, v]) => [k, v[0]])) : { _: err.response?.data?.message ?? 'Something went wrong. Please try again.' },
  shownOnScreen: { shownOnScreen: true },
}))

// ---- Made-up wards: Sample Ravi in General Ward bed 1, bed 2 free, Sample Sita in the ICU; Sample Mohan has no bed ----
const stay = (id: number, name: string) => ({ id, ipd_no: `IP000${id}`, admitted_at: '2026-11-28 10:00', patient: { id: id + 100, name, uhid: `PH00${id}` } })
const bed = (id: number, ward: string, bedNo: string, rate: number, who: ReturnType<typeof stay> | null): Bed => ({ id, ward, bed_no: bedNo, daily_charge: rate, is_active: true, current_admission: who })
const BEDS = [bed(1, 'General Ward', '1', 800, stay(11, 'Sample Ravi')), bed(2, 'General Ward', '2', 800, null), bed(3, 'ICU', '1', 3000, stay(12, 'Sample Sita'))]
const admission = (id: number, name: string, bedId: number | null) =>
  ({
    id,
    ipd_no: `IP000${id}`,
    status: 'admitted',
    admitted_at: '2026-11-28 10:00',
    patient: { id: id + 100, name, uhid: `PH00${id}`, age_label: '40 Y', gender: 'male' },
    doctor: { id: 2, name: 'Dr Sample Rao' },
    bed: bedId ? { id: bedId } : null,
    due: 0,
    is_mlc: false,
    is_day_care: false,
  }) as unknown as Admission
const CASES = new Map([
  [11, admission(11, 'Sample Ravi', 1)],
  [12, admission(12, 'Sample Sita', 3)],
])
const MOHAN = admission(13, 'Sample Mohan', null)

const onOpen = vi.fn()
const onAdmit = vi.fn()
const onChanged = vi.fn()
type Drawn = { canMove?: boolean; noBed?: Admission[]; beds?: Bed[] }
const drawn = (over: Drawn = {}) => (
  <>
    <BedBoard beds={over.beds ?? BEDS} cases={CASES} noBed={over.noBed ?? []} canMove={over.canMove ?? true} onOpen={onOpen} onAdmit={onAdmit} onChanged={onChanged} />
    <AskHost />
  </>
)
const board = (over: Drawn = {}) => render(drawn(over))
/** One turn of the browser's task queue: the click that follows a drag has been and gone. */
const tick = () => new Promise((r) => setTimeout(r, 0))

const card = (name: RegExp) => screen.getByRole('button', { name })
/** What the browser finds under the pointer: the board asks it with document.elementFromPoint, which jsdom lacks. */
let under: Element | null = null
beforeEach(() => {
  under = null
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => under })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  put.mockReset()
  post.mockReset()
  onOpen.mockReset()
  onAdmit.mockReset()
  onChanged.mockReset()
})

/** Presses on a card with the mouse, pulls it over another, and lets go there. */
function mouseDrag(from: Element, to: Element) {
  fireEvent.mouseDown(from, { button: 0, clientX: 100, clientY: 300 })
  under = to
  fireEvent.mouseMove(window, { clientX: 300, clientY: 320 })
  fireEvent.mouseUp(window, { clientX: 300, clientY: 320 })
}

describe('changing beds on the bed board', () => {
  it('moves a patient dragged onto a free bed, once the question is answered', async () => {
    put.mockResolvedValue({ data: {} })
    board()
    const ravi = card(/Sample Ravi/)
    const free = card(/Free/)

    fireEvent.mouseDown(ravi, { button: 0, clientX: 100, clientY: 300 })
    under = free
    fireEvent.mouseMove(window, { clientX: 300, clientY: 320 })
    // While carried: the patient's own card is faded, the free bed is marked, and the label says what letting go does.
    expect(ravi.className).toContain('carried')
    expect(free.className).toContain('drop-here')
    expect(screen.getByText('Move to General Ward · Bed 2')).toBeTruthy()
    fireEvent.mouseUp(window, { clientX: 300, clientY: 320 })
    // The click that ends the drag opens nothing.
    fireEvent.click(ravi)
    expect(onOpen).not.toHaveBeenCalled()

    expect(await screen.findByText('Move Sample Ravi to General Ward · Bed 2?')).toBeTruthy()
    expect(screen.getByText('IP00011 · now in General Ward · Bed 1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Move to Bed 2' }))

    await waitFor(() => expect(put).toHaveBeenCalledWith('/ipd/admissions/11', { bed_id: 2, bed_from: 1 }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(screen.getByRole('status').textContent).toBe('Sample Ravi is now in General Ward · Bed 2.')
    expect(post).not.toHaveBeenCalled()
  })

  it('swaps two patients when one is dropped on the other, sending both beds as the board showed them', async () => {
    post.mockResolvedValue({ data: [] })
    board()
    fireEvent.mouseDown(card(/Sample Ravi/), { button: 0, clientX: 100, clientY: 300 })
    under = card(/Sample Sita/)
    fireEvent.mouseMove(window, { clientX: 300, clientY: 320 })
    expect(screen.getByText('Swap with Sample Sita')).toBeTruthy()
    expect(card(/Sample Sita/).className).toContain('can-swap')
    fireEvent.mouseUp(window, { clientX: 300, clientY: 320 })

    expect(await screen.findByText('Swap the beds of Sample Ravi and Sample Sita?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Swap beds' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/11/swap-bed', { with: 12, bed_from: 1, with_bed_from: 3 }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Sample Ravi and Sample Sita have swapped beds.'))
    expect(put).not.toHaveBeenCalled()
  })

  it('changes nothing when the question is answered Cancel', async () => {
    board()
    mouseDrag(card(/Sample Ravi/), card(/Free/))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText('Move Sample Ravi to General Ward · Bed 2?')).toBeNull())
    expect(put).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('still opens the case on a click, even one with a small wobble, and the admit form on a free bed', () => {
    board()
    const ravi = card(/Sample Ravi/)
    fireEvent.mouseDown(ravi, { button: 0, clientX: 100, clientY: 300 })
    fireEvent.mouseMove(window, { clientX: 103, clientY: 301 })
    fireEvent.mouseUp(window, { clientX: 103, clientY: 301 })
    fireEvent.click(ravi)
    expect(onOpen).toHaveBeenCalledWith(11)
    expect(ravi.className).not.toContain('carried')
    fireEvent.click(card(/Free/))
    expect(onAdmit).toHaveBeenCalledWith('2')
  })

  it('puts the patient back on Escape, and the release that follows opens nothing', async () => {
    board()
    const ravi = card(/Sample Ravi/)
    fireEvent.mouseDown(ravi, { button: 0, clientX: 100, clientY: 300 })
    under = card(/Free/)
    fireEvent.mouseMove(window, { clientX: 300, clientY: 320 })
    expect(ravi.className).toContain('carried')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(ravi.className).not.toContain('carried')
    expect(document.querySelector('.bed-ghost')).toBeNull()
    // The button is let go over the patient's own card: the browser's click on it does not open the case.
    fireEvent.mouseUp(window, { clientX: 100, clientY: 300 })
    fireEvent.click(ravi)
    expect(onOpen).not.toHaveBeenCalled()
    await tick()
    expect(screen.queryByRole('dialog')).toBeNull()
    // The next click opens it as usual.
    fireEvent.click(ravi)
    expect(onOpen).toHaveBeenCalledWith(11)
  })

  it('asks nothing when the patient is let go over their own bed, or anywhere but a bed', async () => {
    board()
    const ravi = card(/Sample Ravi/)
    const heading = document.querySelector('.bed-board h3') as Element
    for (const spot of [ravi, heading]) {
      fireEvent.mouseDown(ravi, { button: 0, clientX: 100, clientY: 300 })
      under = spot
      fireEvent.mouseMove(window, { clientX: 300, clientY: 320 })
      expect(ravi.className).toContain('carried')
      fireEvent.mouseUp(window, { clientX: 300, clientY: 320 })
      await tick()
    }
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(put).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('lights up the new bed once the board, read again, shows the patient in it', async () => {
    put.mockResolvedValue({ data: {} })
    const view = board()
    mouseDrag(card(/Sample Ravi/), card(/Free/))
    fireEvent.click(await screen.findByRole('button', { name: 'Move to Bed 2' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    // Saved, but not read again yet: the bed he is leaving does not light up.
    expect(card(/Sample Ravi/).className).not.toContain('just-moved')
    // Read again: Ravi is in bed 2, which lights up; bed 1 is free.
    view.rerender(drawn({ beds: [bed(1, 'General Ward', '1', 800, null), bed(2, 'General Ward', '2', 800, stay(11, 'Sample Ravi')), BEDS[2]] }))
    const ravi = card(/Sample Ravi/)
    expect(ravi.className).toContain('just-moved')
    expect(ravi.textContent).toContain('Bed 2')
    expect(card(/Bed 1Free/).className).not.toContain('just-moved')
  })

  it('shows the server’s reason when the move is refused, and reads the board again', async () => {
    put.mockRejectedValue({ response: { data: { errors: { bed_id: ['This patient was moved to another bed on another screen a moment ago. Look at the beds again.'] } } } })
    board()
    mouseDrag(card(/Sample Ravi/), card(/Free/))
    fireEvent.click(await screen.findByRole('button', { name: 'Move to Bed 2' }))
    expect(await screen.findByText('The bed was not changed')).toBeTruthy()
    expect(screen.getByText('This patient was moved to another bed on another screen a moment ago. Look at the beds again.')).toBeTruthy()
    // The board is read again at once, behind the message, and says nothing was done.
    expect(onChanged).toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(screen.queryByText('The bed was not changed')).toBeNull())
  })

  it('gives a patient waiting for a bed the free bed they are dropped on', async () => {
    put.mockResolvedValue({ data: {} })
    board({ noBed: [MOHAN] })
    mouseDrag(card(/Sample Mohan/), card(/Free/))
    expect(await screen.findByText('Move Sample Mohan to General Ward · Bed 2?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Move to Bed 2' }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/ipd/admissions/13', { bed_id: 2, bed_from: null }))
  })

  it('lets those who do not work in IPD look and open cases, but not move anyone', () => {
    board({ canMove: false })
    expect(screen.queryByText(/To change a bed/)).toBeNull()
    const ravi = card(/Sample Ravi/)
    fireEvent.mouseDown(ravi, { button: 0, clientX: 100, clientY: 300 })
    under = card(/Free/)
    fireEvent.mouseMove(window, { clientX: 300, clientY: 320 })
    expect(ravi.className).not.toContain('carried')
    fireEvent.mouseUp(window, { clientX: 300, clientY: 320 })
    fireEvent.click(ravi)
    expect(onOpen).toHaveBeenCalledWith(11)
  })
})

describe('changing beds on a touch screen', () => {
  const touch = (x: number, y: number) => ({ identifier: 1, clientX: x, clientY: y })

  it('picks the patient up after a press and hold, and moves them where the finger lets go', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    put.mockResolvedValue({ data: {} })
    board()
    const ravi = card(/Sample Ravi/)
    fireEvent.touchStart(ravi, { touches: [touch(100, 300)], changedTouches: [touch(100, 300)] })
    expect(ravi.className).not.toContain('carried')
    act(() => {
      vi.advanceTimersByTime(HOLD_MS)
    })
    expect(ravi.className).toContain('carried')

    under = card(/Free/)
    // A finger's moves go to the element it first touched, wherever it goes.
    fireEvent.touchMove(ravi, { touches: [touch(300, 320)], changedTouches: [touch(300, 320)] })
    expect(card(/Free/).className).toContain('drop-here')
    fireEvent.touchEnd(ravi, { touches: [], changedTouches: [touch(300, 320)] })
    vi.useRealTimers()

    expect(await screen.findByText('Move Sample Ravi to General Ward · Bed 2?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Move to Bed 2' }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/ipd/admissions/11', { bed_id: 2, bed_from: 1 }))
  })

  it('leaves a quick swipe to scroll the page and a quick tap to open the case', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    board()
    const ravi = card(/Sample Ravi/)
    // A swipe: the finger moves before the hold is over.
    fireEvent.touchStart(ravi, { touches: [touch(100, 300)], changedTouches: [touch(100, 300)] })
    fireEvent.touchMove(ravi, { touches: [touch(100, 260)], changedTouches: [touch(100, 260)] })
    act(() => {
      vi.advanceTimersByTime(HOLD_MS)
    })
    expect(ravi.className).not.toContain('carried')
    fireEvent.touchEnd(ravi, { touches: [], changedTouches: [touch(100, 260)] })

    // A tap: lifted before the hold is over.
    fireEvent.touchStart(ravi, { touches: [touch(100, 300)], changedTouches: [touch(100, 300)] })
    fireEvent.touchEnd(ravi, { touches: [], changedTouches: [touch(100, 300)] })
    act(() => {
      vi.advanceTimersByTime(HOLD_MS)
    })
    expect(ravi.className).not.toContain('carried')
    fireEvent.click(ravi)
    expect(onOpen).toHaveBeenCalledWith(11)
  })

  it('picks nobody up from a press the phone has already taken for scrolling', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    board()
    const ravi = card(/Sample Ravi/)
    // A small straight slip that the browser took for a scroll: its moves can no longer be held back.
    fireEvent.touchStart(ravi, { touches: [touch(100, 300)], changedTouches: [touch(100, 300)] })
    fireEvent.touchMove(ravi, { cancelable: false, touches: [touch(100, 309)], changedTouches: [touch(100, 309)] })
    act(() => {
      vi.advanceTimersByTime(HOLD_MS)
    })
    expect(ravi.className).not.toContain('carried')
    fireEvent.touchEnd(ravi, { touches: [], changedTouches: [touch(100, 309)] })

    // The page scrolling under a resting finger is a scroll too.
    fireEvent.touchStart(ravi, { touches: [touch(100, 300)], changedTouches: [touch(100, 300)] })
    fireEvent.scroll(window)
    act(() => {
      vi.advanceTimersByTime(HOLD_MS)
    })
    expect(ravi.className).not.toContain('carried')
    fireEvent.touchEnd(ravi, { touches: [], changedTouches: [touch(100, 300)] })
  })

  it('holds the page still under a carried patient wherever the finger goes on the board, and only then', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    board()
    const ravi = card(/Sample Ravi/)
    const moveOn = (el: Element) => {
      const e = createEvent.touchMove(el, { touches: [touch(300, 320)], changedTouches: [touch(300, 320)] })
      fireEvent(el, e)
      return e.defaultPrevented
    }
    // The board listens before any press, so an older phone's browser lets the drag hold the page.
    expect(moveOn(card(/Free/))).toBe(false)
    fireEvent.touchStart(ravi, { touches: [touch(100, 300)], changedTouches: [touch(100, 300)] })
    act(() => {
      vi.advanceTimersByTime(HOLD_MS)
    })
    expect(moveOn(card(/Free/))).toBe(true)
    fireEvent.touchEnd(ravi, { touches: [], changedTouches: [touch(100, 300)] })
    vi.useRealTimers()
    expect(moveOn(card(/Free/))).toBe(false)
  })

  it('lets go cleanly when the card under the finger is redrawn away mid-drag', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const view = board({ noBed: [MOHAN] })
    const mohan = card(/Sample Mohan/)
    fireEvent.touchStart(mohan, { touches: [touch(100, 500)], changedTouches: [touch(100, 500)] })
    act(() => {
      vi.advanceTimersByTime(HOLD_MS)
    })
    expect(mohan.className).toContain('carried')
    // The board is read again while he is held: another screen has given him bed 2, so his waiting card goes.
    view.rerender(drawn({ beds: [BEDS[0], bed(2, 'General Ward', '2', 800, stay(13, 'Sample Mohan')), BEDS[2]] }))
    expect(mohan.isConnected).toBe(false)
    // The finger lifts: the browser still tells the card it touched, and the drag ends.
    fireEvent.touchEnd(mohan, { touches: [], changedTouches: [touch(120, 300)] })
    expect(document.body.classList.contains('bed-dragging')).toBe(false)
    expect(document.querySelector('.bed-ghost')).toBeNull()
    // Someone else can be picked up next.
    const ravi = card(/Sample Ravi/)
    fireEvent.touchStart(ravi, { touches: [touch(100, 300)], changedTouches: [touch(100, 300)] })
    act(() => {
      vi.advanceTimersByTime(HOLD_MS)
    })
    expect(ravi.className).toContain('carried')
    fireEvent.touchEnd(ravi, { touches: [], changedTouches: [touch(100, 300)] })
  })
})
