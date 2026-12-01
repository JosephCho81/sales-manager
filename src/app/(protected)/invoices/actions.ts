'use server'

import type { User } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/server'
import { requireOwner } from '@/lib/auth'
import { logAudit } from '@/lib/audit'
import { toMessage } from '@/lib/error'
import { parsePaidAmount } from '@/lib/depreciation'
import {
  generateInvoices,
  generateCommissionInvoices,
  mapDeliveries,
  type InvoiceToCreate,
} from '@/lib/invoice-generator'
import { fetchInvoiceInputs } from './invoice-data'
import { parseAmountInput } from '@/lib/reconcile'
import { hydrateHolidays } from '@/lib/holidays'

/**
 * 계산서 재생성 — 입력을 반드시 서버에서 fresh 조회.
 * 클라이언트가 페이지 로드 시점 props로 생성한 rows를 받으면, 그 사이 등록된
 * 커미션이 누락된 채 전체 삭제·재삽입되어 계산서가 유실된다 (2026-07-03 사고).
 */
export async function regenerateInvoices(
  yearMonth: string,
): Promise<{ data?: unknown[] | null; error?: string }> {
  const auth = await requireOwner()
  if ('error' in auth) return { error: auth.error }

  let inputs
  try {
    // 지급일(휴일 보정)이 DB의 최신 공휴일로 계산되도록 생성 직전에 반영
    await hydrateHolidays()
    inputs = await fetchInvoiceInputs(yearMonth)
  } catch (e) {
    return { error: toMessage(e) }
  }

  const mapped = mapDeliveries(inputs.deliveries, inputs.fxRates)
  if (mapped.length === 0 && inputs.commissions.length === 0) {
    return { error: '이 달에 입고 데이터가 없거나 계약 정보가 없습니다.' }
  }

  const rows = [
    ...generateInvoices(mapped, yearMonth, inputs.monthlyDeps, inputs.carryRows),
    ...generateCommissionInvoices(inputs.commissions, yearMonth),
  ]
  if (rows.length === 0) {
    return { error: '생성된 계산서가 없습니다. 등록된 품목 타입을 확인하세요.' }
  }

  return replaceInvoices(auth.user, yearMonth, rows)
}

