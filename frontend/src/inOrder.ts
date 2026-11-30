import { useMemo, useRef } from 'react'

/** A list's reads and writes, kept in the order they were asked for. */
export type InOrder = {
  /**
   * Reads the list and hands its answer to `show`, unless something asked after this read has been shown already.
   * While a write of the list is on its way the read waits for it to answer first, as the server could otherwise read
   * the list before the write is in. Resolves true when the answer was shown; rejects as the load does.
   */
  read: <T>(load: () => Promise<T>, show: (answer: T) => void) => Promise<boolean>
  /**
   * Sends a write. Reads wanted meanwhile wait for it; an answer to a read asked before it is never shown once the
   * write has answered, refused or not. Its own answer is handed to `show` when it is the list (the notes, the scores)
   * and nothing asked after it was shown first. Read the list again afterwards when the answer is not the list.
   */
  write: <T>(send: () => Promise<T>, show?: (answer: T) => void) => Promise<T>
}

/**
 * The order of a list's answers on the screen: a list read every two minutes (the notes, the fall-risk scores, the IV
 * and sugar logs) whose look, asked before a write and answered after it, would otherwise put back what the write
 * changed (a Taken, a score) until the next look. Every read and write takes a ticket; an answer is shown only if no
 * later one was shown. Kept for as long as the screen is.
 */
export function useInOrder(): InOrder {
  const asked = useRef(0)
  const shown = useRef(0)
  const writing = useRef(0)
  const waiting = useRef<(() => void)[]>([])

  return useMemo<InOrder>(() => {
    const take = (ticket: number) => {
      if (ticket < shown.current) return false
      shown.current = ticket
      return true
    }
    const settled = () => {
      if (writing.current > 0) return
      const go = waiting.current
      waiting.current = []
      go.forEach((next) => next())
    }
    return {
      read: async (load, show) => {
        if (writing.current > 0) await new Promise<void>((next) => waiting.current.push(next))
        const ticket = ++asked.current
        const answer = await load()
        if (!take(ticket)) return false
        show(answer)
        return true
      },
      write: async (send, show) => {
        const ticket = ++asked.current
        writing.current += 1
        let answered = false
        try {
          const answer = await send()
          answered = true
          writing.current -= 1
          if (take(ticket)) show?.(answer)
          return answer
        } catch (err) {
          // Refused or not reached: as after any write, a read asked before it is not shown now; the list is read again.
          take(ticket)
          throw err
        } finally {
          if (!answered) writing.current -= 1
          settled()
        }
      },
    }
  }, [])
}
