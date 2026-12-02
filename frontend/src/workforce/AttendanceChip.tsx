import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useAuth } from '../auth'
import { Popup } from '../components/Popup'
import { clock, today } from '../format'
import { ask } from '../questions'
import { checkOutDue, punchMyToday, useMyToday } from './myToday'

/** "23 Nov" for a spell that began on another day, such as last night's duty. */
const shortDay = (dateTime: string) => new Date(`${dateTime.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

/**
 * A person's own attendance, as a small clock in the top bar on every screen: it says whether they are in, and opens a
 * small window with the one button to check in or out. It takes no room on any page (the owner, 2026-12-02: the card
 * that stood at the top of the first screen took too much, and was on that screen only). It marks attendance exactly
 * as "My record" does, and is shown only to someone whose login is joined to a staff record, in a hospital that lets
 * staff mark their own attendance.
 */
export function AttendanceChip() {
  const { pathname } = useLocation()
  const { user } = useAuth()
  const mine = useMyToday()
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const stillIn = Boolean(mine?.open)
  useEffect(() => {
    if (!stillIn) return
    const timer = window.setInterval(() => setNow(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [stillIn])

  if (!mine?.employee || !mine.self_check_in) return null
  const open = mine.open ?? null
  const done = mine.done ?? []
  const cameAt = open?.check_in ?? ''
  const long = checkOutDue(mine, now)
  const state = open ? (long ? 'long' : 'in') : done.length ? 'done' : 'out'
  const says = open ? `Checked in at ${clock(cameAt)}${long ? ': remember to check out' : ''}` : done.length ? 'Shift completed' : 'Not checked in'

  const punch = async () => {
    if (!user || (open && !(await ask({ title: 'Check out now?', body: `You checked in at ${clock(cameAt)}.`, yes: 'Check out' })))) return
    setBusy(true)
    const wrong = await punchMyToday(user.id)
    setFailed(wrong)
    setBusy(false)
    if (!wrong) setShown(false)
  }

  return (
    <>
      <button type="button" className={`top-clock ${state}`} aria-label={`My attendance: ${says}`} title={`My attendance: ${says}`} onClick={() => setShown(true)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2" />
        </svg>
        <span>{open ? clock(cameAt) : done.length ? 'Done' : 'Check in'}</span>
      </button>
      {shown && (
        <Popup
          size="slim"
          kind="my-attendance"
          title="My attendance today"
          onClose={() => setShown(false)}
          busy={busy}
          foot={
            <>
              {pathname !== '/workforce/me' && (
                <Link className="btn ghost" to="/workforce/me" onClick={() => setShown(false)}>
                  My attendance
                </Link>
              )}
              <button type="button" className={open || done.length ? 'btn' : 'btn primary'} disabled={busy || mine.here === false} onClick={() => void punch()}>
                {busy ? 'Saving…' : open ? 'Check out' : done.length ? 'Check in again' : 'Check in'}
              </button>
            </>
          }
        >
          <div className="punch-now">
            {open ? (
              <strong className="pill ok">
                Checked in at {clock(cameAt)}
                {cameAt.slice(0, 10) !== today() ? `, ${shortDay(cameAt)}` : ''}
              </strong>
            ) : done.length ? (
              <strong className="pill status-reviewed">Shift completed</strong>
            ) : (
              <strong className="pill status-arrived">Not checked in</strong>
            )}
            {!open && done.length > 0 && (
              <small className="muted">
                {clock(done[0].check_in ?? '')} to {clock(done[done.length - 1].check_out ?? '')}
              </small>
            )}
          </div>
          {mine.here === false && <p className="punch-away">Connect your phone to the hospital Wi-Fi to check {open ? 'out' : 'in'}. It does not work on mobile data or from outside the hospital.</p>}
          {mine.forgotten && (
            <p className="punch-away">
              Your check-out on {shortDay(mine.forgotten.check_in ?? mine.forgotten.work_date)} was not recorded. You can still check {open ? 'out' : 'in'} today; ask the office to put the earlier one right.
            </p>
          )}
          {failed && <div className="form-error">{failed}</div>}
        </Popup>
      )}
    </>
  )
}
