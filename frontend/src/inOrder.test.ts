import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useInOrder } from './inOrder'

/** An answer held back until the test lets it go, as a slow line would. */
function later<T>() {
  let give: (value: T) => void = () => undefined
  let fail: (err: unknown) => void = () => undefined
  const promise = new Promise<T>((resolve, reject) => {
    give = resolve
    fail = reject
  })
  return { promise, give, fail }
}
const aMoment = () => new Promise((done) => setTimeout(done, 0))

describe('a list’s answers, kept in the order they were asked for', () => {
  it('never shows a look asked before a write once the write has answered: a Taken is not put back', async () => {
    const { result } = renderHook(() => useInOrder())
    const shown: string[] = []
    const show = (answer: string) => shown.push(answer)

    const look = later<string>()
    const taken = later<string>()
    let read: Promise<boolean> = Promise.resolve(false)
    let wrote: Promise<string> = Promise.resolve('')
    act(() => {
      read = result.current.read(() => look.promise, show)
      wrote = result.current.write(() => taken.promise, show)
    })
    await act(async () => {
      taken.give('taken by Sample Nurse B')
      await wrote
    })
    await act(async () => {
      look.give('not taken yet')
      expect(await read).toBe(false)
    })
    expect(shown).toEqual(['taken by Sample Nurse B'])
  })

  it('holds a look wanted while a write is on its way until the write has answered, then shows it', async () => {
    const { result } = renderHook(() => useInOrder())
    const shown: string[] = []
    const show = (answer: string) => shown.push(answer)
    const score = later<string>()
    let asked = 0
    let wrote: Promise<string> = Promise.resolve('')
    let read: Promise<boolean> = Promise.resolve(false)
    act(() => {
      wrote = result.current.write(() => score.promise, show)
      read = result.current.read(async () => {
        asked += 1
        return 'the scores, read again'
      }, show)
    })
    await aMoment()
    // Not even sent while the score is on its way.
    expect(asked).toBe(0)
    await act(async () => {
      score.give('the scores, with the new one')
      await wrote
      expect(await read).toBe(true)
    })
    expect(asked).toBe(1)
    expect(shown).toEqual(['the scores, with the new one', 'the scores, read again'])
  })

  it('takes two looks answered out of order as the later one alone', async () => {
    const { result } = renderHook(() => useInOrder())
    const shown: string[] = []
    const show = (answer: string) => shown.push(answer)
    const first = later<string>()
    const second = later<string>()
    let reads: Promise<boolean>[] = []
    act(() => {
      reads = [result.current.read(() => first.promise, show), result.current.read(() => second.promise, show)]
    })
    await act(async () => {
      second.give('10:02')
      first.give('10:00')
      expect(await Promise.all(reads)).toEqual([false, true])
    })
    expect(shown).toEqual(['10:02'])
  })

  it('lets the looks go after a write that was refused or not reached, and passes the refusal on', async () => {
    const { result } = renderHook(() => useInOrder())
    const shown: string[] = []
    const show = (answer: string) => shown.push(answer)
    const refused = later<string>()
    let wrote: Promise<string> = Promise.resolve('')
    let read: Promise<boolean> = Promise.resolve(false)
    act(() => {
      wrote = result.current.write(() => refused.promise, show)
      read = result.current.read(async () => 'the notes, read again', show)
    })
    await act(async () => {
      refused.fail(new Error('Already taken by Sample Nurse C'))
      await expect(wrote).rejects.toThrow('Already taken by Sample Nurse C')
      expect(await read).toBe(true)
    })
    expect(shown).toEqual(['the notes, read again'])
  })

  it('keeps one order for as long as the screen is: the same hook on every render', () => {
    const { result, rerender } = renderHook(() => useInOrder())
    const first = result.current
    rerender()
    expect(result.current).toBe(first)
  })
})
