import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { api, shownOnScreen } from '../../api'
import { useAuth } from '../../auth'
import { bedName, clock, fullName } from '../../format'
import { useNotice } from '../../notices'
import { useKeptInAddress } from '../../rangeInAddress'
import { clockOffset, roundClock, serverMs } from './chartClock'
import { serverDay } from './marGrid'
import type { Ward, WardBed } from './marTypes'
import type { WardForViewer } from './nursingTypes'
import { bedNow, groupsOf, handoverCount, handoverWords, tookFor, WARD_SHOWS, type BedNow, type WardShow } from './wardDue'

/** How often the ward is read again while it is in view. */
const LOOK_EVERY_MS = 2 * 60 * 1000

/** The strip's choices in words. */
const SHOW_WORDS: Record<WardShow, string> = { medicines: 'Medicines', vitals: 'Vitals', fall_risk: 'Fall risk', handover: 'Handover' }

/** A choice named in the address (`?show=vitals`, as a To do line sends it), if it is one. */
const shownIn = (value: string | null): WardShow | '' => (value && (WARD_SHOWS as readonly string[]).indexOf(value) !== -1 ? (value as WardShow) : '')

/**
 * The Ward view: every admitted patient's bed with what is due now (the medicines, and the nursing checks: vitals,
 * the handover, the fall risk), so a nurse sees the whole ward on one screen. One short request, read again every two
 * minutes while in view and whenever a STAT is written or a patient admitted. No money is shown or asked for here.
 *
 * A strip at the top shows only the beds with something of one kind (the medicines, the vitals, the fall risk, the
 * handover), each with its count; the choice is kept in the address, so Back from a case comes back to it, and To do's
 * lines open it. A card opens the place of its most pressing line, or of the kind chosen.
 */
