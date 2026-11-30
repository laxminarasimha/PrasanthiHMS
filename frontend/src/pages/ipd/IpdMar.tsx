import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, shownOnScreen } from '../../api'
import { clock } from '../../format'
import { useNotice } from '../../notices'
import { ask } from '../../questions'
import { addDays, at, serverMs, shortDate, slotWord, whenAt } from './chartClock'
import { DoseWindow, type BottleStep } from './DoseWindow'
import { isInfusion, laterStartLine, openBottles, runningLine, stillRunningWords, stoppedLine } from './ivRows'
import { OrderForm } from './OrderForm'
import {
  asNeededLine,
  asking,
  cellShown,
  courseLine,
  coveredLabel,
  entryLine,
  findDose,
  fromYesterday,
  lastGivenLine,
  mayConfirm,
  openBottleLine,
  orderLine,
  otherOrderLine,
  removeQuestion,
  rowsOf,
  serverDay,
  stateAt,
  stayDays,
  tappable,
  telephoneLine,
  timingLine,
  unconfirmed,
  type BedsideChart,
  type ChartDose,
  type ChartOrder,
  type DoseTarget,
  type Sent,
} from './marGrid'
import type { Mar, MarCell, MarDose, MarOrder, MarRow } from './marTypes'

/** How often the chart is read again while it is open and in view. */
const LOOK_EVERY_MS = 2 * 60 * 1000

/** What a tap opened: a cell, the as-needed doses or the doses at no set time of a day, a dose written by hand, or a bottle's own step. */
type Opened = { target: DoseTarget; bottle?: BottleStep }

type Props = {
  chart: BedsideChart
  url: string
  offset: number
  write: boolean
  /** May chart at all: with the chart closed, still ends a bottle that was running at discharge (A6). */
  canChart?: boolean
  canOrder: boolean
  canTelephone: boolean
  userId?: number
  caseDoctor: { id: number; name: string } | null
  send: (request: () => Promise<{ data: BedsideChart }>) => Promise<Sent>
  refreshMar: () => Promise<'ok' | 'denied' | 'failed'>
}

/**
 * The medicine chart: each medicine a row, each of the day's chart times a cell, as on the paper chart. A tap on a cell
 * records the dose given, or not given with the reason; on an order given as an infusion it starts a bottle, and a
 * bottle still running is said on its row with Finished. What is due, overdue, covered or held off by a running bottle
 * comes from the server; between its answers the cells only move forward by the server's clock.
 */
