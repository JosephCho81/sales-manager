/**
 * 월별 감가 — 입력 검증·누계·계산서 배지 판정 순수 함수
 * 돈 입력은 결정적 검증: 음수/0/소수/비숫자 거부, 월 형식 강제
 *
 * 감가가 계산서에 반영되는 방식은 두 컬럼으로만 표현된다.
 *   sales_deduct_ym : 그달 매출 계산서가 감액 발행됐는가 (마진·커미션도 같이 움직인다)
 *   cost_deduct_ym  : 어느 달 매입 계산서에서 차감하는가. null = 어느 계산서도 건드리지 않음
 *
 * 두 값은 담당자가 고르는 게 아니라 품목의 거래 구조로 정해진다 — DEP_POLICIES 참조.
 * 상세 배경은 docs/al30-depreciation-2026-05.md
 */
import type { MonthlyDepreciation } from '@/types'

const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export type MonthlyDepInputRaw = {
  year_month: string
  amount: string | number
  memo?: string | null
  /** 매출 입금이 감액된 납품월. null = 매출 영향 없음(보관형) */
  sales_deduct_ym?: string | null
  /** 매입 계산서에서 차감할 납품월. 미지정 시 year_month(당월 차감) */
  cost_deduct_ym?: string | null
  /**
   * true면 어느 매입 계산서에서도 차감하지 않는다 — 렘코가 매입처인 품목(소괴탄).
   * 빈 문자열(= 기본값 사용)과 구분해야 하므로 별도 플래그로 받는다.
   */
  no_cost_deduct?: boolean
  /** 감가 반영 매입 계산서의 실제 부가세. 빈 값 = 계산값 사용 */
  cost_vat_actual?: string | number | null
}

export type ParsedMonthlyDep =
  | {
      ok: true
      year_month: string
      amount: number
      memo: string | null
      sales_deduct_ym: string | null
      /** null = 어느 매입 계산서에서도 차감하지 않음 (연말 별도 정리) */
      cost_deduct_ym: string | null
      cost_vat_actual: number | null
    }
  | { ok: false; error: string }

export function parseMonthlyDepInput(raw: MonthlyDepInputRaw): ParsedMonthlyDep {
  if (!YM_RE.test(raw.year_month)) {
    return { ok: false, error: '월 형식이 잘못되었습니다 (YYYY-MM).' }
  }
  const amount = typeof raw.amount === 'number'
    ? raw.amount
    : Number(String(raw.amount).replace(/,/g, '').trim() || NaN)
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: '감가 금액은 0보다 큰 숫자여야 합니다.' }
  }
  if (!Number.isInteger(amount)) {
    return { ok: false, error: '감가 금액은 원 단위 정수여야 합니다.' }
  }

  const sales = raw.sales_deduct_ym?.trim() || null
  if (sales !== null && !YM_RE.test(sales)) {
    return { ok: false, error: '매출 감액월 형식이 잘못되었습니다 (YYYY-MM).' }
  }
  // 미지정 = 당월 매입 차감(분탄 기존 동작). no_cost_deduct면 계산서 회수 자체가 없다
  const cost = raw.no_cost_deduct ? null : (raw.cost_deduct_ym?.trim() || raw.year_month)
  if (cost !== null && !YM_RE.test(cost)) {
    return { ok: false, error: '매입 차감월 형식이 잘못되었습니다 (YYYY-MM).' }
  }
  // 보관형은 매입 차감이 유일한 반영 수단 — 둘 다 없으면 계산서에 아무 영향이 없는 유령 행이 된다
  if (cost === null && sales === null) {
    return { ok: false, error: '매출 감액월과 매입 차감월이 모두 없으면 계산서에 반영할 수 없습니다.' }
  }

  // 실물 계산서 부가세 — 거래처 반올림 관례가 달마다 달라 공식으로 못 맞추는 경우의 탈출구.
  // 빈 값은 "계산값 사용"이고, 0은 유효한 입력(면세)이므로 빈 문자열과 0을 구분해야 한다
  const vatRaw = typeof raw.cost_vat_actual === 'string'
    ? raw.cost_vat_actual.replace(/,/g, '').trim()
    : raw.cost_vat_actual
  let costVat: number | null = null
  if (vatRaw !== null && vatRaw !== undefined && vatRaw !== '') {
    costVat = Number(vatRaw)
    if (!Number.isFinite(costVat) || !Number.isInteger(costVat) || costVat < 0) {
      return { ok: false, error: '실제 부가세는 0 이상의 원 단위 정수여야 합니다.' }
    }
  }

  return {
    ok: true,
    year_month: raw.year_month,
    amount,
    memo: raw.memo?.trim() || null,
    sales_deduct_ym: sales,
    cost_deduct_ym: cost,
    cost_vat_actual: costVat,
  }
}