export function IpdWard() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const [params] = useSearchParams()
  const [show, setShow] = useState<WardShow | ''>(() => shownIn(params.get('show')))
  useKeptInAddress({ show })
  const [ward, setWard] = useState<(Ward & WardForViewer) | null>(null)
  const [offset, setOffset] = useState(0)
  const [deviceNow, setDeviceNow] = useState(0)
  const [failed, setFailed] = useState<'denied' | 'lost' | null>(null)
  // Refused once, the ward is not asked again: the refusal makes the app read who is signed in afresh.
  const refused = useRef(false)

  const load = useCallback(() => {
    if (refused.current) return
    api
      // The Ward view says itself when it could not be brought up to date, so the app-wide notice leaves it out.
      .get<Ward & WardForViewer>('/ipd/ward', shownOnScreen)
      .then((res) => {
        // An answer this screen cannot read is not shown as an empty ward.
        if (!res.data || !Array.isArray(res.data.beds)) return
        setWard(res.data)
        setOffset(clockOffset(res.data.now, Date.now()))
        setFailed(null)
      })
      .catch((err: AxiosError) => {
        if (err.response?.status === 403) refused.current = true
        setFailed(err.response?.status === 403 ? 'denied' : 'lost')
      })
  }, [])

  useEffect(() => {
    load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load()
    }, LOOK_EVERY_MS)
    const shown = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', shown)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [load])
  useNotice(['stat', 'admitted'], load)

  // The device's clock moves the cards on between reads; what is due goes by the server's clock, never the phone's.
  useEffect(() => {
    const tick = () => setDeviceNow(Date.now())
    const first = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 15000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [])

  if (failed === 'denied') return <p className="muted">The Ward view is for those who write the bedside chart.</p>
  if (!ward)
    return failed === 'lost' ? (
      <p className="form-error">
        The ward could not be loaded. Check the internet connection, then{' '}
        <button type="button" className="link" onClick={load}>
          try again
        </button>
        .
      </p>
    ) : (
      <p className="loading">Loading the ward…</p>
    )

  const nowMs = deviceNow > 0 ? deviceNow + offset : serverMs(ward.now)
  const today = serverDay(nowMs)
  // The handovers this login took a note of, on any stay (one gone home since included), as the server reckons them for
  // To do; read from the cards only when the answer does not say.
  const viewer = { userId: user?.id, took: Array.isArray(ward.took) ? ward.took : tookFor(ward, user?.id) }
  const nows = new Map<number, BedNow>(ward.beds.map((bed) => [bed.admission_id, bedNow(bed, nowMs, today, viewer, show)]))
  const nowOf = (bed: WardBed) => nows.get(bed.admission_id) as BedNow
  const listedUnder = (s: WardShow) => ward.beds.filter((bed) => nowOf(bed).shows.indexOf(s) !== -1).length
  const handover = handoverCount(ward.beds)
  // The handover's choice while a handover's line is open, or while notes are still to be taken (until the next one opens).
  const choices = WARD_SHOWS.filter((s) => s !== 'handover' || handover !== null || listedUnder('handover') > 0 || show === 'handover')
  const groups = groupsOf(ward.beds)
    .map((group) => ({ ...group, shown: show ? group.beds.filter((bed) => nowOf(bed).shows.indexOf(show) !== -1) : group.beds }))
    .filter((group) => group.shown.length > 0)

  return (
    <div className="ward-view">
      {failed === 'lost' && <p className="notice warn">Not updated since {clock(ward.now)}. The connection may be down: check the chart before giving anything.</p>}
      {ward.beds.length === 0 && <p className="muted when-loaded">No patients are admitted right now.</p>}
      {ward.beds.length > 0 && (
        <div className="ward-show" role="group" aria-label="Which beds to show">
          <button type="button" className={`chip ${show === '' ? 'on' : ''}`} aria-pressed={show === ''} onClick={() => setShow('')}>
            All <span className="ward-show-count">{ward.beds.length}</span>
          </button>
          {choices.map((s) => (
            <button key={s} type="button" className={`chip ${show === s ? 'on' : ''}`} aria-pressed={show === s} onClick={() => setShow(s)}>
              {s === 'handover' && handover ? `Handover ${roundClock(handover.for.slice(11, 16))}` : s === 'handover' ? 'Handover notes to take' : SHOW_WORDS[s]}{' '}
              <span className="ward-show-count">{s === 'handover' && handover ? handoverWords(handover) : listedUnder(s)}</span>
            </button>
          ))}
        </div>
      )}
      {show && ward.beds.length > 0 && groups.length === 0 && <p className="muted when-loaded">No patient is listed under {SHOW_WORDS[show].toLowerCase()} now.</p>}
      {groups.map((group, i) => {
        const counted = handoverCount(group.beds)
        return (
          <section key={`${group.name}-${i}`} className="ward-group">
            <h3>
              {group.name}{' '}
              <small className="muted">
                {show ? `${group.shown.length} of ${group.beds.length}` : group.beds.length} admitted
                {counted ? ` · handover ${counted.written} of ${counted.asked} written` : ''}
              </small>
            </h3>
            <div className="ward-beds">
              {group.shown.map((bed) => {
                const now = nowOf(bed)
                const p = bed.patient
                const alerts = now.pills.filter((pill) => pill.kind === 'off')
                const nursingPills = now.pills.filter((pill) => pill.kind !== 'off')
                const anyPill = alerts.length > 0 || nursingPills.length > 0 || now.counts.stat > 0 || now.counts.overdue > 0 || now.counts.due > 0
                return (
                  <button key={bed.admission_id} type="button" className={`ward-bed ${now.urgent ? 'ward-urgent' : ''}`} onClick={() => navigate(now.to)} title={now.title}>
                    <span className="ward-bed-no">
                      {bed.bed ? bedName(bed.bed, false) : 'No bed'} <small>Day {now.day}</small>
                    </span>
                    <strong>{fullName(p)}</strong>
                    <small className="muted">
                      {bed.ipd_no}
                      {p.age_label ? ` · ${p.age_label}` : ''}
                      {p.gender ? ` / ${p.gender.charAt(0).toUpperCase()}` : ''}
                      {bed.doctor ? ` · ${bed.doctor.name}` : ''}
                    </small>
                    {p.allergies && <span className="pill off">Allergies: {p.allergies}</span>}
                    {anyPill && (
                      <span className="ward-pills">
                        {alerts.map((pill) => (
                          <span key={pill.text} className={`pill ${pill.kind}`}>
                            {pill.text}
                          </span>
                        ))}
                        {now.counts.stat > 0 && <span className="pill off">STAT {now.counts.stat}</span>}
                        {now.counts.overdue > 0 && <span className="pill status-arrived">Overdue {now.counts.overdue}</span>}
                        {now.counts.due > 0 && <span className="pill status-ongoing">Due {now.counts.due}</span>}
                        {nursingPills.map((pill) => (
                          <span key={pill.text} className={`pill ${pill.kind}`}>
                            {pill.text}
                          </span>
                        ))}
                      </span>
                    )}
                    {now.checks.map((text) => (
                      <span key={text} className="ward-line ward-line-urgent">
                        {text}
                      </span>
                    ))}
                    {now.shown.map((line, j) => (
                      <span key={`${line.kind}-${line.orderId}-${j}`} className={`ward-line ${line.urgent ? 'ward-line-urgent' : ''}`}>
                        {line.text}
                        {line.by && <small className="muted"> · ordered by {line.by}</small>}
                      </span>
                    ))}
                    {now.more > 0 && <span className="ward-line muted">and {now.more} more</span>}
                    {now.untimed.map((text, j) => (
                      <span key={`untimed-${j}`} className="ward-line muted">
                        {text}
                      </span>
                    ))}
                    {now.quiet && <span className="ward-line muted">{now.quiet}</span>}
                    {bed.to_confirm > 0 && (
                      <span className="ward-line muted">
                        {bed.to_confirm} telephone order{bed.to_confirm === 1 ? '' : 's'} not yet confirmed
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}