export function IpdMar({ chart, url, offset, write, canChart, canOrder, canTelephone, userId, caseDoctor, send, refreshMar }: Props) {
  const mar = chart.mar ?? null
  // The device's clock, moved on every few seconds; the server's clock is this plus the offset. Never the phone's own time.
  const [deviceNow, setDeviceNow] = useState(0)
  const [day, setDay] = useState<string | null>(null)
  const [older, setOlder] = useState<Record<string, Mar | 'loading' | 'failed'>>({})
  const [opened, setOpened] = useState<Opened | null>(null)
  // The order form open, numbered as it was opened, so a save's answer closes only the form that sent it.
  const [ordering, setOrdering] = useState<number | null>(null)
  const forms = useRef(0)
  const [notice, setNotice] = useState('')
  // A stopped order whose bottle still runs: said beside the notice, until the next step on the chart.
  const [warning, setWarning] = useState('')
  // A confirm, stop or removal that was refused: shown by the order it was about, not only at the top.
  const [failure, setFailure] = useState<{ orderId: number; message: string } | null>(null)
  // The confirm, stop or removal on its way ("confirm-3", "stop-3", "entry-50"), drawn on its button; null when none is.
  const [busy, setBusy] = useState<string | null>(null)
  // The server's time of the answer shown when a later look failed: "Not updated since …" until a look works again.
  const [staleAt, setStaleAt] = useState<string | null>(null)

  useEffect(() => {
    const tick = () => setDeviceNow(Date.now())
    const first = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 15000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [])

  // A window open on the chart holds back the timed look, so nothing changes under the nurse's finger.
  const windowOpen = opened !== null || ordering !== null
  const held = useRef(windowOpen)
  const marNow = useRef(mar?.now ?? null)
  useEffect(() => {
    held.current = windowOpen
    marNow.current = mar?.now ?? null
  })

  /** One look at the medicine chart; a failure keeps what is shown and says since when it has not been updated. */
  const look = useCallback(async () => {
    const result = await refreshMar()
    setStaleAt(result === 'failed' ? marNow.current : null)
  }, [refreshMar])

  const open = Boolean(mar?.open)
  useEffect(() => {
    if (!open) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !held.current) void look()
    }, LOOK_EVERY_MS)
    const shown = () => {
      if (document.visibilityState === 'visible' && !held.current) void look()
    }
    document.addEventListener('visibilitychange', shown)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [open, look])
  // A STAT written anywhere on the ward: the chart is read at once, unless a window is open (it is read when that closes).
  useNotice(['stat'], () => {
    if (!held.current) void look()
  })

  const nowMs = deviceNow > 0 ? deviceNow + offset : serverMs(mar?.now)
  const today = serverDay(nowMs)

  const loadDay = useCallback(
    (date: string) => {
      setOlder((o) => ({ ...o, [date]: 'loading' }))
      api
        .get<Mar>(`${url}/mar`, { params: { from: date, to: date }, ...shownOnScreen })
        .then((res) => setOlder((o) => ({ ...o, [date]: res.data })))
        .catch(() => setOlder((o) => ({ ...o, [date]: 'failed' })))
    },
    [url],
  )

  /** The answer that holds a day: the chart's own for yesterday and today, or one read for an older day. */
  const marOf = (date: string): Mar | null => {
    if (mar?.days.some((d) => d.date === date)) return mar
    const kept = older[date]
    return kept && typeof kept === 'object' ? kept : null
  }

  // A look can leave out the day on screen: after midnight the new answer no longer holds the day before. The day
  // chosen is then read on its own, as Another day is, and says it is loading meanwhile: never a blank grid, and
  // never moved to another day behind the nurse's back.
  useEffect(() => {
    if (!mar || day === null || mar.days.some((d) => d.date === day) || older[day] !== undefined) return
    const timer = window.setTimeout(() => loadDay(day), 0)
    return () => window.clearTimeout(timer)
  }, [mar, day, older, loadDay])

  const openOn = (target: DoseTarget, bottle?: BottleStep) => {
    setWarning('')
    setOpened({ target, bottle })
  }
  /** A bottle's own Finished, from its line on a row: the window opens on that step. */
  const finish = (orderId: number, doseId: number) => openOn({ kind: 'start', orderId }, { doseId, step: 'finish' })

  /**
   * The window opened for `from` closed: what it wrote is already shown; otherwise the chart is read again, as it was
   * held back meanwhile. Only that window closes: a late answer never shuts another one opened since.
   */
  const closed = (from: Opened, wrote: boolean, writtenDay?: string) => {
    setOpened((now) => (now === from ? null : now))
    if (writtenDay && mar && !mar.days.some((d) => d.date === writtenDay)) loadDay(writtenDay)
    if (!wrote) void look()
  }

  // One confirm, stop or removal on its way at a time: a second press, however quick, sends nothing more, even in the
  // moment before the buttons are drawn as busy.
  const sending = useRef(false)
  /** Sends one of them, with `which` drawn as busy on its button meanwhile; null if one was already on its way. */
  const sendOne = async (which: string, request: () => Promise<{ data: BedsideChart }>): Promise<Sent | null> => {
    if (sending.current) return null
    sending.current = true
    setFailure(null)
    setNotice('')
    setWarning('')
    setBusy(which)
    try {
      return await send(request)
    } finally {
      sending.current = false
      setBusy(null)
    }
  }

  /** Confirming a telephone order, or stopping an order: the whole chart comes back, or the reason it did not. */
  const act = async (orderId: number, which: string, request: () => Promise<{ data: BedsideChart }>, done: string): Promise<Sent | null> => {
    const sent = await sendOne(which, request)
    if (!sent) return null
    if (sent.ok) setNotice(done)
    else setFailure({ orderId, message: sent.errors.order ?? Object.values(sent.errors)[0] ?? 'Could not save.' })
    return sent
  }
  const confirmOrder = (o: MarOrder) => act(o.id, `confirm-${o.id}`, () => api.post(`${url}/orders/${o.id}/confirm`), `Telephone order confirmed: ${o.title}.`)
  /**
   * Stopping cannot be taken back (to go on, the order is written again), so it is asked first, in the app's own box.
   * A bottle of it still running is said in the question, and again once it is stopped: it stays on the Ward view and
   * To do until it is recorded as finished (A4).
   */
  const stopOrder = async (o: { id: number; title: string; kind?: string; dose?: string | null; route?: string | null; frequency?: string | null; dose_each_time?: boolean | null }) => {
    const medicine = o.kind !== 'instruction'
    const before = openBottles(chart.orders.find((c) => c.id === o.id) ?? { doses: [], infusion: null })
    const running = before.length > 0 ? ` A bottle of it is recorded as running since ${whenAt(before[0].given_at, today)}: take it down, then record Finished.` : ''
    const stop = await ask({
      title: `Stop "${o.title}"?`,
      sub: medicine ? orderLine({ dose: o.dose ?? null, route: o.route ?? null, frequency: o.frequency ?? null, dose_each_time: Boolean(o.dose_each_time) }) || undefined : undefined,
      body: medicine ? `It stays on the chart as stopped, and no more of its doses are asked for. To give it again, write a new order.${running}` : 'It stays on the chart as stopped.',
      yes: medicine ? 'Stop the medicine' : 'Stop the instruction',
      no: 'Keep it',
      danger: true,
    })
    if (!stop) return
    const sent = await act(o.id, `stop-${o.id}`, () => api.post(`${url}/orders/${o.id}/stop`), `${o.title} stopped.`)
    if (!sent?.ok) return
    const still = stillRunningWords(openBottles(sent.chart.orders.find((c) => c.id === o.id) ?? { doses: [], infusion: null }), today)
    if (still) setWarning(still)
  }

  /** Takes back one's own entry made today, entered by mistake. An older day shown is read again afterwards. */
  const removeEntry = async (d: MarDose, order: { id: number; title: string }, date: string) => {
    if (!(await ask(removeQuestion(d, order.title, date)))) return
    const sent = await sendOne(`entry-${d.id}`, () => api.delete(`${url}/doses/${d.id}`))
    if (!sent) return
    if (!sent.ok) setFailure({ orderId: order.id, message: sent.errors.entry ?? Object.values(sent.errors)[0] ?? 'Could not remove it.' })
    else if (mar && !mar.days.some((x) => x.date === date)) loadDay(date)
  }
  const failed = (orderId: number) =>
    failure && failure.orderId === orderId ? (
      <p className="form-error" role="alert">
        {failure.message}
      </p>
    ) : null

  const instructions = chart.orders.filter((o) => o.kind === 'instruction' && !o.stopped_at)
  const stopped = chart.orders.filter((o) => o.stopped_at)
  const orderButton = chart.open && (canOrder || (canTelephone && mar && mar.doctors.length > 0))
  const canTap = write && busy === null
  /** Finished: while the chart is open, or after discharge for a bottle still running then (A6), by a charting login. */
  const canEnd = (write || Boolean(canChart && !chart.open)) && busy === null

  /** A bottle's words on the chart: running since when, at what rate, a later bottle started, its order stopped. */
  const bottleWords = (o: ChartOrder, b: ChartDose) => {
    const stop = o.stopped_at ? stoppedLine(o, today) : null
    const later = laterStartLine(o, b, today)
    return (
      <span className={`bottle-running${stop || later ? ' mar-warn' : ''}`}>
        {runningLine({ given_at: b.given_at, giver: b.giver, rate: b.rate, rates: b.rates }, today)}
        {stop ? ` · ${stop}: take it down, then record Finished` : ''}
        {later ? ` · ${later}` : ''}
      </span>
    )
  }
  const finishButton = (o: ChartOrder, b: ChartDose) =>
    canEnd && (
      <button type="button" className="btn small-btn" onClick={() => finish(o.id, b.id)}>
        Finished…
      </button>
    )
  /** A bottle's line under its row, with Finished. */
  const bottleLine = (o: ChartOrder, b: ChartDose) => (
    <span key={b.id} className="bottle-item">
      {bottleWords(o, b)}
      {finishButton(o, b)}
    </span>
  )

  const top = (
    <>
      {notice && <p className="notice">{notice}</p>}
      {warning && <p className="notice warn">{warning}</p>}
      {orderButton && (
        <div className="mar-orders-bar">
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setNotice('')
              setWarning('')
              setFailure(null)
              forms.current += 1
              setOrdering(forms.current)
            }}
          >
            {canOrder ? '+ New order' : '+ Telephone order (T.O.)'}
          </button>
        </div>
      )}
      {!canOrder && chart.open && <p className="muted small">Orders are written and stopped by a doctor. An order a doctor gives by telephone is written here as a T.O., and the doctor confirms it.</p>}
    </>
  )

  /** Bottles of stopped orders still running whose row is not on the day shown: listed apart, so none is ever out of sight. */
  const strayStrip = (shownIds: number[]) => {
    const stray = chart.orders.filter((o) => o.stopped_at && isInfusion(o) && shownIds.indexOf(o.id) === -1).flatMap((o) => openBottles(o).map((b) => ({ o, b })))
    if (stray.length === 0) return null
    return (
      <section className="mar-to-strip" aria-label="Stopped while a bottle runs">
        <h3>Stopped while a bottle runs</h3>
        <ul>
          {stray.map(({ o, b }) => (
            <li key={b.id}>
              <span className="grow">
                <strong>{o.title}</strong> {bottleWords(o, b)}
              </span>
              {finishButton(o, b)}
            </li>
          ))}
        </ul>
      </section>
    )
  }

  const lists = (
    <>
      {instructions.length > 0 && (
        <details className="order-group" open>
          <summary>
            Instructions <small className="muted">{instructions.length}</small>
          </summary>
          {instructions.map((o) => (
            <div key={o.id} className="order">
              <div className="order-head">
                <span className="grow">
                  <strong>{o.title}</strong>
                  {o.instructions && <span className="block muted">{o.instructions}</span>}
                  <span className="block muted small">
                    Ordered {at(o.started_at)} by {o.orderer?.name ?? 'a doctor'}
                  </span>
                </span>
                {canOrder && chart.open && (
                  <button className="link danger" disabled={busy !== null} onClick={() => void stopOrder(o)}>
                    {busy === `stop-${o.id}` ? 'Stopping…' : 'Stop'}
                  </button>
                )}
              </div>
              {failed(o.id)}
            </div>
          ))}
        </details>
      )}
      {stopped.length > 0 && (
        <details className="order-group">
          <summary>Stopped ({stopped.length})</summary>
          {stopped.map((o) => (
            <div key={o.id} className="order stopped">
              <div className="order-head">
                <span className="grow">
                  <strong>{o.title}</strong>
                  {o.kind === 'medicine' && <span> {[o.dose_each_time ? 'dose decided at each time' : o.dose, o.route, o.frequency].filter(Boolean).join(' · ')}</span>}
                  <span className="block muted small">
                    Ordered {at(o.started_at)} by {o.orderer?.name ?? 'a doctor'} · stopped {at(o.stopped_at!)} by {o.stopper?.name ?? 'a doctor'}
                  </span>
                </span>
              </div>
            </div>
          ))}
        </details>
      )}
    </>
  )

  const windows = (
    <>
      {opened && (
        <DoseWindow
          key={JSON.stringify(opened)}
          target={opened.target}
          mar={opened.target.kind === 'plain' ? null : opened.target.kind === 'start' ? mar : marOf(opened.target.day)}
          chart={chart}
          nowMs={nowMs}
          write={write}
          canChart={canChart}
          url={url}
          send={send}
          bottle={opened.bottle ?? null}
          onClose={(wrote, writtenDay) => closed(opened, wrote, writtenDay)}
        />
      )}
      {ordering !== null && (
        <OrderForm
          mar={mar}
          telephone={!canOrder}
          caseDoctor={caseDoctor}
          url={url}
          before={chart.orders.map((o) => o.id)}
          send={send}
          onClose={() => {
            setOrdering(null)
            void look()
          }}
          onSaved={(message) => {
            setOrdering((open) => (open === ordering ? null : open))
            setNotice(message)
          }}
        />
      )}
    </>
  )

  // The chart could not be worked out (or the server is a release behind): the medicines as a plain list, never an empty grid.
  if (!mar) {
    const running = chart.orders.filter((o) => o.kind === 'medicine' && !o.stopped_at)
    return (
      <div className="mar">
        <p className="form-error">The medicine chart could not be worked out. Refresh; if it stays, tell the office.</p>
        {top}
        {strayStrip([])}
        {running.length === 0 && <p className="muted">No medicines are running.</p>}
        {running.map((o) => {
          const last = o.doses.find((d) => d.status === 'given')
          const bottles = openBottles(o)
          return (
            <div key={o.id} className="order">
              <div className="order-head">
                <span className="grow">
                  <strong>{o.title}</strong> <span>{[o.dose_each_time ? 'dose decided at each time' : o.dose, o.route, o.frequency].filter(Boolean).join(' · ')}</span>
                  <span className="block muted small">{last ? `Last given ${at(last.given_at)}${last.giver ? ` by ${last.giver.name}` : ''}` : 'No dose recorded yet'}</span>
                </span>
                {write && (
                  <button type="button" className="btn" onClick={() => openOn({ kind: 'plain', orderId: o.id })}>
                    Record a dose…
                  </button>
                )}
              </div>
              {bottles.length > 0 && <div className="mar-lane bottle-lane">{bottles.map((b) => bottleLine(o, b))}</div>}
            </div>
          )
        })}
        {lists}
        {windows}
      </div>
    )
  }

  const shownDay = day ?? mar.to
  const dayMar = marOf(shownDay)
  const loading = older[shownDay] === 'loading'
  const band = shownDay === mar.to ? fromYesterday(mar, nowMs) : []
  const dayWord = (date: string) => (date === today ? 'Today' : date === addDays(today, -1) ? 'Yesterday' : shortDate(date))
  const chooseDay = (date: string) => {
    setDay(date === mar.to ? null : date)
    if (!mar.days.some((d) => d.date === date) && typeof older[date] !== 'object') loadDay(date)
  }
  const waiting = unconfirmed(mar)
  const rows = dayMar ? rowsOf(dayMar, shownDay) : []

  return (
    <div className="mar">
      {top}
      {staleAt !== null && staleAt === mar.now && (
        <p className="notice warn">Not updated since {clock(mar.now)}. The connection may be down: check before giving anything, and look again in a moment.</p>
      )}

      {waiting.length > 0 && (
        <section className="mar-to-strip" aria-label="Telephone orders not yet confirmed">
          <h3>Telephone orders not yet confirmed</h3>
          <ul>
            {waiting.map((o) => (
              <li key={o.id}>
                <span className="grow">
                  <strong>{o.title}</strong> {orderLine(o)}
                  <small className="block muted">
                    From {o.telephone?.doctor?.name ?? 'a doctor'} · taken by {o.orderer?.name ?? 'staff'} {whenAt(o.started_at, today)}
                  </small>
                </span>
                {mayConfirm(o, userId, canOrder) && (
                  <button type="button" className="btn primary small-btn" disabled={busy !== null} onClick={() => void confirmOrder(o)}>
                    {busy === `confirm-${o.id}` ? 'Confirming…' : 'Confirm'}
                  </button>
                )}
                {failed(o.id)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {strayStrip(rows.map((r) => r.order.id))}

      <div className="mar-days">
        <div className="tabs flush" role="group" aria-label="Which day">
          {mar.days.map((d) => (
            <button key={d.date} type="button" className={shownDay === d.date ? 'active' : ''} onClick={() => chooseDay(d.date)}>
              {dayWord(d.date)}
              {d.date === addDays(mar.to, -1) && band.length > 0 && <span title="Still asked from this day">{band.length}</span>}
            </button>
          ))}
        </div>
        <label className="mar-other-day">
          <span>Another day</span>
          <input type="date" min={mar.stay.from} max={mar.stay.to} value={mar.days.some((d) => d.date === shownDay) ? '' : shownDay} onChange={(e) => e.target.value && stayDays(mar).indexOf(e.target.value) !== -1 && chooseDay(e.target.value)} />
        </label>
      </div>

      {band.length > 0 && (
        <section className="mar-band" aria-label="From yesterday">
          <h3>From yesterday</h3>
          <div className="mar-band-items">
            {band.map((c) => (
              <button
                key={`${c.order.id}-${c.cell.slot}`}
                type="button"
                className={`mar-band-item mar-${c.state.replace('_', '-')}`}
                disabled={!canTap}
                onClick={() => openOn({ kind: 'cell', orderId: c.order.id, day: c.day, slot: c.cell.slot })}
              >
                <strong>{c.label}</strong> {c.order.title}
                <small className="block">{c.state === 'not_given' ? 'Not given, still listed' : c.state === 'overdue' ? 'Overdue, nothing recorded' : 'Due'}</small>
              </button>
            ))}
          </div>
        </section>
      )}

      {loading && <p className="loading">Loading the chart of {shortDate(shownDay)}…</p>}
      {older[shownDay] === 'failed' && (
        <p className="form-error">
          The chart of {shortDate(shownDay)} could not be loaded.{' '}
          <button type="button" className="link" onClick={() => loadDay(shownDay)}>
            Try again
          </button>
        </p>
      )}
      {dayMar && rows.length === 0 && <p className="muted">{shownDay === mar.to && mar.open ? 'No medicines ordered yet.' : 'No medicines on the chart for this day.'}</p>}

      {dayMar &&
        rows.map(({ order, row }) => {
          const chartOrder = chart.orders.find((o) => o.id === order.id) ?? null
          const bottles = chartOrder ? openBottles(chartOrder) : []
          return (
            <MedicineRow
              key={order.id}
              order={order}
              row={row}
              day={shownDay}
              mar={dayMar}
              nowMs={nowMs}
              today={today}
              canTap={canTap}
              canStop={canOrder && chart.open && !order.stopped_at}
              busy={busy}
              mayConfirmIt={mayConfirm(order, userId, canOrder)}
              failure={failed(order.id)}
              bottles={chartOrder && bottles.length > 0 ? <div className="mar-lane bottle-lane">{bottles.map((b) => bottleLine(chartOrder, b))}</div> : null}
              onTap={(target) => openOn(target)}
              onConfirm={() => void confirmOrder(order)}
              onStop={() => void stopOrder(order)}
              onRemove={(d) => void removeEntry(d, order, shownDay)}
            />
          )
        })}

      {lists}
      {windows}
    </div>
  )
}

type RowProps = {
  order: MarOrder
  row: MarRow
  day: string
  mar: Mar
  nowMs: number
  today: string
  canTap: boolean
  canStop: boolean
  /** The confirm, stop or removal on its way on this chart, if any: its button says so, and the others wait. */
  busy: string | null
  mayConfirmIt: boolean
  /** A confirm, stop or removal for this medicine that was refused, in the server's words. */
  failure: ReactNode
  /** The bottles of this order still recorded as running, each with Finished: said under the row. */
  bottles: ReactNode
  onTap: (target: DoseTarget) => void
  onConfirm: () => void
  onStop: () => void
  onRemove: (dose: MarDose) => void
}

/** One medicine on one day: what the doctor wrote, when it was last given, the day's cells, and its running bottles. */
function MedicineRow({ order, row, day, mar, nowMs, today, canTap, canStop, busy, mayConfirmIt, failure, bottles, onTap, onConfirm, onStop, onRemove }: RowProps) {
  const entry = (d: MarDose) => (
    <span key={d.id} className={`mar-entry ${d.status}`}>
      {entryLine(d, day)}
      {canTap && d.removable && (
        <button type="button" className="link danger mar-inline-btn" onClick={() => onRemove(d)}>
          Remove
        </button>
      )}
    </span>
  )
  const course = courseLine(order)
  const phone = telephoneLine(order)
  const cells = order.timing === 'stat' ? [] : mar.columns
  const own = row.stat ? [row.stat] : Object.keys(row.cells).sort().map((slot) => row.cells[slot])
  const anyAsking = own.some((c) => asking(stateAt(c, nowMs)))
  // What a cell is too small to say: a time covered by a nearby dose or held off by a running bottle, the same medicine
  // given under another order, and an earlier bottle still recorded as running when a later time is asked.
  const notes: { slot: string; text: string; warn: boolean }[] = []
  for (const c of own) {
    const state = stateAt(c, nowMs)
    const word = c.slot === 'STAT' ? 'STAT' : slotWord(c.slot)
    if (state === 'covered') notes.push({ slot: `${c.slot}-covered`, text: `${word}: ${coveredLabel(c, c.running && c.covered_by ? findDose(mar, c.covered_by.dose_id) : null)}. Not asked.`, warn: false })
    // A time the medicine was stopped before is not given again: nothing to check before giving.
    const other = state === 'done' || state === 'not_given' || state === 'stopped' ? null : otherOrderLine(c, mar.orders)
    if (other) notes.push({ slot: `${c.slot}-other`, text: `${word}: ${other}`, warn: true })
    const openBottle = asking(state) ? openBottleLine(c, today) : null
    if (openBottle) notes.push({ slot: `${c.slot}-open`, text: `${word}: ${openBottle}`, warn: true })
  }
  const cellButton = (cell: MarCell, label: string) => {
    const shown = cellShown(cell, nowMs)
    const opens = (canTap && tappable(cell, order, nowMs)) || cell.doses.length > 0 || shown.state === 'covered'
    const words = shown.state === 'stopped' ? 'stopped before this time' : [shown.word, shown.by].filter(Boolean).join(', ')
    return (
      <button key={cell.slot} type="button" className={shown.className} disabled={!opens} onClick={() => onTap({ kind: 'cell', orderId: order.id, day, slot: cell.slot })} aria-label={`${label}: ${words || (shown.state === 'missed' ? 'not recorded' : 'not yet due')}`}>
        <small>{label}</small>
        <b>{shown.word}</b>
        {shown.who && (
          <small>
            {shown.who}
            {/* On a narrow phone the initials are enough, as on paper; the time is in the window a tap opens. */}
            <span className="mar-cell-time"> {shown.time}</span>
          </small>
        )}
      </button>
    )
  }

  return (
    <article className={`mar-row ${order.stopped_at ? 'stopped' : ''} ${anyAsking ? 'mar-row-asking' : ''}`}>
      <div className="mar-head">
        <div className="grow">
          <strong>{order.title}</strong> <span>{orderLine(order)}</span>
          {order.infusion && <span className="block small muted">{order.infusion === 'fluid' ? 'Given as an infusion: IV fluid' : 'Given as an infusion: a medicine run in'}{order.insulin ? ' · insulin' : ''}</span>}
          {order.instructions && <span className="block muted small">{order.instructions}</span>}
          <span className="block small">
            {timingLine(order)}
            {order.timing === 'unset' && order.about_next && <span className="muted"> · next about {whenAt(order.about_next, today)}</span>}
          </span>
          {phone && (
            <span className={`block small ${order.telephone?.confirmed_at ? 'muted' : 'mar-to-line'}`}>
              {phone}
              {mayConfirmIt && !order.telephone?.confirmed_at && (
                <button type="button" className="link mar-inline-btn" disabled={busy !== null} onClick={onConfirm}>
                  {busy === `confirm-${order.id}` ? 'Confirming…' : 'Confirm'}
                </button>
              )}
            </span>
          )}
          {course && <span className={`block small ${order.course_ended_on ? 'mar-warn' : 'muted'}`}>{course}</span>}
          <span className="block small muted">{order.timing === 'prn' ? asNeededLine(order, nowMs) : lastGivenLine(order, mar.orders, nowMs)}</span>
          <span className="block muted small">
            {order.telephone ? `Taken by telephone ${whenAt(order.started_at, today)} by ${order.orderer?.name ?? 'staff'}` : `Ordered ${whenAt(order.started_at, today)} by ${order.orderer?.name ?? 'a doctor'}`}
            {order.stopped_at ? ` · stopped ${whenAt(order.stopped_at, today)} by ${order.stopper?.name ?? 'a doctor'}` : ''}
          </span>
        </div>
        {canStop && (
          <button type="button" className="link danger" disabled={busy !== null} onClick={onStop}>
            {busy === `stop-${order.id}` ? 'Stopping…' : 'Stop'}
          </button>
        )}
      </div>
      {failure}

      {order.timing === 'stat' && (
        <div className="mar-cells mar-cells-one">
          {row.stat ? (
            cellButton(row.stat, `STAT ${clock(row.stat.at)}`)
          ) : (
            <span className="mar-cell mar-none" aria-label="STAT: not on this day">
              <small>STAT</small>
              <b>–</b>
            </span>
          )}
        </div>
      )}
      {order.timing === 'times' && (
        <div className="mar-cells" style={{ gridTemplateColumns: `repeat(${cells.length + 1}, minmax(0, 1fr))` }}>
          {cells.map((col) =>
            row.cells[col] ? (
              cellButton(row.cells[col], slotWord(col))
            ) : (
              <span key={col} className="mar-cell mar-none" aria-label={`${slotWord(col)}: not on the chart`}>
                <small>{slotWord(col)}</small>
                <b>–</b>
              </span>
            ),
          )}
          <span className="mar-cell mar-none" aria-label={`PRN: ${row.prn.length} recorded`}>
            <small>PRN</small>
            <b>{row.prn.length ? row.prn.length : '–'}</b>
          </span>
        </div>
      )}
      {order.timing === 'prn' && (
        <div className="mar-lane">
          {row.prn.length === 0 && <span className="muted small">Nothing given as needed on this day.</span>}
          {row.prn.map(entry)}
          {/* Once stopped, only a dose given before the stop can still be written, on the days up to it. */}
          {canTap && (!order.stopped_at || order.stopped_at.slice(0, 10) >= day) && (
            <button type="button" className="btn small-btn" onClick={() => onTap({ kind: 'prn', orderId: order.id, day })}>
              {order.stopped_at ? 'Record a dose…' : 'Give a dose…'}
            </button>
          )}
        </div>
      )}
      {/* A dose at no set time is written without a cell, which a stopped order never takes. */}
      {order.timing === 'unset' && canTap && !order.stopped_at && (
        <div className="mar-lane">
          <button type="button" className="btn small-btn" onClick={() => onTap({ kind: 'free', orderId: order.id, day })}>
            {order.infusion ? 'Start a bottle…' : 'Record a dose…'}
          </button>
        </div>
      )}
      {bottles}
      {notes.map((note) => (
        <span key={note.slot} className={`block small ${note.warn ? 'mar-warn' : 'muted'}`}>
          {note.text}
        </span>
      ))}
      {row.other.length > 0 && (
        <div className="mar-other">
          <span className="muted small">Other times:</span>
          {row.other.map(entry)}
        </div>
      )}
    </article>
  )
}
