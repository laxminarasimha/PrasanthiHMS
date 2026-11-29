import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useCallback, useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { FreshnessNote } from './components/FreshnessNote'
import { useFreshness } from './freshness'

afterEach(cleanup)

/** Whether the next load works, and what it brings, as a test sets it. */
let works = true
let calls = 0

/** A day's list as the screens have it: loaded for the day chosen, again on Try again. */
function DayList() {
  const [day, setDay] = useState('2026-11-29')
  const [rows, setRows] = useState<string[] | null>(null)
  const fresh = useFreshness(day)
  const { track } = fresh
  const load = useCallback(() => {
    calls++
    void track((works ? Promise.resolve([`Patient seen on ${day}`]) : Promise.reject(new Error('No answer'))).then(setRows))
  }, [day, track])
  return (
    <>
      <button type="button" onClick={load}>
        Load
      </button>
      <button type="button" onClick={() => setDay('2026-11-30')}>
        Next day
      </button>
      <FreshnessNote fresh={fresh} what="the day's list" onRetry={load} />
      <ul className={fresh.showingOther ? 'stale' : ''} data-testid="rows">
        {(fresh.hideRows ? [] : (rows ?? [])).map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
    </>
  )
}
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

describe('a list that says how current it is', () => {
  it('keeps the list when an update fails, says when it is from, and drops the note once an update works', async () => {
    render(<DayList />)
    works = true
    await press('Load')
    expect(screen.getByText('Patient seen on 2026-11-29')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()

    works = false
    await press('Load')
    expect(screen.getByText('Patient seen on 2026-11-29')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toMatch(/Could not bring the day's list up to date\. It is shown as it was at /)

    works = true
    const before = calls
    await press('Try again')
    expect(calls).toBe(before + 1)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('never shows one day’s list under another day: dimmed while the new day loads, gone if it fails', async () => {
    render(<DayList />)
    works = true
    await press('Load')
    await press('Next day')
    expect(screen.getByTestId('rows').className).toBe('stale')
    expect(screen.getByText('Patient seen on 2026-11-29')).toBeTruthy()

    works = false
    await press('Load')
    expect(screen.queryByText('Patient seen on 2026-11-29')).toBeNull()
    expect(screen.getByRole('alert').textContent).toMatch(/The day's list could not be loaded\./)

    works = true
    await press('Try again')
    expect(screen.getByText('Patient seen on 2026-11-30')).toBeTruthy()
    expect(screen.getByTestId('rows').className).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
