'use server'

import { createAdminClient } from '@/lib/supabase/server'
import { requireOwner } from '@/lib/auth'
import { logAudit } from '@/lib/audit'
import { COMMISSION_PARTIES } from '@/lib/settlement'

/**
 * 연간 정산 — 금화·나성 미지급 커미션을 한 번에 지급 완료 처리.
 * 결제 일정의 지급일 기록(updatePaidDate)과 같은 컬럼을 쓴다. 재생성 때도 보존된다.
 */
export async function markCommissionsPaid(
  ids: string[],
  paidDate: string,
): Promise<{ error?: string; success?: true }> {
  const auth = await requireOwner()
  if ('error' in auth) return { error: auth.error }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate)) return { error: '지급일 형식이 잘못되었습니다 (YYYY-MM-DD).' }
  if (ids.length === 0) return { error: '선택된 커미션이 없습니다.' }

  const supabase = createAdminClient()
  const { data: rows, error } = await supabase
    .from('invoice_instructions')
    .select('id, invoice_type, to_company, is_paid, total_amount')
    .in('id', ids)
  if (error) return { error: `계산서 조회 실패: ${error.message}` }

  // 화면에서 넘어온 id를 그대로 믿지 않는다 — 커미션이 아닌 계산서나 이미 처리된 건이 섞이면 거부
  const parties = COMMISSION_PARTIES as readonly string[]
  const bad = (rows ?? []).filter(r => r.invoice_type !== 'commission' || !parties.includes(r.to_company))
  if (bad.length > 0) return { error: '금화·나성 커미션이 아닌 계산서가 포함돼 있습니다.' }
  if ((rows ?? []).length !== ids.length) return { error: '일부 계산서가 없습니다. 재생성됐을 수 있으니 새로고침하세요.' }
  if ((rows ?? []).some(r => r.is_paid)) return { error: '이미 지급 완료된 건이 포함돼 있습니다. 새로고침하세요.' }

  const { data: updated, error: uErr } = await supabase
    .from('invoice_instructions')
    .update({ is_paid: true, paid_at: paidDate })
    .in('id', ids)
    .eq('is_paid', false)
    .select('id')
  if (uErr) return { error: uErr.message }
  if ((updated ?? []).length !== ids.length) {
    return { error: `${ids.length}건 중 ${(updated ?? []).length}건만 처리됐습니다. 새로고침 후 확인하세요.` }
  }
  await logAudit(auth.user, {
    table: 'invoice_instructions', rowId: null, action: 'update',
    after: { settlement: 'commission', ids, is_paid: true, paid_at: paidDate },
  })
  return { success: true }
}
