import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { api, shownOnScreen, type FieldErrors } from '../../api'
import { ChoiceChips } from '../../components/ChoiceChips'
import { Popup } from '../../components/Popup'
import { clock, nowLocal } from '../../format'
import { useNotice } from '../../notices'
import { ask, type Question } from '../../questions'
import { useSendOnce } from '../../sendOnce'
import { addDays, at, inputValue, serverMs, serverStamp, shortDate, slotWord, stamp, whenAt } from './chartClock'
import { OrderForm } from './OrderForm'
import {
  actionsFor,
  asNeededLine,
  asking,
  cellOf,
  cellShown,
  courseLine,
  coveredLabel,
  dayBox,
  entryLine,
  fromYesterday,
  lastGivenLine,
  mayConfirm,
  orderLine,
  otherOrderLine,
  rowsOf,
  serverDay,
  stateAt,
  stayDays,
  tappable,
  telephoneLine,
  timeBox,
  timingLine,
  unconfirmed,
  type BedsideChart,
  type ChartOrder,
  type Sent,
} from './marGrid'
import type { DoseBody, Mar, MarAction, MarCell, MarDose, MarOrder, MarRow } from './marTypes'

/** The reasons a dose was not given, as the ward says them. Only "Patient refused" is a refusal; the rest are held. */
const NOT_GIVEN = ['Patient refused', 'Nil by mouth', 'Not available on the ward', 'Away from the ward (scan or OT)', 'Doctor said hold', 'Vomiting', 'Other'].map((r) => ({ value: r, label: r }))
/** The units an amount decided at each time is written in. None is chosen at first. */
const UNITS = ['units', 'ml', 'mg', 'mcg', 'g'].map((u) => ({ value: u, label: u }))
/** How often the chart is read again while it is open and in view. */
const LOOK_EVERY_MS = 2 * 60 * 1000

/**
 * Asked, in the app's own box, before one's own entry is taken off the chart: the medicine and the entry as the chart
 * says it, so the right one is removed. It starts on the button that keeps it.
 */
const removeQuestion = (d: MarDose, title: string, day: string): Question => ({
  title: 'Remove this entry?',
  sub: `${title} · ${entryLine(d, day)}`,
  body: 'Only do this if it was entered by mistake.',
  yes: 'Remove the entry',
  no: 'Keep it',
  danger: true,
})

/** What a tap opened: a cell of a day, the as-needed doses of a day, a dose at no set time, or one written by hand when the chart could not be worked out. */
type Target = { kind: 'cell'; orderId: number; day: string; slot: string } | { kind: 'prn'; orderId: number; day: string } | { kind: 'free'; orderId: number; day: string } | { kind: 'plain'; orderId: number }

type Props = {
  chart: BedsideChart
  url: string
  offset: number
  write: boolean
  canOrder: boolean
  canTelephone: boolean
  userId?: number
  caseDoctor: { id: number; name: string } | null
  send: (request: () => Promise<{ data: BedsideChart }>) => Promise<Sent>
  refreshMar: () => Promise<'ok' | 'denied' | 'failed'>
}

/**
 * The medicine chart: each medicine a row, each of the day's chart times a cell, as on the paper chart. A tap on a cell
 * records the dose given, or not given with the reason. What is due, overdue or covered comes from the server; between
 * its answers the cells only move forward by the server's clock.
 */
