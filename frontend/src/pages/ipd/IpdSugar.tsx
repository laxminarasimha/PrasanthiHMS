import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api, shownOnScreen, type FieldErrors } from '../../api'
import { ChoiceChips } from '../../components/ChoiceChips'
import { FreshnessNote } from '../../components/FreshnessNote'
import { useFreshness } from '../../freshness'
import { useInOrder } from '../../inOrder'
import { useListCards } from '../../listCards'
import { ask } from '../../questions'
import { useLandOn } from '../../rangeInAddress'
import { useSendOnce } from '../../sendOnce'
import { useUnsaved } from '../../unsaved'
import { inputValue, serverMs, serverStamp, stamp, whenAt } from './chartClock'
import { DoseWindow, type BottleStep } from './DoseWindow'
import { logTime, stoppedLine } from './ivRows'
import { orderLine, serverDay, type BedsideChart, type DoseTarget, type Sent } from './marGrid'
import { URINE_KETONES, URINE_SUGAR, type ChartPartProps, type SugarMark, type SugarRow, type SugarRunning, type SugarSheet, type UrineKetones, type UrineSugar } from './nursingTypes'
import {
  BLANK_SUGAR,
  draftLine,
  dripLine,
  dripsNow,
  enteredLine,
  fromSummary,
  GROUP_WORDS,
  insulinLine,
  mayBeSaved,
  newestSugar,
  offeredInsulin,
  readingLine,
  runningFromChart,
  sugarBody,
  sugarOut,
  sugarProblems,
  sugarStarted,
  type OfferedInsulin,
  type SugarDraft,
} from './sugarRows'

/** How often the log is read again while it is shown. */
const LOOK_EVERY_MS = 2 * 60 * 1000
const MARKS = [
  { value: 'HI', label: 'HI (meter)' },
  { value: 'LO', label: 'LO (meter)' },
]
const WHEN = [
  { value: 'now', label: 'Now' },
  { value: 'at', label: 'Taken at another time…' },
]
/** The fields of the form, whose refusals are shown beside them; anything else under the buttons. */
const FORM_KEYS = ['blood_sugar', 'blood_sugar_mark', 'urine_sugar', 'urine_ketones', 'recorded_at', 'notes']

/** Whether the screen is a phone's: the health summary's block is then folded under the form (A16). */
const narrow = () => typeof window.matchMedia === 'function' && window.matchMedia('screen and (max-width: 700px)').matches

/** A window opened on the diabetic part: an insulin given with the reading typed, or a drip's rate changed. */
type Opened = { target: DoseTarget; bottle?: BottleStep; withReading: boolean }

/**
 * The diabetic chart: a sugar round (the meter's number, or its HI or LO, and a urine strip's sugar and ketones) saved
 * on its own or with the insulin given for it, chosen by the nurse from the doctor's orders, never by the system; the
 * insulin drip running, at the rate the nurse set; the diabetes and the regular medicines as the health summary has
 * them, labelled and read live; and the log of every reading with its insulin. The system never works out an insulin
 * dose: nothing typed here fills an amount, and no scale is offered but the doctor's own note, shown as written.
 */