// ── 품목별 감가 반영 규칙 ──────────────────────────────────

/**
 * 감가가 어느 계산서에 어떻게 반영되는지는 품목의 거래 구조로 이미 정해져 있다.
 * 담당자에게 "보관형이냐 통과형이냐"를 묻지 않고 이 표에서 끌어낸다 — 유형을 손으로
 * 고르게 하면 뒤바뀐 순간 커미션이 조용히 틀린다.
 *
 * 렘코는 상장을 준비 중이라, 최종 납품처 감가를 렘코가 부담한 형태로 계산서에 찍히면
 * 총액매출이 순액매출로 잡혀 매출 규모가 달라진다. 그래서 **월중 렘코 계산서에는
 * 감가를 붙이지 않는다** — 소괴탄 감가는 잔액으로 쌓고, 분탄은 동창 매입에서 차감한
 * 금액이 통장에 남으므로 같은 잔액에 반대 방향으로 들어간다. 이 잔액은 한 해에 한 번,
 * 그해 12월분 소괴탄 렘코 매입 계산서에서 '감가'로 차감해 정리한다(YEAR_END_CARRY).
 */
export type DepPolicy = {
  /** DB products.name 접두어 (AL40은 'AL40고품위알믹스'로 저장돼 있다) */
  product: string
  /** 매출 계산서를 감액 발행하는 거래처. null = 매출 총액 유지 */
  salesParty: string | null
  /** 감가를 차감할 매입처. null = 매입 계산서를 건드리지 않는다 */
  costParty: string | null
  /** 매입 차감월이 건별 합의인가. false면 귀속 납품월과 같은 달에 차감 */
  costMonthChosen: boolean
  /** 계산서에 반영되지 않고 쌓이는 잔액의 상대 거래처. null = 잔액 없음 */
  carryParty: string | null
  /** 잔액 방향 — receive: 우리가 받을 돈, pay: 우리가 돌려줄 돈 */
  carryDirection: 'receive' | 'pay' | null
  /**
   * 매입 계산서 발행 뒤에 들어온 감가를 매입 계산서에서 빼지 않고 한국에이원이 매입처에
   * 별도 감가 계산서를 발행해 회수할 수 있는가 (행마다 `cost_separate`로 고른다).
   * 어느 쪽이든 같은 달에 회수되므로 마진·커미션은 같다 — 계산서 장수만 달라진다
   */
  costSeparateChoosable: boolean
  /** 입력 화면에 그대로 뿌리는 평문 설명 */
  summary: string
}

