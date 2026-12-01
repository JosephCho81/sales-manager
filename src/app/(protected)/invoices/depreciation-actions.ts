'use server'

import { createAdminClient } from '@/lib/supabase/server'
import { requireOwner } from '@/lib/auth'
import { logAudit } from '@/lib/audit'
import { STALE_WRITE_ERROR } from '@/lib/optimistic'
import { parseMonthlyDepInput, parsePaidAmount, splitShortfall, depPolicyFor, depDeductMonths } from '@/lib/depreciation'
import { regenerateInvoices } from './actions'

/**
 * 감가 변경 후 영향받는 지급월 계산서 재생성.
 * 해당 품목·납품월들의 deliveries.invoice_month를 조회해 계산서가 이미 있는 월만 재생성
 * (없으면 스킵 — 최초 생성 시 fetchInvoiceInputs가 감가를 포함하므로 자동 반영).
 *
 * 귀속월(year_month)과 매입 차감월(cost_deduct_ym)이 다를 수 있어 둘 다 넘겨야 한다.
 */
async function regenAffectedMonths(productId: string, yearMonths: (string | null)[]): Promise<string | null> {
  const targets = Array.from(new Set(yearMonths.filter((m): m is string => !!m)))
  if (targets.length === 0) return null

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('deliveries')
    .select('invoice_month')
    .eq('product_id', productId)
    .in('year_month', targets)
  if (error) return `납품 조회 실패: ${error.message}`

  const months = Array.from(new Set(
    (data ?? []).map(d => d.invoice_month).filter((m): m is string => !!m)
  ))
  for (const m of months) {
    const { count, error: cErr } = await supabase
      .from('invoice_instructions')
      .select('id', { count: 'exact', head: true })
      .eq('year_month', m)
    if (cErr) return `계산서 조회 실패: ${cErr.message}`
    if (!count) continue
    const res = await regenerateInvoices(m)
    if (res.error) return `계산서 재생성 실패(${m}): ${res.error}`
  }
  return null
}

