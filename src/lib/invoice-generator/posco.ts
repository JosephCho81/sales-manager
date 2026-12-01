/**
 * 포스코 AL-30 (대성금속 → 한국에이원 → 포스코) — 2026-11 테스트 물량부터
 *
 * 계산서 구조 (2026-11 실물 기준, 사용자 확인 2026-12-01):
 *   - 매출: 한국에이원→포스코 정방향, 감가 없는 총액
 *   - 매출 감가: 포스코가 감가 계산서를 발행 → 한국에이원이 포스코에 지급. 감가 1건 = 1장
 *   - 매입: 대성금속→한국에이원. 매입 계산서 발행 전에 들어온 감가는 여기서 차감
 *   - 매입 감가: 매입 계산서 발행 뒤에 들어온 감가(cost_separate)는 한국에이원이 대성금속에
 *     감가 계산서를 따로 발행해 회수
 *   - 커미션(금화/나성): 마진 1/3. 감가는 전액 대성이 부담하므로 마진에 영향이 없다
 *
 * 결제 조건이 정해지지 않은 테스트 거래라 기준일·지급일은 모두 납품월 말일(영업일)로 둔다.
 * 계산서 표의 from = 지급하는 쪽, to = 받는 쪽 (다른 품목과 같은 관례).
 */
import { monthEnd, workingDayFrom } from '@/lib/date'
import { splitMargin } from '@/lib/margin'
import { makeInvoice, calcVat } from './utils'
import type { DeliveryForInvoice, InvoiceToCreate } from './types'

export const POSCO_BUYER    = '포스코'
export const POSCO_SUPPLIER = '대성금속'

export type PoscoDep = {
  amount: number
  /** 매입 계산서에서 차감한 달. 이 납품월과 같아야 한다 */
  cost_deduct_ym: string | null
  sales_deduct_ym: string | null
  cost_separate?: boolean
  cost_vat_actual?: number | null
}

const krw = (n: number) => n.toLocaleString('ko-KR')

export function genPoscoAL30(
  deliveries: DeliveryForInvoice[],
  ym: string,
  /** 이 품목·납품월의 감가 전부 (sales_deduct_ym = 납품월) */
  deps: PoscoDep[],
): InvoiceToCreate[] {
  const pid        = deliveries[0].product_id
  const deliveryYM = deliveries[0].year_month
  const ids        = deliveries.map(d => d.id)
  const due        = workingDayFrom(monthEnd(deliveryYM))

  // 감가는 매출에서 빠지고 같은 달 매입에서 그대로 회수돼야 마진이 불변이다. 회수월이 다르면
  // 마진이 달을 넘어 움직이는데 그 규칙은 정해진 적이 없다 — 조용히 틀리지 않게 막는다
  for (const d of deps) {
    if (d.sales_deduct_ym !== deliveryYM || d.cost_deduct_ym !== deliveryYM) {
      throw new Error(`포스코 AL-30 감가는 매출 감액월·매입 회수월이 납품월(${deliveryYM})과 같아야 합니다.`)
    }
  }

  const sellTotal = Math.round(deliveries.reduce((s, d) => s + d.contract.sell_price * d.quantity_kg / 1000, 0))
  const costTotal = Math.round(deliveries.reduce((s, d) => s + d.contract.cost_price * d.quantity_kg / 1000, 0))

  const netted   = deps.filter(d => !d.cost_separate)
  const separate = deps.filter(d => d.cost_separate)
  const nettedAmt = netted.reduce((s, d) => s + d.amount, 0)
  const declaredVat = netted
    .map(d => d.cost_vat_actual)
    .filter((v): v is number => v !== null && v !== undefined)

  const { geumhwa, raseong } = splitMargin(sellTotal - costTotal)

  const common = { yearMonth: ym, deliveryYearMonth: deliveryYM, productId: pid, deliveryIds: ids,
    basisDate: due, deadline: due, paymentDue: due }

  return [
    makeInvoice({ ...common,
      from: POSCO_BUYER, to: '(주)한국에이원', supply: sellTotal, vat: true,
      type: 'sales', memo: '한국에이원→포스코 정방향 매출 (감가는 포스코 감가 계산서로 별도)',
    }),
    ...deps.map((d, i) => makeInvoice({ ...common,
      from: '(주)한국에이원', to: POSCO_BUYER, supply: d.amount, vat: true,
      type: 'other', memo: `포스코 발행 감가 계산서 ${i + 1}/${deps.length} — ${krw(d.amount)}원`,
    })),
    makeInvoice({ ...common,
      from: '(주)한국에이원', to: POSCO_SUPPLIER, supply: costTotal - nettedAmt, vat: true,
      // 감가 라인의 부가세는 감가액 기준으로 따로 계산해 뺀다 (다른 품목과 같은 원칙)
      vatOverride: declaredVat.length === 1 ? declaredVat[0] : (nettedAmt > 0
        ? calcVat(costTotal, POSCO_SUPPLIER) - calcVat(nettedAmt, POSCO_SUPPLIER)
        : undefined),
      type: 'cost',
      memo: nettedAmt > 0
        ? `대성금속 매입 — 감가 ${netted.length}건 ${krw(nettedAmt)}원 차감 발행`
        : '대성금속 매입',
    }),
    ...separate.map(d => makeInvoice({ ...common,
      from: POSCO_SUPPLIER, to: '(주)한국에이원', supply: d.amount, vat: true,
      type: 'other', memo: `한국에이원→대성금속 감가 계산서 — 매입 계산서 발행 뒤 들어온 감가 ${krw(d.amount)}원 회수`,
    })),
    makeInvoice({ ...common,
      from: '(주)한국에이원', to: '금화', supply: geumhwa, vat: true,
      type: 'commission', memo: '금화 커미션 1/3 — 감가는 대성 부담이라 마진 불변',
    }),
    makeInvoice({ ...common,
      from: '(주)한국에이원', to: '(주)나성', supply: raseong, vat: true,
      type: 'commission', memo: '(주)나성 커미션 (나머지) — 감가는 대성 부담이라 마진 불변',
    }),
  ]
}