export function IpdSugar({ chart, url, offset, write, canChart, send, reload, quiet, fromLink }: ChartPartProps) {
  const [deviceNow, setDeviceNow] = useState(0)
  const [draft, setDraft] = useState<SugarDraft>(BLANK_SUGAR)
  const [when, setWhen] = useState<'now' | 'at'>('now')
  const [at, setAt] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [opened, setOpened] = useState<Opened | null>(null)
  // The log as last read, with the chart that was on screen when it came: of the two, answered in the same minute, the
  // one that came last is the newer (as the IV part keeps its own).
  const [log, setLog] = useState<{ sheet: SugarSheet; over: BedsideChart } | null>(null)
  const sheet = log?.sheet ?? null
  const shownChart = useRef(chart)
  useEffect(() => {
    shownChart.current = chart
  })
  const keep = useCallback((answer: SugarSheet) => setLog({ sheet: answer, over: shownChart.current }), [])
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [saving, once] = useSendOnce()
  const [dmOpen, setDmOpen] = useState(() => !narrow())
  const fresh = useFreshness('sugar')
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

  // The reading typed and not yet saved is asked about before it is lost: a sub-tab, a link, closing the tab.
  const typed: SugarDraft = { ...draft, at: when === 'at' ? (at ? stamp(at) : '') : null }
  useUnsaved(sugarStarted(typed), 'This sugar reading is not saved yet. Leave without saving it?')

  const { track } = fresh
  const readLog = useCallback(async () => {
    await quiet()
    try {
      await track(inOrder.read(() => api.get<SugarSheet>(`${url}/sugar`, shownOnScreen).then((res) => res.data), keep))
    } catch {
      // Said by the freshness note; what is shown stays.
    }
  }, [quiet, track, inOrder, url, keep])
  const sendHere = useCallback((request: () => Promise<{ data: BedsideChart }>): Promise<Sent> => inOrder.write(() => send(request)), [inOrder, send])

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

  const clear = () => {
    setDraft(BLANK_SUGAR)
    setWhen('now')
    setAt('')
    setErrors({})
  }
  /** What can be said before anything is sent: nothing typed, a number and a mark together, the time missing. */
  const checks = (): FieldErrors => {
    const found: FieldErrors = sugarProblems(typed)
    if (when === 'at' && !at) found.recorded_at = 'Enter the time the reading was taken.'
    return found
  }

  /** "Save the reading": the round on its own, no insulin. */
  const saveReading = async (e?: FormEvent) => {
    e?.preventDefault()
    if (saving) return
    const found = checks()
    if (Object.keys(found).length) return setErrors(found)
    setNotice('')
    const sent = await once(() => {
      setErrors({})
      return sendHere(() => api.post(`${url}/sugar`, sugarBody(typed)))
    })
    if (!sent) return
    if (!sent.ok) {
      if (sent.status !== null && sent.status < 500) return setErrors(sent.errors)
      // No reply, or the server failing: the reading may be in. The list is read again and what was typed stays, so
      // the nurse looks there before saving it a second time: said once, in place of the server's own words (W11).
      setErrors({ _: mayBeSaved(sent.status, 'this reading', 'the list below') })
      void readLog()
      return
    }
    clear()
    setNotice('Reading saved.')
    void readLog()
  }

  /** An insulin chosen for the reading: its own window, where the dose is given or not, saved with the reading or not at all. */
  const withInsulin = (o: OfferedInsulin) => {
    if (saving) return
    const found = checks()
    if (Object.keys(found).length) return setErrors(found)
    setErrors({})
    setNotice('')
    setFailure('')
    setOpened({ target: { kind: 'start', orderId: o.id }, withReading: true })
  }
  const closed = (from: Opened, wrote: boolean) => {
    setOpened((now) => (now === from ? null : now))
    if (wrote && from.withReading) {
      clear()
      setNotice('Sugar round saved.')
    }
    // Read again whether it wrote or not: the look was held while the window was open, and a send that got no reply
    // may be in, which the window told the nurse to look for here (W11).
    void readLog()
  }

  /** A removal from the log (a reading, or its insulin), asked first in the app's own box. */
  const take = async (which: string, request: () => Promise<{ data: BedsideChart }>, question: { title: string; sub: string; yes: string }) => {
    if (busy !== null || !(await ask({ ...question, body: 'Only if it was entered by mistake.', no: 'Keep it', danger: true }))) return
    setFailure('')
    setNotice('')
    setBusy(which)
    try {
      const sent = await sendHere(request)
      if (!sent.ok) setFailure(sent.errors.entry ?? Object.values(sent.errors)[0] ?? 'Could not remove it.')
    } finally {
      setBusy(null)
      void readLog()
    }
  }

  /** "Use": the health summary's condition that is the diabetes, kept as a pointer, read live; null lets it go. */
  const chooseCondition = async (itemId: number | null) => {
    if (busy !== null) return
    setFailure('')
    setBusy(`dm-${itemId ?? 'none'}`)
    try {
      await inOrder.write(() => api.put<SugarSheet>(`${url}/sugar/dm`, { item_id: itemId }).then((res) => res.data), keep)
    } catch (err) {
      const answer = (err as { response?: { data?: { errors?: Record<string, string[]>; message?: string } } }).response?.data
      setFailure(answer?.errors?.item_id?.[0] ?? answer?.message ?? 'Could not save. Check the internet connection.')
      void readLog()
    } finally {
      setBusy(null)
    }
  }

  /**
   * A drip's own step (its rate, or Finished). When the drip as the line shows it is not the chart's own (a bottle
   * started, a rate changed or an order stopped on another screen, brought by the log's look), the whole chart is read
   * first (the host's read, in order with any write on its way), so the window says what the line says: the rate now
   * and since when, and the earliest time a change may take; "Order stopped" with no next bottle (W4).
   */
  const openDrip = async (d: SugarRunning, step: 'rate' | 'finish') => {
    if (busy !== null) return
    const held = runningFromChart(chart.orders).find((r) => r.dose_id === d.dose_id)
    if (!held || held.rate !== d.rate || held.since !== d.since || (Boolean(d.stopped_at) && !held.stopped_at)) {
      setBusy(`drip-${d.dose_id}`)
      try {
        await reload()
      } finally {
        setBusy(null)
      }
    }
    setOpened({ target: { kind: 'start', orderId: d.order_id }, bottle: { doseId: d.dose_id, step }, withReading: false })
  }

  // ---- What is shown ----

  // The latest sugar and the drips, from the chart and the log's look together: whichever is newer (A13).
  const latest = newestSugar(chart.vitals, sheet?.rows ?? null)
  // The insulin drips running (orders marked insulin and given as an infusion), at the rate the nurse last set.
  const drips = dripsNow(chart, log)
  // Finished: while the chart is open, or after discharge for a bottle still running then (A6), by a charting login.
  const mayEnd = write || (canChart && !chart.open)
  const offered = offeredInsulin(chart.orders)
  const groups = (['insulin', 'not_marked'] as const).map((g) => ({ g, orders: offered.filter((o) => o.group === g) })).filter((x) => x.orders.length > 0)
  const others = offered.filter((o) => o.group === 'other')
  const dm = sheet?.dm ?? null
  const rows = sheet ? [...sheet.rows].sort((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : (b.vital_id ?? 0) - (a.vital_id ?? 0))) : []
  const field = (key: string) => errors[key] && <span className="field-error">{errors[key]}</span>
  const elsewhere = Object.keys(errors).filter((key) => FORM_KEYS.indexOf(key) === -1)

  const offeredButton = (o: OfferedInsulin) => (
    <li key={o.id}>
      <button type="button" className="btn" disabled={saving} onClick={() => withInsulin(o)}>
        {o.title}
      </button>
      <small className="block muted">{orderLine({ dose: o.order.dose, route: o.order.route, frequency: o.order.frequency, dose_each_time: Boolean(o.order.dose_each_time) })}</small>
      {o.group !== 'other' && o.order.instructions && (
        <small className="block sugar-order-note">
          <span className="field-label">Doctor’s note</span> {o.order.instructions}
        </small>
      )}
    </li>
  )

  const sugarCell = (r: SugarRow) => {
    if (r.grbs_mark) return <strong className="due">{r.grbs_mark} (meter)</strong>
    if (r.grbs === null) return <span className="muted">–</span>
    return <strong className={sugarOut(r.grbs) ? 'due' : ''}>{r.grbs}</strong>
  }

  return (
    <section className="chart-part" aria-label="Diabetic chart">
      <h3 ref={place}>Diabetic chart (GRBS, urine, insulin)</h3>
      {notice && <p className="notice">{notice}</p>}

      <div className="sugar-now">
        <p className="sugar-latest" aria-label="Latest sugar">
          <span className="field-label">Latest sugar</span>{' '}
          {latest ? (
            <>
              <strong className={sugarOut(latest.grbs, latest.mark) ? 'due' : ''}>{latest.mark ? `${latest.mark} (meter)` : `${latest.grbs} mg/dL`}</strong> <span className="muted">{whenAt(latest.at, today)}</span>
            </>
          ) : (
            <span className="muted">Not recorded yet</span>
          )}
        </p>
        {drips.map((d) => (
          <div key={d.dose_id} className="sugar-drip">
            <p>
              <strong>{dripLine(d, today)}</strong>
              {/* Its order stopped while it runs: taken down and recorded Finished, never given a new rate (A4). */}
              {d.stopped_at && <span className="block small mar-warn">{stoppedLine({ stopped_at: d.stopped_at, stopper: d.stopped_by }, today)}: take it down, then record Finished</span>}
              <small className="block muted">{d.title}: its rate in ml/hr, never turned into units.</small>
            </p>
            {d.stopped_at
              ? mayEnd && (
                  <div className="mar-actions">
                    <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void openDrip(d, 'finish')}>
                      Finished…
                    </button>
                  </div>
                )
              : write && (
                  <div className="mar-actions">
                    <button type="button" className="btn" disabled={busy !== null} onClick={() => void openDrip(d, 'rate')}>
                      Change the drip’s rate…
                    </button>
                  </div>
                )}
          </div>
        ))}
      </div>

      {write && (
        <form className="sugar-form" onSubmit={saveReading} noValidate aria-label="Sugar round">
          <ChoiceChips label="Time" allowClear={false} options={WHEN} value={when} onChange={(v) => setWhen(v === 'at' ? 'at' : 'now')} />
          {when === 'at' && (
            <label className="field">
              <span className="field-label">
                Time the reading was taken<span className="req"> *</span>
              </span>
              <input type="datetime-local" max={inputValue(serverStamp(nowMs))} value={at} onChange={(e) => setAt(e.target.value)} aria-invalid={Boolean(errors.recorded_at)} />
              {field('recorded_at')}
            </label>
          )}
          <div className="sugar-reading">
            <label className="field">
              <span className="field-label">GRBS (mg/dL)</span>
              <input type="number" inputMode="numeric" min={10} max={1500} value={draft.grbs} disabled={draft.mark !== ''} onChange={(e) => setDraft({ ...draft, grbs: e.target.value })} aria-invalid={Boolean(errors.blood_sugar)} />
            </label>
            <ChoiceChips label="Or the meter shows" options={MARKS} value={draft.mark} onChange={(v) => setDraft({ ...draft, mark: v === 'HI' || v === 'LO' ? (v as SugarMark) : '', grbs: v ? '' : draft.grbs })} error={errors.blood_sugar_mark} />
          </div>
          {field('blood_sugar')}
          <ChoiceChips label="Urine sugar (strip)" options={URINE_SUGAR.map((w) => ({ value: w, label: w }))} value={draft.urineSugar} onChange={(v) => setDraft({ ...draft, urineSugar: v as UrineSugar | '' })} error={errors.urine_sugar} />
          <ChoiceChips label="Urine ketones (strip)" options={URINE_KETONES.map((w) => ({ value: w, label: w }))} value={draft.urineKetones} onChange={(v) => setDraft({ ...draft, urineKetones: v as UrineKetones | '' })} error={errors.urine_ketones} />
          <small className="muted block">Leave a strip empty if it was not tested.</small>
          <label className="field">
            <span className="field-label">Note</span>
            <input maxLength={255} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
            {field('notes')}
          </label>
          {elsewhere.length > 0 && (
            <p className="form-error" role="alert">
              {errors[elsewhere[0]]}
            </p>
          )}
          <div className="mar-actions">
            <button className="btn primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save the reading'}
            </button>
          </div>

          <div className="sugar-insulin">
            <p className="field-label">Insulin given with this reading</p>
            <p className="muted small">Choose the order it was given for: the amount is written in its window, as given. Nothing is chosen or worked out here.</p>
            {groups.length === 0 && <p className="muted small">No running insulin order. The doctor ticks “Insulin” on the order.</p>}
            {groups.map(({ g, orders }) => (
              <div key={g} className="sugar-group">
                <p className="small sugar-group-head">{GROUP_WORDS[g]}</p>
                <ul className="sugar-offered">{orders.map(offeredButton)}</ul>
              </div>
            ))}
            {others.length > 0 && (
              <details className="sugar-group">
                <summary className="small">{GROUP_WORDS.other}</summary>
                <ul className="sugar-offered">{others.map(offeredButton)}</ul>
              </details>
            )}
            {draftLine(typed) && <p className="muted small">The reading: {draftLine(typed)}</p>}
          </div>
        </form>
      )}

      {dm !== null && (
        <details className="sugar-dm" open={dmOpen} onToggle={(e) => setDmOpen(e.currentTarget.open)}>
          <summary>From the health summary: diabetes and regular medicines</summary>
          <div className="sugar-dm-body">
            <p className="field-label">DM since</p>
            {dm.since ? (
              <p>
                <strong>{dm.since.title}</strong>
                {dm.since.since ? `, since ${dm.since.since}` : ''}
                <small className="block muted">{fromSummary(dm.since.changed_at, dm.since.changed_by)}</small>
                {write && (
                  <button type="button" className="link" disabled={busy !== null} onClick={() => void chooseCondition(null)}>
                    {busy === 'dm-none' ? 'Saving…' : 'Not this one'}
                  </button>
                )}
              </p>
            ) : (
              <>
                <p className="muted small">Not chosen. {write ? 'Tap “Use” on the condition that is the diabetes; nothing is chosen for you.' : ''}</p>
                {(dm.conditions ?? []).length === 0 && <p className="muted small">No ongoing condition on the health summary.</p>}
                <ul className="sugar-conditions">
                  {(dm.conditions ?? []).map((c) => (
                    <li key={c.id}>
                      <span className="grow">
                        {c.title}
                        {c.since ? `, since ${c.since}` : ''}
                      </span>
                      {write && (
                        <button type="button" className="btn small-btn" disabled={busy !== null} onClick={() => void chooseCondition(c.id)}>
                          {busy === `dm-${c.id}` ? 'Saving…' : 'Use'}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="field-label">Patient is on the following drugs</p>
            {dm.home.length === 0 ? (
              <p className="muted small">None on the health summary.</p>
            ) : (
              <ul className="sugar-home">
                {dm.home.map((h, i) => (
                  <li key={`${h.title}-${i}`}>
                    <strong>{h.title}</strong>
                    {h.detail ? ` · ${h.detail}` : ''}
                    {h.since ? ` · since ${h.since}` : ''}
                    <small className="block muted">{fromSummary(h.changed_at, h.changed_by)}</small>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      )}

      <h3 className="sugar-log-head">Readings and insulin</h3>
      <FreshnessNote fresh={fresh} what="the diabetic chart’s list" onRetry={() => void readLog()} />
      {failure && (
        <p className="form-error" role="alert">
          {failure}
        </p>
      )}
      {sheet === null && !fresh.failed && <p className="loading">Loading the readings…</p>}
      {sheet !== null && (
        <div ref={listBox} className={`table-wrap ${cards ? 'as-cards' : 'sticky-head'}`}>
          <table className="compact sugar-log">
            <thead>
              <tr>
                <th>Time</th>
                <th className="num">GRBS</th>
                <th>Urine sugar</th>
                <th>Ketones</th>
                <th>Insulin</th>
                <th>By</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.vital_id ? `v${r.vital_id}` : `d${r.insulin[0]?.dose_id ?? r.at}`} className="static">
                  <td className="time" data-label="Time">
                    {logTime(r.at, today)}
                    {enteredLine(r) && <small className="block muted">{enteredLine(r)}</small>}
                  </td>
                  <td className="grbs num" data-label="GRBS">
                    {sugarCell(r)}
                  </td>
                  <td className="urine" data-label="Urine sugar">
                    {r.urine_sugar ?? ''}
                  </td>
                  <td className="ketones" data-label="Ketones">
                    {r.urine_ketones ?? ''}
                  </td>
                  <td className="insulin fit-wrap" data-label="Insulin">
                    {r.insulin.map((i) => (
                      <span key={i.dose_id} className={`block${i.status !== 'given' ? ' mar-warn' : ''}`}>
                        {insulinLine(i, today)}
                        {i.group !== 'insulin' && <small className="muted"> (not marked insulin)</small>}
                        {write && i.removable && (
                          <button type="button" className="link danger mar-inline-btn" disabled={busy !== null} onClick={() => void take(`dose-${i.dose_id}`, () => api.delete(`${url}/doses/${i.dose_id}`), { title: 'Remove this insulin entry?', sub: insulinLine(i, today), yes: 'Remove the entry' })}>
                            {busy === `dose-${i.dose_id}` ? 'Removing…' : 'Remove'}
                          </button>
                        )}
                      </span>
                    ))}
                    {(r.drips ?? []).map((d) => (
                      <small key={d.dose_id} className="block muted">
                        {dripLine(d, today)}
                      </small>
                    ))}
                    {r.notes && <small className="block muted">{r.notes}</small>}
                  </td>
                  <td className="by" data-label="By">
                    {r.by?.name ?? ''}
                  </td>
                  <td className="act">
                    {write && r.removable && r.vital_id !== null && (
                      <button type="button" className="link danger" disabled={busy !== null} onClick={() => void take(`vital-${r.vital_id}`, () => api.delete(`${url}/vitals/${r.vital_id}`), { title: 'Remove this reading?', sub: `${logTime(r.at, today)} · ${readingLine(r)}`, yes: 'Remove the entry' })}>
                        {busy === `vital-${r.vital_id}` ? 'Removing…' : 'Remove'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr className="empty">
                  <td colSpan={7}>No sugar reading recorded yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">Readings below 70 or above 250 mg/dL, and a meter’s HI or LO, are shown in red.</p>

      {opened && (
        <DoseWindow
          key={JSON.stringify(opened)}
          target={opened.target}
          mar={chart.mar ?? null}
          chart={chart}
          nowMs={nowMs}
          write={write}
          url={url}
          send={sendHere}
          reading={opened.withReading ? typed : null}
          bottle={opened.bottle ?? null}
          onClose={(wrote) => closed(opened, wrote)}
        />
      )}
    </section>
  )
}
