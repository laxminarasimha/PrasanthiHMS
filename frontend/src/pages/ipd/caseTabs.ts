import { chartsIpd, onWard } from '../../access'
import type { User } from '../../types'

/** The tabs of an IPD case, in the order they are shown. */
export const CASE_TABS = ['bill', 'notes', 'charts', 'consultants', 'summary', 'results', 'files', 'forms'] as const
export type CaseTab = (typeof CASE_TABS)[number]

/** The bedside chart is for those who write it; nobody else is taken to it, even by a link. */
export const caseTabsFor = (user: User | null | undefined): readonly CaseTab[] => (chartsIpd(user) ? CASE_TABS : CASE_TABS.filter((t) => t !== 'charts'))

/**
 * The tab a case opens at when the address names none: the chart for the ward's nurses, who come to record medicines,
 * and the bill for everyone else, as it always has. It is always one of the tabs this person may open.
 */
export const usualCaseTab = (user: User | null | undefined): CaseTab => (onWard(user) ? 'charts' : 'bill')

/**
 * The parts of the chart, as the address names them: the TPR and intake / output chart (vitals; fluids, an older
 * link's name for it, shows the same part), the medicines, the IV fluids, the sugar (diabetic) chart and the fall
 * risk. A nurse comes for the medicines first; everyone else opens at the TPR and intake / output chart, as before.
 */
export const CHART_PARTS = ['vitals', 'medicines', 'fluids', 'iv', 'sugar', 'morse'] as const
export type ChartPart = (typeof CHART_PARTS)[number]
export const usualChartPart = (user: User | null | undefined): ChartPart => (onWard(user) ? 'medicines' : 'vitals')

/** The part a name shows: fluids, the intake and output that is now on the TPR and intake / output chart, shows it. */
export const shownPart = (part: ChartPart): Exclude<ChartPart, 'fluids'> => (part === 'fluids' ? 'vitals' : part)

/** A choice named in the address, if it is one of those allowed; otherwise the usual, as the case's screens read it. */
const chosen = <T extends string>(typed: string | null, allowed: readonly T[], usual: T): T => (typed && (allowed as readonly string[]).includes(typed) ? (typed as T) : usual)

/**
 * What a case's address shows this person: its tab, and on the chart the part of it, each read as the screens read
 * them (a tab this person may not open, or none named, is the usual one). Two addresses that give the same show the
 * same screen: /ipd/7 and /ipd/7?tab=charts&part=medicines for a nurse, or part=fluids and part=vitals.
 */
export function caseViewOf(user: User | null | undefined, params: URLSearchParams): string {
  const tab = chosen(params.get('tab'), caseTabsFor(user), usualCaseTab(user))
  return tab === 'charts' ? `charts/${shownPart(chosen(params.get('part'), CHART_PARTS, usualChartPart(user)))}` : tab
}

/** The only things a case keeps in its address. Anything else asks the screen for more than it shows. */
export const CASE_KEYS = ['tab', 'part']
