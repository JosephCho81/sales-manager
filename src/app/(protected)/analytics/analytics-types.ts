/**
 * Analytics 공유 타입 및 상수
 * (analytics-compute.ts / analytics-change.ts 양쪽에서 사용)
 */

export type DeliveryForAnalytics = {
  id: string
  year_month: string
  invoice_month: string
  delivery_date: string | null
  product_id: string
  quantity_kg: number
  depreciation_amount: number | null
  /** FeSi 입고 시 입력한 실제 환율 (product_id + delivery_date 매칭). 없으면 계약 참고환율 */
  fx_rate?: number | null
  product: { id: string; name: string; display_name: string; buyer: string } | null
  contract: {
    sell_price: number; cost_price: number
    currency: string; reference_exchange_rate: number | null
  } | null
}

/** 월별 감가 — year_month는 감가가 발생한 납품월(귀속월) */
export type MonthlyDepForAnalytics = {
  product_id: string
  year_month: string
  amount: number
  /** 매출 계산서가 감액 발행된 납품월 = 통과형(AL30). null이면 보관형(분탄) */
  sales_deduct_ym: string | null
  /** 매입 계산서에서 차감하는 납품월. **null = 계산서로 회수하지 않음**(계약 종료 후 현금 정산) */
  cost_deduct_ym: string | null
}

export type CommissionEntry = {
  year_month: string
  commission_amount: number
  company: string
  quantity_kg: number
  price_per_ton: number
}

export type MarginTotals = {
  qtyTon: number; sellKrw: number; costKrw: number
  totalMargin: number; a1: number; gm: number; rs: number
  geumhwaSellKrw: number
  commissionTotal: number
}

export type ProductRow = MarginTotals & {
  productId: string; name: string; displayName: string; buyer: string
  deliveryYearMonth: string
  sellPricePerTon: number | null
  costPricePerTon: number | null
  /** 월별 감가(원) — 동창 미지급. 매입에서 차감 표시, 마진에는 미반영 */
  depreciationKrw: number
}

export type MonthlyData = { ym: string } & MarginTotals

export type CommissionMonthSlice = {
  total: number; a1: number; gm: number; rs: number
  qtyTon: number; pricePerTon: number | null
}

export type CommissionsInPeriod = {
  dongkuk: CommissionMonthSlice & { yearMonth: string | null }
  hyundai: CommissionMonthSlice & { yearMonth: string | null }
  all:     { total: number; a1: number; gm: number; rs: number }
  byMonth: Record<string, { dongkuk: CommissionMonthSlice | null; hyundai: CommissionMonthSlice | null }>
}

export type AllAnalytics = {
  totals: MarginTotals
  productRows: ProductRow[]
  monthlyData: MonthlyData[]
  commissionsInPeriod: CommissionsInPeriod
  availableProducts: [string, string][]
}

export type ProductChange = {
  productId: string
  name: string
  displayName: string
  buyer: string
  curQtyTon: number
  curMargin: number
  curSellPrice: number | null
  prevQtyTon: number
  prevMargin: number
  prevSellPrice: number | null
  qtyDelta: number
  qtyPct: number | null
  marginDelta: number
  marginPct: number | null
  priceChanged: boolean
  distributionChanged: boolean
  causeText: string
  isNew: boolean
}

export type ChangeAnalysisResult = {
  changes: ProductChange[]
  hasPrevData: boolean
  prevFromYM: string
  prevToYM: string
}

export const PRODUCT_ORDER = ['AL35B', 'AL65B', 'SOGGAE', 'BUNTAN', 'FESI75', 'FESI60', 'AL30', 'POSCO_AL30']
