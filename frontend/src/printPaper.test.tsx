import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAutoPrint } from './printPaper'

function Sheet({ ready }: { ready: boolean }) {
  useAutoPrint(ready)
  return <p>A bill, as it would print</p>
}

const print = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('print', print)
})
afterEach(() => {
  cleanup()
  print.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('a print page', () => {
  it('opens the print window by itself once everything has arrived, and only once', () => {
    window.history.replaceState(null, '', '/pharmacy/bills/7/print')
    const view = render(<Sheet ready={false} />)
    vi.advanceTimersByTime(1000)
    expect(print).not.toHaveBeenCalled()
    view.rerender(<Sheet ready />)
    vi.advanceTimersByTime(1000)
    view.rerender(<Sheet ready />)
    vi.advanceTimersByTime(1000)
    expect(print).toHaveBeenCalledTimes(1)
  })

  it('opened only to be looked at (?view=1) shows the sheet and waits for its Print button', () => {
    window.history.replaceState(null, '', '/pharmacy/bills/7/print?view=1')
    render(<Sheet ready />)
    vi.advanceTimersByTime(2000)
    expect(print).not.toHaveBeenCalled()
  })
})
