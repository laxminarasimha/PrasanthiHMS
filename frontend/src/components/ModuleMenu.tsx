import { useEffect, useRef, useState } from 'react'
import { NavLink } from 'react-router-dom'
import type { NavTab } from '../nav'
import { NAV_ICONS } from '../navIcons'
import { MOST_PINS } from '../pins'
import { Icon } from './Icon'

type Props = {
  /** The modules this person may open, in menu order. */
  tabs: NavTab[]
  /** The module the screen shown belongs to, if any. */
  current: NavTab | undefined
  todoCount: number
  pins: string[]
  onPins: (next: string[]) => void
}

const drawn = (key: string | undefined) =>
  key && NAV_ICONS[key] ? (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={NAV_ICONS[key]} />
    </svg>
  ) : null

/**
 * Every module of the hospital behind one button, which names the module that is open. Pressed, it shows only the
 * modules this person may use, as tiles; most staff work in one or two, so the top bar is left to the open module's
 * own pages. A tile's pin keeps that module beside the button, for those who move between several.
 */
export function ModuleMenu({ tabs, current, todoCount, pins, onPins }: Props) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  const toggle = (key: string) => onPins(pins.includes(key) ? pins.filter((k) => k !== key) : [...pins, key])

  return (
    <div className="module-menu" ref={box}>
      <button type="button" className="module-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title="Every part of the hospital you work in">
        {drawn(current?.key)}
        <span>{current?.label ?? 'Menu'}</span>
        <Icon name="chevron" size={15} />
      </button>
      {open && (
        <div className="module-grid" role="menu" aria-label="Modules">
          {tabs.map((t) => {
            const pinned = pins.includes(t.key)
            return (
              <div key={t.key} className={`module-tile${t.key === current?.key ? ' here' : ''}`}>
                <NavLink role="menuitem" to={t.to} onClick={() => setOpen(false)}>
                  {drawn(t.key)}
                  <span>{t.label}</span>
                  {t.key === 'todo' && todoCount > 0 && (
                    <span className="nav-count" title={`${todoCount} of your tasks are due today or late`}>
                      {todoCount}
                    </span>
                  )}
                </NavLink>
                {/* To do has its own place on the bar already. */}
                {t.key !== 'todo' && (
                  <button
                    type="button"
                    className={`tile-pin${pinned ? ' on' : ''}`}
                    aria-pressed={pinned}
                    aria-label={pinned ? `Take ${t.label} off the top bar` : `Keep ${t.label} on the top bar`}
                    title={pinned ? 'Pinned beside the menu button: press to take it off' : 'Pin beside the menu button, for one press'}
                    onClick={() => toggle(t.key)}
                  >
                    <Icon name="pin" size={13} />
                  </button>
                )}
              </div>
            )
          })}
          <p className="module-hint">Pin up to {MOST_PINS} you move between most: they stay on the top bar.</p>
        </div>
      )}
    </div>
  )
}
