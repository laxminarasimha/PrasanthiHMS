import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { api, fieldErrors, shownOnScreen } from '../../api'
import { useChoiceInAddress } from '../../rangeInAddress'
import { leaveThen } from '../../unsaved'
import { addDays, clockOffset } from './chartClock'
import { CHART_PARTS, shownPart, type ChartPart } from './caseTabs'
import { IpdIv } from './IpdIv'
import { IpdMar } from './IpdMar'
import { IpdMorse } from './IpdMorse'
import { IpdRound } from './IpdRound'
import { IpdSugar } from './IpdSugar'
import { serverDay, type BedsideChart, type Sent } from './marGrid'
import type { Mar } from './marTypes'
import type { ChartPartProps, FallRisk, Look, Rounds } from './nursingTypes'
import { lookFrom } from './roundForm'

/**
 * The chart's parts as its sub-tabs show them, in the booklet's order of work, and the sheets of the case sheet each
 * part's own print link opens ticked (on a phone the print links leave the bar, and each part ends with its own).
 */
const PARTS: { part: Exclude<ChartPart, 'fluids'>; label: string; prints: string; printTitle: string }[] = [
  { part: 'vitals', label: 'TPR and I/O', prints: 'tpr,pain', printTitle: 'The TPR and intake / output sheet and the pain sheet, in the case sheet' },
  { part: 'medicines', label: 'Medicines', prints: 'mar', printTitle: 'The medication administration record, in the case sheet' },
  { part: 'iv', label: 'IV fluids', prints: 'iv', printTitle: 'The IV fluid infusion chart, in the case sheet' },
  { part: 'sugar', label: 'Sugar', prints: 'diabetic', printTitle: 'The diabetic chart, in the case sheet' },
  { part: 'morse', label: 'Fall risk', prints: 'morse,pain', printTitle: 'The fall-risk (Morse) and pain sheets, in the case sheet' },
]
/** The nursing pages of the case sheet, all ticked. */
const NURSING_SHEETS = 'pain,morse,diabetic,tpr,iv,nursing'

/** A read wanted while a write was on its way: the whole chart, the medicine chart, or the TPR part's rounds. */
type Wanted = 'whole' | 'mar' | 'rounds'

const statusOf = (err: unknown) => (err as AxiosError).response?.status ?? null
/** The server answered and turned the write down: the line is up, and what it said is about the chart as it stands. */
const turnedDown = (err: unknown) => {
  const status = statusOf(err)
  return status !== null && status < 500
}

type Props = {
  admissionId: number
  userId?: number
  canChart: boolean
  canOrder: boolean
  /** Charts but does not approve IPD: writes a doctor's order given by telephone, marked T.O. */
  canTelephone: boolean
  /** The part the chart opens at when the address names none. */
  usualPart: ChartPart
  /** The case's own doctor, listed first when a telephone order is taken. */
  caseDoctor?: { id: number; name: string } | null
  /** The case header's fall risk, told by the fall-risk part after every read and write of the scores. */
  onFallRisk?: (risk: FallRisk | null) => void
  /** The patient's age in whole years, for the red marks: none on pulse or BP under 12. Not given: the adult marks. */
  patientAge?: number | null
}

/**
 * The bedside chart: the TPR and intake / output chart, the medicines with every dose given or not given, the IV
 * fluids, the sugar (diabetic) chart and the fall risk. The host reads and writes the chart for every part, in order.
 */
