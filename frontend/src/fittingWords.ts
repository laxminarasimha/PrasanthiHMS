import { useLayoutEffect, useState, type RefObject } from 'react'

/**
 * The longest of some prompts that fits a box as it is drawn now, tried longest first: the top bar's search box is
 * wide on a tablet, 170px beside a laptop's menu and a few letters on a phone, and its full prompt was cut to
 * "Patient, bill, medicir" or "Patient, bi" (visual tests, e2e/visual.spec.ts). Measured again when the box changes size.
 * Where nothing can be measured (the tests' pretend browser) the first prompt is used.
 */
export function useFittingPrompt(box: RefObject<HTMLInputElement | null>, prompts: readonly string[]): string {
  const [fits, setFits] = useState(0)
  const all = prompts.join('\n')
  useLayoutEffect(() => {
    const el = box.current
    const pen = el && typeof ResizeObserver !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
    if (!el || !pen) return
    const tried = all.split('\n')
    const measure = () => {
      const look = getComputedStyle(el)
      pen.font = `${look.fontStyle} ${look.fontWeight} ${look.fontSize} ${look.fontFamily}`
      const room = el.clientWidth - parseFloat(look.paddingLeft) - parseFloat(look.paddingRight)
      const at = tried.findIndex((words) => pen.measureText(words).width <= room)
      setFits(at < 0 ? tried.length - 1 : at)
    }
    measure()
    // The hospital's font arrives a moment after the page: measured again with it.
    void document.fonts?.ready.then(measure)
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [box, all])
  return prompts[Math.min(fits, prompts.length - 1)]
}
