import { timeOf, type Freshness } from '../freshness'

/**
 * Over a list whose last load failed, in place of a list that looks current: either "Could not bring the lab's list
 * up to date. It is shown as it was at 10:42." (when the list on screen is for the choices made), or "The lab's list
 * could not be loaded." (when there is none to show). Either way with Try again, and gone by itself at the next load
 * that works. Nothing while the list is current.
 */
export function FreshnessNote({ fresh, what, onRetry }: { fresh: Freshness; what: string; onRetry: () => void }) {
  if (!fresh.failed) return null
  const kept = fresh.updatedAt !== null && !fresh.showingOther
  const again = (
    <button type="button" className="link" onClick={onRetry}>
      Try again
    </button>
  )
  if (kept) {
    return (
      <p className="stale-note" role="status">
        <strong>Could not bring {what} up to date.</strong> It is shown as it was at {timeOf(fresh.updatedAt!)}; check the internet connection. {again}
      </p>
    )
  }
  return (
    <p className="form-error" role="alert">
      <strong>{what.charAt(0).toUpperCase() + what.slice(1)} could not be loaded.</strong> Check the internet connection. {again}
    </p>
  )
}
