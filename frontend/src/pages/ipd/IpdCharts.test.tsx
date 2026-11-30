import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import { useChoiceInAddress, useLandOn } from '../../rangeInAddress'
import { setUnsaved } from '../../unsaved'
import { serverStamp } from './chartClock'
import { IpdCharts } from './IpdCharts'
import type { IpdMar } from './IpdMar'
import type { BedsideChart, Sent } from './marGrid'
import type { ChartPartProps, Look, MorsePartProps, Rounds } from './nursingTypes'

const get = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  fieldErrors: () => ({ _: 'Something went wrong. Please try again.' }),
  shownOnScreen: { shownOnScreen: true },
}))
// Every part as the host mounts it, each built by its own part of the nursing chart: here a line, with the props it
// was given kept, and brought into view as a part lands on its place (useLandOn) when a link named it. What matters
// here is what the host hands its parts and when, never what a part draws or reads for itself.
let mar: Parameters<typeof IpdMar>[0] | null = null
let iv: ChartPartProps | null = null
let sugar: ChartPartProps | null = null
let morse: MorsePartProps | null = null
vi.mock('./IpdMar', () => ({
  IpdMar: (props: Parameters<typeof IpdMar>[0]) => {
    mar = props
    return <p>The medicine part</p>
  },
}))
vi.mock('./IpdIv', () => ({
  IpdIv: (props: ChartPartProps) => {
    iv = props
    return <PartLine named={props.fromLink === true} text="The IV part" />
  },
}))
vi.mock('./IpdSugar', () => ({
  IpdSugar: (props: ChartPartProps) => {
    sugar = props
    return <PartLine named={props.fromLink === true} text="The sugar part" />
  },
}))
vi.mock('./IpdMorse', () => ({
  IpdMorse: (props: MorsePartProps) => {
    morse = props
    return <PartLine named={props.fromLink === true} text="The fall-risk part" />
  },
}))

/** A part's own place, landed on as the parts land on theirs. */
function PartLine({ named, text }: { named: boolean; text: string }) {
  const place = useLandOn<HTMLParagraphElement>(named, true)
  return <p ref={place}>{text}</p>
}

afterEach(() => {
  cleanup()
  get.mockReset()
  setUnsaved(null)
  mar = null
  iv = null
  sugar = null
  morse = null
  vi.restoreAllMocks()
})

const chart = (over: Partial<BedsideChart> = {}): BedsideChart => ({
  open: true,
  vitals: [],
  orders: [],
  fluids: [],
  fluid_days: [],
  fluid_kinds: { in: ['Oral', 'IV fluid'], out: ['Urine'] },
  mar: null,
  ...over,
})
function Where() {
  const at = useLocation()
  return <p data-testid="where">{at.search}</p>
}
const where = () => screen.getByTestId('where').textContent
const charts = <IpdCharts admissionId={5} userId={9} canChart canOrder={false} canTelephone usualPart="medicines" caseDoctor={null} />
const show = (address: string, answer: BedsideChart = chart()) => {
  get.mockResolvedValue({ data: answer })
  return render(
    <MemoryRouter initialEntries={[address]}>
      {charts}
      <Where />
      <AskHost />
    </MemoryRouter>,
  )
}
const part = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
const later = <T,>() => {
  let give: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    give = resolve
  })
  return { promise, give }
}
/** Counts what is brought into view from now on. */
const scrolls = () => {
  const scrolled = vi.fn()
  window.HTMLElement.prototype.scrollIntoView = scrolled
  return scrolled
}

