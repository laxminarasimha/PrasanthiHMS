import { useCallback, useEffect, useRef, useState } from 'react'
import { api, shownOnScreen } from '../../api'
import { FreshnessNote } from '../../components/FreshnessNote'
import { useFreshness } from '../../freshness'
import { useInOrder } from '../../inOrder'
import { useListCards } from '../../listCards'
import { ask } from '../../questions'
import { useLandOn } from '../../rangeInAddress'
import { serverMs, whenAt } from './chartClock'
import { DoseWindow, type BottleStep } from './DoseWindow'
import { endLine, infusionLine, infusionOrders, laterStartLine, logTime, openBottles, ordersFromSheet, ratesLine, runningLine, stoppedLine, takeBackQuestion } from './ivRows'
import { orderLine, serverDay, type BedsideChart, type ChartOrder, type DoseTarget, type Sent } from './marGrid'
import type { ChartPartProps, InfusionRow, IvSheet } from './nursingTypes'

/** How often the log is read again while it is shown. */
const LOOK_EVERY_MS = 2 * 60 * 1000

/** A window opened on the IV part: a bottle to start (in the time the medicine chart would offer), or one of a bottle's own steps. */
type Opened = { target: DoseTarget; bottle?: BottleStep }

/**
 * The IV fluid chart: each order the doctor marked as given as an infusion (a bottle of IV fluid, or a medicine run in),
 * with its running bottle (its rate, Change rate, Finished) or Start a bottle, then the log of every bottle of the stay,
 * oldest last: started when and by whom, at what rate and each change, its end, the volume that went in and whether
 * that was added to the intake. A bottle running when the patient went home can still be finished, up to the
 * discharge. Nothing is worked out from a rate, and nothing is added to the intake unless the nurse adds it.
 */
