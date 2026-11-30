import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, shownOnScreen } from '../../api'
import { ObservationGraphs } from '../../components/ObservationGraphs'
import { clock } from '../../format'
import { useInOrder } from '../../inOrder'
import { ask } from '../../questions'
import { useLandOn } from '../../rangeInAddress'
import { useSendOnce } from '../../sendOnce'
import { useUnsaved } from '../../unsaved'
import { useListCards } from '../../listCards'
import { addDays, at, serverMs, serverStamp, shortDate } from './chartClock'
import { DoseWindow } from './DoseWindow'
import type { BedsideChart } from './marGrid'
import type { ChartPartProps, NotCounted, PainRow, RoundBody, RoundDraft, RoundRemoval, RoundTimeValue, Rounds, TprDay, TprRow } from './nursingTypes'
import { painWords } from './painScales'
import { RoundFields, RoundTime } from './RoundFields'
import { blankRound, closesDayAt, isBlank, lookFrom, offeredScale, roundBody, roundProblems, roundSummary, spotCheckWords, timeOf, timeProblem } from './roundForm'
import { amountWords, balanceWords, byWords, cellWords, dayKey, dayTiles, dayTitle, enteredWords, inOutWords, isLastDay, isOut, latestTiles, legendFor, marksFor, notCountedWords, readingParts, rowNotes, tileLabel, totalIn, totalLine, typedIvWhileBottleRan } from './roundView'

/** How often the rounds are read again while the part is shown and the stay is open. */
const LOOK_EVERY_MS = 2 * 60 * 1000
/** The second a question must stay on screen before its "yes" works, so the second tap of a double tap cannot answer it. */
const ANSWER_AFTER_MS = 1000
const UNSAVED = 'This round is not saved yet. Leave without saving it?'
/** The refusals a box of the form shows by itself; any other is shown at the foot, by Record. */
const AT_A_BOX = /^(bp_systolic|bp_diastolic|pulse|resp_rate|temperature_f|spo2|pain_scale|pain_score|pain_detail(\.(face|legs|activity|cry|consolability))?|fluids(\.\d+\.(amount_ml|kind))?|recorded_at|confirm_repeat)$/

type Props = ChartPartProps & {
  /** The patient's age in whole years: no pulse or BP marks under 12 (the owner, 30 Nov). Not known: the adult marks. */
  ageYears?: number | null
}

/**
 * The TPR and intake / output chart: one form for a round (readings, pain and each column of intake and output, at
 * the server's time unless another is given), the latest of each reading, a tile a fluid day (8 AM to 8 AM), the
 * rounds by fluid day in the booklet's columns with each day's 24-hour line and what its intake leaves out, the pain
 * scores taken on their own, and the graphs. What was typed stays until its own save works: a look, another write or
 * a refusal never clears it. Every write goes through the chart's host; the rounds are read again every two minutes
 * on the host's tickets, so a look never takes a round just saved off the table.
 */