const DEP_POLICIES: readonly DepPolicy[] = [
  {
    product: 'BUNTAN',
    salesParty: null,
    costParty: '동창',
    costMonthChosen: false,
    carryParty: '렘코',
    carryDirection: 'pay',
    costSeparateChoosable: false,
    summary: '동창 매입 계산서에서 같은 달에 차감합니다. 렘코 매출과 커미션은 총액 그대로 두고, 차감한 금액은 그해 12월분 소괴탄 렘코 매입에서 정리합니다.',
  },
  {
    product: 'SOGGAE',
    salesParty: '동국제강',
    costParty: null,
    costMonthChosen: false,
    carryParty: '렘코',
    carryDirection: 'receive',
    costSeparateChoosable: false,
    summary: '동국제강이 감가를 뺀 금액으로 역발행하므로 매출과 커미션이 그달에 줄어듭니다. 렘코 매입은 전액 그대로 지급하고, 그 차액은 그해 12월분 소괴탄 렘코 매입에서 ‘감가’로 차감합니다.',
  },
  {
    product: 'AL30',
    salesParty: '현대제철',
    costParty: '화림',
    costMonthChosen: true,
    carryParty: null,
    carryDirection: null,
    costSeparateChoosable: false,
    summary: '현대제철이 감가를 뺀 금액으로 역발행하므로 매출과 커미션이 그달에 줄고, 지정한 달의 화림 매입 계산서에서 되돌아옵니다.',
  },
  {
    product: 'AL40',
    salesParty: '현대제철',
    costParty: '화림',
    costMonthChosen: true,
    carryParty: null,
    carryDirection: null,
    costSeparateChoosable: false,
    summary: '현대제철이 감가를 뺀 금액으로 역발행하므로 매출과 커미션이 그달에 줄고, 지정한 달의 화림 매입 계산서에서 되돌아옵니다.',
  },
  {
    // 포스코 AL-30(대성금속 매입) — 현대 AL30과 거래처·계산서 구조가 달라 별도 품목.
    // 이름이 'AL30'으로 시작하면 위 AL30 규칙에 잡히므로 POSCO_ 접두어를 쓴다
    product: 'POSCO_AL30',
    salesParty: '포스코',
    costParty: '대성금속',
    costMonthChosen: false,
    carryParty: null,
    carryDirection: null,
    costSeparateChoosable: true,
    summary: '포스코가 발행한 감가 계산서만큼 매출이 줄고, 같은 달 대성금속 매입에서 차감(또는 한국에이원이 대성금속에 별도 감가 계산서 발행)해 회수합니다. 마진·커미션은 변하지 않습니다.',
  },
] as const

/**
 * 렘코 연말 정리 — 렘코 지시(2026-12-01 사용자 확인).
 * 그해 소괴탄 감가(받을 돈) − 분탄 감가(돌려줄 돈)를 그해 12월분 소괴탄 렘코 매입
 * 계산서에서 품목명 '감가'로 차감한다(1월 10일 결제분). 커미션은 움직이지 않는다 —
 * 이 잔액은 이미 각 달에 3사 배분이 끝난 돈이다.
 */
export const YEAR_END_CARRY = { party: '렘코', product: 'SOGGAE', month: '12' } as const

export type YearEndCarry = {
  /** 우리가 받을 돈(소괴탄) */
  receive: number
  /** 우리가 돌려줄 돈(분탄) */
  pay: number
  /** receive − pay = 렘코 매입에서 뺄 금액. 음수면 더해진다 */
  net: number
}

/**
 * 한 해의 렘코 연말 정리 금액. settled_at은 보지 않는다 — 이 금액이 곧 정리 계산서이고,
 * 결제 후 정산완료를 눌렀다고 계산서에서 차감이 사라지면 안 되기 때문이다.
 */
export function yearEndCarryFor(
  rows: Array<{ amount: number | string; year_month: string; productName: string }>,
  year: string,
): YearEndCarry {
  let receive = 0, pay = 0
  for (const r of rows) {
    if (r.year_month.slice(0, 4) !== year) continue
    const policy = depPolicyFor(r.productName)
    if (policy?.carryParty !== YEAR_END_CARRY.party) continue
    if (policy.carryDirection === 'receive') receive += Number(r.amount)
    else pay += Number(r.amount)
  }
  return { receive, pay, net: receive - pay }
}

/**
 * 품목의 감가 규칙. null이면 감가 자동 반영을 지원하지 않는 품목이다
 * (AL35B·AL65B·FeSi — 매입 계산서가 여러 장이거나 입고 건별이라 어느 장에서 뺄지 미확정).
 */
export function depPolicyFor(productName: string): DepPolicy | null {
  const n = productName.toUpperCase()
  return DEP_POLICIES.find(p => n === p.product || n.startsWith(p.product)) ?? null
}

/**
 * 규칙 + 귀속 납품월 → 실제 저장할 두 컬럼.
 *
 * 담당자가 고를 수 있는 건 회수월 하나뿐이고, 그것도 규칙이 허용하는 품목에서만이다.
 * 렘코가 매입처인 품목(소괴탄)은 어떤 입력이 들어와도 cost_deduct_ym이 null로 고정된다 —
 * 여기서 값이 새면 렘코 매입 계산서 적요에 "감가 차감"이 찍혀 나간다.
 */
