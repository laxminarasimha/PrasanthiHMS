import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { toParticulars, type Particulars } from '../patientDetails'
import { PatientParticulars } from './PatientParticulars'

/** The particulars as a form holds them: a grid, with the state kept here. */
function Harness({ start = {}, errors = {}, prefix }: { start?: Partial<Particulars>; errors?: Record<string, string>; prefix?: string }) {
  const [value, setValue] = useState<Particulars>({ ...toParticulars({}), ...start })
  return (
    <div className="grid">
      <PatientParticulars value={value} onChange={(key, v) => setValue((p) => ({ ...p, [key]: v }))} errors={errors} prefix={prefix} />
      <output>{JSON.stringify(value)}</output>
    </div>
  )
}
const held = () => JSON.parse(screen.getByRole('status').textContent ?? '{}') as Particulars

afterEach(cleanup)

describe('the patient particulars', () => {
  it('names the box after the relation chosen: the father, the husband, or plain care of', () => {
    render(<Harness />)
    expect(screen.getByLabelText('Care of (C/O)')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'S/o' }))
    expect(screen.getByRole('button', { name: 'S/o' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText('Father’s name')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'W/o' }))
    expect(screen.getByLabelText('Husband’s name')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'D/o' }))
    expect(screen.getByLabelText('Father’s name')).toBeTruthy()

    // Tapped again, the choice is cleared and the box is plain care of once more.
    fireEvent.click(screen.getByRole('button', { name: 'D/o' }))
    expect(screen.getByLabelText('Care of (C/O)')).toBeTruthy()
    expect(held().care_of_relation).toBe('')

    fireEvent.click(screen.getByRole('button', { name: 'C/o' }))
    expect(screen.getByLabelText('Care of (C/O)')).toBeTruthy()
  })

  it('fills in nothing by itself, and a click on a label chooses no chip', () => {
    render(<Harness />)
    fireEvent.click(screen.getByText('Marital status'))
    fireEvent.click(screen.getByText('Father, husband or care of'))
    expect(held()).toEqual(toParticulars({}))
    // Nationality is only suggested, never written in.
    expect((screen.getByLabelText('Nationality') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Nationality') as HTMLInputElement).placeholder).toBe('e.g. Indian')
  })

  it('keeps what is typed and chosen, and shows the server’s messages under their boxes', () => {
    render(<Harness start={{ care_of_relation: 'W/o' }} errors={{ 'patient.care_of': 'Write the name that goes with W/o, or clear W/o.', 'patient.marital_status': 'Choose single, married, divorced or widowed.' }} prefix="patient." />)
    expect(screen.getByText('Write the name that goes with W/o, or clear W/o.')).toBeTruthy()
    expect(screen.getByText('Choose single, married, divorced or widowed.')).toBeTruthy()

    // The message is part of the box's label, after its name.
    fireEvent.change(screen.getByLabelText(/^Husband’s name/), { target: { value: 'Sample Husband' } })
    fireEvent.click(screen.getByRole('button', { name: 'Married' }))
    fireEvent.change(screen.getByLabelText('Mother’s name'), { target: { value: 'Sample Mother' } })
    fireEvent.change(screen.getByLabelText('Religion'), { target: { value: 'Sample Faith' } })
    expect(held()).toEqual({ ...toParticulars({}), care_of_relation: 'W/o', care_of: 'Sample Husband', marital_status: 'Married', mother_name: 'Sample Mother', religion: 'Sample Faith' })
  })
})
