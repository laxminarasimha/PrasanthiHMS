import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { LineRows } from './LineRows'

let text = ''
function Rows({ start, second }: { start: string; second?: boolean }) {
  const [value, setValue] = useState(start)
  const write = (next: string) => {
    text = next
    setValue(next)
  }
  return <LineRows label="Complaint" value={value} onChange={write} second={second ? { label: 'How long', placeholder: 'For how long' } : undefined} />
}
afterEach(cleanup)

describe('a part of the visit written as rows', () => {
  it('always has one empty row at the foot, which is not part of the text', () => {
    render(<Rows start="" />)
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('Complaint 1'), { target: { value: 'Fever' } })
    expect(text).toBe('Fever')
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Complaint 2'), { target: { value: 'Cough' } })
    expect(text).toBe('Fever\nCough')
    expect((screen.getByLabelText('Complaint 3') as HTMLInputElement).value).toBe('')
  })

  it('keeps a complaint and how long it has lasted as one line of the text', () => {
    render(<Rows start={'Fever × 3 days\nHeadache'} second />)
    expect((screen.getByLabelText('Complaint 1') as HTMLInputElement).value).toBe('Fever')
    expect((screen.getByLabelText('How long of complaint 1') as HTMLInputElement).value).toBe('3 days')
    fireEvent.change(screen.getByLabelText('How long of complaint 2'), { target: { value: '1 week' } })
    expect(text).toBe('Fever × 3 days\nHeadache × 1 week')
    fireEvent.change(screen.getByLabelText('How long of complaint 1'), { target: { value: '' } })
    expect(text).toBe('Fever\nHeadache × 1 week')
  })

  it('takes an emptied row away with Backspace, and never sends the form with Enter', () => {
    render(<Rows start={'Fever\n\nCough'} />)
    fireEvent.keyDown(screen.getByLabelText('Complaint 2'), { key: 'Backspace' })
    expect(text).toBe('Fever\nCough')
    expect(fireEvent.keyDown(screen.getByLabelText('Complaint 1'), { key: 'Enter' })).toBe(false)
  })
})
