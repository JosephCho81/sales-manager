import 'server-only'
import { shiftMonths } from '@/lib/date'
import { createAdminClient } from '@/lib/supabase/server'
import { YEAR_END_CARRY, depPolicyFor } from '@/lib/depreciation'
import type { DeliveryRawForInvoice, FxRateRaw, CommissionForInvoice, MonthlyDepInput, CarryDepRow } from '@/lib/invoice-generator'

export type InvoiceInputs = {
  deliveries: DeliveryRawForInvoice[]
  fxRates: FxRateRaw[]
  commissions: CommissionForInvoice[]
  monthlyDeps: MonthlyDepInput[]
  /** 12월분 소괴탄이 있을 때만 — 그해 렘코 연말 정리 대상 감가(소괴탄·분탄). 없으면 undefined */
  carryRows?: CarryDepRow[]
  /**
   * 이 달 계산서 입력의 변경 시각 — 품목별 (입고 등록·수정·삭제, 단가 수정, 감가 수정 / 커미션 등록은 product_id null).
   * 저장된 계산서보다 나중이면 "입력이 바뀐 뒤 재생성 안 됨"이다. 계산 규칙이 나중에 바뀐
   * 과거 발행분의 차이와 구분하려고 쓴다. FeSi 환율(fx_rates)은 시각 컬럼이 없어 빠진다
   */
  inputChanges: Array<{ product_id: string | null; at: string }>
}

/**
 * 계산서 생성 입력(입고·환율·커미션)을 DB에서 직접 조회.
 * 페이지 렌더와 재생성 액션이 공유 — 재생성이 클라이언트 props(로드 시점 스냅샷)를
 * 신뢰하면 그 사이 등록된 커미션이 통째로 누락된 채 전체 교체되므로(2026-07-03 현대제철
 * 커미션 유실 사고) 반드시 이 함수로 fresh 조회한다.
 */