export function depDeductMonths(
  policy: DepPolicy,
  yearMonth: string,
  /** 규칙이 회수월 선택을 허용할 때만 쓰인다. 비면 귀속 납품월 */
  costMonthInput?: string | null,
): { sales_deduct_ym: string | null; cost_deduct_ym: string | null } {
  return {
    sales_deduct_ym: policy.salesParty ? yearMonth : null,
    cost_deduct_ym: policy.costParty === null
      ? null
      : policy.costMonthChosen
        ? (costMonthInput?.trim() || yearMonth)
        : yearMonth,
  }
}

/**
 * 입고 건별 감가(`deliveries.depreciation_amount`)는 매출·매입을 같이 깎는 구 방식이다.
 * 소괴탄에 쓰면 렘코 매입까지 차감되고, 감가 패널에도 같은 금액을 넣으면 매출이 두 번 깎인다
 * (2026-10 소괴탄 83,108원 사고). 새 값은 받지 않고, 과거 값의 유지·삭제만 허용한다.
 */
export function legacyDeliveryDepAllowed(next: unknown, current: number | null): boolean {
  if (next === null || next === undefined || Number(next) === 0) return true
  return current !== null && Number(next) === Number(current)
}

/** 감가 한 건이 계산서에 어떻게 반영됐는지 한 줄로 — 목록에 유형 대신 놓는다 */
export function depEffectLine(
  policy: DepPolicy | null,
  d: Pick<MonthlyDepreciation, 'sales_deduct_ym' | 'cost_deduct_ym'> & { cost_separate?: boolean | null },
): string {
  if (!policy) return '자동 반영 미지원'
  const parts: string[] = []
  if (d.sales_deduct_ym) parts.push(`${policy.salesParty} 매출 ${d.sales_deduct_ym}분 감액`)
  if (d.cost_deduct_ym) {
    parts.push(d.cost_separate
      ? `${policy.costParty}에 ${d.cost_deduct_ym}분 별도 감가 계산서`
      : `${policy.costParty} 매입 ${d.cost_deduct_ym}분 차감`)
  }
  if (policy.carryParty) {
    parts.push(policy.carryDirection === 'pay'
      ? `${policy.carryParty}에 연말 반환(12월분 소괴탄 매입에서)`
      : `${policy.carryParty}에서 연말 회수(12월분 소괴탄 매입에서)`)
  }
  return parts.join(' · ')
}

// ── 연말 정리 잔액 ─────────────────────────────────────────

export type CarryBalance = {
  party: string
  /** 우리가 받을 돈 */
  receive: number
  /** 우리가 돌려줄 돈 */
  pay: number
  /** receive − pay. 양수면 받을 돈, 음수면 줄 돈 */
  net: number
}

/**
 * 계산서에 반영되지 않고 쌓여 연말에 별도 명목으로 정리할 잔액.
 * 정산완료(settled_at) 처리된 건은 빠진다.
 */
export function carryBalances(
  rows: Array<{ amount: number | string; settled_at: string | null; productName: string }>,
): CarryBalance[] {
  const acc = new Map<string, CarryBalance>()
  for (const r of rows) {
    if (r.settled_at !== null) continue
    const policy = depPolicyFor(r.productName)
    if (!policy?.carryParty) continue
    const cur = acc.get(policy.carryParty) ?? { party: policy.carryParty, receive: 0, pay: 0, net: 0 }
    if (policy.carryDirection === 'receive') cur.receive += Number(r.amount)
    else cur.pay += Number(r.amount)
    cur.net = cur.receive - cur.pay
    acc.set(policy.carryParty, cur)
  }
  return Array.from(acc.values()).sort((a, b) => a.party.localeCompare(b.party))
}

// ── 유형 판정 ──────────────────────────────────────────────

export type DepKind = 'hold' | 'passthrough'

/** 매출 입금이 줄었으면 통과형(회수 대상), 아니면 보관형 */
export function depKind(d: Pick<MonthlyDepreciation, 'sales_deduct_ym'>): DepKind {
  return d.sales_deduct_ym ? 'passthrough' : 'hold'
}

