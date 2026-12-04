import { useContext, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { InBar } from '../barSlot'
import { Icon, type IconName } from './Icon'

type Props = {
  /** The sign shown in the bar. `plus` is for the one thing a page adds. */
  icon: IconName
  /** What the tool does, in words: the button's text on a phone, its hint and its name for a screen reader in the bar. */
  label: string
  /** A longer hint, when the name alone does not say enough. */
  title?: string
  /** The page's main step (its add button): filled in the hospital's colour. */
  primary?: boolean
  onClick?: () => void
  /** A tool that opens another page. */
  to?: string
  disabled?: boolean
  className?: string
  /** Shown in place of the words where words are shown (a button that says "Preparing…" while it works). */
  children?: ReactNode
}

/**
 * A tool in a page's bar: the button that adds something, Export, Print. In the bar on a computer it is a small sign,
 * the same size on every screen, with its name in the hint; on a phone, and in a heading row that is not the bar, it
 * is a button with its words, as before. A page never draws its own icon button for these: it uses this.
 */
export function BarTool({ icon, label, title, primary = false, onClick, to, disabled, className = '', children }: Props) {
  const sign = useContext(InBar)
  const look = `btn ${primary ? 'primary' : 'ghost'}${sign ? ' bar-add' : ''}${className ? ` ${className}` : ''}`
  const inside = sign ? <Icon name={icon} size={18} /> : (children ?? (icon === 'plus' ? `+ ${label}` : label))
  const hint = sign ? (title ? `${label}: ${title}` : label) : title
  if (to !== undefined) {
    return (
      <Link className={look} to={to} aria-label={sign ? label : undefined} title={hint}>
        {inside}
      </Link>
    )
  }
  return (
    <button type="button" className={look} onClick={onClick} disabled={disabled} aria-label={sign ? label : undefined} title={hint}>
      {inside}
    </button>
  )
}
