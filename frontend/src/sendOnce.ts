import { useCallback, useRef, useState } from 'react'

/**
 * A step that must reach the server once: a payment, a refund, a cancelled bill. While it is on its way `busy` is
 * true, for the screen to show it on its buttons, and a second press (a double click, Enter pressed twice) does
 * nothing, even in the moment before the page has drawn the buttons as busy.
 *
 *   const [busy, once] = useSendOnce()
 *   const pay = () => once(() => api.post(`/bills/${id}/payments`, body))   // undefined if one was already going
 */
export function useSendOnce() {
  const [busy, setBusy] = useState(false)
  const going = useRef(false)
  const once = useCallback(async <T>(step: () => Promise<T>): Promise<T | undefined> => {
    if (going.current) return undefined
    going.current = true
    setBusy(true)
    try {
      return await step()
    } finally {
      going.current = false
      setBusy(false)
    }
  }, [])
  return [busy, once] as const
}
