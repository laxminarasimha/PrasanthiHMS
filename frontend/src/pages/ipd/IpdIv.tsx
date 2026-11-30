import { useLandOn } from '../../rangeInAddress'
import type { ChartPartProps } from './nursingTypes'

/**
 * The IV fluid chart: each bottle (or medicine run in) of an order given as an infusion, started, its rate changed
 * while it runs, finished with the volume that went in, and that volume offered to the intake. Built by its own part of
 * the nursing chart; until then a line says so, and the bottles are recorded on the medicine chart as before.
 */
export function IpdIv({ fromLink }: ChartPartProps) {
  const place = useLandOn<HTMLParagraphElement>(fromLink, true)
  return (
    <section className="chart-part" aria-label="IV fluid infusion chart">
      <h3>IV fluid infusion chart</h3>
      <p ref={place} className="muted">
        Not built yet. Bottles are recorded on the medicine chart, and their volume on the TPR and I/O chart.
      </p>
    </section>
  )
}
