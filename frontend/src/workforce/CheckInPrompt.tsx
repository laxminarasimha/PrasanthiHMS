import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '../auth'
import { clock } from '../format'
import { LONG_DUTY_HOURS, checkInDue, checkOutDue, loadMyToday, punchMyToday, putCheckInAway, useCheckInPutAway, useMyToday } from './myToday'

// The reminder to check out, put away for this duty, as "person:duty": it does not come again while the tab is open.
const OUT_ASKED = 'hms_check_out_asked'

const greeting = () => {
  const hour = new Date().getHours()
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
}
/** "Asha" from "Dr. Asha Sample": the name a person is greeted by. */
const firstName = (name: string) => name.replace(/^(dr|mr|mrs|ms)\.?\s+/i, '').split(/\s+/)[0] ?? name

/**
 * The call-out on opening the app. Someone who has not checked in today is asked to, before anything else, with one
 * large button that marks them as in the hospital. "Not now" puts it away until the app is opened again; the check-in
 * clock in the top bar stays, on every screen. It is shown only where the hospital lets staff mark their own attendance
 * and the login belongs to a member of staff, and never to someone already in or whose day is done. Whether it was put
 * away is kept with today's attendance, so what waits for it hears at once. Someone still checked in after a long duty
 * is reminded here, once, to check out.
 */
export function CheckInPrompt() {
  const { user } = useAuth()
  const mine = useMyToday()
  const putAwayToday = useCheckInPutAway(user?.id)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  // Just checked in from here: the window says so for a moment before it goes.
  const [justIn, setJustIn] = useState(false)

  // It stays up while the check-in is on its way and for the moment it says "you are checked in": the answer arrives
  // before this window hears of it, and must not close it in between.
  const asksIn = checkInDue(mine) && !putAwayToday
  // The other end of the day: someone in for a long duty is reminded once that they are still checked in.
  const [now, setNow] = useState(() => Date.now())
  const outKey = user && mine?.open ? `${user.id}:${mine.open.id}` : ''
  const [outAsked, setOutAsked] = useState(() => {
    try {
      return sessionStorage.getItem(OUT_ASKED) ?? ''
    } catch {
      return ''
    }
  })
  const [justOut, setJustOut] = useState(false)
  const stillIn = Boolean(mine?.open)
  useEffect(() => {
    if (!stillIn) return
    const timer = window.setInterval(() => setNow(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [stillIn])
  const asksOut = !asksIn && !justIn && checkOutDue(mine, now) && outAsked !== outKey
  const showing = Boolean(user) && (justIn || justOut || busy || asksIn || asksOut)

  const putAway = () => {
    if (asksOut) {
      setOutAsked(outKey)
      try {
        sessionStorage.setItem(OUT_ASKED, outKey)
      } catch {
        // Without storage it is put away until the page is loaded again.
      }
    } else if (user) putCheckInAway(user.id, mine?.regular === false)
    setFailed('')
  }
  useEffect(() => {
    if (!showing) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && !busy && putAway()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  useEffect(() => {
    if (!justIn && !justOut) return
    const timer = window.setTimeout(() => {
      setJustIn(false)
      setJustOut(false)
    }, 2200)
    return () => window.clearTimeout(timer)
  }, [justIn, justOut])

  if (!showing || !user) return null

  const checkIn = async () => {
    setBusy(true)
    setFailed('')
    const wrong = await punchMyToday(user.id)
    if (!wrong) {
      putAway()
      setJustIn(true)
    }
    setFailed(wrong)
    setBusy(false)
  }
  const checkOut = async () => {
    setBusy(true)
    setFailed('')
    const wrong = await punchMyToday(user.id)
    if (!wrong) setJustOut(true)
    setFailed(wrong)
    setBusy(false)
  }
  const away = mine?.here === false
  const closable = !busy && !justIn && !justOut

  return createPortal(
    <div className="modal-back check-in-back" onMouseDown={(e) => e.target === e.currentTarget && closable && putAway()}>
      <div className="modal popup slim check-in-prompt" role="dialog" aria-modal="true" aria-labelledby="check-in-title">
        {justOut ? (
          <>
            <span className="check-in-mark done" aria-hidden="true">
              ✓
            </span>
            <h2 id="check-in-title">You are checked out</h2>
            <p>Your duty for today is recorded.</p>
          </>
        ) : asksOut ? (
          <>
            <span className="check-in-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2" />
              </svg>
            </span>
            <h2 id="check-in-title">Still in the hospital?</h2>
            <p>
              You checked in at {clock(mine?.open?.check_in ?? '')}, more than {LONG_DUTY_HOURS} hours ago. Check out when you leave.
            </p>
            {away ? (
              <p className="punch-away">Connect your phone to the hospital Wi-Fi to check out. It does not work on mobile data or from outside the hospital.</p>
            ) : (
              <button type="button" className="btn primary block" autoFocus disabled={busy} onClick={() => void checkOut()}>
                {busy ? 'Checking out…' : 'Check out now'}
              </button>
            )}
            {failed && <p className="form-error">{failed}</p>}
            <button type="button" className="link" disabled={busy} onClick={putAway}>
              Not yet, I am still working
            </button>
          </>
        ) : justIn ? (
          <>
            <span className="check-in-mark done" aria-hidden="true">
              ✓
            </span>
            <h2 id="check-in-title">You are checked in</h2>
            <p>Marked as in the hospital{mine?.open?.check_in ? ` at ${clock(mine.open.check_in)}` : ''}.</p>
          </>
        ) : (
          <>
            <span className="check-in-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2" />
              </svg>
            </span>
            <h2 id="check-in-title">
              {greeting()}, {firstName(user.name)}
            </h2>
            <p>You have not checked in yet today. Press the button to mark that you are in the hospital.</p>
            {away ? (
              <>
                <p className="punch-away">Connect your phone to the hospital Wi-Fi first. Check-in does not work on mobile data or from outside the hospital.</p>
                <button type="button" className="btn primary block" autoFocus onClick={() => void loadMyToday(user.id)}>
                  I am on the Wi-Fi now: try again
                </button>
              </>
            ) : (
              <button type="button" className="btn primary block" autoFocus disabled={busy} onClick={() => void checkIn()}>
                {busy ? 'Checking in…' : 'Check in now'}
              </button>
            )}
            {failed && <p className="form-error">{failed}</p>}
            <button type="button" className="link" disabled={busy} onClick={putAway}>
              Not now
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
