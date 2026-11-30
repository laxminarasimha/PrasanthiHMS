import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NavTab } from '../nav'
import { ModuleMenu } from './ModuleMenu'

afterEach(cleanup)

const tabs: NavTab[] = [
  { key: 'todo', label: 'To do', to: '/todo' },
  { key: 'front-desk', label: 'Front Desk', to: '/front-desk' },
  { key: 'lab', label: 'Lab', to: '/lab' },
]
const show = (pins: string[], onPins = vi.fn()) => {
  render(
    <MemoryRouter>
      <ModuleMenu tabs={tabs} current={tabs[1]} todoCount={3} pins={pins} onPins={onPins} />
    </MemoryRouter>,
  )
  return onPins
}

describe('the module button', () => {
  it('names the open module and keeps the others folded away until it is pressed', () => {
    show([])
    const button = screen.getByRole('button', { name: /Front Desk/ })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(button)
    const tiles = screen.getByRole('menu', { name: 'Modules' })
    // Only the modules this person may open, each going to its own screen; To do shows what is waiting.
    expect(within(tiles).getAllByRole('menuitem').map((t) => t.getAttribute('href'))).toEqual(['/todo', '/front-desk', '/lab'])
    expect(within(tiles).getByTitle('3 of your tasks are due today or late').textContent).toBe('3')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('pins a module to the top bar and takes it off again; To do has its own place and no pin', () => {
    const onPins = show(['lab'])
    fireEvent.click(screen.getByRole('button', { name: /Front Desk/ }))
    expect(screen.queryByRole('button', { name: /To do on the top bar/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Keep Front Desk on the top bar' }))
    expect(onPins).toHaveBeenLastCalledWith(['lab', 'front-desk'])
    const pinned = screen.getByRole('button', { name: 'Take Lab off the top bar' })
    expect(pinned.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(pinned)
    expect(onPins).toHaveBeenLastCalledWith([])
  })
})