/**
 * 매입 계산서에서 아직 회수되지 않은 감가 — 매입처별 합계.
 *
 * 연말에 별도로 정리하는 잔액(carryBalances)과는 다르다. 이쪽은 계산서로 회수되는 건이
 * 회수월을 기다리고 있는 상태이고, 회수가 끝나면 정산완료로 닫는다.
 */
export function pendingRecovery(
  rows: Array<{ amount: number | string; settled_at: string | null; productName: string }>,
): Array<{ party: string; amount: number }> {
  const acc = new Map<string, number>()
  for (const r of rows) {
    if (r.settled_at !== null) continue
    const policy = depPolicyFor(r.productName)
    if (!policy?.costParty || policy.carryParty !== null) continue
    acc.set(policy.costParty, (acc.get(policy.costParty) ?? 0) + Number(r.amount))
  }
  return Array.from(acc.entries())
    .map(([party, amount]) => ({ party, amount }))
    .sort((a, b) => a.party.localeCompare(b.party))
}

/**
 * 같은 품목·매입 차감월에 실물 부가세(cost_vat_actual)가 둘 이상 입력된 조합.
 *
 * cost_vat_actual은 매입 계산서 **한 장**의 세액이라 합산할 수 없다. 한 달에 감가가
 * 여러 건이면(통보가 나눠 오는 달) 그중 한 건에만 넣어야 하고, 둘 이상이면
 * `costDepFor()`가 어느 값이 그 장의 세액인지 판단할 수 없어 계산값으로 되돌린다.
 * 조용히 무시되면 실물과 1원 어긋난 계산서가 나가므로 화면에서 경고한다.
 */
export function vatActualConflicts(
  deps: Array<Pick<MonthlyDepreciation, 'product_id' | 'cost_deduct_ym' | 'cost_vat_actual'>>,
): Array<{ product_id: string; cost_deduct_ym: string; count: number }> {
  const count = new Map<string, number>()
  for (const d of deps) {
    if (d.cost_deduct_ym === null || d.cost_vat_actual === null || d.cost_vat_actual === undefined) continue
    const key = `${d.product_id}_${d.cost_deduct_ym}`
    count.set(key, (count.get(key) ?? 0) + 1)
  }
  return Array.from(count.entries())
    .filter(([, n]) => n > 1)
    .map(([key, n]) => {
      const i = key.lastIndexOf('_')
      return { product_id: key.slice(0, i), cost_deduct_ym: key.slice(i + 1), count: n }
    })
}

// ── 실입금 차액 → 공급가/부가세 역산 ───────────────────────

export type ShortfallSplit =
  | { ok: true; diff: number; supply: number; vat: number }
  | { ok: false; error: string }

/**
 * 계산서 총액과 실입금액의 차액을 공급가액+부가세로 역산.
 * 담당자가 감가 공급가를 직접 계산하지 않게 하되, 역산 결과가 부가세 규칙과
 * 맞아떨어지는지 반드시 검증한다 (안 맞으면 감가 외 원인 — 임의 저장 금지).
 */
export function splitShortfall(diff: number, hasVat: boolean): ShortfallSplit {
  if (!Number.isInteger(diff) || diff <= 0) {
    return { ok: false, error: '차액은 0보다 큰 정수여야 합니다.' }
  }
  if (!hasVat) return { ok: true, diff, supply: diff, vat: 0 }

  const supply = Math.round(diff / 1.1)
  const vat    = diff - supply
  if (Math.round(supply * 0.1) !== vat) {
    return {
      ok: false,
      error: `차액 ${diff.toLocaleString('ko-KR')}원이 공급가액+부가세(10%)로 떨어지지 않습니다. 감가 외 원인일 수 있으니 확인하세요.`,
    }
  }
  return { ok: true, diff, supply, vat }
}

/** 실입금액 입력 검증 — 계산서 총액 대비 */
export function parsePaidAmount(
  raw: string | number,
  totalAmount: number,
): { ok: true; amount: number; diff: number } | { ok: false; error: string } {
  const amount = typeof raw === 'number'
    ? raw
    : Number(String(raw).replace(/,/g, '').trim() || NaN)
  if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount < 0) {
    return { ok: false, error: '실입금액은 0 이상의 원 단위 정수여야 합니다.' }
  }
  if (amount > totalAmount) {
    return {
      ok: false,
      error: `실입금액이 계산서 총액(${totalAmount.toLocaleString('ko-KR')}원)보다 큽니다. 과입금이면 별도로 확인하세요.`,
    }
  }
  return { ok: true, amount, diff: totalAmount - amount }
}

