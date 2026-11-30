import { useLandOn } from '../../rangeInAddress'
import type { ChartPartProps } from './nursingTypes'

/**
 * The diabetic chart: each sugar round (the meter's reading or its HI or LO, urine sugar and ketones) with the insulin
 * given for it, and the diabetes and home medicines as the health summary has them. Built by its own part of the
 * nursing chart; until then a line says so, and sugar and insulin are recorded where they were before.
 */
export function IpdSugar({ fromLink }: ChartPartProps) {
  const place = useLandOn<HTMLParagraphElement>(fromLink, true)
  return (
    <section className="chart-part" aria-label="Diabetic chart">
      <h3>Diabetic chart (GRBS, urine, insulin)</h3>
      <p ref={place} className="muted">
        Not built yet. Sugar readings are recorded on the TPR and I/O chart, and insulin on the medicine chart.
      </p>
    </section>
  )
}
