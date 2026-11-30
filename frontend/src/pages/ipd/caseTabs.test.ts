import { describe, expect, it } from 'vitest'
import { CASE_TABS, CHART_PARTS, caseTabsFor, caseViewOf, shownPart, usualCaseTab, usualChartPart } from './caseTabs'
import type { User } from '../../types'

const person = (can: Partial<User>) => ({ id: 1, name: 'Sample Person', role: 'nurse', ...can }) as User

describe('which tab an IPD case opens at', () => {
  it('opens at the chart, at the medicines, for a nurse who charts and does not approve IPD', () => {
    const nurse = person({ can_chart_ipd: true, can_consult: true, can_ipd: true })
    expect(usualCaseTab(nurse)).toBe('charts')
    expect(caseTabsFor(nurse)).toEqual(CASE_TABS)
    expect(usualChartPart(nurse)).toBe('medicines')
  })

  it('opens at the bill for a doctor, who keeps the observations first on the chart', () => {
    const doctor = person({ role: 'doctor', can_chart_ipd: true, can_consult: true, can_approve_ipd: true })
    expect(usualCaseTab(doctor)).toBe('bill')
    expect(caseTabsFor(doctor)).toContain('charts')
    expect(usualChartPart(doctor)).toBe('vitals')
  })

  it('never offers the chart to the front desk, even by a link, and opens at the bill', () => {
    const desk = person({ role: 'frontdesk', can_ipd: true, can_chart_ipd: false })
    expect(caseTabsFor(desk)).not.toContain('charts')
    expect(caseTabsFor(desk)).toContain(usualCaseTab(desk))
    expect(usualCaseTab(desk)).toBe('bill')
  })

  it('goes by the chart permission, not the visit pad, once the server sends it', () => {
    // The visit pad unticked: still charts. The chart unticked: no longer charts, though the visit pad is kept.
    expect(usualCaseTab(person({ can_chart_ipd: true, can_consult: false }))).toBe('charts')
    expect(caseTabsFor(person({ can_chart_ipd: false, can_consult: true }))).not.toContain('charts')
  })

  it('goes by the visit pad for someone remembered on the device from before the server said', () => {
    expect(usualCaseTab(person({ can_consult: true }))).toBe('charts')
    expect(usualCaseTab(person({ can_consult: false }))).toBe('bill')
    expect(usualCaseTab(null)).toBe('bill')
  })
})

describe('the parts of the chart an address names', () => {
  const nurse = person({ can_chart_ipd: true, can_consult: true, can_ipd: true })
  const doctor = person({ role: 'doctor', can_chart_ipd: true, can_consult: true, can_approve_ipd: true })
  const view = (who: User, search: string) => caseViewOf(who, new URLSearchParams(search))

  it('knows the nursing chart’s parts, the older names kept so that old links still land', () => {
    expect(CHART_PARTS).toEqual(['vitals', 'medicines', 'fluids', 'iv', 'sugar', 'morse'])
    expect(['tab=charts&part=iv', 'tab=charts&part=sugar', 'tab=charts&part=morse'].map((s) => view(nurse, s))).toEqual(['charts/iv', 'charts/sugar', 'charts/morse'])
  })

  it('reads intake and output as the TPR and intake / output chart, the one screen that shows it now', () => {
    expect(shownPart('fluids')).toBe('vitals')
    expect(CHART_PARTS.map(shownPart)).toEqual(['vitals', 'medicines', 'vitals', 'iv', 'sugar', 'morse'])
    expect(view(nurse, 'tab=charts&part=fluids')).toBe('charts/vitals')
    expect(view(nurse, 'tab=charts&part=fluids')).toBe(view(nurse, 'tab=charts&part=vitals'))
    // A doctor's usual part is that chart too, by either name.
    expect([view(doctor, 'tab=charts'), view(doctor, 'tab=charts&part=fluids')]).toEqual(['charts/vitals', 'charts/vitals'])
  })

  it('takes anything else as the usual part, and keeps the medicines first for a nurse', () => {
    expect(['tab=charts&part=pain', 'tab=charts&part=IV', 'tab=charts&part='].map((s) => view(nurse, s))).toEqual(Array(3).fill('charts/medicines'))
    expect(usualChartPart(nurse)).toBe('medicines')
  })
})