export function IpdMar({ chart, url, offset, write, canOrder, canTelephone, userId, caseDoctor, send, refreshMar }: Props) {
  const mar = chart.mar ?? null
  // The device's clock, moved on every few seconds; the server's clock is this plus the offset. Never the phone's own time.
  const [deviceNow, setDeviceNow] = useState(0)
  const [day, setDay] = useState<string | null>(null)
  const [older, setOlder] = useState<Record<string, Mar | 'loading' | 'failed'>>({})
  const [target, setTarget] = useState<Target | null>(null)
  // The order form open, numbered as it was opened, so a save's answer closes only the form that sent it.
  const [ordering, setOrdering] = useState<number | null>(null)
  const forms = useRef(0)
  const [notice, setNotice] = useState('')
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
  const windowOpen = target !== null || ordering !== null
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

  /**
   * The window opened for `from` closed: what it wrote is already shown; otherwise the chart is read again, as it was
   * held back meanwhile. Only that window closes: a late answer never shuts another one opened since.
   */
  const closed = (from: Target, wrote: boolean, writtenDay?: string) => {
    setTarget((open) => (open === from ? null : open))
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
    setBusy(which)
    try {
      return await send(request)
    } finally {
      sending.current = false
      setBusy(null)
    }
  }

  /** Confirming a telephone order, or stopping an order: the whole chart comes back, or the reason it did not. */
  const act = async (orderId: number, which: string, request: () => Promise<{ data: BedsideChart }>, done: string) => {
    const sent = await sendOne(which, request)
    if (!sent) return
    if (sent.ok) setNotice(done)
    else setFailure({ orderId, message: sent.errors.order ?? Object.values(sent.errors)[0] ?? 'Could not save.' })
  }
  const confirmOrder = (o: MarOrder) => act(o.id, `confirm-${o.id}`, () => api.post(`${url}/orders/${o.id}/confirm`), `Telephone order confirmed: ${o.title}.`)
  /** Stopping cannot be taken back (to go on, the order is written again), so it is asked first, in the app's own box. */
  const stopOrder = async (o: { id: number; title: string; kind?: string; dose?: string | null; route?: string | null; frequency?: string | null; dose_each_time?: boolean | null }) => {
    const medicine = o.kind !== 'instruction'
    const stop = await ask({
      title: `Stop "${o.title}"?`,
      sub: medicine ? orderLine({ dose: o.dose ?? null, route: o.route ?? null, frequency: o.frequency ?? null, dose_each_time: Boolean(o.dose_each_time) }) || undefined : undefined,
      body: medicine ? 'It stays on the chart as stopped, and no more of its doses are asked for. To give it again, write a new order.' : 'It stays on the chart as stopped.',
      yes: medicine ? 'Stop the medicine' : 'Stop the instruction',
      no: 'Keep it',
      danger: true,
    })
    if (stop) await act(o.id, `stop-${o.id}`, () => api.post(`${url}/orders/${o.id}/stop`), `${o.title} stopped.`)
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

  const top = (
    <>
      {notice && <p className="notice">{notice}</p>}
      {orderButton && (
        <div className="mar-orders-bar">
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setNotice('')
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
      {target && (
        <DoseWindow
          key={JSON.stringify(target)}
          target={target}
          mar={target.kind === 'plain' ? null : marOf(target.day)}
          chartOrder={chart.orders.find((o) => o.id === target.orderId) ?? null}
          nowMs={nowMs}
          write={write}
          url={url}
          send={send}
          onClose={(wrote, writtenDay) => closed(target, wrote, writtenDay)}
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
        {running.length === 0 && <p className="muted">No medicines are running.</p>}
        {running.map((o) => {
          const last = o.doses.find((d) => d.status === 'given')
          return (
            <div key={o.id} className="order">
              <div className="order-head">
                <span className="grow">
                  <strong>{o.title}</strong> <span>{[o.dose_each_time ? 'dose decided at each time' : o.dose, o.route, o.frequency].filter(Boolean).join(' · ')}</span>
                  <span className="block muted small">{last ? `Last given ${at(last.given_at)}${last.giver ? ` by ${last.giver.name}` : ''}` : 'No dose recorded yet'}</span>
                </span>
                {write && (
                  <button type="button" className="btn" onClick={() => setTarget({ kind: 'plain', orderId: o.id })}>
                    Record a dose…
                  </button>
                )}
              </div>
            </div>
          )
        })}
        {lists}
        {windows}
      </div>
    )
  }

  const today = serverDay(nowMs)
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
  const canTap = write && busy === null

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
                onClick={() => setTarget({ kind: 'cell', orderId: c.order.id, day: c.day, slot: c.cell.slot })}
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
        rows.map(({ order, row }) => (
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
            onTap={setTarget}
            onConfirm={() => void confirmOrder(order)}
            onStop={() => void stopOrder(order)}
            onRemove={(d) => void removeEntry(d, order, shownDay)}
          />
        ))}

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
  onTap: (target: Target) => void
  onConfirm: () => void
  onStop: () => void
  onRemove: (dose: MarDose) => void
}

/** One medicine on one day: what the doctor wrote, when it was last given, and the day's cells. */
function MedicineRow({ order, row, day, mar, nowMs, today, canTap, canStop, busy, mayConfirmIt, failure, onTap, onConfirm, onStop, onRemove }: RowProps) {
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
  // What a cell is too small to say: a time covered by a nearby dose, and the same medicine given under another order.
  const notes: { slot: string; text: string; warn: boolean }[] = []
  for (const c of own) {
    const state = stateAt(c, nowMs)
    const word = c.slot === 'STAT' ? 'STAT' : slotWord(c.slot)
    if (state === 'covered') notes.push({ slot: `${c.slot}-covered`, text: `${word}: ${coveredLabel(c)}. Not asked.`, warn: false })
    // A time the medicine was stopped before is not given again: nothing to check before giving.
    const other = state === 'done' || state === 'not_given' || state === 'stopped' ? null : otherOrderLine(c, mar.orders)
    if (other) notes.push({ slot: `${c.slot}-other`, text: `${word}: ${other}`, warn: true })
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
            Record a dose…
          </button>
        </div>
      )}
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

type Step = { name: 'choose' } | { name: 'given'; now: boolean; anyway?: boolean } | { name: 'not_given' } | { name: 'repeat'; message: string | null; body: DoseBody | null }

type WindowProps = {
  target: Target
  mar: Mar | null
  chartOrder: ChartOrder | null
  nowMs: number
  write: boolean
  url: string
  send: (request: () => Promise<{ data: BedsideChart }>) => Promise<Sent>
  onClose: (wrote: boolean, day?: string) => void
}

/**
 * The window a tap opens. It reads its cell afresh from the latest chart each time it is drawn, so after a refusal or a
 * look it shows what is really recorded. One touch never records anything: every dose is a choice made in here.
 */
function DoseWindow({ target, mar, chartOrder, nowMs, write, url, send, onClose }: WindowProps) {
  const [step, setStepState] = useState<Step>({ name: 'choose' })
  const [time, setTime] = useState('')
  // The time the window itself put in the box (now, for a dose at no set time): a time left as it was is nothing typed.
  const [filledTime, setFilledTime] = useState('')
  const [amount, setAmount] = useState('')
  const [unit, setUnit] = useState('')
  const [why, setWhy] = useState('')
  const [reason, setReason] = useState('')
  const [otherReason, setOtherReason] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  // One dose (or removal) on its way at a time: a double tap or Enter pressed twice records once, even in the moment
  // before the buttons are drawn as busy. `pressed` is the button whose press is on its way, which says "Saving…".
  const [saving, once] = useSendOnce()
  const [pressed, setPressed] = useState<MarAction | null>(null)
  const [removing, setRemoving] = useState<number | null>(null)
  // "Yes, a second dose was given" waits a second after it appears, so a tap meant for the button before cannot press it.
  const [ready, setReady] = useState(false)
  // The plain list has no chart to say a reason is needed: once the server asks why, the box for it stays.
  const [whyAsked, setWhyAsked] = useState(false)

  useEffect(() => {
    if (step.name !== 'repeat') return
    const timer = window.setTimeout(() => setReady(true), 1000)
    return () => window.clearTimeout(timer)
  }, [step])

  // At each new step the cursor goes to its first box, or to its first button that Enter may press (Close, after a
  // refusal). On opening, the window itself has it, so Enter does only what the cell's state allows (see below), and
  // so it has again on going Back to the choices: never Given now, which a key held down from Back would press. The
  // opening step is told by the step itself, not by a count of runs, so a development build puts the cursor where the
  // live app does.
  const windowBox = useRef<HTMLDivElement>(null)
  const firstStep = useRef(step)
  useEffect(() => {
    if (step === firstStep.current) return
    if (step.name === 'choose') windowBox.current?.closest<HTMLElement>('[role="dialog"]')?.focus()
    else windowBox.current?.querySelector<HTMLElement>('input:not([disabled]), .mar-actions .btn.primary:not([disabled])')?.focus()
  }, [step])

  const order = target.kind === 'plain' ? null : (mar?.orders.find((o) => o.id === target.orderId) ?? null)
  const day = target.kind === 'plain' ? null : target.day
  const dayRows = day ? mar?.days.find((d) => d.date === day) : undefined
  const row = dayRows?.rows.find((r) => r.order_id === target.orderId) ?? null
  const cell = target.kind === 'cell' ? cellOf(dayRows, target.orderId, target.slot) : null
  const title = order?.title ?? chartOrder?.title ?? 'Medicine'
  const today = serverDay(nowMs)
  const eachTime = Boolean(order ? order.dose_each_time : chartOrder?.dose_each_time)
  // In the plain list a medicine marked as needed asks why from the start, any other once the server asks: its rule
  // for which words are "as needed" is never copied here.
  const needsWhy = Boolean(order?.reason_needed) || (target.kind === 'plain' && (whyAsked || (chartOrder?.prn === true && chartOrder.stat !== true)))
  const slotless = target.kind === 'free' || target.kind === 'plain'
  // An as-needed medicine since stopped takes only a dose given before the stop, with the time it was given.
  const stoppedAt = target.kind === 'prn' ? (order?.stopped_at ?? null) : null

  const setStep = (next: Step) => {
    setErrors({})
    setReady(false)
    setStepState(next)
  }
  /** The window puts a time in the box itself (or empties it): what the person types over it is theirs. */
  const fillTime = (value: string) => {
    setTime(value)
    setFilledTime(value)
  }

  // What this tap offers: a cell by its state; the as-needed doses and the doses at no set time by the day.
  let offered: { prompt: string | null; actions: MarAction[]; enter: MarAction | null } = { prompt: null, actions: [], enter: null }
  if (cell && order) offered = actionsFor(cell, order, nowMs)
  else if (target.kind === 'prn' && stoppedAt) offered = { prompt: `Stopped ${whenAt(stoppedAt, today)}: record a dose only if it was given before then.`, actions: ['give_at'], enter: null }
  else if (target.kind === 'prn') offered = { prompt: null, actions: day === today ? ['give_now', 'give_at'] : ['give_at'], enter: null }
  else if (target.kind === 'free') offered = { prompt: null, actions: day === today ? ['give_now', 'give_at', 'not_given'] : ['give_at', 'not_given'], enter: null }
  else if (target.kind === 'plain') offered = { prompt: null, actions: ['give_at', 'not_given'], enter: null }
  if (!write) offered = { ...offered, actions: [], enter: null }
  const state = cell ? stateAt(cell, nowMs) : null
  // A dose whose time has gone, or one given before a stop, is written with the time it happened, never as now.
  const late = Boolean(cell && (state === 'missed' || state === 'stopped' || nowMs > serverMs(cell.window_to)))
  const entries: MarDose[] = cell ? cell.doses : target.kind === 'prn' ? (row?.prn ?? []) : target.kind === 'free' ? (row?.other ?? []) : []

  // The limits of the time box: the cell's window, or the day, never after the server's now (nor after a stop).
  const box = cell ? timeBox(cell, nowMs) : day ? dayBox(day, nowMs, undefined, stoppedAt) : { min: undefined, max: nowLocal() }

  const bodyFor = (status: DoseBody['status'], remarks: string | null, givenAt: string | null, confirm: boolean): DoseBody => {
    const body: DoseBody = { status, remarks }
    if (cell && day) {
      body.slot = cell.slot
      body.slot_on = day
    }
    if (target.kind === 'prn') body.slot = 'PRN'
    if (givenAt) body.given_at = givenAt
    if (status === 'given' && eachTime) body.dose_given = `${amount.trim()} ${unit}`
    if (confirm) body.confirm_repeat = true
    return body
  }

  /** Sends one dose. A refusal a deliberate second press can pass turns this window into that question. */
  const post = async (body: DoseBody, by: MarAction | null = null) => {
    if (saving) return
    const sent = await once(() => {
      // Only the press that is sent clears the window's words and names its button.
      setErrors({})
      setPressed(by)
      return send(() => api.post(`${url}/orders/${target.orderId}/doses`, body))
    })
    // One already on its way: this press records nothing more.
    if (!sent) return
    if (sent.ok) return onClose(true, day ?? undefined)
    // The plain list could not know the medicine needs a reason: the server's words now show under the box for it.
    if (target.kind === 'plain' && body.status === 'given' && sent.errors.remarks) {
      setWhyAsked(true)
      return setErrors(sent.errors)
    }
    const again = sent.errors.confirm_repeat ?? (slotless && sent.errors.given_at?.includes('less than 30 minutes') ? sent.errors.given_at : undefined)
    if (again && !body.confirm_repeat) return setStep({ name: 'repeat', message: again, body })
    setErrors(sent.errors)
  }

  const remove = async (d: MarDose) => {
    if (!(await ask(removeQuestion(d, title, day ?? today)))) return
    const sent = await once(() => {
      setRemoving(d.id)
      return send(() => api.delete(`${url}/doses/${d.id}`))
    })
    if (!sent) return
    if (sent.ok) return onClose(true, day ?? undefined)
    setErrors({ _: sent.errors.entry ?? Object.values(sent.errors)[0] ?? 'Could not remove it.' })
  }

  /** The amount and the reason a given dose needs, asked before it is sent; the server says the same if they are missing. */
  const givenChecks = (): FieldErrors => {
    const missing: FieldErrors = {}
    if (eachTime && !(/^\d{1,5}(\.\d{1,2})?$/.test(amount.trim()) && Number(amount) > 0)) missing.dose_given = 'Enter the amount given, as a number.'
    else if (eachTime && !unit) missing.dose_given = 'Choose the unit of the amount given.'
    if (needsWhy && !why.trim()) missing.remarks = 'Say why it was given.'
    return missing
  }

  const choose = (action: MarAction) => {
    if (action === 'give_now' || action === 'give_early') {
      // Given now goes at once when nothing more is needed; the server writes the time. At no set time, the time is shown and sent.
      if (eachTime || needsWhy || slotless) {
        fillTime(slotless ? inputValue(serverStamp(nowMs)) : '')
        return setStep({ name: 'given', now: !slotless })
      }
      return void post(bodyFor('given', null, null, false), action)
    }
    fillTime('')
    if (action === 'give_at') return setStep({ name: 'given', now: false })
    if (action === 'not_given') return setStep({ name: 'not_given' })
    if (action === 'record_anyway') return setStep({ name: 'given', now: false, anyway: true })
    if (action === 'record_another') return setStep(state === 'done' ? { name: 'repeat', message: null, body: null } : { name: 'given', now: false })
  }

  const saveGiven = () => {
    const missing = givenChecks()
    if (step.name === 'given' && !step.now && !time) missing.given_at = 'Enter the time it was given.'
    if (Object.keys(missing).length) return setErrors(missing)
    void post(bodyFor('given', needsWhy ? why.trim() : null, step.name === 'given' && step.now ? null : stamp(time), false))
  }

  const saveNotGiven = () => {
    const missing: FieldErrors = {}
    if (!reason) missing.remarks = 'Choose why it was not given.'
    else if (reason === 'Other' && !otherReason.trim()) missing.remarks = 'Write why it was not given.'
    if ((late || slotless || target.kind === 'prn') && !time) missing.given_at = 'Enter the time.'
    if (Object.keys(missing).length) return setErrors(missing)
    const remarks = reason === 'Other' ? otherReason.trim() : reason
    void post(bodyFor(reason === 'Patient refused' ? 'refused' : 'held', remarks, time ? stamp(time) : null, false))
  }

  const secondDose = () => {
    if (step.name !== 'repeat') return
    if (step.body) return void post({ ...step.body, confirm_repeat: true })
    const missing = givenChecks()
    if (!time) missing.given_at = 'Enter the time the second dose was given.'
    if (Object.keys(missing).length) return setErrors(missing)
    void post(bodyFor('given', needsWhy ? why.trim() : null, stamp(time), true))
  }

  /** What Enter does: the one action the cell's state gives it, the step's save, or Close after a refusal. */
  const enter = () => {
    if (saving) return
    if (step.name === 'choose' && offered.enter) return choose(offered.enter)
    if (step.name === 'given') return saveGiven()
    if (step.name === 'not_given') return saveNotGiven()
    // After a refusal Enter closes the window: the second dose needs its own tap.
    if (step.name === 'repeat' && step.message) return onClose(false)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    enter()
  }

  // A browser sends a form on Enter only from a box to type in, and the window opens with the cursor on itself, with
  // no box. So Enter pressed on the window itself is taken here. A key held down repeats, and the repeats are never
  // taken, wherever the cursor is in the window: the press that opened the window, or went Back, must not also record
  // in it. Enter on a box or a button inside is left to the form as before.
  useEffect(() => {
    const dialog = windowBox.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      if (e.repeat) {
        e.preventDefault()
        return
      }
      if (e.target !== e.currentTarget) return
      e.preventDefault()
      enter()
    }
    dialog.addEventListener('keydown', key)
    return () => dialog.removeEventListener('keydown', key)
  })

  const label: Record<MarAction, string> = {
    give_now: 'Given now',
    give_early: 'Given now (early)',
    give_at: state === 'overdue' || late || target.kind === 'plain' || stoppedAt ? 'It was given at…' : 'Given at another time…',
    not_given: 'Not given…',
    record_another: state === 'done' ? 'Record another dose…' : 'Record a dose…',
    record_anyway: 'Record a dose anyway…',
    remove: 'Remove',
  }

  const what = cell ? (cell.slot === 'STAT' ? `STAT, ordered ${whenAt(order?.started_at ?? cell.at, today)}` : `${slotWord(cell.slot)} dose`) : target.kind === 'prn' ? 'As needed' : target.kind === 'free' ? 'No set times' : 'Recorded by hand'
  const sub = [order ? orderLine(order) : '', day ? `${what}, ${day === today ? 'today' : day === addDays(today, -1) ? 'yesterday' : shortDate(day)}` : what].filter(Boolean).join(' · ')
  const other = cell && mar ? otherOrderLine(cell, mar.orders) : null
  const gone = target.kind !== 'plain' && (!order || (target.kind === 'cell' && !cell))
  const field = (key: string) => errors[key] && <span className="field-error">{errors[key]}</span>
  const timeField = (labelText: string) => (
    <label className="field">
      <span className="field-label">
        {labelText}
        <span className="req"> *</span>
      </span>
      <input type="datetime-local" min={box.min} max={box.max} value={time} onChange={(e) => setTime(e.target.value)} aria-invalid={Boolean(errors.given_at)} />
      {field('given_at')}
    </label>
  )
  const amountFields = eachTime && (
    <>
      <label className="field">
        <span className="field-label">
          Amount given<span className="req"> *</span>
        </span>
        <input type="number" min={0} step="any" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={Boolean(errors.dose_given)} />
      </label>
      <ChoiceChips label="Unit" required options={UNITS} value={unit} onChange={setUnit} />
      {field('dose_given')}
    </>
  )
  const whyField = needsWhy && (
    <label className="field">
      <span className="field-label">
        Why it was given<span className="req"> *</span>
      </span>
      <input maxLength={255} placeholder="e.g. fever 101°F, pain" value={why} onChange={(e) => setWhy(e.target.value)} aria-invalid={Boolean(errors.remarks)} />
      {field('remarks')}
    </label>
  )
  // A refusal is shown under the box it is about when that box is in view; anything else at the foot of the window.
  const timeShown = (step.name === 'given' && (!step.now || slotless)) || (step.name === 'not_given' && (late || slotless)) || (step.name === 'repeat' && !step.body)
  const askingMore = step.name === 'given' || (step.name === 'repeat' && !step.body)
  const inline = [...(timeShown ? ['given_at'] : []), ...(askingMore && eachTime ? ['dose_given'] : []), ...((askingMore && needsWhy) || step.name === 'not_given' ? ['remarks'] : [])]
  const leftOver = Object.entries(errors)
    .filter(([key]) => inline.indexOf(key) === -1)
    .map(([, message]) => message)
  // What the person has put into the step shown and not yet sent: Escape, Close or a click outside ask before it is
  // lost, also after a Save that was refused. The choices hold nothing to lose, nor does a time the window filled in.
  const filled =
    !gone &&
    ((timeShown && time !== filledTime) ||
      (askingMore && ((eachTime && (amount.trim() !== '' || unit !== '')) || (needsWhy && why.trim() !== ''))) ||
      (step.name === 'not_given' && (reason !== '' || otherReason.trim() !== '')))

  return (
    // Opens with the keyboard on the window itself, never on a button or a box: Enter there does only what the cell's
    // state gives it (Given now on a due cell), and a key held down from the tap that opened it does nothing. While a
    // dose is on its way nothing closes it: its answer does, or shows here why it did not go.
    <Popup title={title} sub={sub} size="slim" focus="window" busy={saving} unsaved={filled} onClose={() => onClose(false)} onSubmit={submit}>
      <div className="mar-window" ref={windowBox}>
        {gone && <p className="muted">This dose is no longer on the chart as it was. Close this and look again.</p>}
        {!gone && step.name === 'choose' && (
          <>
            {offered.prompt && <p className="notice warn">{offered.prompt}</p>}
            {other && <p className="notice warn">{other}</p>}
            {order && <p className="muted small">{order.timing === 'prn' ? asNeededLine(order, nowMs) : lastGivenLine(order, mar?.orders ?? [], nowMs)}</p>}
            {entries.length > 0 && (
              <ul className="mar-entries">
                {entries.map((d) => (
                  <li key={d.id} className={d.status}>
                    <span className="grow">
                      {entryLine(d, day ?? today)}
                      {d.placed && <small className="muted"> · filed here by its time</small>}
                    </span>
                    {write && d.removable && (
                      <button type="button" className="link danger" disabled={saving} onClick={() => void remove(d)}>
                        {saving && removing === d.id ? 'Removing…' : 'Remove'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {entries.length === 0 && state === 'missed' && <p className="muted small">Nothing was recorded for this dose.</p>}
            {target.kind === 'plain' && <p className="muted small">Write the time the dose was given, or the time it was decided not to give it.</p>}
            {offered.actions.filter((a) => a !== 'remove').length > 0 && (
              <div className="mar-actions">
                {offered.actions
                  .filter((a) => a !== 'remove')
                  .map((a, i) => (
                    <button key={a} type="button" className={`btn ${i === 0 && offered.enter === a ? 'primary' : ''}`} disabled={saving} onClick={() => choose(a)}>
                      {saving && pressed === a ? 'Saving…' : label[a]}
                    </button>
                  ))}
              </div>
            )}
          </>
        )}

        {!gone && step.name === 'given' && (
          <>
            {step.anyway && cell && <p className="notice warn">{offered.prompt ?? 'This time is not asked.'} Record a dose here only if one really was given.</p>}
            {other && <p className="notice warn">{other}</p>}
            {(!step.now || slotless) && timeField(slotless && step.now ? 'Time given' : 'Time it was given')}
            {amountFields}
            {whyField}
            <div className="mar-actions">
              <button className="btn primary" disabled={saving}>
                {saving ? 'Saving…' : step.now ? 'Record as given now' : 'Record as given'}
              </button>
              <button type="button" className="btn ghost" disabled={saving} onClick={() => setStep({ name: 'choose' })}>
                Back
              </button>
            </div>
          </>
        )}

        {!gone && step.name === 'not_given' && (
          <>
            <ChoiceChips label="Why it was not given" required options={NOT_GIVEN} value={reason} onChange={setReason} error={errors.remarks && reason !== 'Other' ? errors.remarks : undefined} />
            {reason === 'Other' && (
              <label className="field">
                <span className="field-label">
                  Reason<span className="req"> *</span>
                </span>
                <input maxLength={255} value={otherReason} onChange={(e) => setOtherReason(e.target.value)} aria-invalid={Boolean(errors.remarks)} />
                {field('remarks')}
              </label>
            )}
            {(late || slotless || target.kind === 'prn') && timeField('Time')}
            <div className="mar-actions">
              <button className="btn primary" disabled={saving}>
                {saving ? 'Saving…' : 'Record as not given'}
              </button>
              <button type="button" className="btn ghost" disabled={saving} onClick={() => setStep({ name: 'choose' })}>
                Back
              </button>
            </div>
          </>
        )}

        {!gone && step.name === 'repeat' && (
          <>
            {step.message && <p className="notice warn">{step.message}</p>}
            {entries.length > 0 && (
              <ul className="mar-entries">
                {entries.map((d) => (
                  <li key={d.id} className={d.status}>
                    {entryLine(d, day ?? today)}
                  </li>
                ))}
              </ul>
            )}
            {!step.body && (
              <>
                <p className="muted small">Record another dose here only if a second dose really was given.</p>
                {timeField('Time the second dose was given')}
                {amountFields}
                {whyField}
              </>
            )}
            <div className="mar-actions">
              {step.message && (
                <button className="btn primary" disabled={saving}>
                  Close
                </button>
              )}
              <button type="button" className={`btn ${step.message ? 'ghost' : 'primary'}`} disabled={!ready || saving} onClick={secondDose}>
                {saving ? 'Saving…' : 'Yes, a second dose was given'}
              </button>
              {!step.message && (
                <button type="button" className="btn ghost" disabled={saving} onClick={() => setStep({ name: 'choose' })}>
                  Back
                </button>
              )}
            </div>
          </>
        )}

        {leftOver.length > 0 && (
          <p className="form-error" role="alert">
            {leftOver[0]}
          </p>
        )}
      </div>
    </Popup>
  )
}
