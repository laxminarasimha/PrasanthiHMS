import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ask, askText, tell } from '../questions'
import { AskHost } from './AskHost'
import { Popup } from './Popup'

// A test that stops half-way must not leave its question open: the next test's question would wait behind it.
afterEach(() => {
  const back = screen.queryAllByRole('button').find((b) => ['Go back', 'OK', 'Keep it'].indexOf(b.textContent ?? '') >= 0)
  if (back) fireEvent.click(back)
  cleanup()
})

const button = (name: string) => screen.getByRole('button', { name })

describe('the app’s own question box', () => {
  it('asks in the app, not in the browser’s grey box, and answers with the button chosen', async () => {
    const browser = vi.spyOn(window, 'confirm')
    render(
      <>
        <button type="button">Cancel bill</button>
        <AskHost />
      </>,
    )
    // The person presses the page's own button, which asks first.
    button('Cancel bill').focus()
    let answer = ask({ title: 'Cancel bill B00012?', sub: 'Ramesh · ₹580', body: 'Its charges stay on the case.', yes: 'Cancel the bill', danger: true })
    await screen.findByText('Cancel bill B00012?')
    expect(screen.getByText('Ramesh · ₹580')).toBeTruthy()
    expect(screen.getByText('Its charges stay on the case.')).toBeTruthy()
    // The step that takes something away is red, and the keyboard starts on the button that goes back, so a key
    // pressed without reading changes nothing. It is read out as a warning, with what it does.
    expect(button('Cancel the bill').className).toContain('danger')
    expect(screen.getByRole('alertdialog').getAttribute('aria-describedby')).toBe(screen.getByText('Its charges stay on the case.').id)
    // The keyboard moves once the window is up, a moment after it is drawn.
    await waitFor(() => expect(document.activeElement).toBe(button('Go back')))
    fireEvent.click(button('Cancel the bill'))
    expect(await answer).toBe(true)
    expect(screen.queryByText('Cancel bill B00012?')).toBeNull()
    // The keyboard goes back to the button that asked.
    await waitFor(() => expect(document.activeElement).toBe(button('Cancel bill')))

    // A step that takes nothing away starts on the button that goes ahead, and is an ordinary window.
    answer = ask({ title: 'Check out now?', yes: 'Check out' })
    await screen.findByText('Check out now?')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(button('Check out')))
    fireEvent.click(button('Go back'))
    expect(await answer).toBe(false)
    expect(browser).not.toHaveBeenCalled()
  })

  it('goes back, not ahead, when Enter is pressed on a warning without reading it', async () => {
    render(<AskHost />)
    const answer = ask({ title: 'Remove this charge from bill B00012?', yes: 'Remove charge', no: 'Keep it', danger: true })
    await screen.findByText('Remove this charge from bill B00012?')
    await waitFor(() => expect(document.activeElement).toBe(button('Keep it')))
    // Enter on a focused button presses that button.
    fireEvent.click(document.activeElement!)
    expect(await answer).toBe(false)
  })

  it('closes only itself on Escape: a pop-up it was asked from stays open', async () => {
    const closeBehind = vi.fn()
    render(
      <>
        <Popup title="Payments to Dr Rao" onClose={closeBehind}>
          <p>The month's payments</p>
        </Popup>
        <AskHost />
      </>,
    )
    const answer = ask({ title: 'Cancel this payment?', yes: 'Cancel the payment', danger: true })
    await screen.findByText('Cancel this payment?')
    await waitFor(() => expect(document.activeElement).toBe(button('Go back')))
    // A key goes to whatever has the keyboard, and travels up through the page from there.
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(await answer).toBe(false)
    expect(closeBehind).not.toHaveBeenCalled()
    expect(screen.getByText('Payments to Dr Rao')).toBeTruthy()
  })

  it('will not go ahead without the words it asks for, and gives them back trimmed', async () => {
    render(<AskHost />)
    const answer = askText({ title: 'Cancel this document?', label: 'Why is it being cancelled?', yes: 'Cancel the document', min: 5 })
    const box = await screen.findByLabelText(/Why is it being cancelled/)
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect((button('Cancel the document') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(box, { target: { value: ' typo' } })
    expect((button('Cancel the document') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('At least 5 letters, please.')).toBeTruthy()
    fireEvent.change(box, { target: { value: '  issued to the wrong patient  ' } })
    fireEvent.submit(box.closest('form')!)
    expect(await answer).toBe('issued to the wrong patient')
  })

  it('starts a name being changed with the name it has, and going back gives nothing', async () => {
    render(<AskHost />)
    const answer = askText({ title: 'Change the company’s name', label: 'Name', value: 'Sample Pharma', yes: 'Save the name' })
    expect(((await screen.findByLabelText(/Name/)) as HTMLInputElement).value).toBe('Sample Pharma')
    fireEvent.click(button('Go back'))
    expect(await answer).toBeNull()
  })

  it('says something with one button, and two questions asked at once come one after the other', async () => {
    render(<AskHost />)
    let told = false
    void tell({ title: 'You are not allowed to export to a file' }).then(() => (told = true))
    const second = ask({ title: 'Clear this bill?', yes: 'Clear the bill' })
    await screen.findByText('You are not allowed to export to a file')
    expect(screen.queryByText('Clear this bill?')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Go back' })).toBeNull()
    fireEvent.click(button('OK'))
    await screen.findByText('Clear this bill?')
    expect(told).toBe(true)
    fireEvent.click(button('Clear the bill'))
    expect(await second).toBe(true)
  })

  it('asks only once when the same button is pressed twice quickly', async () => {
    render(<AskHost />)
    const first = ask({ title: 'Remove this entry?', yes: 'Remove the entry', danger: true })
    const second = ask({ title: 'Remove this entry?', yes: 'Remove the entry', danger: true })
    expect(await second).toBe(false)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove the entry' }))
    expect(await first).toBe(true)
    expect(screen.queryByText('Remove this entry?')).toBeNull()
  })

  it('takes a click or tap on a red answer only a moment after it opens, and Enter or Space on it at once', async () => {
    render(<AskHost />)
    let answer = ask({ title: 'Remove this entry?', yes: 'Remove the entry', no: 'Keep it', danger: true })
    const red = await screen.findByRole('button', { name: 'Remove the entry' })
    // The second press of a double click or a double tap, landing where the button that asked was: not taken.
    fireEvent.click(red, { detail: 2 })
    fireEvent.click(red, { detail: 1 })
    expect(screen.getByText('Remove this entry?')).toBeTruthy()
    // A key on it (a press with no count) goes ahead at once.
    fireEvent.click(red, { detail: 0 })
    expect(await answer).toBe(true)

    // A step that takes nothing away is never held.
    answer = ask({ title: 'Check out now?', yes: 'Check out' })
    fireEvent.click(await screen.findByRole('button', { name: 'Check out' }), { detail: 1 })
    expect(await answer).toBe(true)

    // A moment after it opened, a click of its own is taken.
    answer = ask({ title: 'Remove this entry?', yes: 'Remove the entry', no: 'Keep it', danger: true })
    const again = await screen.findByRole('button', { name: 'Remove the entry' })
    await new Promise((done) => setTimeout(done, 900))
    fireEvent.click(again, { detail: 1 })
    expect(await answer).toBe(true)
  })

  it('falls back to the browser’s box if the app’s window is not on the page', async () => {
    const browser = vi.spyOn(window, 'confirm').mockReturnValue(true)
    await act(async () => {
      expect(await ask({ title: 'Remove this?', body: 'It cannot be undone.', yes: 'Remove' })).toBe(true)
    })
    expect(browser).toHaveBeenCalledWith('Remove this?\n\nIt cannot be undone.')
  })
})
