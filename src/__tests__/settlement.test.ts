import { describe, it, expect } from 'vitest'
import { groupUnpaidCommissions } from '@/lib/settlement'

const row = (o: Partial<Parameters<typeof groupUnpaidCommissions>[0][number]>) => ({
  id: 'x', year_month: '2026-07', product_id: 'fesi', to_company: '금화',
  supply_amount: 100, vat_amount: 10, total_amount: 110, payment_due_date: '2026-07-22', memo: null, ...o,
})

describe('groupUnpaidCommissions', () => {
  const rows = [
    row({ id: 'a', year_month: '2026-06', supply_amount: 58_984, vat_amount: 5_898, total_amount: 64_882 }),
    row({ id: 'b', to_company: '(주)나성' }),
    row({ id: 'c', year_month: '2026-12', payment_due_date: '2026-12-31' }),
    row({ id: 'd', to_company: '화림' }), // 금화·나성 외 — 제외
  ]
  const out = groupUnpaidCommissions(rows, pid => pid ?? '커미션', '2026-12-01')

  it('금화·나성만, 항상 두 상대방 모두', () => {
    expect(out.map(p => p.party)).toEqual(['금화', '(주)나성'])
    expect(out[0].items.map(i => i.id)).toEqual(['a', 'c'])
    expect(out[1].items.map(i => i.id)).toEqual(['b'])
  })
  it('합계와 지급일 지난 것 합계를 구분', () => {
    expect(out[0].total).toBe(64_882 + 110)
    expect(out[0].overdueTotal).toBe(64_882)
    expect(out[0].items.find(i => i.id === 'c')!.overdue).toBe(false)
  })
})

describe('yearEndCarryFor', () => {
  it('그해 소괴탄 − 분탄, 다른 해·다른 품목 제외', async () => {
    const { yearEndCarryFor } = await import('@/lib/depreciation')
    expect(yearEndCarryFor([
      { amount: 919_791, year_month: '2026-11', productName: 'SOGGAE' },
      { amount: '237262', year_month: '2026-06', productName: 'BUNTAN' },
      { amount: 5, year_month: '2025-12', productName: 'SOGGAE' },
      { amount: 7, year_month: '2026-05', productName: 'AL30' },
    ], '2026')).toEqual({ receive: 919_791, pay: 237_262, net: 682_529 })
  })
})
