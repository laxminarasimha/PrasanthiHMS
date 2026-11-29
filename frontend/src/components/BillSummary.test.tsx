import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { BillSummary, type BillMoney } from './BillSummary'

afterEach(cleanup)

/** The summary as it reads, line by line: "Charges ₹200", "Discount −₹50"... */
const lines = (money: BillMoney, extra: { paidBy?: string; draft?: boolean } = {}) => {
  const { container } = render(<BillSummary money={money} {...extra} />)
  const cells = Array.from(container.querySelectorAll('dt, dd'))
  const out: string[] = []
  for (let i = 0; i < cells.length; i += 2) out.push(`${cells[i].textContent} ${cells[i + 1].textContent}`)
  cleanup()
  return out
}

describe('a bill’s money, read the same way everywhere', () => {
  it('goes from the charges to the total, then what was paid and refunded, and last what is due', () => {
    expect(lines({ charges: 200, tax: 18, discount: 50, discountNote: '25% · staff', total: 168, paid: 100, refunded: 50, fromDeposit: 40, due: 68 })).toEqual([
      'Charges ₹200',
      'GST +₹18',
      'Discount −₹5025% · staff',
      'Bill total ₹168',
      'Paid ₹150₹40 of it from the deposit',
      'Refunded −₹50',
      'Due ₹68',
    ])
  })

  it('says in words when nothing is due, and why', () => {
    expect(lines({ charges: 42, total: 42, returned: 14, paid: 28, refunded: 14, due: 0 }, { paidBy: 'Cash' })).toEqual([
      'Charges ₹42',
      'Bill total ₹42',
      'Medicines returned −₹14',
      'Paid (Cash) ₹42',
      'Refunded −₹14',
      'Due Nothing · paid in full',
    ])
    expect(lines({ charges: 300, total: 300, paid: 0, onIpd: 300, due: 0 }).slice(-2)).toEqual(['On the IPD bill ₹300', 'Due Nothing · on the IPD bill'])
    expect(lines({ charges: 0, total: 0, paid: 0, due: 0 }).slice(-1)).toEqual(['Due Nothing · no charge'])
  })

  it('stops at the total for a bill still being written', () => {
    expect(lines({ charges: 101.6, discount: 10, roundOff: 0.4, total: 92, paid: 0, due: 92 }, { draft: true })).toEqual(['Charges ₹101.60', 'Discount −₹10', 'Round off +₹0.40', 'Bill total ₹92'])
  })
})