export async function fetchInvoiceInputs(yearMonth: string): Promise<InvoiceInputs> {
  const supabase = createAdminClient()

  const dongkukCommMonth  = shiftMonths(yearMonth, -2)
  const hyundaiCommMonth  = shiftMonths(yearMonth, -1)

  const [dRes, fxRes, cRes] = await Promise.all([
    // 1) 해당 월 입고 (invoice_month 기준)
    supabase
      .from('deliveries')
      .select(`
        id, year_month, invoice_month, delivery_date, product_id,
        quantity_kg, depreciation_amount, updated_at,
        product:products(id, name, display_name, vat),
        contract:contracts(id, sell_price, cost_price, currency, reference_exchange_rate, updated_at)
      `)
      .eq('invoice_month', yearMonth)
      .order('created_at', { ascending: true }),

    // 2) FeSi용 BL 날짜 기준 환율
    //    상한은 다음 달 1일 미만 — '${yearMonth}-31'은 30일까지인 달에서
    //    잘못된 날짜(22008)로 쿼리가 실패하던 버그 수정
    supabase
      .from('fx_rates')
      .select('id, bl_date, product_id, rate_krw_per_usd')
      .gte('bl_date', `${yearMonth}-01`)
      .lt('bl_date', `${shiftMonths(yearMonth, 1)}-01`),

    // 3) 커미션 조회 — 동국제강=M-2, 현대제철=M-1 고정 오프셋
    supabase
      .from('commissions')
      .select('id, year_month, company, commission_amount, memo, created_at')
      .in('year_month', [dongkukCommMonth, hyundaiCommMonth])
      .order('created_at', { ascending: true }),
  ])

  if (dRes.error)  throw new Error(`입고 조회 실패: ${dRes.error.message}`)
  if (fxRes.error) throw new Error(`환율 조회 실패: ${fxRes.error.message}`)
  // 실패 시 조용히 빈 배열로 폴백하면 커미션이 누락됨 — 명시적 throw
  if (cRes.error)  throw new Error(`커미션 조회 실패: ${cRes.error.message}`)

  // 커미션: 회사별 월 매칭 검증 (동국제강=M-2, 현대제철=M-1만 허용)
  const commissions = ((cRes.data ?? []) as unknown as CommissionForInvoice[]).filter(c =>
    (c.company === '동국제강' && c.year_month === dongkukCommMonth) ||
    (c.company === '현대제철' && c.year_month === hyundaiCommMonth)
  )

  const deliveries = (dRes.data ?? []) as unknown as DeliveryRawForInvoice[]

  // 월별 감가 — 조회된 납품월들만 좁게 조회 (분탄 offset=1: 지급월 M → 납품월 M−1)
  // year_month(귀속월)와 cost_deduct_ym(차감월)이 다른 감가가 있으므로 둘 다 매칭해야 한다.
  // year_month만 보면 2026-05 귀속 AL30 감가가 2026-07 납품분 계산서 생성 시 누락된다.
  const ymList = Array.from(new Set(deliveries.map(d => d.year_month)))
  let monthlyDeps: MonthlyDepInput[] = []
  if (ymList.length > 0) {
    const inList = ymList.map(m => `"${m}"`).join(',')
    const mdRes = await supabase
      .from('monthly_depreciations')
      .select('product_id, year_month, amount, sales_deduct_ym, cost_deduct_ym, cost_vat_actual, cost_separate, updated_at')
      .or(`year_month.in.(${inList}),cost_deduct_ym.in.(${inList}),sales_deduct_ym.in.(${inList})`)
    // 조용히 빈 배열로 폴백하면 감가 누락된 총액 계산서가 발행됨 — 명시적 throw
    if (mdRes.error) throw new Error(`월별 감가 조회 실패: ${mdRes.error.message}`)
    monthlyDeps = ((mdRes.data ?? []) as MonthlyDepInput[]).map(md => ({
      ...md,
      amount: Number(md.amount),
      cost_vat_actual: md.cost_vat_actual == null ? null : Number(md.cost_vat_actual),
    }))
  }

  // 렘코 연말 정리 — 12월분 소괴탄 렘코 매입에서 그해 소괴탄·분탄 감가 잔액을 뺀다.
  // 그해 행만 좁게 조회한다 (정산완료 여부는 보지 않는다 — yearEndCarryFor 참조)
  let carryRows: CarryDepRow[] | undefined
  const carryChanges: Array<{ product_id: string; at: string }> = []
  const decCarry = deliveries.find(d =>
    (d as unknown as { product?: { name?: string } }).product?.name?.toUpperCase() === YEAR_END_CARRY.product
    && d.year_month.slice(5, 7) === YEAR_END_CARRY.month)
  if (decCarry) {
    const year = decCarry.year_month.slice(0, 4)
    const { data: prods, error: pErr } = await supabase.from('products').select('id, name')
    if (pErr) throw new Error(`품목 조회 실패: ${pErr.message}`)
    const carryProducts = (prods ?? []).filter(p => depPolicyFor(p.name)?.carryParty === YEAR_END_CARRY.party)
    const nameById = new Map(carryProducts.map(p => [p.id, p.name]))
    const cRes2 = await supabase
      .from('monthly_depreciations')
      .select('product_id, year_month, amount, updated_at')
      .in('product_id', carryProducts.map(p => p.id))
      .gte('year_month', `${year}-01`)
      .lte('year_month', `${year}-12`)
    if (cRes2.error) throw new Error(`연말 정리 감가 조회 실패: ${cRes2.error.message}`)
    carryRows = (cRes2.data ?? []).map(r => ({
      amount: Number(r.amount), year_month: r.year_month, productName: nameById.get(r.product_id) ?? '',
    }))
    // 연말 정리 대상 감가가 바뀌면 12월분 소괴탄 계산서가 바뀐다 — 변경 감지에 소괴탄으로 넣는다
    for (const r of cRes2.data ?? []) {
      if (r.updated_at) carryChanges.push({ product_id: decCarry.product_id, at: r.updated_at })
    }
  }

  // 삭제된 입고는 행이 없으니 감사 로그에서 찾는다 (deleteDelivery가 before에 행 전체를 남김)
  const { data: delLog, error: delErr } = await supabase
    .from('audit_log')
    .select('created_at, before')
    .eq('table_name', 'deliveries')
    .eq('action', 'delete')
    .eq('before->>invoice_month', yearMonth)
  if (delErr) throw new Error(`감사 로그 조회 실패: ${delErr.message}`)

  type Stamped = { product_id: string; updated_at?: string; contract?: { updated_at?: string } | null }
  const inputChanges: InvoiceInputs['inputChanges'] = []
  const push = (product_id: string | null, at: string | null | undefined) => { if (at) inputChanges.push({ product_id, at }) }
  for (const d of deliveries as unknown as Stamped[]) { push(d.product_id, d.updated_at); push(d.product_id, d.contract?.updated_at) }
  for (const d of monthlyDeps as unknown as Stamped[]) push(d.product_id, d.updated_at)
  for (const c of commissions as unknown as Array<{ created_at?: string }>) push(null, c.created_at)
  for (const c of carryChanges) push(c.product_id, c.at)
  for (const r of (delLog ?? []) as Array<{ created_at: string; before: { product_id?: string } | null }>) {
    push(r.before?.product_id ?? null, r.created_at)
  }

  return {
    inputChanges,
    deliveries,
    fxRates: (fxRes.data ?? []) as unknown as FxRateRaw[],
    commissions,
    monthlyDeps,
    carryRows,
  }
}
