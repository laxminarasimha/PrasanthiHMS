import { describe, expect, it } from 'vitest'
import { CASE_TABS, caseTabsFor, usualCaseTab, usualChartPart } from './caseTabs'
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
