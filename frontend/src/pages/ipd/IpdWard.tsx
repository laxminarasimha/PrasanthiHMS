import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { api, shownOnScreen } from '../../api'
import { bedName, clock, fullName } from '../../format'
import { useNotice } from '../../notices'
import { clockOffset, serverMs } from './chartClock'
import { serverDay } from './marGrid'
import type { Ward } from './marTypes'
import { bedNow, wardGroups } from './wardDue'

/** How often the ward is read again while it is in view. */
const LOOK_EVERY_MS = 2 * 60 * 1000

/**
 * The Ward view: every admitted patient's bed with the medicines due now, overdue or written STAT, so a nurse sees the
 * whole ward on one screen. One short request, read again every two minutes while in view and whenever a STAT is
 * written or a patient admitted. No money is shown or asked for here. A card opens that patient's medicine chart.
 */
export function IpdWard() {
  const navigate = useNavigate()
  const [ward, setWard] = useState<Ward | null>(null)
  const [offset, setOffset] = useState(0)
  const [deviceNow, setDeviceNow] = useState(0)
  const [failed, setFailed] = useState<'denied' | 'lost' | null>(null)
  // Refused once, the ward is not asked again: the refusal makes the app read who is signed in afresh.
  const refused = useRef(false)

  const load = useCallback(() => {
    if (refused.current) return
    api
      // The Ward view says itself when it could not be brought up to date, so the app-wide notice leaves it out.
      .get<Ward>('/ipd/ward', shownOnScreen)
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

  return (
    <div className="ward-view">
      {failed === 'lost' && <p className="notice warn">Not updated since {clock(ward.now)}. The connection may be down: check the chart before giving anything.</p>}
      {ward.beds.length === 0 && <p className="muted when-loaded">No patients are admitted right now.</p>}
      {wardGroups(ward).map((group, i) => (
        <section key={`${group.name}-${i}`} className="ward-group">
          <h3>
            {group.name} <small className="muted">{group.beds.length} admitted</small>
          </h3>
          <div className="ward-beds">
            {group.beds.map((bed) => {
              const now = bedNow(bed, nowMs, today)
              const p = bed.patient
              return (
                <button
                  key={bed.admission_id}
                  type="button"
                  className={`ward-bed ${now.urgent ? 'ward-urgent' : ''}`}
                  onClick={() => navigate(`/ipd/${bed.admission_id}?tab=charts&part=medicines`)}
                  title={`Open the medicine chart of ${bed.ipd_no}`}
                >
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
                  {(now.counts.stat > 0 || now.counts.overdue > 0 || now.counts.due > 0) && (
                    <span className="ward-pills">
                      {now.counts.stat > 0 && <span className="pill off">STAT {now.counts.stat}</span>}
                      {now.counts.overdue > 0 && <span className="pill status-arrived">Overdue {now.counts.overdue}</span>}
                      {now.counts.due > 0 && <span className="pill status-ongoing">Due {now.counts.due}</span>}
                    </span>
                  )}
                  {bed.failed && <span className="ward-line ward-line-urgent">The medicines could not be worked out: open the chart and check by hand.</span>}
                  {now.shown.map((line, j) => (
                    <span key={`${line.orderId}-${j}`} className={`ward-line ${line.urgent ? 'ward-line-urgent' : ''}`}>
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
      ))}
    </div>
  )
}