export async function upsertMonthlyDepreciation(input: {
  id?: string
  /** id가 있을 때 필수 — 화면에 띄운 시점의 updated_at (낙관적 잠금) */
  updated_at?: string | null
  product_id: string
  year_month: string
  amount: string | number
  memo?: string | null
  /**
   * 감가 대상 납품일 (YYYY-MM-DD) — 매출처가 "몇월 몇일분"으로 지정해 내려보낸 날짜.
   * 값이 있으면 `year_month`를 이 날짜의 월로 강제한다 (같은 값을 두 번 받지 않는다).
   */
  target_delivery_date?: string | null
  /**
   * 화림 매입에서 회수할 납품월. 규칙이 회수월 선택을 허용하는 품목(AL30·AL40)에서만 쓰인다.
   * 그 외 품목은 무시하고 규칙이 정한 값을 쓴다 — 클라이언트가 보낸 값으로
   * 렘코 매입 계산서에 감가가 붙는 일이 없어야 한다.
   */
  cost_deduct_ym?: string | null
  cost_vat_actual?: string | number | null
  /** 매입처에 별도 감가 계산서로 회수 — 규칙이 허용하는 품목(포스코 AL-30)에서만 반영된다 */
  cost_separate?: boolean
}): Promise<{ error?: string; success?: true }> {
  const auth = await requireOwner()
  if ('error' in auth) return { error: auth.error }
  if (!input.product_id) return { error: '품목이 지정되지 않았습니다.' }

  const supabase = createAdminClient()

  // 계산서 자동 반영이 안 되는 품목은 저장 자체를 막는다 —
  // 기록만 남으면 감가가 빠진 계산서가 조용히 발행된다 (UI의 disabled는 UX일 뿐)
  const { data: prod, error: pErr } = await supabase
    .from('products').select('name, display_name').eq('id', input.product_id).maybeSingle()
  if (pErr) return { error: `품목 조회 실패: ${pErr.message}` }
  if (!prod) return { error: '품목을 찾을 수 없습니다.' }
  const policy = depPolicyFor(prod.name)
  if (!policy) {
    return { error: `${prod.display_name ?? prod.name}은(는) 아직 감가 자동 반영을 지원하지 않습니다. 반영 규칙 확정 후 사용하세요.` }
  }

  // "몇월 몇일분"이 오면 귀속 납품월은 그 날짜의 월이다 — 같은 값을 두 번 받지 않는다
  const targetDate = input.target_delivery_date?.trim() || null
  if (targetDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    return { error: '감가 대상일 형식이 잘못되었습니다 (YYYY-MM-DD).' }
  }
  const yearMonth = targetDate ? targetDate.slice(0, 7) : input.year_month

  // 반영 위치는 클라이언트가 아니라 품목 규칙이 정한다. 화면에서 고를 수 있는 건
  // 회수월 하나뿐이고, 그것도 규칙이 허용하는 품목에서만 반영된다
  const months = depDeductMonths(policy, yearMonth, input.cost_deduct_ym)
  const parsed = parseMonthlyDepInput({
    ...input,
    year_month: yearMonth,
    sales_deduct_ym: months.sales_deduct_ym,
    cost_deduct_ym: months.cost_deduct_ym,
    no_cost_deduct: months.cost_deduct_ym === null,
  })
  if (!parsed.ok) return { error: parsed.error }


  // 매출이 감액된 달보다 회수가 앞설 수 없다 — 뒤바뀌면 회수 계산서가 먼저 나간다
  if (parsed.sales_deduct_ym && parsed.cost_deduct_ym !== null && parsed.cost_deduct_ym < parsed.sales_deduct_ym) {
    return { error: '매입 회수월은 매출 감액월보다 앞설 수 없습니다.' }
  }

  const row = {
    product_id: input.product_id,
    year_month: parsed.year_month,
    amount: parsed.amount,
    memo: parsed.memo,
    target_delivery_date: targetDate,
    sales_deduct_ym: parsed.sales_deduct_ym,
    cost_deduct_ym: parsed.cost_deduct_ym,
    cost_vat_actual: parsed.cost_vat_actual,
    // 허용 안 된 품목에서 true가 새면 그 품목 계산서 생성부는 이 값을 모르므로 회수가 조용히 사라진다
    cost_separate: policy.costSeparateChoosable && parsed.cost_deduct_ym !== null && input.cost_separate === true,
  }
  if (input.id && !input.updated_at) {
    return { error: '수정 대상 정보가 오래됐습니다. 새로고침 후 다시 시도하세요.' }
  }
  const q = input.id
    ? supabase.from('monthly_depreciations').update(row)
        .eq('id', input.id).eq('updated_at', input.updated_at!).select('id')
    : supabase.from('monthly_depreciations').insert(row).select('id')
  const { data, error } = await q
  if (error) {
    // 같은 품목·납품월 여러 건은 022에서 허용됐다 — 여기 걸리면 마이그레이션 미적용이다
    if (error.code === '23505') {
      return { error: '같은 품목·납품월 감가를 한 건으로 막는 제약이 DB에 남아 있습니다. 022_dep_allow_multiple_per_month.sql을 적용하세요.' }
    }
    // 대상일 컬럼은 023·024에서 만들어졌다 — 코드가 먼저 배포되면 여기로 떨어진다
    if (error.code === '42703') {
      return { error: `저장에 필요한 컬럼이 DB에 없습니다(${error.message}). 023·024·026 마이그레이션을 적용하세요.` }
    }
    return { error: error.message }
  }
  if (!data || data.length === 0) return { error: input.id ? STALE_WRITE_ERROR : '감가 저장 결과를 읽지 못했습니다.' }
  await logAudit(auth.user, {
    table: 'monthly_depreciations', rowId: data[0].id,
    action: input.id ? 'update' : 'insert', after: row,
  })

  const regenErr = await regenAffectedMonths(input.product_id, [parsed.year_month, parsed.cost_deduct_ym, parsed.sales_deduct_ym])
  if (regenErr) return { error: `감가는 저장됐지만 ${regenErr} — 지급 일정에서 "재생성"을 눌러 주세요.` }
  return { success: true }
}

