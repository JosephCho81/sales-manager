import { toMessage } from '@/lib/error'
import { createAdminClient } from '@/lib/supabase/server'
import FetchErrorView from '@/components/FetchErrorView'
import { depPolicyFor, yearEndCarryFor, YEAR_END_CARRY } from '@/lib/depreciation'
import { groupUnpaidCommissions, COMMISSION_PARTIES, type UnpaidCommissionRow } from '@/lib/settlement'
import SettlementClient, { type CarryView } from './SettlementClient'

export const dynamic = 'force-dynamic'

type SearchParams = Promise<{ year?: string }>

function todayKst(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
}

export default async function SettlementPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const today  = todayKst()
  const year   = /^\d{4}$/.test(params.year ?? '') ? params.year! : today.slice(0, 4)

  try {
    const supabase = createAdminClient()

    const { data: prods, error: pErr } = await supabase.from('products').select('id, name, display_name')
    if (pErr) throw new Error(`품목 조회 실패: ${pErr.message}`)
    const products = prods ?? []
    const labelById = new Map(products.map(p => [p.id, p.display_name ?? p.name]))
    const carryProducts = products.filter(p => depPolicyFor(p.name)?.carryParty === YEAR_END_CARRY.party)
    const soggae = products.find(p => p.name.toUpperCase() === YEAR_END_CARRY.product)

    // 그해 결제 일정에 잡힌 금화·나성 커미션 중 미지급분만 — 범위를 좁혀 조회
    const [cRes, dRes, iRes] = await Promise.all([
      supabase
        .from('invoice_instructions')
        .select('id, year_month, product_id, to_company, supply_amount, vat_amount, total_amount, payment_due_date, memo')
        .eq('invoice_type', 'commission')
        .eq('is_paid', false)
        .in('to_company', [...COMMISSION_PARTIES])
        .gte('year_month', `${year}-01`)
        .lte('year_month', `${year}-12`),
      supabase
        .from('monthly_depreciations')
        .select('product_id, year_month, amount')
        .in('product_id', carryProducts.map(p => p.id))
        .gte('year_month', `${year}-01`)
        .lte('year_month', `${year}-12`),
      soggae
        ? supabase
            .from('invoice_instructions')
            .select('year_month, supply_amount, payment_due_date, is_paid, paid_at, memo')
            .eq('product_id', soggae.id)
            .eq('to_company', YEAR_END_CARRY.party)
            .eq('delivery_year_month', `${year}-${YEAR_END_CARRY.month}`)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ])
    if (cRes.error) throw new Error(`커미션 조회 실패: ${cRes.error.message}`)
    if (dRes.error) throw new Error(`감가 조회 실패: ${dRes.error.message}`)
    if (iRes.error) throw new Error(`정리 계산서 조회 실패: ${iRes.error.message}`)

    const parties = groupUnpaidCommissions(
      (cRes.data ?? []) as UnpaidCommissionRow[],
      pid => (pid ? labelById.get(pid) ?? '품목 미상' : '커미션(동국/현대)'),
      today,
    )

    const nameById = new Map(carryProducts.map(p => [p.id, p.name]))
    const carryRows = (dRes.data ?? []).map(r => ({
      amount: Number(r.amount), year_month: r.year_month, productName: nameById.get(r.product_id) ?? '',
    }))
    const carry: CarryView = {
      ...yearEndCarryFor(carryRows, year),
      byMonth: carryRows
        .map(r => ({ yearMonth: r.year_month, product: r.productName.toUpperCase() === 'SOGGAE' ? '소괴탄' : '분탄', amount: r.amount }))
        .sort((a, b) => a.yearMonth.localeCompare(b.yearMonth) || a.product.localeCompare(b.product)),
      invoice: iRes.data
        ? {
            yearMonth: iRes.data.year_month,
            dueDate: iRes.data.payment_due_date,
            isPaid: iRes.data.is_paid,
            paidAt: iRes.data.paid_at,
          }
        : null,
    }

    return <SettlementClient key={year} year={year} parties={parties} carry={carry} today={today} />
  } catch (e) {
    return <FetchErrorView message={toMessage(e)} />
  }
}