async function replaceInvoices(user: User, yearMonth: string, rows: InvoiceToCreate[]) {
  const supabase = createAdminClient()

  // 재생성 전 지급 완료 기록 보존
  // 커미션 계산서: delivery_ids[0](커미션 레코드 ID) + to_company
  // 납품 계산서:   product_id + from_company + to_company + invoice_type
  // 조회 실패를 무시하면 기존 지급완료 기록이 재생성 시 통째로 유실됨 — 명시적 중단
  // 대사 결과(020)도 같이 보존한다 — 미지급 계산서에도 붙을 수 있으므로
  // is_paid만으로 거르면 재생성 때 대사 기록이 통째로 날아간다
  const { data: existing, error: exErr } = await supabase
    .from('invoice_instructions')
    .select('delivery_ids, product_id, from_company, to_company, invoice_type, paid_at, paid_amount, actual_supply_amount, actual_vat_amount, reconciled_at, reconcile_memo')
    .eq('year_month', yearMonth)
    .or('is_paid.eq.true,reconciled_at.not.is.null')
  if (exErr) return { error: `기존 지급완료·대사 기록 조회 실패: ${exErr.message}` }

  // paid_amount(실입금액)도 함께 보존 — 재생성 때 날리면 감가 차액 기록이 소멸한다
  type PaidState = {
    paid_at: string | null
    paid_amount: number | null
    actual_supply_amount: number | null
    actual_vat_amount: number | null
    reconciled_at: string | null
    reconcile_memo: string | null
  }
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  const paidMap = new Map<string, PaidState>()
  for (const ex of (existing ?? [])) {
    const dids = ex.delivery_ids as string[] | null
    const state: PaidState = {
      paid_at: ex.paid_at,
      paid_amount: num(ex.paid_amount),
      actual_supply_amount: num(ex.actual_supply_amount),
      actual_vat_amount: num(ex.actual_vat_amount),
      reconciled_at: ex.reconciled_at,
      reconcile_memo: ex.reconcile_memo,
    }
    // product_id === null: commissions 테이블 기반 (동국/현대) → 커미션 레코드 ID 키
    // product_id !== null: 납품 기반 커미션 (소괴탄/분탄 등) → 상품 기반 키 (안정적)
    const stableKey = ex.invoice_type === 'commission' && ex.product_id === null && dids?.[0]
      ? `c:${dids[0]}:${ex.to_company}`
      : `d:${ex.product_id}:${ex.from_company}:${ex.to_company}:${ex.invoice_type}`
    paidMap.set(stableKey, state)
    // 구 형식(delivery_ids[0] 기반) 키도 저장해 첫 재생성 때 유실 방지
    if (ex.invoice_type === 'commission' && ex.product_id !== null && dids?.[0]) {
      paidMap.set(`c:${dids[0]}:${ex.to_company}`, state)
    }
  }

  const { error: delErr } = await supabase
    .from('invoice_instructions')
    .delete()
    .eq('year_month', yearMonth)
  if (delErr) return { error: delErr.message }

  const { data, error: insErr } = await supabase
    .from('invoice_instructions')
    .insert(rows)
    .select('*')
  if (insErr) return { error: insErr.message }
  // 보존 대상 원본을 남겨 두어 복원이 실패해도 audit_log에서 되살릴 수 있게 한다
  await logAudit(user, { table: 'invoice_instructions', rowId: yearMonth, action: 'update', before: { preserved: existing ?? [] }, after: { year_month: yearMonth, count: rows.length } })

  // paid_at + 대사 결과 복원
  if (paidMap.size > 0 && data) {
    type Row = { id: string; delivery_ids: string[] | null; product_id: string | null; from_company: string; to_company: string; invoice_type: string | null }
    // 복원 실패를 무시하면 결제·대사 기록이 조용히 사라진다 — 결과를 확인해 알린다
    const restored = await Promise.all(
      (data as Row[]).flatMap(row => {
        const key = row.invoice_type === 'commission' && row.product_id === null && row.delivery_ids?.[0]
          ? `c:${row.delivery_ids[0]}:${row.to_company}`
          : `d:${row.product_id}:${row.from_company}:${row.to_company}:${row.invoice_type}`
        const state = paidMap.get(key)
        if (!state) return []
        return supabase
          .from('invoice_instructions')
          .update({
            is_paid: state.paid_at !== null,
            paid_at: state.paid_at,
            paid_amount: state.paid_amount,
            actual_supply_amount: state.actual_supply_amount,
            actual_vat_amount: state.actual_vat_amount,
            reconciled_at: state.reconciled_at,
            reconcile_memo: state.reconcile_memo,
          })
          .eq('id', row.id)
      })
    )
    const failed = restored.filter(r => r.error)
    if (failed.length > 0) {
      return { error: `계산서는 재생성됐지만 결제·대사 기록 ${failed.length}건 복원 실패: ${failed[0].error!.message}. audit_log와 실물 계산서로 다시 입력해야 합니다.` }
    }

    // 복원 반영 후 최종 상태 반환
    const { data: finalData } = await supabase
      .from('invoice_instructions')
      .select('*')
      .eq('year_month', yearMonth)
      .order('created_at', { ascending: true })
    return { data: finalData }
  }

  return { data }
}