export function IpdCharts({ admissionId, userId, canChart, canOrder, canTelephone, usualPart, caseDoctor, onFallRisk, patientAge }: Props) {
  const [chart, setChart] = useState<BedsideChart | null>(null)
  // The part shown is kept in the address, so a link from the Ward view, To do or a notice opens the medicines.
  const [section, setSection] = useChoiceInAddress<ChartPart>('part', usualPart, CHART_PARTS)
  const shown = shownPart(section)
  // The part a link named: it brings its form into view once. A link, a notice, Back and a fresh load push or pop the
  // address; the page's own choices (a sub-tab, the case's tabs, which leave part= in the address, a choice kept by
  // useKeptInAddress) replace it, and name nothing. So a part chosen by a tap never lands, even when the Charts tab is
  // left and opened again; a link that comes while the chart is open names its part afresh.
  const [params] = useSearchParams()
  const arrived = useLocation().key
  const how = useNavigationType()
  const namedPart = (): string | null => {
    const named = params.get('part')
    return how !== 'REPLACE' && named && (CHART_PARTS as readonly string[]).indexOf(named) !== -1 ? shownPart(named as ChartPart) : null
  }
  const [linked, setLinked] = useState(() => ({ at: arrived, part: namedPart() }))
  if (how !== 'REPLACE' && linked.at !== arrived) setLinked({ at: arrived, part: namedPart() })
  // Why the chart is not shown: refused (this login may not read it), or not reached (the connection).
  const [failed, setFailed] = useState<'denied' | 'lost' | null>(null)
  // How far the server's clock is from this device's, from the latest answer: what is due goes by the server.
  const [offset, setOffset] = useState(0)
  const url = `/ipd/admissions/${admissionId}/chart`

  // Answers are taken in the order they were asked for: a read asked before a write never replaces what the write answered.
  const asked = useRef(0)
  const taken = useRef(0)
  const fresh = (ticket: number) => {
    if (ticket < taken.current) return false
    taken.current = ticket
    return true
  }
  // No read is asked while a write is on its way: the server could read the chart before the write is in, and that
  // answer, asked later, would then stand over the write's own. A read wanted meanwhile (a window closing, the timed
  // look, the page shown again, a STAT notice) is noted, and done once when the last write has answered, gone or not.
  const writing = useRef(0)
  const wanted = useRef<{ what: Set<Wanted>; done: ((result: Look) => void)[] } | null>(null)
  // The parts' own reads waiting for no write to be on its way (quiet()).
  const calm = useRef<(() => void)[]>([])
  const shownChart = useRef<BedsideChart | null>(null)
  const offsetNow = useRef(0)
  useEffect(() => {
    shownChart.current = chart
    offsetNow.current = offset
  })

  const take = useCallback((next: BedsideChart) => {
    setChart(next)
    // The medicine chart's clock, or the chart's own when the medicine chart could not be worked out.
    const serverNow = next.mar?.now ?? next.now
    if (serverNow) setOffset(clockOffset(serverNow, Date.now()))
  }, [])

  /** Reads the whole chart again. A refusal means the chart is no longer this login's; a lost connection keeps what is shown. */
  const readChart = useCallback(async (): Promise<Look> => {
    const ticket = ++asked.current
    try {
      // This screen says itself when the chart could not be read (or brought up to date), so the app-wide notice leaves it out.
      const res = await api.get<BedsideChart>(url, shownOnScreen)
      if (fresh(ticket)) take(res.data)
      setFailed(null)
      return 'ok'
    } catch (err) {
      if (statusOf(err) === 403) {
        setFailed('denied')
        return 'denied'
      }
      if (!shownChart.current) setFailed('lost')
      return 'failed'
    }
  }, [url, take])

  // On opening: the whole chart. A refusal says the chart is not for this login; a lost connection says so and offers again.
  useEffect(() => {
    let live = true
    const ticket = ++asked.current
    api
      // As every read of the chart: this screen says itself when it could not be loaded, so the app-wide notice leaves it out.
      .get<BedsideChart>(url, shownOnScreen)
      .then((res) => {
        if (live && fresh(ticket)) take(res.data)
      })
      .catch((err) => {
        if (live) setFailed(statusOf(err) === 403 ? 'denied' : 'lost')
      })
    return () => {
      live = false
    }
  }, [url, take])

  /**
   * Reads the medicine chart again and puts it into the chart. An admitted patient's: yesterday and today, on the
   * server's dates. A closed case's: the days its answer already holds (the discharge day and the day before), so a
   * look never takes them off the screen.
   */
  const readMar = useCallback(async (): Promise<Look> => {
    const held = shownChart.current?.mar
    const day = serverDay(Date.now() + offsetNow.current)
    const days = held && !held.open ? { from: held.from, to: held.to } : { from: addDays(day, -1), to: day }
    const ticket = ++asked.current
    try {
      const res = await api.get<Mar>(`${url}/mar`, { params: days, ...shownOnScreen })
      if (fresh(ticket) && res.data && Array.isArray(res.data.days)) {
        setChart((c) => c && { ...c, mar: res.data })
        setOffset(clockOffset(res.data.now, Date.now()))
      }
      return 'ok'
    } catch (err) {
      if (statusOf(err) !== 403) return 'failed'
      setFailed('denied')
      return 'denied'
    }
  }, [url])

  /**
   * Reads the rounds of the last two fluid days again (the TPR part's look) and puts them into the chart, on these same
   * tickets: a look asked before a write never replaces the round that write answered with. From the date of the
   * fluid day before the one running now, by the server's clock; a closed case's, from the days its answer holds.
   */
  const readRounds = useCallback(async (): Promise<Look> => {
    const held = shownChart.current?.rounds
    // A closed case's last two days are those its answer holds; with none of them holding a round, nothing can be new.
    if (held && !held.open && held.days.length === 0) return 'ok'
    const from = held && !held.open ? held.days[0].date : lookFrom(Date.now() + offsetNow.current, held?.day_starts ?? '08:00')
    const ticket = ++asked.current
    try {
      const res = await api.get<Rounds>(`${url}/rounds`, { params: { from }, ...shownOnScreen })
      if (fresh(ticket) && res.data && Array.isArray(res.data.days)) {
        setChart((c) => c && { ...c, rounds: res.data })
        if (res.data.now) setOffset(clockOffset(res.data.now, Date.now()))
      }
      return 'ok'
    } catch (err) {
      if (statusOf(err) !== 403) return 'failed'
      setFailed('denied')
      return 'denied'
    }
  }, [url])

  /** A read wanted while a write is on its way: noted, and answered by the one read done when the last write has answered. */
  const later = useCallback(
    (what: Wanted) =>
      new Promise<Look>((resolve) => {
        const note = wanted.current ?? { what: new Set<Wanted>(), done: [] }
        note.what.add(what)
        note.done.push(resolve)
        wanted.current = note
      }),
    [],
  )
  /**
   * No write is on its way any more: the reads wanted meanwhile, done once. The whole chart if `whole` or any of them
   * asks for it, or both the medicine chart and the rounds are wanted (the whole chart holds both); else the one asked.
   */
  const readWanted = useCallback(
    (whole: boolean): Promise<Look> | null => {
      const note = wanted.current
      wanted.current = null
      if (!note && !whole) return null
      const what = note?.what ?? new Set<Wanted>()
      const read = whole || what.has('whole') || (what.has('mar') && what.has('rounds')) ? readChart() : what.has('rounds') ? readRounds() : readMar()
      void read.then((result) => note?.done.forEach((answer) => answer(result)))
      return read
    },
    [readChart, readMar, readRounds],
  )
  const reload = useCallback((): Promise<Look> => (writing.current > 0 ? later('whole') : readChart()), [later, readChart])
  const refreshMar = useCallback((): Promise<Look> => (writing.current > 0 ? later('mar') : readMar()), [later, readMar])
  // The TPR part's look at …/chart/rounds, on these same tickets and through later() and readWanted() as refreshMar is.
  const refreshRounds = useCallback((): Promise<Look> => (writing.current > 0 ? later('rounds') : readRounds()), [later, readRounds])
  /** Resolves once no chart write is on its way: a part's own read (the IV and sugar logs) waits for it. */
  const quiet = useCallback((): Promise<void> => (writing.current === 0 ? Promise.resolve() : new Promise<void>((done) => calm.current.push(done))), [])

  /**
   * Sends one write and takes the whole chart it answers with. After a refusal, a server failure or no answer at all
   * the chart is read again, so what is offered next is what is really there: at once, or (with another write still on
   * its way) when that one has answered. Two writes on their way together are followed by one read of the whole chart,
   * once both have answered: the server may have taken them in either order, so neither answer is sure to hold the other.
   */
  const send = useCallback(
    async (request: () => Promise<{ data: BedsideChart }>): Promise<Sent> => {
      const ticket = ++asked.current
      writing.current += 1
      // Counted off once, as soon as its answer (or its failure) is in.
      let going = true
      const arrived = () => {
        if (going) writing.current -= 1
        going = false
        if (writing.current === 0) {
          const waiting = calm.current
          calm.current = []
          waiting.forEach((done) => done())
        }
      }
      try {
        const res = await request()
        arrived()
        if (fresh(ticket)) take(res.data)
        if (writing.current > 0) void later('whole')
        else void readWanted(false)
        return { ok: true, chart: res.data }
      } catch (err) {
        arrived()
        const read = writing.current > 0 ? later('whole') : readWanted(true)
        // A refusal is the server's own word about the chart as it stands: the window that sent it waits for the chart
        // read again, so what it offers next (Given now, or Record another dose) is what is really recorded. With no
        // answer at all, or the server failing, that read may wait out its own minute on the same line: it is still
        // done, but the window is let go at once, with what went wrong.
        if (turnedDown(err)) await read
        return { ok: false, errors: fieldErrors(err), status: statusOf(err) }
      }
    },
    [take, later, readWanted],
  )

  if (failed === 'denied') return <p className="muted">The bedside chart is for doctors and nurses.</p>
  if (!chart)
    return failed === 'lost' ? (
      <p className="form-error">
        The chart could not be loaded. Check the internet connection, then{' '}
        <button type="button" className="link" onClick={() => void reload()}>
          try again
        </button>
        .
      </p>
    ) : (
      <p className="loading">Loading chart…</p>
    )

  const write = canChart && chart.open
  /** Another part, from its sub-tab: asked first if something typed would be lost. The part already shown is left as it is. */
  const choose = (next: ChartPart) => {
    if (shownPart(next) === shown) return
    leaveThen(() => {
      setLinked((l) => ({ ...l, part: null }))
      setSection(next)
    })
  }
  const fromLink = linked.part === shown
  const parts: ChartPartProps = {
    admissionId,
    chart,
    url,
    offset,
    write,
    canChart,
    userId,
    canOrder,
    canTelephone,
    caseDoctor: caseDoctor ?? null,
    send,
    reload,
    refreshMar,
    refreshRounds,
    quiet,
    fromLink,
    onFallRisk,
  }

  const medicines = chart.orders.filter((o) => o.kind === 'medicine' && !o.stopped_at).length
  const printing = PARTS.find((p) => p.part === shown)

  return (
    <div className="chart">
      <div className="tabs sub">
        {PARTS.map(({ part, label }) => (
          <button key={part} className={`square ${shown === part ? 'active' : ''}`} onClick={() => choose(part)}>
            {label}
            {part === 'medicines' && <span>{medicines}</span>}
          </button>
        ))}
        <span className="push chart-prints">
          <a className="btn ghost small-btn" href={`/ipd/${admissionId}/chart/print`} target="_blank" rel="noreferrer">
            Print chart
          </a>
          <a className="btn ghost small-btn" href={`/ipd/${admissionId}/booklet?parts=mar`} target="_blank" rel="noreferrer" title="The medication administration record, in the case sheet">
            Print medicine chart
          </a>
          <a className="btn ghost small-btn" href={`/ipd/${admissionId}/booklet?parts=${NURSING_SHEETS}`} target="_blank" rel="noreferrer" title="The nursing pages of the case sheet: pain, fall risk, diabetic, TPR and intake / output, IV fluids, nurse notes">
            Print nursing charts
          </a>
        </span>
      </div>
      {!chart.open && <p className="notice">This patient is no longer admitted, so the chart is closed. It can be read but not added to, except ending a bottle that was running at discharge.</p>}

      {shown === 'vitals' && <IpdRound {...parts} ageYears={patientAge ?? null} />}
      {shown === 'medicines' && (
        <IpdMar
          chart={chart}
          url={url}
          offset={offset}
          write={write}
          canChart={canChart}
          canOrder={canOrder}
          canTelephone={canTelephone}
          userId={userId}
          caseDoctor={caseDoctor ?? null}
          send={send}
          refreshMar={refreshMar}
        />
      )}
      {shown === 'iv' && <IpdIv {...parts} />}
      {shown === 'sugar' && <IpdSugar {...parts} />}
      {shown === 'morse' && <IpdMorse admissionId={admissionId} url={url} write={write} userId={userId} fromLink={fromLink} onFallRisk={onFallRisk} />}

      {printing && (
        <p className="chart-part-print">
          <a className="btn ghost small-btn" href={`/ipd/${admissionId}/booklet?parts=${printing.prints}`} target="_blank" rel="noreferrer" title={printing.printTitle}>
            Print…
          </a>
        </p>
      )}
    </div>
  )
}
