import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useTopSlot } from '../topSlot'

/** One entry on the strip: its name and the pages under it, each as [address, name]. */
export type TabGroup = [string, [string, string][]]

/**
 * A section's own menu, on one line under the top bar. A group with several pages opens as a short list; the group
 * you are in is marked and names the page you are on. A group with one page is a plain link.
 *
 * With a mouse, a press on a group's name goes to the group's main page (the owner, 2026-12-03: Manager to "To do
 * today", Billing to the billing screen, Purchases to the invoices), and the list under it opens as the pointer comes
 * over and stays while the pointer goes down into it: it closes a moment after the pointer has left both, not the
 * instant it crosses the gap between them. On a touch screen a tap opens the list, as there is no pointer to hover.
 */
export function GroupedTabs({ label, groups, exact = [], lead, home = {} }: { label: string; groups: TabGroup[]; /** Addresses that are a page of their own and also the start of others. */ exact?: string[]; lead?: ReactNode; /** A group's main page, where it is not the first of its list: { Billing: '/pharmacy' }. */ home?: Record<string, string> }) {
  const navigate = useNavigate()
  // The list closes a moment after the pointer leaves, so a slow or slanting move down to it does not lose it.
  const closing = useRef<number | undefined>(undefined)
  const comeOver = (group: string) => {
    window.clearTimeout(closing.current)
    setOpen(group)
  }
  const goAway = () => {
    window.clearTimeout(closing.current)
    closing.current = window.setTimeout(() => setOpen(null), 220)
  }
  useEffect(() => () => window.clearTimeout(closing.current), [])
  const { pathname } = useLocation()
  const [open, setOpen] = useState<string | null>(null)
  const bar = useRef<HTMLElement>(null)
  // With a mouse the lists open as the pointer passes; on a touch screen they open on a tap.
  const [hovers] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover)').matches)

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !bar.current?.contains(e.target as Node)) setOpen(null)
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  const on = (to: string) => (exact.includes(to) ? pathname === to : pathname === to || pathname.startsWith(to + '/'))

  // On a computer's screen the strip belongs in the top bar, beside the module's name (topSlot.ts).
  const slot = useTopSlot()
  const strip = (
    <nav className="subnav grouped no-print" ref={bar} aria-label={label}>
      {lead}
      {groups.map(([group, links]) => {
        if (links.length === 1) {
          return (
            <NavLink key={group} to={links[0][0]} end={exact.includes(links[0][0])}>
              {links[0][1]}
            </NavLink>
          )
        }
        const current = links.find(([to]) => on(to))
        const isOpen = open === group
        return (
          <div key={group} className="subnav-menu" onMouseEnter={() => hovers && comeOver(group)} onMouseLeave={() => hovers && goAway()}>
            <button
              type="button"
              className={current ? 'active' : ''}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              title={hovers ? `Opens ${(links.find(([to]) => to === home[group]) ?? links[0])[1]}` : undefined}
              onClick={() => {
                if (!hovers) return setOpen(isOpen ? null : group)
                // With a mouse the press goes to the group's main page; the other pages are in the list under it.
                window.clearTimeout(closing.current)
                setOpen(null)
                navigate((links.find(([to]) => to === home[group]) ?? links[0])[0])
              }}
            >
              {group}
              {current && current[1] !== group && <small> · {current[1]}</small>}
              <span className="caret" aria-hidden="true">
                ▾
              </span>
            </button>
            {isOpen && (
              <div className="subnav-drop" role="menu">
                {links.map(([to, name]) => (
                  <NavLink key={to} to={to} end={exact.includes(to)} role="menuitem" onClick={() => setOpen(null)}>
                    {name}
                  </NavLink>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </nav>
  )
  return slot ? createPortal(strip, slot) : strip
}