// ── 계산서 행 배지 판정 ────────────────────────────────────

export type DepBadge = {
  tone: 'shortfall' | 'applied' | 'pending' | 'hold'
  /** 계산서 표에 그대로 놓는 한 줄 — 길면 행이 밀려 어느 줄에 뭐가 있는지 안 보인다 */
  short: string
  /** 전체 설명. 표에서는 title(툴팁), 감가 패널에서는 본문으로 쓴다 */
  text: string
}

type BadgeInvoice = {
  invoice_type: string | null
  product_id: string | null
  delivery_year_month: string | null
  from_company: string
  to_company: string
  id?: string
  invoice_basis_date?: string | null
}

/**
 * 매출 계산서가 같은 품목·납품월에 여러 장(AL30 10일 단위 3구간)일 때,
 * 감가는 **마지막 발행 구간 1장**에만 반영된다(`al30.ts`의 lastSale). 나머지 두 장에도
 * 감가 배지·산식을 붙이면 실제로 차감되지 않은 계산서를 차감된 것처럼 보여주게 된다.
 * 반환값을 `depBadgeFor`/`depBreakdownFor`에 넘기면 대상이 아닌 매출 행은 걸러진다.
 */
export function salesDepTargetIds(invoices: BadgeInvoice[]): Set<string> {
  const last = new Map<string, { id: string; basis: string }>()
  for (const inv of invoices) {
    if (inv.invoice_type !== 'sales' || !inv.id || !inv.product_id || !inv.delivery_year_month) continue
    const key   = `${inv.product_id}_${inv.delivery_year_month}`
    const basis = inv.invoice_basis_date ?? ''
    const cur   = last.get(key)
    if (!cur || basis >= cur.basis) last.set(key, { id: inv.id, basis })
  }
  return new Set(Array.from(last.values()).map(v => v.id))
}

/** 매출 행이면서 감가 반영 대상이 아닌 경우 true — 배지·산식을 숨겨야 한다 */
function isSkippedSalesLine(inv: BadgeInvoice, salesTargetIds?: Set<string>): boolean {
  return salesTargetIds !== undefined
      && inv.invoice_type === 'sales'
      && (!inv.id || !salesTargetIds.has(inv.id))
}

/** 감가가 반영된 계산서 행의 산식 — 화면에 "원금액 − 감가 = 청구액"을 그대로 보여주기 위한 값 */
export type DepBreakdown = {
  grossSupply: number; grossVat: number; grossTotal: number
  depSupply: number;   depVat: number;   depTotal: number
  netSupply: number;   netVat: number;   netTotal: number
  originYMs: string[]
}

type AmountInvoice = BadgeInvoice & {
  supply_amount: number | string
  vat_amount: number | string
  total_amount: number | string
}

/**
 * 매출·매입 계산서 행의 감가 산식 역산.
 * 저장된 금액은 이미 차감된 값이므로, 감가를 더해 차감 전 금액을 복원한다.
 * 커미션 행은 금액이 마진 배분이라 산식이 성립하지 않으므로 대상 아님(memo·배지로 안내).
 */
