import type { ReactNode } from 'react'
import { Popup } from './Popup'

type Props = {
  /**
   * "panel" beside a list the work is read from (all bills, the lab's day); "popup" over the page, where the work was
   * opened from a window and the person should stay in one (the front desk's bills of the day, the calendar).
   */
  as: 'panel' | 'popup'
  title: ReactNode
  sub?: ReactNode
  /** Buttons beside Close in the heading, such as Print. */
  actions?: ReactNode
  /** In a window: whether the keyboard starts in its first box or on the window itself, read from the top. */
  focus?: 'first' | 'window'
  onClose: () => void
  children: ReactNode
}

/** The frame around a longer piece of work, such as a bill: the same heading and contents, as a side panel or as a window. */
export function WorkFrame({ as, title, sub, actions, focus, onClose, children }: Props) {
  if (as === 'popup') {
    return (
      <Popup size="wide" title={title} sub={sub} actions={actions} focus={focus} onClose={onClose}>
        {children}
      </Popup>
    )
  }
  const close = (
    <button type="button" className="btn ghost" onClick={onClose}>
      Close
    </button>
  )
  return (
    <aside className="card panel wide">
      <div className="panel-head">
        <div>
          <h2>{title}</h2>
          {sub && <span className="muted">{sub}</span>}
        </div>
        {actions ? (
          <div className="row">
            {actions}
            {close}
          </div>
        ) : (
          close
        )}
      </div>
      {children}
    </aside>
  )
}