export async function updatePaidDate(
  id: string,
  paidDate: string | null,
  /** 실입금액. null = 계산서 총액대로 입금됨 */
  paidAmount: number | null = null,
) {
  const auth = await requireOwner()
  if ('error' in auth) return { error: auth.error }

  const supabase = createAdminClient()

  // 계산서 총액과 다른 금액을 사유 없이 저장하려는 시도를 서버에서 차단.
  // 허용하면 차액이 흔적 없이 사라진다 (2026-05 AL30 현대 감가 61,797원 사고)
  if (paidAmount !== null) {
    const { data: inv, error: iErr } = await supabase
      .from('invoice_instructions')
      .select('total_amount')
      .eq('id', id)
      .maybeSingle()
    if (iErr) return { error: `계산서 조회 실패: ${iErr.message}` }
    if (!inv) return { error: '대상 계산서가 없습니다. 새로고침 후 다시 시도하세요.' }
    const parsed = parsePaidAmount(paidAmount, Number(inv.total_amount))
    if (!parsed.ok) return { error: parsed.error }
    if (parsed.diff !== 0) {
      return { error: '계산서 총액과 다릅니다. 차액 사유(감가 등)를 함께 입력해야 저장됩니다.' }
    }
  }

  const { data, error } = await supabase
    .from('invoice_instructions')
    .update({
      is_paid: paidDate !== null,
      paid_at: paidDate,
      // 지급완료 취소 시 실입금액도 무효 (감가 레코드는 남으므로 감가 패널에서 별도 정리)
      ...(paidDate === null ? { paid_amount: null } : {}),
    })
    .eq('id', id)
    .select('id')
  if (error) return { error: error.message }
  // 0건 업데이트 = 재생성으로 이미 삭제된 행 — 조용히 성공 처리하면 지급일이
  // 사라진 것처럼 보이는 무결성 버그가 됨
  if (!data || data.length === 0) {
    return { error: '대상 계산서가 없습니다. 계산서가 재생성되었을 수 있으니 새로고침 후 다시 시도하세요.' }
  }
  await logAudit(auth.user, { table: 'invoice_instructions', rowId: id, action: 'update', after: { is_paid: paidDate !== null, paid_at: paidDate, paid_amount: paidDate === null ? null : paidAmount } })

  return { success: true }
}

/**
 * 실물 세금계산서 대사 — 실제 발행된 공급가액·부가세를 계산서 행에 기록한다.
 *
 * 값을 덮어쓰지 않고 "실물은 이랬다"를 따로 남기는 이유: 생성값을 실물에 맞춰
 * 고쳐 버리면 왜 달랐는지가 사라지고, 다음 달에 같은 실수를 반복한다.
 * 부가세가 어긋나는 감가 계산서는 여기서 확인한 값을 monthly_depreciations의
 * cost_vat_actual에 넣어야 계산서가 실물과 1원까지 같아진다.
 */
export async function reconcileInvoice(input: {
  invoiceId: string
  actualSupply: string | number
  actualVat: string | number
  memo?: string | null
}): Promise<{ error?: string; success?: true }> {
  const auth = await requireOwner()
  if ('error' in auth) return { error: auth.error }

  const supply = parseAmountInput(input.actualSupply)
  if (!supply.ok) return { error: `공급가액: ${supply.error}` }
  const vat = parseAmountInput(input.actualVat)
  if (!vat.ok) return { error: `부가세: ${vat.error}` }

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('invoice_instructions')
    .update({
      actual_supply_amount: supply.value,
      actual_vat_amount: vat.value,
      reconciled_at: new Date().toISOString(),
      reconcile_memo: input.memo?.trim() || null,
    })
    .eq('id', input.invoiceId)
    .select('id, supply_amount, vat_amount')
  if (error) return { error: error.message }
  if (!data || data.length === 0) return { error: '대상 계산서가 없습니다. 새로고침 후 다시 시도하세요.' }

  await logAudit(auth.user, {
    table: 'invoice_instructions', rowId: input.invoiceId, action: 'update',
    before: { supply_amount: Number(data[0].supply_amount), vat_amount: Number(data[0].vat_amount) },
    after: { actual_supply_amount: supply.value, actual_vat_amount: vat.value },
  })
  return { success: true }
}

/** 대사 취소 — 잘못 입력했을 때 미대사 상태로 되돌린다 */
export async function clearReconciliation(invoiceId: string): Promise<{ error?: string; success?: true }> {
  const auth = await requireOwner()
  if ('error' in auth) return { error: auth.error }

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('invoice_instructions')
    .update({
      actual_supply_amount: null,
      actual_vat_amount: null,
      reconciled_at: null,
      reconcile_memo: null,
    })
    .eq('id', invoiceId)
    .select('id')
  if (error) return { error: error.message }
  if (!data || data.length === 0) return { error: '대상 계산서가 없습니다. 새로고침 후 다시 시도하세요.' }

  await logAudit(auth.user, { table: 'invoice_instructions', rowId: invoiceId, action: 'update', after: { reconciled_at: null } })
  return { success: true }
}
