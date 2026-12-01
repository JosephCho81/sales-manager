/**
 * 계산서 발행 지시 자동 생성 — 메인 진입점
 *
 * 품목별 라우팅 (표시 순서):
 *   AL35B / AL65B → al-series.ts
 *   SOGGAE (소괴탄) → coal.ts
 *   BUNTAN (분탄)   → coal.ts
 *   AL40 / AL30     → al30.ts
 *   FESI75 / FESI60 → fesi.ts (입고 건별)
 *   POSCO_AL30      → posco.ts (대성금속 매입 → 포스코)
 */
import { shiftMonths } from '@/lib/date'
import { depPolicyFor, yearEndCarryFor, YEAR_END_CARRY } from '@/lib/depreciation'
import { genALSeries } from './al-series'
import { genSoggae, genBuntan } from './coal'
import { genFeSi } from './fesi'
import { genAL30 } from './al30'
import { genPoscoAL30 } from './posco'
import type { DeliveryForInvoice, InvoiceToCreate } from './types'

export type { DeliveryForInvoice, InvoiceToCreate, InvoiceType, InvoiceRow } from './types'
export type { DeliveryRawForInvoice, FxRateRaw } from './mapper'
export { mapDeliveries } from './mapper'
export type { CommissionForInvoice } from './commission'
export { generateCommissionInvoices } from './commission'
export { needsInvoiceRegen, diffInvoices } from './regen-check'
export type { InvoiceDrift } from './regen-check'

// 지급일정 표시 순서: AL35B → 소괴탄 → 분탄 → AL40 → AL30 → FeSi
// AL40 제품명은 DB에서 'AL40고품위알믹스'로 저장됨 — startsWith('AL40')로 비교
const PRODUCT_ORDER = ['AL35B', 'AL65B', 'SOGGAE', 'BUNTAN', 'AL40고품위알믹스', 'AL30', 'FESI75', 'FESI60', 'POSCO_AL30']

export { PRODUCT_ORDER }

/**
 * 월별 감가를 계산서에 자동 반영하는 품목 — 반영 규칙(DEP_POLICIES, lib/depreciation.ts)이
 * 정의된 품목이 곧 지원 품목이다. 목록을 따로 두면 규칙과 어긋난 품목이 입력만 받아지고
 * 감가가 빠진 계산서가 조용히 나간다.
 *
 * 규칙이 없는 품목(AL35B·AL65B·FeSi)은 매입 계산서가 여러 장이거나(AL35B: 화림→금화,
 * 금화→한국에이원) 입고 건별 발행(FeSi)이라 어느 장에서 빼야 하는지가 데이터로 결정되지
 * 않는다. 규칙이 확정될 때까지 UI와 서버 액션 모두에서 입력을 막는다.
 */
export function supportsDepreciation(productName: string): boolean {
  return depPolicyFor(productName) !== null
}

/** 지급월(invoice_month) → 감가 입력 기본 납품월. 소괴탄·분탄 offset 1, AL30·AL40 offset 2 */
export function depDefaultDeliveryMonth(productName: string, invoiceMonth: string): string {
  const n = productName.toUpperCase()
  return shiftMonths(invoiceMonth, n.startsWith('AL') ? -2 : -1)
}

/**
 * 월별 감가 입력 — year_month는 감가가 발생한 납품월(귀속월).
 * 매입 계산서에서 실제로 차감하는 달은 cost_deduct_ym.
 * 분탄은 당월 차감이라 귀속월과 같고, AL30은 회수 합의에 따라 몇 달 뒤가 된다.
 * 두 필드 모두 **필수**다 — 기본값을 두면 "회수 없음"과 "당월 회수"가 구분되지 않아
 * 계약 종료 후 현금 정산하는 감가가 조용히 매입에서 차감된다.
 */
export type MonthlyDepInput = {
  product_id: string
  year_month: string
  amount: number
  /** 매출 계산서가 감액 발행된 납품월. null = 매출 영향 없음(보관형) */
  sales_deduct_ym: string | null
  /** 매입 계산서에서 차감할 납품월. null = 계산서로 회수하지 않음(별도 정산) */
  cost_deduct_ym: string | null
  /** 감가 반영 매입 계산서의 실제 부가세(실물 세금계산서 값). null = 계산값 사용 */
  cost_vat_actual?: number | null
  /** true = 매입 계산서에서 빼지 않고 매입처에 별도 감가 계산서 발행 (026, 포스코 AL-30) */
  cost_separate?: boolean
}

/** 렘코 연말 정리 계산용 — 그해 소괴탄·분탄 감가 전부 (정산완료 여부 무관) */
export type CarryDepRow = { amount: number; year_month: string; productName: string }