export async function deleteMonthlyDepreciation(id: string): Promise<{ error?: string; success?: true }> {
  const auth = await requireOwner()
  if ('error' in auth) return { error: auth.error }

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('monthly_depreciations')
    .delete()
    .eq('id', id)
    .select('product_id, year_month, cost_deduct_ym, sales_deduct_ym')
  if (error) return { error: error.message }
  if (!data || data.length === 0) return { error: '대상 감가가 없습니다. 새로고침 후 다시 시도하세요.' }
  await logAudit(auth.user, { table: 'monthly_depreciations', rowId: id, action: 'delete', after: null })

  const regenErr = await regenAffectedMonths(data[0].product_id, [data[0].year_month, data[0].cost_deduct_ym, data[0].sales_deduct_ym])
  if (regenErr) return { error: `감가는 삭제됐지만 ${regenErr} — 지급 일정에서 "재생성"을 눌러 주세요.` }
  return { success: true }
}

/**
 * 실입금액이 우리 시스템 계산서 총액보다 적을 때 — 차액을 감가로 기록하고 지급완료 처리.
 *
 * 현대제철은 감가를 통보 없이 반영해 역발행하므로, 감가를 모르고 저장한 매출 금액이
 * 실제 세금계산서보다 크다. 차액을 감가로 기록하면
 *   ① 매출 계산서가 실제 역발행 금액으로 재생성되고 (커미션도 함께 감액)
 *   ② cost_deduct_ym 납품월 매입(화림) 계산서에서 자동 회수된다 (커미션도 함께 복구)
 * paid_amount는 실입금 사실 자체의 기록으로 남는다.
 */