export function IpdRound({ chart, url, offset, write, canChart, send, refreshRounds, quiet, fromLink, ageYears }: Props) {
  const rounds = chart.rounds ?? null
  const dayStarts = rounds?.day_starts ?? '08:00'
  const marks = marksFor(ageYears)
  // The device's clock, moved on every few seconds; the server's is this plus the offset. Never the phone's own time.
  const [deviceNow, setDeviceNow] = useState(0)
  useEffect(() => {
    const tick = () => setDeviceNow(Date.now())
    const first = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 30000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [])
  const nowMs = deviceNow > 0 ? deviceNow + offset : serverMs(rounds?.now ?? chart.now)
  const today = Number.isNaN(nowMs) ? '' : serverStamp(nowMs).slice(0, 10)

  // ---- The form ----
  const scaleNow = offeredScale(chart.vitals, chart.pain_scale_for_age)
  const [draft, setDraft] = useState<RoundDraft>(() => blankRound(scaleNow))
  const [time, setTime] = useState<RoundTimeValue>({ now: true })
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  // The server asked whether a round repeating one just recorded was really taken again: its words, and the body to send again.
  const [repeat, setRepeat] = useState<{ words: string; body: RoundBody } | null>(null)
  const [ready, setReady] = useState(false)
  const [lost, setLost] = useState(false)
  const [done, setDone] = useState('')
  const [saving, once] = useSendOnce()
  const [removing, removeOnce] = useSendOnce()
  const [removeError, setRemoveError] = useState('')
  const dirty = write && (!isBlank(draft) || note.trim() !== '' || !time.now)
  useUnsaved(dirty, UNSAVED)
  // A link lands on the form's heading (for a reader, the day totals over the table), never on the whole form: a place
  // taller than the screen brought into its middle would leave its top hidden under the pinned lines above.
  const form = useLandOn<HTMLHeadingElement>(fromLink && write, true)
  const table = useLandOn<HTMLDivElement>(fromLink && !write, true)

  useEffect(() => {
    if (!repeat) return
    const timer = window.setTimeout(() => setReady(true), ANSWER_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [repeat])

  /** Something typed or tapped: the question about a repeat, and the words of the last save, are for the round as it was. */
  const changed = () => {
    setRepeat(null)
    setReady(false)
    setDone('')
    setLost(false)
  }
  const edit = (next: RoundDraft) => {
    changed()
    setDraft(next)
  }

  // ---- Reads: the rounds every two minutes on the host's tickets; the earlier days on request ----
  const [staleAt, setStaleAt] = useState<string | null>(null)
  const roundsNow = useRef<string | null>(rounds?.now ?? null)
  const offsetNow = useRef(offset)
  useEffect(() => {
    roundsNow.current = rounds?.now ?? null
    offsetNow.current = offset
  })
  const look = useCallback(async () => {
    const result = await refreshRounds()
    setStaleAt(result === 'failed' ? roundsNow.current : null)
  }, [refreshRounds])
  const open = chart.open
  useEffect(() => {
    if (!open) return
    // Read at once when what is shown is more than a minute old (the chart was read a while ago, on another part).
    const shownAt = serverMs(roundsNow.current)
    if (Number.isNaN(shownAt) || Date.now() + offsetNow.current - shownAt > 60 * 1000) void look()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void look()
    }, LOOK_EVERY_MS)
    const shown = () => {
      if (document.visibilityState === 'visible') void look()
    }
    document.addEventListener('visibilitychange', shown)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [open, look])

  const before = rounds?.days[0]?.date ?? (Number.isNaN(nowMs) ? today : lookFrom(nowMs, dayStarts))
  // Days before those the chart holds, unless the stay began with them: its first day runs from the admission.
  const stayFrom = chart.mar?.stay.from ?? null
  const fromAdmission = rounds?.days[0] !== undefined && rounds.days[0].from.slice(11, 16) !== dayStarts
  const mayHaveEarlier = !fromAdmission && (stayFrom === null || before > stayFrom)
  const [earlier, setEarlier] = useState<{ before: string; rounds: Rounds } | null>(null)
  const [earlierState, setEarlierState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const lists = useInOrder()
  /** The days before the two the chart holds, read once no chart write is on its way, and again after each write. */
  const readEarlier = useCallback(
    async (until: string) => {
      setEarlierState('loading')
      try {
        await quiet()
        await lists.read(
          () => api.get<Rounds>(`${url}/rounds`, { params: { to: addDays(until, -1) }, ...shownOnScreen }),
          (res) => setEarlier({ before: until, rounds: res.data }),
        )
        setEarlierState('idle')
      } catch {
        setEarlierState('failed')
      }
    },
    [url, quiet, lists],
  )
  /** After a write of this part: the earlier days shown are read again, since a late entry or a removal may be among them. */
  const afterWrite = () => {
    if (earlier) void readEarlier(earlier.before)
  }
  // At 8 AM the chart's two days move on by one: the day they let go of is read with the earlier ones, never left out.
  // A read that failed is sent again only from "try again", never by itself: on a lost connection it would go on and on.
  useEffect(() => {
    if (!earlier || earlier.before >= before || earlierState !== 'idle') return
    const timer = window.setTimeout(() => void readEarlier(before), 0)
    return () => window.clearTimeout(timer)
  }, [earlier, before, earlierState, readEarlier])

  // ---- Writes ----
  const record = async (confirm: boolean) => {
    if (saving) return
    const problems: Record<string, string> = { ...roundProblems(draft, { io: true, pain: true }) }
    const timeWrong = timeProblem(time)
    if (timeWrong) problems.recorded_at = timeWrong
    if (isBlank(draft) && Object.keys(problems).length === 0) problems.readings = 'Enter at least one reading, a pain score, or an amount in or out.'
    if (Object.keys(problems).length > 0) return setErrors(problems)
    // "Yes, record this round too" sends again the very body the server asked about, time and note included.
    const again = confirm ? repeat : null
    const body: RoundBody = again ? { ...again.body, confirm_repeat: true } : { ...roundBody(draft) }
    if (!again) {
      const when = timeOf(time)
      if (when) body.recorded_at = when
      if (note.trim()) body.notes = note.trim()
    }
    const sent = await once(() => {
      setErrors({})
      setLost(false)
      setDone('')
      return send(() => api.post<BedsideChart>(`${url}/round`, body))
    })
    if (!sent) return
    if (sent.ok) {
      setDraft(blankRound(offeredScale(sent.chart.vitals, sent.chart.pain_scale_for_age)))
      setTime({ now: true })
      setNote('')
      setRepeat(null)
      setReady(false)
      setDone('Round recorded.')
      afterWrite()
      return
    }
    // No answer at all: it may or may not be in. The chart is read again; the form keeps every figure.
    if (sent.status === null || sent.status >= 500) {
      setLost(true)
      return setErrors({ _: sent.errors._ ?? 'No reply came back from the server.' })
    }
    if (sent.errors.confirm_repeat && !confirm) {
      setReady(false)
      return setRepeat({ words: sent.errors.confirm_repeat, body: { ...body } })
    }
    setRepeat(null)
    setErrors(sent.errors)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void record(false)
  }

  /** Takes back one's own round entered by mistake today: the row's own entries, all of them or none. */
  const removeRow = async (entries: RoundRemoval, question: { title: string; sub: string; yes: string }) => {
    if (!(await ask({ ...question, body: 'Only for an entry made by mistake. Everything recorded in it goes.', no: 'Keep it', danger: true }))) return
    const sent = await removeOnce(() => {
      setRemoveError('')
      return send(() => api.delete<BedsideChart>(`${url}/rounds`, { data: entries }))
    })
    if (!sent) return
    if (!sent.ok) setRemoveError(sent.errors.entry ?? Object.values(sent.errors)[0] ?? 'Could not remove it.')
    afterWrite()
  }

  // A finished bottle a day's intake leaves out, opened on its own step of the IV fluids' window: Add to intake.
  const [adding, setAdding] = useState<NotCounted | null>(null)
  /**
   * What a day's line offers for a bottle finished and not added to the intake: for a login that charts, its own
   * "Add to intake" step, here; for one that does not, where the bottle is shown. Nothing for the other lines.
   */
  const addOf = (n: NotCounted) =>
    n.why === 'not_added' && (
      <>
        {' '}
        {canChart ? (
          <button type="button" className="link" onClick={() => setAdding(n)}>
            Add to intake…
          </button>
        ) : (
          <Link to="?tab=charts&part=iv">See it on IV fluids</Link>
        )}
      </>
    )

  // ---- What is shown ----
  const shownDays: TprDay[] = [...(earlier ? earlier.rounds.days.filter((d) => d.date < earlier.before && d.date < before) : []), ...(rounds?.days ?? [])]
  const newestFirst = [...shownDays].reverse()
  const tprIds = new Set(shownDays.flatMap((d) => d.rows.map((r) => r.vital_id)).filter((id): id is number => id !== null))
  const pains: PainRow[] = [...(earlier ? earlier.rounds.pain.filter((p) => !(rounds?.pain ?? []).some((q) => q.vital_id === p.vital_id)) : []), ...(rounds?.pain ?? [])].filter((p) => !tprIds.has(p.vital_id)).reverse()
  const rows = shownDays.flatMap((d) => d.rows)
  const tiles = latestTiles(chart.vitals, rows, marks)
  const fluidDays = dayTiles(chart.fluid_days, rounds, chart.now).slice(0, 4)
  const spotCheck = spotCheckWords(draft)
  const closes = write ? closesDayAt(nowMs, dayStarts) : null
  const [listBox, cards] = useListCards()
  const footErrors = Object.keys(errors)
    .filter((key) => !AT_A_BOX.test(key))
    .map((key) => errors[key])

  return (
    <section className="chart-part round-part" aria-label="TPR and intake / output">
      {staleAt !== null && rounds !== null && staleAt === rounds.now && (
        <p className="notice warn">Not updated since {clock(rounds.now)}: check the table before recording. The connection may be down.</p>
      )}

      {tiles.some((t) => t.value !== null) && (
        <div className="obs-latest" aria-label="Latest readings">
          {tiles.map((t) => (
            <div key={t.key} className={t.value === null ? 'none' : ''}>
              <span>{t.label}</span>
              <strong className={t.out ? 'due' : ''}>
                {t.value ?? '—'}
                {t.value !== null && <small> {t.unit}</small>}
              </strong>
              <small className="muted">{t.at ? at(t.at, today) : 'Not recorded'}</small>
            </div>
          ))}
        </div>
      )}

      {write && (
        <form className="round-form" onSubmit={submit} noValidate>
          <h3 ref={form}>Record a round</h3>
          <RoundTime
            value={time}
            onChange={(next) => {
              changed()
              setTime(next)
            }}
            error={errors.recorded_at}
            closesDayAt={closes}
          />
          <RoundFields value={draft} onChange={edit} errors={errors} show={{ io: true, pain: true }} painScale={scaleNow} disabled={saving} />
          <label className="round-note">
            <span className="field-label">Note</span>
            <input
              maxLength={255}
              value={note}
              disabled={saving}
              onChange={(e) => {
                changed()
                setNote(e.target.value)
              }}
            />
          </label>
          <div className="round-foot">
            {repeat && (
              <div className="round-repeat" role="alert">
                <p>{repeat.words}</p>
                <button type="button" className="btn ghost" disabled={!ready || saving} onClick={() => void record(true)}>
                  {saving ? 'Saving…' : 'Yes, record this round too'}
                </button>
              </div>
            )}
            {lost && <p className="form-error">No reply came back, so this round may or may not be in: check the table before recording it again.</p>}
            {!lost && footErrors.length > 0 && (
              <p className="form-error" role="alert">
                {footErrors.join(' ')}
              </p>
            )}
            {done && <p className="notice">{done}</p>}
            <p className="round-saves muted small">{roundSummary(draft)}</p>
            {spotCheck && <p className="round-spot small">{spotCheck}</p>}
            <button className="btn primary round-record" disabled={saving}>
              {saving ? 'Saving…' : 'Record'}
            </button>
          </div>
        </form>
      )}

      {fluidDays.length > 0 && (
        <div ref={table} className="tiles small gap-bottom round-tiles">
          {fluidDays.map((d, i) => (
            <div key={dayKey(d)} className="tile">
              <span>{tileLabel(d, nowMs, dayStarts, i === 0 && open && d.to !== undefined && isLastDay({ whole: d.whole ?? false, to: d.to }, true, dayStarts))}</span>
              <strong>{balanceWords(d.balance)}</strong>
              <small className="muted">
                In {d.in.toLocaleString('en-IN')} · Out {d.out.toLocaleString('en-IN')}
              </small>
              {(d.not_counted ?? []).map((n) => (
                <small key={`${n.dose_id}-${n.why}`} className="round-left-out">
                  Not in this total: {notCountedWords(n, d.date)}
                  {addOf(n)}
                </small>
              ))}
            </div>
          ))}
        </div>
      )}

      {removeError && (
        <p className="form-error" role="alert">
          {removeError}
        </p>
      )}
      <div ref={fluidDays.length > 0 ? undefined : table} className="round-rounds">
      <div ref={listBox} className={`table-wrap round-list ${cards ? 'as-cards' : ''}`}>
        <table className="compact round-table">
          <thead>
            <tr>
              <th>Time</th>
              <th className="num">BP</th>
              <th className="num">Pulse</th>
              <th className="num">Resp</th>
              <th className="num">Temp °F</th>
              <th className="num">SpO₂ %</th>
              <th className="num">IV ml</th>
              <th className="num">Oral / RT ml</th>
              <th className="num">Total in ml</th>
              <th className="num">Urine ml</th>
              <th className="num">Other output ml</th>
              <th className="num">Pain</th>
              <th>Note</th>
              <th>By</th>
              <th />
            </tr>
          </thead>
          {newestFirst.map((day, index) => (
            <tbody key={dayKey(day)}>
              <tr className="round-band round-day">
                <th colSpan={15} scope="colgroup">
                  {dayTitle(day, dayStarts, index === 0 ? { open } : null)}
                </th>
              </tr>
              {day.rows.map((row) => (
                <RoundRow key={`${row.vital_id ?? 'f'}-${row.fluids[0]?.id ?? 0}`} row={row} day={day} cards={cards} marks={marks} chart={chart} write={write} removing={removing} onRemove={removeRow} />
              ))}
              {day.rows.length === 0 && (
                <tr className="empty">
                  <td colSpan={15}>No rounds recorded this day.</td>
                </tr>
              )}
              <tr className="round-band round-total">
                <td colSpan={15}>
                  <strong>{totalLine(day, day.whole ? '24-hour total' : isLastDay(day, index === 0, dayStarts) ? (open ? 'Total so far' : 'Total to the discharge') : 'Total')}</strong>
                  {day.not_counted.map((n) => (
                    <small key={`${n.dose_id}-${n.why}`} className="block round-left-out">
                      Not in this total: {notCountedWords(n, day.date)}
                      {addOf(n)}
                    </small>
                  ))}
                  {typedIvWhileBottleRan(day, chart.orders) && (
                    <small className="block round-left-out">IV fluid was typed by hand on a day a bottle ran: if it was that bottle, added to the intake as well, it counts twice. Check the IV fluids part.</small>
                  )}
                </td>
              </tr>
            </tbody>
          ))}
          {newestFirst.length === 0 && (
            <tbody>
              <tr className="empty">
                <td colSpan={15}>{rounds === null ? 'The rounds could not be worked out just now. Look again in a moment.' : 'No rounds recorded yet.'}</td>
              </tr>
            </tbody>
          )}
        </table>
      </div>
      </div>
      {rounds !== null && earlier === null && mayHaveEarlier && (
        <p className="round-earlier">
          <button type="button" className="btn ghost" disabled={earlierState === 'loading'} onClick={() => void readEarlier(before)}>
            {earlierState === 'loading' ? 'Loading earlier days…' : `Show the days before ${shortDate(before)}`}
          </button>
        </p>
      )}
      {earlierState === 'failed' && (
        <p className="form-error" role="alert">
          The earlier days could not be loaded. Check the internet connection, then{' '}
          <button type="button" className="link" onClick={() => void readEarlier(earlier?.before ?? before)}>
            try again
          </button>
          .
        </p>
      )}

      {pains.length > 0 && (
        <section className="round-pains" aria-label="Pain scores taken on their own">
          <h3>Pain scores taken on their own</h3>
          <ul>
            {pains.map((p) => (
              <li key={p.vital_id}>
                <span className="grow">
                  {at(p.at, today)} · <strong>{painWords(p.scale, p.score)}</strong>
                  {p.scale === null ? ' (scale not said)' : ''} · {p.by?.name ?? '—'}
                </span>
                {write && p.removable && (
                  <button type="button" className="link danger" disabled={removing} onClick={() => void removeRow({ vital_id: p.vital_id, fluid_ids: [] }, { title: 'Remove this pain score?', sub: `${at(p.at, today)} · ${painWords(p.scale, p.score)}`, yes: 'Remove the pain score' })}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <ObservationGraphs readings={chart.vitals} withPain />
      <p className="muted small">{legendFor(ageYears)}</p>

      {adding && (
        <DoseWindow
          key={`${adding.order_id}-${adding.dose_id}`}
          target={{ kind: 'start', orderId: adding.order_id }}
          bottle={{ doseId: adding.dose_id, step: 'intake' }}
          mar={chart.mar ?? null}
          chart={chart}
          nowMs={nowMs}
          write={write}
          canChart={canChart}
          url={url}
          send={send}
          onClose={(wrote) => {
            setAdding(null)
            // The write answers with the chart and its last two days; the earlier days shown are read again.
            if (wrote) afterWrite()
          }}
        />
      )}
    </section>
  )
}

type RowProps = {
  row: TprRow
  day: TprDay
  cards: boolean
  marks: ReturnType<typeof marksFor>
  chart: BedsideChart
  write: boolean
  removing: boolean
  onRemove: (entries: RoundRemoval, question: { title: string; sub: string; yes: string }) => void
}

/** One round of the chart: the booklet's columns on a computer; at most four lines as a card on a phone. */
function RoundRow({ row, day, cards, marks, chart, write, removing, onRemove }: RowProps) {
  const time = `${shortDate(row.at)} ${clock(row.at)}`
  const marksOn = [row.late ? enteredWords(row) : null, row.after_discharge ? 'after the discharge time' : null].filter(Boolean).join(' · ')
  const notes = rowNotes(row, chart.orders, day.date)
  const remove = write && row.removable && (
    <button
      type="button"
      className="link danger round-remove"
      disabled={removing}
      onClick={() =>
        onRemove(
          { vital_id: row.vital_id, fluid_ids: row.fluids.map((f) => f.id) },
          { title: 'Remove this round?', sub: `${time} · ${[readingParts(row, marks).map((p) => p.text).join(' · '), inOutWords(row)].filter(Boolean).join(' · ')}`, yes: 'Remove the round' },
        )
      }
    >
      Remove
    </button>
  )

  if (cards) {
    const parts = readingParts(row, marks)
    const io = inOutWords(row)
    // A card: when, by whom and any late mark on its first line; the readings; intake and output; the note.
    return (
      <tr className="static round-card">
        <td className="round-when">
          <strong>{time}</strong> · {byWords(row)}
          {marksOn && <span className="muted"> · {marksOn}</span>}
        </td>
        <td className="round-act">{remove}</td>
        {parts.length > 0 && (
          <td className="round-readings">
            {parts.map((p, i) => (
              <span key={p.text} className={p.out ? 'due' : ''}>
                {i > 0 ? ' · ' : ''}
                {p.text}
              </span>
            ))}
          </td>
        )}
        {io && <td className="round-inout">{io}</td>}
        {notes && <td className="round-notes fit-wrap">{notes}</td>}
      </tr>
    )
  }

  const total = totalIn(row)
  const cell = (column: 'iv' | 'oral_rt' | 'output' | 'others') => cellWords(row, column)
  const other = row.fluids.filter((f) => f.column === null)
  return (
    <tr className="static">
      <td>
        {time}
        {marksOn && <small className="block muted">{marksOn}</small>}
      </td>
      <td className={`num ${row.bp !== null && isOut(marks, 'bp_systolic', Number(row.bp.split('/')[0])) ? 'due' : ''}`}>{row.bp ?? ''}</td>
      <td className={`num ${isOut(marks, 'pulse', row.pulse) ? 'due' : ''}`}>{row.pulse ?? ''}</td>
      <td className="num">{row.resp_rate ?? ''}</td>
      <td className={`num ${isOut(marks, 'temperature_f', row.temperature_f) ? 'due' : ''}`}>{row.temperature_f ?? ''}</td>
      <td className={`num ${isOut(marks, 'spo2', row.spo2) ? 'due' : ''}`}>{row.spo2 ?? ''}</td>
      <td className="num">{cell('iv')}</td>
      <td className="num">{cell('oral_rt')}</td>
      <td className="num" title={total.other ? 'Includes other intake' : undefined}>
        {total.ml === null ? '' : `${total.ml.toLocaleString('en-IN')}${total.other ? '*' : ''}`}
      </td>
      <td className="num">{cell('output')}</td>
      <td className="num">{[cell('others'), ...other.filter((f) => f.direction === 'out').map(amountWords)].filter(Boolean).join(' + ')}</td>
      <td className="num">{row.pain ? painWords(row.pain.scale, row.pain.score) : ''}</td>
      <td className="fit-wrap">
        {other.some((f) => f.direction === 'in') && <small className="block">* other intake: {other.filter((f) => f.direction === 'in').map(amountWords).join(', ')}</small>}
        {notes}
      </td>
      <td>{byWords(row)}</td>
      <td className="num">{remove}</td>
    </tr>
  )
}
