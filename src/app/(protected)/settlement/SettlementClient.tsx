'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { fmtKrw } from '@/lib/margin'
import { toMessage } from '@/lib/error'
import { useCanEdit } from '@/components/RoleProvider'
import type { PartyUnpaid } from '@/lib/settlement'
import type { YearEndCarry } from '@/lib/depreciation'
import { markCommissionsPaid } from './actions'

export type CarryView = YearEndCarry & {
  byMonth: Array<{ yearMonth: string; product: string; amount: number }>
  /** 그해 12월분 소괴탄 렘코 매입 계산서. null = 아직 생성 안 됨 */
  invoice: { yearMonth: string; dueDate: string | null; isPaid: boolean; paidAt: string | null } | null
}

/** 금화·나성 카드의 열 너비를 같게 — 품목명 길이에 따라 열이 흔들리지 않게 */
function ColWidths() {
  return (
    <colgroup>
      <col className="w-[22%]" />
      <col className="w-[30%]" />
      <col className="w-[24%]" />
      <col className="w-[24%]" />
    </colgroup>
  )
}

export default function SettlementClient({ year, parties, carry, today }: {
  year: string
  parties: PartyUnpaid[]
  carry: CarryView
  today: string
}) {
  const router  = useRouter()
  const canEdit = useCanEdit()
  const [busy, setBusy]   = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [paidDate, setPaidDate] = useState(today)

  async function pay(p: PartyUnpaid) {
    setBusy(p.party); setError(null)
    try {
      const res = await markCommissionsPaid(p.items.map(i => i.id), paidDate)
      if (res.error) setError(res.error)
      else router.refresh()
    } catch (e) {
      setError(toMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const y = Number(year)

  return (
    <div className="p-4 md:p-6 max-w-5xl">
      <div className="mb-5 flex items-center gap-3">
        <h1 className="text-lg font-bold text-gray-900">연간 정산</h1>
        <div className="ml-auto flex items-center gap-1 text-sm">
          <button onClick={() => router.push(`/settlement?year=${y - 1}`)} className="px-2 py-1 rounded hover:bg-gray-100">◀</button>
          <span className="tabular-nums font-medium">{year}년</span>
          <button onClick={() => router.push(`/settlement?year=${y + 1}`)} className="px-2 py-1 rounded hover:bg-gray-100">▶</button>
        </div>
      </div>

      {error && <p className="mb-4 rounded bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <section className="mb-8">
        <div className="mb-2 flex items-end gap-3">
          <h2 className="text-sm font-bold text-gray-800">금화·나성 미지급 커미션</h2>
          <span className="text-xs text-gray-400">{year}년 결제 일정 기준, 지급일이 지났는데 결제 완료 안 된 커미션 계산서</span>
          {canEdit && (
            <label className="ml-auto text-xs text-gray-500">
              지급일{' '}
              <input type="date" value={paidDate} onChange={e => setPaidDate(e.target.value)}
                className="border border-gray-300 rounded px-1.5 py-0.5 text-xs" />
            </label>
          )}
        </div>
        {/* 두 카드의 높이·열 너비를 맞춘다 — 행 수가 달라도 합계 줄과 버튼이 같은 높이에 온다 */}
        <div className="grid gap-4 md:grid-cols-2 items-stretch">
          {parties.map(p => (
            <div key={p.party} className="card p-4 flex flex-col">
              <div className="flex items-baseline gap-2">
                <p className="font-bold text-gray-900">{p.party}</p>
                <p className="ml-auto tabular-nums font-bold text-gray-900">{fmtKrw(p.total)}</p>
              </div>
              <div className="flex-1">
                {p.items.length === 0 ? (
                  <p className="mt-2 text-sm text-gray-400">미지급 없음</p>
                ) : (
                  <table className="mt-2 w-full table-fixed text-sm">
                    <ColWidths />
                    <thead>
                      <tr className="text-xs text-gray-400">
                        <th className="text-left font-normal">결제월</th>
                        <th className="text-left font-normal">품목</th>
                        <th className="text-right font-normal">공급가</th>
                        <th className="text-right font-normal">합계(VAT)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.items.map(i => (
                        <tr key={i.id} className="border-t border-gray-100">
                          <td className="py-1 tabular-nums">{i.yearMonth}</td>
                          <td className="py-1 truncate">{i.productLabel}</td>
                          <td className="py-1 text-right tabular-nums">{fmtKrw(i.supply)}</td>
                          <td className="py-1 text-right tabular-nums">{fmtKrw(i.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <table className="mt-2 w-full table-fixed text-sm">
                <ColWidths />
                <tbody>
                  <tr className="border-t border-gray-300 font-bold">
                    <td className="py-1" colSpan={2}>합계 {p.items.length}건</td>
                    <td className="py-1 text-right tabular-nums">{fmtKrw(p.supply)}</td>
                    <td className="py-1 text-right tabular-nums">{fmtKrw(p.total)}</td>
                  </tr>
                </tbody>
              </table>
              <p className="mt-1 h-4 text-xs text-gray-400">
                {p.notDueCount > 0 ? `지급일 전 ${p.notDueCount}건은 정상 일정이라 제외` : ''}
              </p>
              {canEdit && (
                <button onClick={() => pay(p)} disabled={busy !== null || p.items.length === 0}
                  className="mt-3 w-full rounded border border-gray-300 py-1.5 text-sm hover:bg-gray-50 disabled:opacity-50">
                  {busy === p.party ? '처리 중…' : `${p.items.length}건 ${paidDate} 지급 완료 처리`}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      <section>
        <div className="mb-2 flex items-end gap-3">
          <h2 className="text-sm font-bold text-gray-800">렘코 연말 정리</h2>
          <span className="text-xs text-gray-400">{year}년 12월분 소괴탄 렘코 매입 계산서에서 &lsquo;감가&rsquo;로 차감 (렘코 지시)</span>
        </div>
        <div className="card p-4">
          <dl className="space-y-1 text-sm max-w-sm">
            <div className="flex justify-between"><dt className="text-gray-500">소괴탄 감가 (받을 돈)</dt><dd className="tabular-nums">{fmtKrw(carry.receive)}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500">분탄 감가 (돌려줄 돈)</dt><dd className="tabular-nums">− {fmtKrw(carry.pay)}</dd></div>
            <div className="flex justify-between border-t border-gray-200 pt-1 font-bold">
              <dt>렘코 매입에서 차감</dt><dd className="tabular-nums">{fmtKrw(carry.net)}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-gray-500">
            {carry.invoice
              ? `${year}-12분 렘코 매입 계산서 생성됨 (결제월 ${carry.invoice.yearMonth}, 지급일 ${carry.invoice.dueDate ?? '-'}) — ${carry.invoice.isPaid ? `결제 완료 ${carry.invoice.paidAt ?? ''}` : '결제 전'}`
              : `${year}-12분 소괴탄 입고가 아직 없습니다. 입고를 넣으면 결제 일정에서 이 금액이 자동 차감됩니다. 그 전에 들어오는 감가도 합산됩니다.`}
          </p>
          {carry.byMonth.length > 0 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-xs text-gray-400">감가 내역 {carry.byMonth.length}건</summary>
              <table className="mt-2 text-sm">
                <tbody>
                  {carry.byMonth.map((r, i) => (
                    <tr key={i}>
                      <td className="pr-4 tabular-nums text-gray-500">{r.yearMonth}</td>
                      <td className="pr-4">{r.product}</td>
                      <td className="text-right tabular-nums">{fmtKrw(r.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </div>
      </section>
    </div>
  )
}