export function depBreakdownFor(
  inv: AmountInvoice,
  deps: MonthlyDepreciation[],
  /** 매출 계산서가 여러 장인 품목에서 실제 차감된 1장을 가리는 집합 (salesDepTargetIds) */
  salesTargetIds?: Set<string>,
): DepBreakdown | null {
  if (!inv.product_id || !inv.delivery_year_month) return null
  if (isSkippedSalesLine(inv, salesTargetIds)) return null
  const dym = inv.delivery_year_month

  const hit = deps.filter(d =>
    d.product_id === inv.product_id &&
    (inv.invoice_type === 'sales'
      ? d.sales_deduct_ym === dym
      : inv.invoice_type === 'cost' && d.cost_deduct_ym === dym),
  )
  if (hit.length === 0) return null

  const netSupply = Number(inv.supply_amount)
  const netVat    = Number(inv.vat_amount)
  const depSupply = hit.reduce((s, d) => s + Number(d.amount), 0)
  // VAT 관례는 상대 거래처 기준 — 계산서 생성 시 vatOverride와 같은 규칙이어야 산식이 맞는다.
  // 감가분 VAT는 감가 전 총액 VAT에서 실제 청구 VAT를 뺀 값으로 역산한다. 감가분에 직접
  // 10%를 매기면 cost_vat_actual(실물 계산서 값)이 들어온 달에 산식이 1원 어긋난다
  const counterparty = inv.from_company === '(주)한국에이원' ? inv.to_company : inv.from_company
  const grossVat = counterparty === '동창'
    ? Math.floor((netSupply + depSupply) * 0.1)
    : Math.round((netSupply + depSupply) * 0.1)
  const depVat = netVat > 0 ? grossVat - netVat : 0

  return {
    grossSupply: netSupply + depSupply,
    grossVat:    netVat + depVat,
    grossTotal:  netSupply + depSupply + netVat + depVat,
    depSupply, depVat, depTotal: depSupply + depVat,
    netSupply, netVat, netTotal: Number(inv.total_amount),
    originYMs: Array.from(new Set(hit.map(d => d.year_month))).sort(),
  }
}

function fmt(n: number): string {
  return n.toLocaleString('ko-KR')
}
function ymLabel(ym: string): string {
  return `${parseInt(ym.slice(5, 7))}월`
}
function originLabels(deps: MonthlyDepreciation[]): string {
  return Array.from(new Set(deps.map(d => ymLabel(d.year_month)))).join('·')
}

/**
 * 계산서 한 행에 표시할 감가 배지.
 *
 * 담당자 실수 방지가 목적이므로 "이번 달은 차감 없음"(pending)을 반드시 표시한다.
 * 조용히 두면 담당자가 스스로 판단해 이중 차감한다.
 */