export function IpdIv({ chart, url, offset, write, canChart, send, quiet, fromLink }: ChartPartProps) {
  const [deviceNow, setDeviceNow] = useState(0)
  // The log as last read, with the chart that was on screen when it came: of the two, answered in the same minute, the
  // one that came last is the newer.
  const [log, setLog] = useState<{ sheet: IvSheet; over: BedsideChart } | null>(null)
  const sheet = log?.sheet ?? null
  const shownChart = useRef(chart)
  useEffect(() => {
    shownChart.current = chart
  })
  const [opened, setOpened] = useState<Opened | null>(null)
  // A removal or an end taken back from the log that was refused, in the server's words.
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const fresh = useFreshness('iv')
  const inOrder = useInOrder()
  const [listBox, cards] = useListCards()

  useEffect(() => {
    const tick = () => setDeviceNow(Date.now())
    const first = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 15000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [])
  const nowMs = deviceNow > 0 ? deviceNow + offset : serverMs(chart.mar?.now ?? chart.now)
  const today = serverDay(nowMs)

  // The log is read on its own, once no chart write is on its way, and kept in the order it was asked for: a look
  // asked before a write and answered after it never puts back what the write changed (A34).
  const { track } = fresh
  const readLog = useCallback(async () => {
    await quiet()
    try {
      await track(
        inOrder.read(
          () => api.get<IvSheet>(`${url}/iv`, shownOnScreen).then((res) => res.data),
          (answer) => setLog({ sheet: answer, over: shownChart.current }),
        ),
      )
    } catch {
      // Said by the freshness note; what is shown stays.
    }
  }, [quiet, track, inOrder, url])
  /** Every write of this part goes through the host, in order with the log's reads; the log is read again after it. */
  const sendHere = useCallback((request: () => Promise<{ data: BedsideChart }>): Promise<Sent> => inOrder.write(() => send(request)), [inOrder, send])

  // A window open holds back the timed look, so nothing changes under the nurse's finger.
  const held = useRef(false)
  useEffect(() => {
    held.current = opened !== null
  })
  useEffect(() => {
    const first = window.setTimeout(() => void readLog(), 0)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !held.current) void readLog()
    }, LOOK_EVERY_MS)
    const shown = () => {
      if (document.visibilityState === 'visible' && !held.current) void readLog()
    }
    document.addEventListener('visibilitychange', shown)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [readLog])

  const place = useLandOn<HTMLHeadingElement>(fromLink, true)
  // Finished (and its intake) is for those who chart, also once the patient has gone home; anything else only while admitted.
  const mayEnd = write || (canChart && !chart.open)

  const openOn = (target: DoseTarget, bottle?: BottleStep) => {
    setFailure('')
    setOpened({ target, bottle })
  }
  const closed = (from: Opened, wrote: boolean) => {
    setOpened((now) => (now === from ? null : now))
    if (wrote) void readLog()
  }

  /** A removal from the log (a start, or an end taken back), asked first in the app's own box. */
  const take = async (which: string, request: () => Promise<{ data: BedsideChart }>, question: { title: string; sub: string; body: string; yes: string }) => {
    if (busy !== null || !(await ask({ ...question, no: 'Keep it', danger: true }))) return
    setFailure('')
    setBusy(which)
    try {
      const sent = await sendHere(request)
      if (!sent.ok) setFailure(sent.errors.entry ?? Object.values(sent.errors)[0] ?? 'Could not save.')
    } finally {
      setBusy(null)
      void readLog()
    }
  }

  // The running list is the log's once it is at least as new as the chart (by the server's clock each answered with):
  // the look keeps it current, where the chart is read on opening and after a write (W5). Until the log has come, and
  // while the chart is newer, the chart's.
  const chartAt = chart.now ?? chart.mar?.now ?? ''
  const fromLog = log !== null && (log.sheet.now > chartAt || (log.sheet.now === chartAt && log.over === chart)) ? log.sheet.rows : null
  // The orders of the IV chart: those running, and those stopped while a bottle of theirs still runs.
  const orders = (fromLog ? ordersFromSheet(chart.orders, fromLog) : infusionOrders(chart.orders)).filter((o) => !o.stopped_at || openBottles(o).length > 0)
  // An order the log names that the chart does not hold yet: its bottles are offered, a new one only once the chart has it.
  const inChart = (id: number) => chart.orders.some((o) => o.id === id)
  const rows = sheet ? [...sheet.rows].sort((a, b) => (a.started_at > b.started_at ? -1 : a.started_at < b.started_at ? 1 : b.dose_id - a.dose_id)) : []

  const runningOrder = (o: ChartOrder) => {
    const bottles = openBottles(o)
    const stop = o.stopped_at ? stoppedLine(o, today) : null
    return (
      <li key={o.id} className={`infusion-order${stop ? ' stopped' : ''}`}>
        <div className="infusion-head">
          <strong>{o.title}</strong> <span className="muted">{orderLine({ dose: o.dose, route: o.route, frequency: o.frequency, dose_each_time: Boolean(o.dose_each_time) })}</span>
          <span className="block small muted">
            {o.infusion === 'fluid' ? 'IV fluid' : 'A medicine run in'}
            {o.insulin ? ' · insulin: its rate in ml/hr, never turned into units' : ''}
          </span>
          {stop && <span className="block small mar-warn">{stop}</span>}
        </div>
        {bottles.length === 0 && <p className="small muted">No bottle running.</p>}
        {bottles.map((b) => {
          const later = laterStartLine(o, b, today)
          return (
            <div key={b.id} className="infusion-bottle">
              <p className="bottle-line">{runningLine({ given_at: b.given_at, giver: b.giver, rate: b.rate, rates: b.rates }, today)}</p>
              {later && <p className="small mar-warn">{later}</p>}
              {stop && <p className="small mar-warn">Take it down, then record Finished.</p>}
              {mayEnd && (
                <div className="mar-actions">
                  {write && !stop && (
                    <button type="button" className="btn" onClick={() => openOn({ kind: 'start', orderId: o.id }, { doseId: b.id, step: 'rate' })}>
                      Change rate…
                    </button>
                  )}
                  <button type="button" className="btn primary" onClick={() => openOn({ kind: 'start', orderId: o.id }, { doseId: b.id, step: 'finish' })}>
                    Finished…
                  </button>
                </div>
              )}
            </div>
          )
        })}
        {write && !o.stopped_at && inChart(o.id) && (
          <div className="mar-actions">
            <button type="button" className={`btn${bottles.length === 0 ? ' primary' : ''}`} onClick={() => openOn({ kind: 'start', orderId: o.id })}>
              {bottles.length === 0 ? 'Start a bottle…' : 'Start another bottle…'}
            </button>
          </div>
        )}
      </li>
    )
  }

  const logActions = (r: InfusionRow) => (
    <>
      {mayEnd && r.intake_addable && (
        <button type="button" className="btn small-btn" disabled={busy !== null} onClick={() => openOn({ kind: 'start', orderId: r.order_id }, { doseId: r.dose_id, step: 'intake' })}>
          Add to intake…
        </button>
      )}
      {canChart && r.end_removable && (
        <button
          type="button"
          className="btn ghost small-btn"
          disabled={busy !== null}
          onClick={() =>
            void take(
              `end-${r.dose_id}`,
              // The intake entry the ender made from it that day goes with it, once asked (R2).
              () => (r.end_takes_intake ? api.delete(`${url}/doses/${r.dose_id}/end`, { data: { with_intake: true } }) : api.delete(`${url}/doses/${r.dose_id}/end`)),
              { ...takeBackQuestion(r), sub: `${r.title} · ${endLine(r, today, true)}` },
            )
          }
        >
          {busy === `end-${r.dose_id}` ? 'Taking back…' : 'Take back the end'}
        </button>
      )}
      {write && r.removable && (
        <button
          type="button"
          className="link danger"
          disabled={busy !== null}
          onClick={() =>
            void take(`start-${r.dose_id}`, () => api.delete(`${url}/doses/${r.dose_id}`), {
              title: 'Remove this bottle?',
              sub: `${r.title} · started ${whenAt(r.started_at, today)}`,
              body: 'Only if it was entered by mistake.',
              yes: 'Remove the entry',
            })
          }
        >
          {busy === `start-${r.dose_id}` ? 'Removing…' : 'Remove'}
        </button>
      )}
    </>
  )

  return (
    <section className="chart-part" aria-label="IV fluid infusion chart">
      <h3 ref={place}>IV fluid infusion chart</h3>
      {!chart.open && canChart && <p className="muted small">The patient has gone home. A bottle that was still running then can be finished here, up to the discharge, and added to the intake.</p>}

      {orders.length === 0 ? (
        <p className="muted">No order is given as an infusion. A doctor marks an order “Given as an infusion” when writing it; its bottles are then started and finished here.</p>
      ) : (
        <ul className="infusion-orders" aria-label="Infusions">
          {orders.map(runningOrder)}
        </ul>
      )}

      <h3 className="infusion-log-head">Every bottle of the stay</h3>
      <FreshnessNote fresh={fresh} what="the IV chart’s list" onRetry={() => void readLog()} />
      {failure && (
        <p className="form-error" role="alert">
          {failure}
        </p>
      )}
      {sheet === null && !fresh.failed && <p className="loading">Loading the bottles…</p>}
      {sheet !== null && (
        <div ref={listBox} className={`table-wrap ${cards ? 'as-cards' : 'sticky-head'}`}>
          <table className="compact infusion-log">
            <thead>
              <tr>
                <th>Fluid or medicine</th>
                <th>Started</th>
                <th>Rate</th>
                <th>End and volume</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.dose_id} className="static">
                  <td className="what fit-wrap" data-label="Fluid or medicine">
                    <strong>{infusionLine(r)}</strong>
                    <small className="block muted">
                      {r.side === 'fluid' ? 'IV fluid' : 'Medicine run in'}
                      {r.insulin ? ' · insulin' : ''}
                      {r.remarks ? ` · ${r.remarks}` : ''}
                    </small>
                    {r.order_stopped && !r.ended_at && <small className="block mar-warn">Order stopped {whenAt(r.order_stopped.at, today)}{r.order_stopped.by ? ` by ${r.order_stopped.by.name}` : ''}</small>}
                  </td>
                  <td className="start" data-label="Started">
                    {logTime(r.started_at, today)}
                    {r.started_by && <small className="block muted">{r.started_by.name}</small>}
                  </td>
                  <td className="rate fit-wrap" data-label="Rate">
                    {ratesLine(r, today)}
                  </td>
                  <td className={`end fit-wrap${!r.ended_at ? ' mar-warn' : ''}`} data-label="End">
                    {endLine(r, today, sheet.open)}
                  </td>
                  <td className="act">{logActions(r)}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr className="empty">
                  <td colSpan={5}>No bottle recorded yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">The volume of a bottle counts in the intake only once it is added there: at Finished, or later with Add to intake.</p>

      {opened && (
        <DoseWindow
          key={JSON.stringify(opened)}
          target={opened.target}
          mar={chart.mar ?? null}
          chart={chart}
          nowMs={nowMs}
          write={write}
          canChart={canChart}
          url={url}
          send={sendHere}
          bottle={opened.bottle ?? null}
          sheetRows={sheet?.rows}
          sheetFirst={fromLog !== null}
          onClose={(wrote) => closed(opened, wrote)}
        />
      )}
    </section>
  )
}
