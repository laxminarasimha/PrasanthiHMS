import { useLandOn } from '../../rangeInAddress'
import type { MorsePartProps } from './nursingTypes'

/**
 * The fall-risk score (Morse): the latest score, its band and who scored it, "Assess now" with the booklet's six
 * questions, and the earlier scores; the case header told of the latest after every read and write. Built by its own
 * part of the nursing chart; until then a line says so.
 */
export function IpdMorse({ fromLink }: MorsePartProps) {
  const place = useLandOn<HTMLParagraphElement>(fromLink, true)
  return (
    <section className="chart-part" aria-label="Fall risk (Morse)">
      <h3>Fall risk (Morse)</h3>
      <p ref={place} className="muted">
        Not built yet.
      </p>
    </section>
  )
}