function slice(
  deps: MonthlyDepInput[],
  match: (md: MonthlyDepInput) => boolean,
): { amount: number; originYMs: string[]; marginAmount: number } {
  const hit = deps.filter(match)
  return {
    amount: hit.reduce((s, md) => s + Number(md.amount), 0),
    originYMs: Array.from(new Set(hit.map(md => md.year_month))).sort(),
    // 통과형(sales_deduct_ym 있음)만 3사 배분을 움직인다. 보관형은 배분에서 빠져 통장에 남는다
    marginAmount: hit
      .filter(md => !!md.sales_deduct_ym)
      .reduce((s, md) => s + Number(md.amount), 0),
  }
}

/**
 * 특정 품목·납품월 매입 계산서에서 차감할 감가 합계 + 귀속월 목록.
 *
 * `vatActual`은 계산서 한 장의 부가세 총액이므로 합산할 수 없다. 같은 달에 차감되는
 * 감가가 여러 건인데 둘 이상이 값을 갖고 있으면 어느 쪽이 그 장의 실제 세액인지
 * 결정할 수 없으므로 계산값으로 되돌린다 (임의로 하나를 고르면 조용히 틀린다).
 */
function costDepFor(deps: MonthlyDepInput[], productId: string, deliveryYM: string) {
  const match = (md: MonthlyDepInput) =>
    md.product_id === productId && md.cost_deduct_ym === deliveryYM && !md.cost_separate
  const declared = deps
    .filter(md => match(md) && md.cost_vat_actual !== null && md.cost_vat_actual !== undefined)
    .map(md => Number(md.cost_vat_actual))
  return {
    ...slice(deps, match),
    vatActual: declared.length === 1 ? declared[0] : null,
  }
}

/** 특정 품목·납품월 매출 계산서가 감액 발행된 금액 (통과형만 해당) */
function salesDepFor(deps: MonthlyDepInput[], productId: string, deliveryYM: string) {
  return slice(deps, md => md.product_id === productId && md.sales_deduct_ym === deliveryYM)
}

export function generateInvoices(
  deliveries: DeliveryForInvoice[],
  yearMonth: string,
  monthlyDeps: MonthlyDepInput[] = [],
  /**
   * 12월분 소괴탄이 있을 때 필수 — 그해 렘코 연말 정리 금액을 렘코 매입에서 뺀다.
   * 없이 부르면 정리 없는 매입 계산서가 조용히 나가므로 throw 한다
   */
  carryRows?: CarryDepRow[],
): InvoiceToCreate[] {
  if (deliveries.length === 0) return []

  // 품목별 그룹화 (대문자 정규화)
  const byProduct = new Map<string, DeliveryForInvoice[]>()
  for (const d of deliveries) {
    const key = d.product_name.toUpperCase()
    const list = byProduct.get(key) ?? []
    list.push(d)
    byProduct.set(key, list)
  }

  const result: InvoiceToCreate[] = []

  for (const name of PRODUCT_ORDER) {
    const group = byProduct.get(name)
    if (!group) continue

    if (name === 'AL35B' || name === 'AL65B') {
      result.push(...genALSeries(group, yearMonth))
    } else if (name === 'SOGGAE' || name === 'BUNTAN') {
      // 두 함수 모두 group[0].year_month를 납품월로 사용 — 감가도 동일 기준 매칭
      const pid = group[0].product_id
      const dym = group[0].year_month
      if (name === 'BUNTAN') {
        result.push(...genBuntan(group, yearMonth, costDepFor(monthlyDeps, pid, dym), salesDepFor(monthlyDeps, pid, dym)))
      } else {
        let carry = null
        if (name === YEAR_END_CARRY.product && dym.slice(5, 7) === YEAR_END_CARRY.month) {
          if (!carryRows) throw new Error(`${dym}분 소괴탄은 렘코 연말 정리 금액이 필요합니다 (감가 조회 누락).`)
          carry = { ...yearEndCarryFor(carryRows, dym.slice(0, 4)), year: dym.slice(0, 4) }
        }
        result.push(...genSoggae(group, yearMonth, costDepFor(monthlyDeps, pid, dym), salesDepFor(monthlyDeps, pid, dym), carry))
      }
    } else if (name.startsWith('AL40') || name === 'AL30') {
      const pid = group[0].product_id
      const dym = group[0].year_month
      result.push(...genAL30(
        group, yearMonth,
        costDepFor(monthlyDeps, pid, dym),
        salesDepFor(monthlyDeps, pid, dym),
      ))
    } else if (name === 'FESI75' || name === 'FESI60') {
      for (const d of group) result.push(...genFeSi(d, yearMonth))
    } else if (name === 'POSCO_AL30') {
      const pid = group[0].product_id
      const dym = group[0].year_month
      result.push(...genPoscoAL30(group, yearMonth,
        monthlyDeps.filter(md => md.product_id === pid && md.sales_deduct_ym === dym)))
    }
  }

  return result
}