describe('the chart’s parts', () => {
  it('are the TPR and intake / output chart, the medicines, the IV fluids, the sugar chart and the fall risk', async () => {
    show('/ipd/5?tab=charts')
    expect(await screen.findByText('The medicine part')).toBeTruthy()
    const tabs = screen.getAllByRole('button').filter((b) => b.className.indexOf('square') !== -1)
    expect(tabs.map((b) => b.textContent)).toEqual(['TPR and I/O', 'Medicines0', 'IV fluids', 'Sugar', 'Fall risk'])
    expect(part('Medicines').className).toBe('square active')
    expect([mar?.url, mar?.write, mar?.canOrder, mar?.canTelephone, mar?.userId, mar?.chart.open]).toEqual(['/ipd/admissions/5/chart', true, false, true, 9, true])
  })

  it('opens the TPR and intake / output part by either name an address gives it', async () => {
    for (const name of ['fluids', 'vitals']) {
      show(`/ipd/5?tab=charts&part=${name}`)
      await screen.findByRole('button', { name: /^TPR and I\/O/ })
      expect(part('TPR and I/O').className).toBe('square active')
      expect(screen.queryByText('The medicine part')).toBeNull()
      cleanup()
    }
  })

  it('mounts each part with its props, and keeps the part shown in the address', async () => {
    show('/ipd/5?tab=charts&part=sugar')
    expect(await screen.findByText('The sugar part')).toBeTruthy()
    expect([sugar?.admissionId, sugar?.url, sugar?.write, sugar?.canChart, sugar?.userId]).toEqual([5, '/ipd/admissions/5/chart', true, true, 9])
    fireEvent.click(part('Fall risk'))
    expect(await screen.findByText('The fall-risk part')).toBeTruthy()
    expect([morse?.admissionId, morse?.url, morse?.write, morse?.userId]).toEqual([5, '/ipd/admissions/5/chart', true, 9])
    expect(where()).toBe('?tab=charts&part=morse')
  })

  it('asks before leaving something typed, and leaves the part shown as it is when its own tab is tapped', async () => {
    show('/ipd/5?tab=charts')
    await screen.findByText('The medicine part')
    setUnsaved('This telephone order is not saved yet. Leave without saving it?')
    fireEvent.click(part('Medicines'))
    await new Promise((done) => setTimeout(done, 20))
    expect(screen.queryByText('Leave without saving it?')).toBeNull()
    fireEvent.click(part('IV fluids'))
    expect(await screen.findByText('Leave without saving it?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving it?')).toBeNull())
    expect(part('Medicines').className).toBe('square active')
  })
})

