import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useListCards } from './listCards'

/** How wide the list's room is, and how wide its table is drawn, as a test sets them. */
let room = 0
let tableWidth = 0
let resized: (() => void) | null = null

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.tagName === 'TABLE' ? tableWidth : room
    return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function List() {
  const [listBox, cards] = useListCards()
  return (
    <div ref={listBox} data-testid="list" className={`table-wrap ${cards ? 'as-cards' : 'sticky-head'}`}>
      <table>
        <tbody>
          <tr>
            <td>Sample Patient</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}
const shown = () => (screen.getByTestId('list').className.includes('as-cards') ? 'cards' : 'table')
const resize = (to: number, table = to) => {
  room = to
  tableWidth = table
  act(() => resized?.())
}

describe('a list shown as cards when narrow', () => {
  it('is cards in a narrow room from the first time it is drawn, and a table in a wide one', () => {
    room = 360
    tableWidth = 360
    render(<List />)
    expect(shown()).toBe('cards')
    resize(1200)
    expect(shown()).toBe('table')
  })

  it('becomes cards when its table would not fit, and a table again only once there is the room it needed', () => {
    room = 1200
    tableWidth = 1200
    render(<List />)
    expect(shown()).toBe('table')
    // Above the usual width, yet the table is drawn wider than its room: it would scroll sideways.
    resize(800, 850)
    expect(shown()).toBe('cards')
    resize(830)
    expect(shown()).toBe('cards')
    resize(860)
    expect(shown()).toBe('table')
  })
})