export function depBadgeFor(
  inv: BadgeInvoice,
  deps: MonthlyDepreciation[],
  /** 매출 계산서가 여러 장인 품목에서 실제 차감된 1장을 가리는 집합 (salesDepTargetIds) */
  salesTargetIds?: Set<string>,
): DepBadge | null {
  if (!inv.product_id || !inv.delivery_year_month) return null
  if (isSkippedSalesLine(inv, salesTargetIds)) return null
  const mine = deps.filter(d => d.product_id === inv.product_id)
  if (mine.length === 0) return null

  const dym = inv.delivery_year_month

  // 매출: 현대가 감가를 반영해 역발행한 달 — 계산서·입금이 이미 감액된 금액임을 명시
  if (inv.invoice_type === 'sales') {
    const hit = mine.filter(d => d.sales_deduct_ym === dym)
    if (hit.length === 0) return null
    const amt = hit.reduce((s, d) => s + Number(d.amount), 0)
    const to  = hit.find(d => d.cost_deduct_ym)?.cost_deduct_ym
    return {
      tone: 'shortfall',
      short: `감가 −${fmt(amt)}원 반영 발행`,
      text: `감가 −${fmt(amt)}원(공급가) 반영 발행 — 실제 역발행·입금액과 일치, 커미션도 감액${to ? `. ${ymLabel(to)}분 매입에서 회수` : ''}`,
    }
  }

  // 커미션: 금액만 달라지고 이유가 없으면 계산 오류로 오인한다
  if (inv.invoice_type === 'commission') {
    const borne = mine.filter(d => d.sales_deduct_ym === dym)
    if (borne.length > 0) {
      const amt = borne.reduce((s, d) => s + Number(d.amount), 0)
      return {
        tone: 'shortfall',
        short: `감가 −${fmt(amt)}원 분담`,
        text: `${originLabels(borne)}분 감가 ${fmt(amt)}원을 뺀 마진 기준 — 3사가 나눠 부담(회수월에 되돌아옴)`,
      }
    }
    const back = mine.filter(d => d.cost_deduct_ym === dym && depKind(d) === 'passthrough')
    if (back.length > 0) {
      const amt = back.reduce((s, d) => s + Number(d.amount), 0)
      return {
        tone: 'applied',
        short: `감가 +${fmt(amt)}원 회수`,
        text: `${originLabels(back)}분 감가 ${fmt(amt)}원 회수분을 더한 마진 기준 — 3사 분담분 복구`,
      }
    }
    return null
  }

  if (inv.invoice_type !== 'cost') return null

  // 매입: 이번 달이 차감 대상인가
  const applied = mine.filter(d => d.cost_deduct_ym === dym)
  if (applied.length > 0) {
    const amt = applied.reduce((s, d) => s + Number(d.amount), 0)
    const kind = depKind(applied[0])
    const origins = Array.from(new Set(applied.map(d => ymLabel(d.year_month)))).join('·')
    return {
      tone: kind === 'passthrough' ? 'applied' : 'hold',
      short: kind === 'passthrough'
        ? `감가 −${fmt(amt)}원 회수`
        : `감가 −${fmt(amt)}원 (보관)`,
      text: kind === 'passthrough'
        ? `${origins}분 감가 −${fmt(amt)}원 반영 발행 — 그대로 지급하면 회수 완료`
        : `${origins}분 감가 −${fmt(amt)}원 차감 발행 (보관 — 반환 예정)`,
    }
  }

  // 차감 대상이 아닌 달 — "아무것도 하지 말 것"을 명시 (이중 차감 방지)
  const waiting = mine.filter(
    d => d.settled_at === null && depKind(d) === 'passthrough' &&
         d.cost_deduct_ym !== null && d.cost_deduct_ym > dym,
  )
  if (waiting.length === 0) return null
  const amt  = waiting.reduce((s, d) => s + Number(d.amount), 0)
  const when = waiting.map(d => d.cost_deduct_ym!).sort()[0]
  const from = Array.from(new Set(waiting.map(d => ymLabel(d.year_month)))).join('·')
  return {
    tone: 'pending',
    short: '감가 차감 없음',
    text: `감가 차감 없음 — 계산서대로 전액 지급. ${from}분 감가 ${fmt(amt)}원은 ${ymLabel(when)}분에서 회수 예정`,
  }
}

// ── 감가 → 계산서 반영 위치 ────────────────────────────────

export type DepImpact = {
  invoiceId: string
  role: 'sales' | 'cost'
  from: string
  to: string
  badge: DepBadge | null
  breakdown: DepBreakdown | null
}

type ImpactInvoice = AmountInvoice & { id: string }

/**
 * 감가 한 건이 이번 조회월 계산서 중 어디에 반영됐는지 — 감가 패널에서
 * "어느 계산서가 얼마로 바뀌었는지"를 숫자로 보여주기 위한 것.
 *
 * 표에 있는 계산서만 대상이므로, 반영 월이 다른 감가는 빈 배열이 나온다(= 이 달엔 영향 없음).
 */
export function depImpactsFor(
  dep: MonthlyDepreciation,
  invoices: ImpactInvoice[],
  allDeps: MonthlyDepreciation[],
): DepImpact[] {
  const targets = salesDepTargetIds(invoices)
  const costYM  = dep.cost_deduct_ym // null = 계산서 회수 없음
  const out: DepImpact[] = []

  for (const inv of invoices) {
    if (inv.product_id !== dep.product_id || !inv.delivery_year_month) continue
    const role: 'sales' | 'cost' | null =
      inv.invoice_type === 'cost'  && inv.delivery_year_month === costYM            ? 'cost'
    : inv.invoice_type === 'sales' && inv.delivery_year_month === dep.sales_deduct_ym ? 'sales'
    : null
    if (role === null) continue
    if (role === 'sales' && !targets.has(inv.id)) continue

    out.push({
      invoiceId: inv.id,
      role,
      from: inv.from_company,
      to: inv.to_company,
      badge: depBadgeFor(inv, allDeps, targets),
      breakdown: depBreakdownFor(inv, allDeps, targets),
    })
  }
  // 매출(감액 발행) → 매입(차감·회수) 순으로 읽히게
  return out.sort((a, b) => (a.role === 'sales' ? 0 : 1) - (b.role === 'sales' ? 0 : 1))
}