describe('a link that names a part', () => {
  it('tells the part it was named, which lands on its place once; a part reached by a tap is not told', async () => {
    const scrolled = scrolls()
    show('/ipd/5?tab=charts&part=sugar')
    const line = await screen.findByText('The sugar part')
    expect(sugar?.fromLink).toBe(true)
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(scrolled.mock.contexts[0]).toBe(line)
    fireEvent.click(part('Fall risk'))
    await screen.findByText('The fall-risk part')
    expect(morse?.fromLink).toBe(false)
    fireEvent.click(part('Sugar'))
    await screen.findByText('The sugar part')
    expect(sugar?.fromLink).toBe(false)
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  it('tells the part it was named, until a sub-tab is tapped; an address naming none, or nonsense, names nothing', async () => {
    show('/ipd/5?tab=charts&part=iv')
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(true)
    fireEvent.click(part('Medicines'))
    fireEvent.click(part('IV fluids'))
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(false)
    cleanup()

    show('/ipd/5?tab=charts&part=nonsense')
    await screen.findByText('The medicine part')
    fireEvent.click(part('IV fluids'))
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(false)
  })
})

/**
 * The case as IpdCase holds the chart: drawn only while its Charts tab is open, the tab kept in the address as the
 * case keeps it (a nurse's case opens at the chart), so part= stays in the address on the other tabs. A notice tapped
 * while the case is open pushes its address, as notices.ts does.
 */
function Case() {
  const [tab, setTab] = useChoiceInAddress<'charts' | 'notes'>('tab', 'charts', ['charts', 'notes'])
  const go = useNavigate()
  return (
    <>
      <button onClick={() => setTab('notes')}>Notes tab</button>
      <button onClick={() => setTab('charts')}>Charts tab</button>
      <button onClick={() => go('/ipd/5?tab=charts&part=iv')}>A notice about the IV fluids</button>
      {tab === 'charts' ? charts : <p>The notes</p>}
    </>
  )
}
const showCase = (address: string) => {
  get.mockResolvedValue({ data: chart() })
  return render(
    <MemoryRouter initialEntries={[address]}>
      <Case />
      <Where />
      <AskHost />
    </MemoryRouter>,
  )
}
const caseTab = (name: 'Notes tab' | 'Charts tab') => fireEvent.click(screen.getByRole('button', { name }))

describe('a part named by a link, on the case’s tabs', () => {
  it('never lands on a part chosen by a tap, when the Charts tab is left and opened again', async () => {
    const scrolled = scrolls()
    showCase('/ipd/5')
    await screen.findByText('The medicine part')
    fireEvent.click(part('IV fluids'))
    await screen.findByText('The IV part')
    caseTab('Notes tab')
    await screen.findByText('The notes')
    expect(where()).toBe('?part=iv&tab=notes')
    caseTab('Charts tab')
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(false)
    expect(scrolled).not.toHaveBeenCalled()
  })

  it('lands once on the part a link opened the case at, and not again after the notes and back', async () => {
    const scrolled = scrolls()
    showCase('/ipd/5?tab=charts&part=iv')
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(true)
    expect(scrolled).toHaveBeenCalledTimes(1)
    caseTab('Notes tab')
    await screen.findByText('The notes')
    caseTab('Charts tab')
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(false)
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  it('lands on the part a notice names while the case is open, on another tab or on another part of the chart', async () => {
    const scrolled = scrolls()
    showCase('/ipd/5?tab=notes')
    await screen.findByText('The notes')
    fireEvent.click(screen.getByRole('button', { name: 'A notice about the IV fluids' }))
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(true)
    expect(scrolled).toHaveBeenCalledTimes(1)
    cleanup()

    const again = scrolls()
    showCase('/ipd/5')
    await screen.findByText('The medicine part')
    fireEvent.click(screen.getByRole('button', { name: 'A notice about the IV fluids' }))
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(true)
    expect(again).toHaveBeenCalledTimes(1)
    // A tap away and back is a tap: no landing again.
    fireEvent.click(part('Medicines'))
    fireEvent.click(part('IV fluids'))
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(false)
    expect(again).toHaveBeenCalledTimes(1)
  })
})

describe('what the host gives every part', () => {
  it('reads, writes and waits on the host’s own tickets', async () => {
    show('/ipd/5?tab=charts&part=iv')
    await screen.findByText('The IV part')
    const given = iv!
    expect([given.admissionId, given.url, given.write, given.canChart, given.userId, given.offset]).toEqual([5, '/ipd/admissions/5/chart', true, true, 9, 0])
    expect(given.chart.open).toBe(true)

    // Nothing on its way: a part's own read goes at once.
    let calm = false
    await act(async () => {
      await given.quiet().then(() => (calm = true))
    })
    expect(calm).toBe(true)

    // A write on its way holds it until the write has answered.
    const write = later<{ data: BedsideChart }>()
    let sent: Promise<unknown> = Promise.resolve()
    act(() => {
      sent = given.send(() => write.promise)
    })
    calm = false
    const waited = given.quiet().then(() => (calm = true))
    await new Promise((done) => setTimeout(done, 20))
    expect(calm).toBe(false)
    await act(async () => {
      write.give({ data: chart({ vitals: [] }) })
      await sent
      await waited
    })
    expect(calm).toBe(true)
  })

  it('takes the server’s clock from the chart itself when the medicine chart could not be worked out', async () => {
    // The server's clock three hours ahead of this device's, as its answer says.
    const stamp = serverStamp(Date.now() + 3 * 60 * 60 * 1000)
    show('/ipd/5?tab=charts&part=iv', chart({ now: stamp }))
    await screen.findByText('The IV part')
    await waitFor(() => expect(Math.abs((iv?.offset ?? 0) - 3 * 60 * 60 * 1000)).toBeLessThan(2 * 60 * 1000))
  })
})

describe('the TPR part’s look at the rounds, on the host’s tickets', () => {
  const rounds = (now: string): Rounds => ({ day_starts: '08:00', columns: [], days: [], pain: [], open: true, now, count: 0 })
  const answers = (rounds: (url: string) => Promise<{ data: Rounds }>) => get.mockImplementation((url: string) => (url.endsWith('/chart/rounds') ? rounds(url) : Promise.resolve({ data: chart({ now: '2026-11-30 10:00' }) })))

  it('reads from the fluid day before the one running now, by the server’s clock, and puts the rounds into the chart', async () => {
    show('/ipd/5?tab=charts&part=iv', chart({ now: '2026-11-30 10:00', rounds: rounds('2026-11-30 10:00') }))
    await screen.findByText('The IV part')
    answers(() => Promise.resolve({ data: rounds('2026-11-30 10:02') }))
    let result: Look | null = null
    await act(async () => {
      result = await iv!.refreshRounds()
    })
    expect(result).toBe('ok')
    expect(get).toHaveBeenLastCalledWith('/ipd/admissions/5/chart/rounds', { params: { from: '2026-11-29' }, shownOnScreen: true })
    expect(iv?.chart.rounds?.now).toBe('2026-11-30 10:02')
  })

  it('never lets a look answered after a write put back what the write answered', async () => {
    show('/ipd/5?tab=charts&part=iv', chart({ now: '2026-11-30 10:00', rounds: rounds('2026-11-30 10:00') }))
    await screen.findByText('The IV part')
    const look = later<{ data: Rounds }>()
    answers(() => look.promise)
    let looked: Promise<Look> = Promise.resolve('ok')
    act(() => {
      looked = iv!.refreshRounds()
    })
    // A round saved while the look was on its way: its answer is the chart, the round in it.
    await act(async () => {
      await iv!.send(() => Promise.resolve({ data: chart({ now: '2026-11-30 10:03', rounds: rounds('2026-11-30 10:03') }) }))
    })
    expect(iv?.chart.rounds?.now).toBe('2026-11-30 10:03')
    await act(async () => {
      look.give({ data: rounds('2026-11-30 10:01') })
      await looked
    })
    expect(iv?.chart.rounds?.now).toBe('2026-11-30 10:03')
  })

  it('waits while a write is on its way and is done once it has answered; with the medicine chart wanted too, the whole chart is read once', async () => {
    show('/ipd/5?tab=charts&part=iv', chart({ now: '2026-11-30 10:00', rounds: rounds('2026-11-30 10:00') }))
    await screen.findByText('The IV part')
    answers(() => Promise.resolve({ data: rounds('2026-11-30 10:05') }))
    get.mockClear()

    const write = later<{ data: BedsideChart }>()
    let sent: Promise<Sent> = Promise.resolve({ ok: true, chart: chart() })
    act(() => {
      sent = iv!.send(() => write.promise)
    })
    let result: Look | null = null
    act(() => {
      void iv!.refreshRounds().then((r) => (result = r))
    })
    await new Promise((done) => setTimeout(done, 20))
    expect(get).not.toHaveBeenCalled()
    await act(async () => {
      write.give({ data: chart({ now: '2026-11-30 10:04', rounds: rounds('2026-11-30 10:04') }) })
      await sent
    })
    await waitFor(() => expect(result).toBe('ok'))
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/ipd/admissions/5/chart/rounds'])
    expect(iv?.chart.rounds?.now).toBe('2026-11-30 10:05')

    // The medicine chart and the rounds both wanted while a write goes: one read of the whole chart, which holds both.
    get.mockClear()
    const again = later<{ data: BedsideChart }>()
    act(() => {
      sent = iv!.send(() => again.promise)
    })
    const both: Promise<Look>[] = []
    act(() => {
      both.push(iv!.refreshMar(), iv!.refreshRounds())
    })
    await act(async () => {
      again.give({ data: chart({ now: '2026-11-30 10:06' }) })
      await sent
      await Promise.all(both)
    })
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/ipd/admissions/5/chart'])
  })
})

describe('printing the chart', () => {
  it('prints from the bar, and from the end of each part, which a phone shows in place of the bar’s links', async () => {
    show('/ipd/5?tab=charts')
    await screen.findByText('The medicine part')
    const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href')
    expect([href('Print chart'), href('Print medicine chart'), href('Print nursing charts')]).toEqual([
      '/ipd/5/chart/print',
      '/ipd/5/booklet?parts=mar',
      '/ipd/5/booklet?parts=pain,morse,diabetic,tpr,iv,nursing',
    ])
    const own: string[] = []
    for (const name of ['Medicines', 'TPR and I/O', 'IV fluids', 'Sugar', 'Fall risk']) {
      fireEvent.click(part(name))
      own.push(String(href('Print…')))
    }
    expect(own).toEqual(['/ipd/5/booklet?parts=mar', '/ipd/5/booklet?parts=tpr,pain', '/ipd/5/booklet?parts=iv', '/ipd/5/booklet?parts=diabetic', '/ipd/5/booklet?parts=morse,pain'])
  })
})
