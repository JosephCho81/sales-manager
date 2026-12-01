/**
 * 연간 정산 — 한 해 동안 주고받지 않은 금액을 상대방별로 모으는 순수 함수.
 *
 * 대상:
 *   - 금화·나성 미지급 커미션: 커미션 계산서 중 결제 완료가 안 된 것 (FeSi60 2026-06·07, 포스코 AL-30 등)
 *   - 렘코 연말 정리: 소괴탄 감가(받을 돈) − 분탄 감가(돌려줄 돈). 그해 12월분 소괴탄 렘코 매입에서
 *     '감가'로 차감된다(YEAR_END_CARRY). 금액 계산은 yearEndCarryFor 하나만 쓴다 — 화면과 계산서가
 *     다른 식을 쓰면 정산표와 실제 차감액이 어긋난다
 * 공동 비용 미정산은 추후(사용자 확인 2026-12-01).
 */

export const COMMISSION_PARTIES = ['금화', '(주)나성'] as const

export type UnpaidCommissionRow = {
  id: string
  year_month: string
  product_id: string | null
  to_company: string
  supply_amount: number | string
  vat_amount: number | string
  total_amount: number | string
  payment_due_date: string | null
  memo: string | null
}

export type UnpaidItem = {
  id: string
  yearMonth: string
  productLabel: string
  supply: number
  vat: number
  total: number
  dueDate: string | null
  /** 지급일이 오늘 이전(또는 지급일 없음) = 늦은 것 */
  overdue: boolean
}

export type PartyUnpaid = {
  party: string
  items: UnpaidItem[]
  supply: number
  vat: number
  total: number
  /** 아직 지급일 전이라 목록에서 뺀 건 (정상 일정) */
  notDueCount: number
}

/**
 * 상대방별 미지급 커미션 — 지급일이 지났는데 안 준 것만. 금화·나성만 — 다른 거래처
 * 커미션(화림 수취 등)이 섞이면 "1/3 안 준 돈" 합계가 틀린다.
 * 지급일 전 건(이번 달 소괴탄·분탄·AL30 등)은 정상 일정이라 정산 대상이 아니다(사용자 확인 2026-12-01).
 * 지급일이 없는 건은 언제 줘야 할지 모르므로 안 준 것으로 본다.
 */
export function groupUnpaidCommissions(
  rows: UnpaidCommissionRow[],
  labelOf: (productId: string | null) => string,
  today: string,
): PartyUnpaid[] {
  return COMMISSION_PARTIES.map(party => {
    const all = rows
      .filter(r => r.to_company === party)
      .map(r => ({
        id: r.id,
        yearMonth: r.year_month,
        productLabel: labelOf(r.product_id),
        supply: Number(r.supply_amount),
        vat: Number(r.vat_amount),
        total: Number(r.total_amount),
        dueDate: r.payment_due_date,
        overdue: r.payment_due_date === null || r.payment_due_date < today,
      }))
    const items = all
      .filter(i => i.overdue)
      .sort((a, b) => a.yearMonth.localeCompare(b.yearMonth) || a.productLabel.localeCompare(b.productLabel))
    const sum = (f: (i: UnpaidItem) => number) => items.reduce((s, i) => s + f(i), 0)
    return {
      party,
      items,
      supply: sum(i => i.supply),
      vat: sum(i => i.vat),
      total: sum(i => i.total),
      notDueCount: all.length - items.length,
    }
  })
}
