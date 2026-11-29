import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { ChoiceChips } from './ChoiceChips'

const OPTIONS = [
  { value: 'Single', label: 'Single' },
  { value: 'Married', label: 'Married' },
]

/** The chips as a form holds them, with what was last chosen shown under them. */
function Harness({ start = '', allowClear }: { start?: string; allowClear?: boolean }) {
  const [value, setValue] = useState(start)
  return (
    <form onSubmit={(e) => e.preventDefault()}>
      <ChoiceChips label="Marital status" options={OPTIONS} value={value} onChange={setValue} allowClear={allowClear} error={value === '' ? 'Nothing chosen' : undefined} />
      <output>{value || 'none'}</output>
    </form>
  )
}
const chip = (name: string) => screen.getByRole('button', { name })
const pressed = (name: string) => chip(name).getAttribute('aria-pressed')

afterEach(cleanup)

describe('answer chips', () => {
  it('choose one answer, and a second tap on it clears it again', () => {
    render(<Harness />)
    expect(pressed('Single')).toBe('false')
    fireEvent.click(chip('Married'))
    expect(pressed('Married')).toBe('true')
    expect(chip('Married').className).toContain('on')
    expect(screen.getByRole('status').textContent).toBe('Married')

    fireEvent.click(chip('Single'))
    expect(pressed('Single')).toBe('true')
    expect(pressed('Married')).toBe('false')

    fireEvent.click(chip('Single'))
    expect(pressed('Single')).toBe('false')
    expect(screen.getByRole('status').textContent).toBe('none')
    expect(screen.getByText('Nothing chosen')).toBeTruthy()
  })

  it('keep an answer once given where it may only be changed, not taken back', () => {
    render(<Harness start="Single" allowClear={false} />)
    fireEvent.click(chip('Single'))
    expect(pressed('Single')).toBe('true')
    fireEvent.click(chip('Married'))
    expect(pressed('Married')).toBe('true')
  })

  it('press nothing when the label is clicked, and are buttons that never send the form', () => {
    render(<Harness />)
    fireEvent.click(screen.getByText('Marital status'))
    expect(pressed('Single')).toBe('false')
    expect(pressed('Married')).toBe('false')
    expect(chip('Single').getAttribute('type')).toBe('button')
    // The row is named by its label, and nothing here is a <label> that could pass a click on to a chip.
    expect(screen.getByRole('group', { name: 'Marital status' })).toBeTruthy()
    expect(document.querySelector('label')).toBeNull()
  })

  it('still show an answer saved earlier that is not among the choices', () => {
    render(<Harness start="Widow" />)
    expect(pressed('Widow')).toBe('true')
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Single', 'Married', 'Widow'])
  })
})
