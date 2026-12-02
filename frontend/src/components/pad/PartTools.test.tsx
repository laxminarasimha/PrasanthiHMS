import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PartTools } from './PartTools'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const kept = [{ part: 'advice', name: 'Diabetic diet', text: 'No sugar\nWalk daily' }]

describe('the tools beside a part of the visit pad', () => {
  it('puts a kept text in with one press, and removes one from the kept texts', () => {
    const onUse = vi.fn()
    const onDrop = vi.fn(() => Promise.resolve())
    render(<PartTools name="Advice" text="" keepable={false} onClear={vi.fn()} kept={kept} onUse={onUse} onKeep={vi.fn()} onDrop={onDrop} />)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Tools for Advice' }))
    // Nothing is written: there is nothing to keep or to clear.
    expect((screen.getByRole('menuitem', { name: 'Clear this part' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('menuitem', { name: /^Keep what is written/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Remove the kept text Diabetic diet' }))
    expect(onDrop).toHaveBeenCalledWith('Diabetic diet')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Diabetic diet' }))
    expect(onUse).toHaveBeenCalledWith('No sugar\nWalk daily')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('keeps what is written under a name, and clears the part only after a yes', async () => {
    const onKeep = vi.fn(() => Promise.resolve())
    const onClear = vi.fn()
    vi.spyOn(window, 'prompt').mockReturnValue(' After fever ')
    const yes = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<PartTools name="Advice" text="Rest for three days" keepable onClear={onClear} kept={[]} onUse={vi.fn()} onKeep={onKeep} />)
    fireEvent.click(screen.getByRole('button', { name: 'Tools for Advice' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Keep what is written/ }))
    await waitFor(() => expect(onKeep).toHaveBeenCalledWith('After fever'))

    fireEvent.click(screen.getByRole('button', { name: 'Tools for Advice' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear this part' }))
    await waitFor(() => expect(yes).toHaveBeenCalled())
    expect(onClear).not.toHaveBeenCalled()
    yes.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Tools for Advice' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear this part' }))
    await waitFor(() => expect(onClear).toHaveBeenCalledTimes(1))
  })

  it('closes when a press lands elsewhere', () => {
    render(<PartTools name="Advice" text="x" keepable onClear={vi.fn()} kept={kept} onUse={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Tools for Advice' }))
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
