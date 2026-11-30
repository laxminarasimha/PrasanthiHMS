import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import { setUnsaved } from '../../unsaved'
import { serverStamp } from './chartClock'
import { IpdCharts } from './IpdCharts'
import type { BedsideChart } from './marGrid'
import type { ChartPartProps } from './nursingTypes'

const get = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  fieldErrors: () => ({ _: 'Something went wrong. Please try again.' }),
  shownOnScreen: { shownOnScreen: true },
}))
// The IV part as the host gives it its props: what matters here is what the host hands every part.
let iv: ChartPartProps | null = null
vi.mock('./IpdIv', () => ({
  IpdIv: (props: ChartPartProps) => {
    iv = props
    return <p>The IV part</p>
  },
}))

afterEach(() => {
  cleanup()
  get.mockReset()
  setUnsaved(null)
  iv = null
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
const show = (address: string, answer: BedsideChart = chart()) => {
  get.mockResolvedValue({ data: answer })
  return render(
    <MemoryRouter initialEntries={[address]}>
      <IpdCharts admissionId={5} userId={9} canChart canOrder={false} canTelephone usualPart="medicines" caseDoctor={null} />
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

describe('the chart’s parts', () => {
  it('are the TPR and intake / output chart, the medicines, the IV fluids, the sugar chart and the fall risk', async () => {
    show('/ipd/5?tab=charts')
    expect(await screen.findByText('The medicine chart could not be worked out. Refresh; if it stays, tell the office.')).toBeTruthy()
    const tabs = screen.getAllByRole('button').filter((b) => b.className.indexOf('square') !== -1)
    expect(tabs.map((b) => b.textContent)).toEqual(['TPR and I/O', 'Medicines0', 'IV fluids', 'Sugar', 'Fall risk'])
    expect(part('Medicines').className).toBe('square active')
  })

  it('shows intake and output with the observations, by either name an address gives them', async () => {
    for (const name of ['fluids', 'vitals']) {
      show(`/ipd/5?tab=charts&part=${name}`)
      expect(await screen.findByText('No observations recorded yet.')).toBeTruthy()
      expect(screen.getByRole('heading', { name: 'Intake and output' })).toBeTruthy()
      expect(screen.getByText('Nothing recorded yet.')).toBeTruthy()
      expect(part('TPR and I/O').className).toBe('square active')
      cleanup()
    }
  })

  it('shows a part not built yet as a line saying so', async () => {
    show('/ipd/5?tab=charts&part=sugar')
    expect(await screen.findByRole('heading', { name: 'Diabetic chart (GRBS, urine, insulin)' })).toBeTruthy()
    fireEvent.click(part('Fall risk'))
    expect(await screen.findByRole('heading', { name: 'Fall risk (Morse)' })).toBeTruthy()
    expect(screen.getByTestId('where').textContent).toBe('?tab=charts&part=morse')
  })

  it('asks before leaving something typed, and leaves the part shown as it is when its own tab is tapped', async () => {
    show('/ipd/5?tab=charts')
    await screen.findByText('The medicine chart could not be worked out. Refresh; if it stays, tell the office.')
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
  it('opens it with its place in view, once; a part reached by a tap is left where it is', async () => {
    const scrolled = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrolled
    show('/ipd/5?tab=charts&part=sugar')
    const line = await screen.findByText(/Sugar readings are recorded on the TPR and I\/O chart/)
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(scrolled.mock.contexts[0]).toBe(line)
    fireEvent.click(part('Fall risk'))
    await screen.findByRole('heading', { name: 'Fall risk (Morse)' })
    fireEvent.click(part('Sugar'))
    await screen.findByRole('heading', { name: 'Diabetic chart (GRBS, urine, insulin)' })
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
    await screen.findByText('The medicine chart could not be worked out. Refresh; if it stays, tell the office.')
    fireEvent.click(part('IV fluids'))
    await screen.findByText('The IV part')
    expect(iv?.fromLink).toBe(false)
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

describe('printing the chart', () => {
  it('prints from the bar, and from the end of each part, which a phone shows in place of the bar’s links', async () => {
    show('/ipd/5?tab=charts')
    await screen.findByText('The medicine chart could not be worked out. Refresh; if it stays, tell the office.')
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