export async function recordPaymentShortfall(input: {
  invoiceId: string
  paidDate: string
  paidAmount: string | number
  /** 매입에서 회수할 납품월 */
  costDeductYM: string
  memo?: string | null
}): Promise<{ error?: string; success?: true }> {
  const auth = await requireOwner()
  if ('error' in auth) return { error: auth.error }

  const supabase = createAdminClient()

  const { data: inv, error: iErr } = await supabase
    .from('invoice_instructions')
    .select('id, product_id, delivery_year_month, total_amount, vat_amount, from_company, to_company')
    .eq('id', input.invoiceId)
    .maybeSingle()
  if (iErr) return { error: `계산서 조회 실패: ${iErr.message}` }
  if (!inv) return { error: '대상 계산서가 없습니다. 계산서가 재생성되었을 수 있으니 새로고침 후 다시 시도하세요.' }
  if (!inv.product_id || !inv.delivery_year_month) {
    return { error: '품목·납품월이 없는 계산서(커미션 등)는 감가로 기록할 수 없습니다.' }
  }

  // 감가 자동 반영이 안 되는 품목은 차액을 감가로 기록해봐야 계산서에 반영되지 않는다
  const { data: prod, error: pErr } = await supabase
    .from('products').select('name, display_name').eq('id', inv.product_id).maybeSingle()
  if (pErr) return { error: `품목 조회 실패: ${pErr.message}` }
  const policy = prod ? depPolicyFor(prod.name) : null
  if (!policy) {
    return { error: `${prod?.display_name ?? '이 품목'}은(는) 아직 감가 자동 반영을 지원하지 않습니다. 차액 원인을 먼저 확인하세요.` }
  }
  // 이 기능은 "매출이 감액 역발행돼 덜 들어온 차액을 매입에서 회수"하는 흐름 전용이다.
  // 매출을 깎지 않는 품목(분탄)이나 매입에서 회수하지 않는 품목(소괴탄 — 렘코 계산서에
  // 감가를 붙일 수 없다)에 쓰면 계산서와 어긋난 감가가 남는다
  if (!policy.salesParty || !policy.costParty) {
    return { error: `${prod?.display_name ?? '이 품목'}의 실입금 차액은 감가로 자동 처리할 수 없습니다. 감가 관리에서 직접 입력하세요.` }
  }

  const total  = Number(inv.total_amount)
  const parsed = parsePaidAmount(input.paidAmount, total)
  if (!parsed.ok) return { error: parsed.error }
  if (parsed.diff === 0) {
    return { error: '차액이 없습니다. 일반 지급완료로 처리하세요.' }
  }

  // 차액 → 공급가액/부가세 역산. 부가세 규칙과 안 맞으면 감가 외 원인이므로 저장 거부
  const split = splitShortfall(parsed.diff, Number(inv.vat_amount) > 0)
  if (!split.ok) return { error: split.error }

  const months = depDeductMonths(policy, inv.delivery_year_month, input.costDeductYM)
  const depInput = parseMonthlyDepInput({
    year_month: inv.delivery_year_month,
    amount: split.supply,
    memo: input.memo ?? `${inv.from_company} 입금 차감 — 실입금 ${parsed.amount.toLocaleString('ko-KR')}원`,
    sales_deduct_ym: months.sales_deduct_ym,
    cost_deduct_ym: months.cost_deduct_ym,
    no_cost_deduct: months.cost_deduct_ym === null,
  })
  if (!depInput.ok) return { error: depInput.error }
  if (depInput.cost_deduct_ym !== null && depInput.cost_deduct_ym < depInput.year_month) {
    return { error: '회수 납품월은 감가 발생 납품월보다 앞설 수 없습니다.' }
  }

  const depRow = {
    product_id: inv.product_id,
    year_month: depInput.year_month,
    amount: depInput.amount,
    memo: depInput.memo,
    sales_deduct_ym: depInput.sales_deduct_ym,
    cost_deduct_ym: depInput.cost_deduct_ym,
  }
  const { data: depIns, error: depErr } = await supabase
    .from('monthly_depreciations')
    .insert(depRow)
    .select('id')
  if (depErr) {
    if (depErr.code === '23505') {
      return { error: '같은 품목·납품월 감가를 한 건으로 막는 제약이 DB에 남아 있습니다. 022_dep_allow_multiple_per_month.sql을 적용하세요.' }
    }
    return { error: `감가 기록 실패: ${depErr.message}` }
  }
  const depId = depIns![0].id

  const { data: updated, error: uErr } = await supabase
    .from('invoice_instructions')
    .update({ is_paid: true, paid_at: input.paidDate, paid_amount: parsed.amount })
    .eq('id', input.invoiceId)
    .select('id')
  if (uErr || !updated || updated.length === 0) {
    // 트랜잭션이 없으므로 감가만 남는 상태를 방지 — 보상 삭제
    await supabase.from('monthly_depreciations').delete().eq('id', depId)
    return { error: `실입금액 저장 실패: ${uErr?.message ?? '대상 계산서가 없습니다.'} — 감가 기록도 취소했습니다.` }
  }

  await logAudit(auth.user, { table: 'monthly_depreciations', rowId: depId, action: 'insert', after: depRow })
  await logAudit(auth.user, {
    table: 'invoice_instructions', rowId: input.invoiceId, action: 'update',
    after: { is_paid: true, paid_at: input.paidDate, paid_amount: parsed.amount },
  })

  const regenErr = await regenAffectedMonths(inv.product_id, [depInput.year_month, depInput.cost_deduct_ym])
  if (regenErr) return { error: `기록은 저장됐지만 ${regenErr} — 지급 일정에서 "재생성"을 눌러 주세요.` }
  return { success: true }
}

export async function setDepreciationSettled(id: string, settled: boolean): Promise<{ error?: string; success?: true }> {
  const auth = await requireOwner()
  if ('error' in auth) return { error: auth.error }

  const supabase = createAdminClient()
  // 정산완료는 계산서 금액에 영향 없음 — 재생성 불필요
  const settled_at = settled ? new Date().toISOString() : null
  const { data, error } = await supabase
    .from('monthly_depreciations')
    .update({ settled_at })
    .eq('id', id)
    .select('id')
  if (error) return { error: error.message }
  if (!data || data.length === 0) return { error: '대상 감가가 없습니다. 새로고침 후 다시 시도하세요.' }
  await logAudit(auth.user, { table: 'monthly_depreciations', rowId: id, action: 'update', after: { settled_at } })
  return { success: true }
}
