# 판매관리 시스템 — 파일 지도

Next.js App Router + Supabase + Tailwind. 서버 컴포넌트(page.tsx)가 데이터를 가져와 클라이언트 컴포넌트(\*Client.tsx)에 props로 전달하는 패턴.

## 핵심 비즈니스 로직

- `src/lib/margin.ts` — 마진 계산(`calcMarginFromContract`), 3사 1/3 배분(`splitMargin`), 포맷 헬퍼(`fmtKrw`, `fmtNum`)
  - **USD 계약에 환율 없으면 throw** — 데이터 정합성 오류로 처리
- `src/lib/date.ts` — 월 이동(`shiftMonths`), 현재 월 조회, 영업일 보정(`workingDayOnOrAfter`/`OnOrBefore`), 공휴일 표(`setVariableHolidays`로 DB 값 주입)
- `src/lib/supabase/fetch.ts` — `supabaseFetch()` 공통 헬퍼 (에러 시 throw)
- `src/lib/holidays.ts` — **서버 전용**. `holidays` 테이블 조회 + `hydrateHolidays()`(date.ts에 주입) + `uncoveredHolidayYears()`
- `src/lib/reconcile.ts` — 실물 계산서 대사 순수 판정(`diffInvoice`, `summarizeReconciliation`, `parseAmountInput`)
- `src/lib/optimistic.ts` — 낙관적 잠금 공통(`STALE_WRITE_ERROR`, `EditTarget`)
- `src/lib/delivery-batch.ts` — 입고 저장 행 조립·검증(톤→kg, 계약·기간 검증, 납품월/청구월 유도, 청구월 충돌, 중복 후보)
- `src/lib/settlement.ts` — 연간 정산 순수 함수(`groupUnpaidCommissions`). 렘코 연말 정리 금액은 `lib/depreciation.ts`의 `yearEndCarryFor` 하나만 쓴다
- `src/lib/period.ts` + `components/PeriodFilterBar.tsx` — 목록 기간 필터(현재/월/기간/전체) 공용. 낙찰 단가·비용 정산이 쓴다
- `src/lib/auth.ts` — **서버 전용**. `getSession()`(레이아웃용) / `requireOwner()`(쓰기 가드)
- `src/lib/account.ts` — 아이디↔이메일 매핑, 표시 이름. 클라이언트에서도 import 가능
- `src/lib/auth-actions.ts` — 로그아웃 서버 액션
- `src/types/` — 도메인별 분리된 타입 파일, `index.ts`가 barrel로 re-export
  - `product.ts` · `contract.ts` · `delivery.ts` · `margin.ts` · `database.ts` · `depreciation.ts` · `expense.ts`

## Analytics 페이지 (`src/app/(protected)/analytics/`)

| 파일 | 역할 |
|---|---|
| `page.tsx` | 서버: 쿼리 파라미터 파싱(날짜+필터), Supabase 조회, 서버사이드 필터링, `buildAllAnalytics` 호출 후 Client에 전달. raw deliveries는 클라이언트에 전달하지 않음. **캐시 없음** — 예전 `unstable_cache`(2분)는 수정 시 무효화가 없어 11월 수정 후 다른 달을 갔다 와야 반영됐다. 다시 넣으려면 모든 mutation에 `revalidateTag`를 같이 걸 것 |
| `analytics-compute.ts` | 순수 집계 함수. **서버 전용**: `buildAllAnalytics`, `extractAvailableProducts`. **클라이언트 호환**: `computeMargins` / `buildProductRows` / `buildMonthlyData` |
| `AnalyticsClient.tsx` | 날짜/필터 URL 상태 관리. 필터 변경 시 즉시 서버 이동 (클라이언트 재계산 없음) |
| `DateControls.tsx` | 날짜 모드 탭 + 날짜 입력 + 조회 버튼. 품목/납품처 필터는 `onFilterChange`로 즉시 이동 |
| `SummaryCards.tsx` | 3사(한국에이원/금화/라성) 요약 카드 |
| `ProductTable.tsx` | 품목별 마진 테이블 + 커미션 행(AL35B→동국, AL30→현대) |
| `MarginBarChart.tsx` | CSS 기반 월별 마진 막대차트 (외부 라이브러리 없음) |

> 집계 기준: `invoice_month`(지급 스케줄 월). `year_month`(납품월)은 "N월분" 라벨용
> 필터(품목/납품처)는 URL 파라미터(`?product=AL35B&buyer=동국제강`)로 관리 — 서버사이드 처리

## 기타 페이지

| 경로 | Client 파일 | 역할 |
|---|---|---|
| `/commission` | `CommissionClient.tsx` | 커미션 입력(동국제강/현대제철 섹션), 1/3 배분 미리보기 |
| `/contracts` | `ContractsClient.tsx` | 낙찰단가 계약 CRUD. 목록 기본 필터 "현재"(종료일 ≥ 오늘 = 진행 중+시작 예정) / 기간 / 전체 |
| `/deliveries` | `DeliveriesClient.tsx` | 납품 건 CRUD, `MarginPreview.tsx` 포함. `?month=`로 그 달만 서버 조회(예전 최근 200건 제한 제거) |
| `/products` | `ProductsClient.tsx` | 품목 마스터 관리 + `HolidayPanel.tsx`(공휴일 CRUD) |
| `/expenses` | `ExpensesClient.tsx` | 공동 비용 입력·3사 정산. 월/기간/전체 필터 + 월별·지불업체별 합계(`ExpenseMonthlySummary.tsx`, `summarizeByMonth`). 필터는 목록·합계에만, 정산 카드는 항상 미정산 전체 기준. 비용 분류 칸은 없음(전부 접대비 — 사용자 확인 2026-11-02) |
| `/invoices` | `InvoicesClient.tsx` | 계산서 발행 지시, `DepreciationPanel`·`PaymentDialog`·`ReconcileDialog` 포함 |
| `/settlement` | `SettlementClient.tsx` | 미결 정산(구 연간 정산). 금화·나성 미지급 커미션(그해 결제 일정 중 **지급일이 지난 것만** — 지급일 전은 정상 일정이라 제외, 사용자 확인 2026-12-01. 일괄 지급 완료 처리 `settlement/actions.ts`) + 렘코 연말 정리 금액·정리 계산서 상태. 공동비용 미정산은 추후(사용자 확인 2026-12-01) |
| `/login` | `LoginForm.tsx` | 아이디 로그인. 인증은 서버 액션 `login/actions.ts` (쿠키 httpOnly 유지 목적) |

> 인증 가드는 `proxy.ts`(미들웨어, 미로그인 리다이렉트) → `(protected)/layout.tsx`(세션·역할 확인) 2단.
> 레이아웃이 `RoleProvider`로 `canEdit`을 내려주고, 클라이언트는 `useCanEdit()`으로 읽는다.

## 수정 시 주의사항

- **마진 계산 변경** → `margin.ts` 단독 수정, `analytics-compute.ts`의 `accDelivery`는 자동 반영
- **USD 계약 환율 처리** → `calcMarginFromContract`는 환율 없으면 throw. 호출부에서 try/catch 또는 사전 검증 필요
- **3사 카드 UI** → `SummaryCards.tsx`만 읽으면 됨
- **품목 테이블/커미션 행** → `ProductTable.tsx`만 읽으면 됨
- **날짜/필터 컨트롤** → `DateControls.tsx`만 읽으면 됨
- **집계 로직 버그** → `analytics-compute.ts` 집중
- **커미션** → `CommissionClient.tsx` + `commission/actions.ts`
- **납품 폼 로직** → `deliveries/useDeliveryForm.ts` (상태·저장), `DeliveryForm.tsx` (UI만)
  - **새 입고는 품목의 유효 단가가 전부 한 줄씩 나오고 단가별 톤수를 넣어 한 번에 저장**한다(`createDeliveries`, 배열 insert 1문 → 일부만 저장 안 됨). 입고는 월말에 말일 날짜로 일괄 입력하므로 기본 날짜도 조회 월 말일. 수정은 1건 단위(`updateDelivery`)
  - `year_month`·`invoice_month`는 **서버가 계약의 `invoice_month_offset`으로 유도**한다(`lib/delivery-batch.ts`). 클라이언트가 보낸 값을 저장하던 경로를 되살리지 말 것. 같은 품목·납품월에 청구월이 갈리면(이번 저장분 + 기존 입고) 저장 거부
  - 같은 품목·단가·납품월에 이미 입고가 있으면 `duplicates`를 돌려주고 "추가분이 맞음" 확인 후에만 저장한다. 같은 달 추가분이 실제로 있을 수 있어 유니크 제약으로 막지 않는다(단가가 다른 2건은 정상)
- **계약 폼 검증** → `contracts/validate.ts`
- **월별 감가는 품목 무관 공통 구조** → `monthly_depreciations` 테이블(품목×납품월×통보건), 검증·규칙 `lib/depreciation.ts`, UI는 `invoices/DepreciationPanel.tsx` 하나(품목 선택 + 감가 대상일/귀속월/금액)
  **반영 위치는 담당자가 고르지 않는다 — 품목이 정한다.** `DEP_POLICIES`(lib/depreciation.ts)가 품목별로 매출 감액 여부·매입 차감처·회수월 선택 가능 여부를 갖고 있고, `depDeductMonths()`가 그걸로 `sales_deduct_ym`·`cost_deduct_ym` 두 컬럼을 만든다. 서버 액션이 클라이언트가 보낸 값이 아니라 이 결과를 저장한다
  - 예전엔 보관형/통과형·계산서 회수/통과형·별도 정산 3지 라디오를 담당자가 골랐다. **되돌리지 말 것** — 용어가 화면에서 이해되지 않았고(사용자 피드백 2026-09-11), 뒤바뀌면 커미션이 조용히 틀린다. 세 유형은 두 컬럼 조합에 붙인 이름일 뿐 별개의 정산 수단이 아니다
  - **분탄** `sales=null, cost=year_month`: 동창 매입만 차감, 렘코 매출·커미션은 총액 유지 → 차감액이 통장에 남아 연말 렘코 정리
  - **소괴탄** `sales=year_month, cost=null`: 동국제강이 감가를 뺀 금액으로 역발행해 매출·커미션이 그달에 −. **렘코 매입은 100% 전액 지급하고 어느 계산서에서도 차감하지 않는다**
    - 이유는 렘코의 상장 준비다. 최종 납품처 감가를 렘코가 부담한 형태로 계산서에 찍히면 총액매출이 순액매출로 잡힌다. 그래서 `costParty: null`이고, 클라이언트가 회수월을 보내도 `depDeductMonths()`가 무시한다 — **월중 렘코 계산서에 감가를 붙이는 경로를 다시 만들지 말 것** (유일한 예외는 아래 연말 정리)
    - `cost_deduct_ym` NULL의 의미가 015("미지정 = 당월 차감")에서 뒤집혔다(021). 코드에 `cost_deduct_ym ?? year_month` 폴백을 **다시 넣지 말 것** — 넣으면 렘코 매입에서 조용히 이중 차감된다. `MonthlyDepInput`·`MonthlyDepForAnalytics`의 두 월 필드를 필수로 둔 이유도 같다
  - **AL-30 / AL-40** `sales=year_month, cost=합의한 회수월`: 현대제철이 감액 역발행해 마진·커미션이 그달에 −, 회수월 화림 매입에서 + 로 복구. **회수월만이 화면에서 고를 수 있는 유일한 값**이다(`costMonthChosen: true`)
  - **연말 정리 잔액** → `carryBalances()`가 계산서에 반영되지 않고 쌓인 금액을 거래처별로 모은다(소괴탄 = 받을 돈, 분탄 = 돌려줄 돈, 순액 = 차액). **렘코 지시로(2026-12-01 사용자 확인) 그해 순액을 그해 12월분 소괴탄 렘코 매입 계산서(1/10 결제)에서 품목명 '감가'로 자동 차감**한다(`YEAR_END_CARRY`, `yearEndCarryFor`, `genSoggae`의 `yearEndCarry`). 커미션은 불변(이미 각 달에 배분된 돈). 금액은 settled_at과 무관하게 그해 행 전부 — 결제 후 정산완료를 눌러도 계산서 차감이 사라지면 안 된다. 12월분 소괴탄을 정리 금액 없이 생성하면 `generateInvoices`가 throw (`invoice-data.ts`가 `carryRows`를 조회). `pendingRecovery()`는 그와 달리 계산서로 회수되는 건(화림)의 대기 잔액이다
  - **같은 품목·납품월에 감가가 여러 건 올 수 있다**(매출처가 "몇월 몇일분"으로 나눠 내려보냄 — 2026-09 소괴탄 9/3·9/6). 014의 `UNIQUE (product_id, year_month)`가 2건째부터 막고 있었고 **022에서 제거**했다. 반영은 원래부터 합산(`index.ts`의 `slice()`, 배지·산식, analytics 모두 행 단위) — 다시 유니크 제약을 걸지 말 것
  - **`target_delivery_date`(023·024)는 매출처가 지정한 "몇월 몇일분"이다.** 통보받은 날이 아니다(023의 `notified_on`이라는 이름이 틀려 024에서 바꿨다). 그 월은 `year_month`와 항상 같으므로 **서버가 대상일에서 `year_month`를 유도한다** — 담당자에게 같은 값을 두 번 묻지 않는다. 분탄처럼 월 단위로 일괄 통보되는 감가는 대상일이 NULL이고 귀속월만 받는다
  - **감가 입력 경로는 감가 패널 하나뿐이다 — 입고 건별 감가(`deliveries.depreciation_amount`)를 다시 열지 말 것.** 건별 감가는 `coal.ts`에서 매출·매입을 **둘 다** 깎는 구 방식이라, 소괴탄에 쓰면 렘코 매입까지 차감되고(렘코 상장 규칙 위반) 패널에도 같은 금액을 넣으면 매출이 두 번 깎인다. 2026-10 소괴탄 83,108원이 양쪽에 입력돼 실제로 발생했다. 입고 폼은 과거 값이 있을 때만 칸을 보여주고(삭제용), 서버 `deliveries/actions.ts`가 `legacyDeliveryDepAllowed()`로 새 값·금액 변경을 거부한다. 2026-03·04 소괴탄, 2026-05 분탄의 과거 건별 값은 구 방식으로 이미 발행된 것이라 그대로 둔다
    - 2026-10 건은 2026-11-02 정정 완료: 입고 건 감가 NULL + 2026-11 계산서 재생성(동국 매출 96,478,592 / 렘코 매입 95,339,400 = 390,000 × 244.46톤 / 커미션 불변), `audit_log`에 `script:claude-code`로 기록. 감가는 패널의 1건(대상일 10/1)만 남아 렘코 연말 정리 잔액에 잡힌다
    - 스크립트로 서버 모듈(`invoice-data.ts`·`holidays.ts` 등 `import 'server-only'`)을 재사용할 땐 `server-only`가 설치돼 있지 않으므로(Next가 내장 처리) 임시 디렉터리에 빈 `server-only` 패키지를 만들고 `NODE_PATH`로 지정해 `npx tsx`로 실행한다. 계산서 재생성은 결제·대사 기록이 있으면 보존 로직(`replaceInvoices`)이 필요하니 반드시 먼저 확인하고, dry-run 후 적용
  - **입고는 월말에 일괄 입력한다.** 그래서 감가가 납품 기록보다 먼저 들어오는 게 정상이다 — "귀속월에 납품이 없으면 저장 거부" 같은 검증을 넣지 말 것(사용자 확인 2026-09-11)
  - 단 `cost_vat_actual`은 계산서 **한 장**의 세액이라 합산 불가 — 같은 차감월 감가 중 한 건에만 넣는다. 둘 이상이면 `costDepFor()`가 계산값으로 폴백하고, 패널이 `vatActualConflicts()`로 빨간 경고를 띄운다. 매입 차감이 없는 품목(소괴탄)은 넣을 계산서가 없어 입력칸 자체를 숨긴다
  - 이 구분을 계산서 생성부에 전달하는 게 `DepSlice.marginAmount`(types.ts) — **amount는 계산서에서 뺄 금액, marginAmount는 3사 배분에 반영할 금액**. 분탄은 0. 기본값을 두면 한쪽이 조용히 틀리므로 필수 필드다
  - 자동 반영 지원 품목은 `supportsDepreciation()`(index.ts) = `depPolicyFor()`가 규칙을 돌려주는 품목 = 소괴탄·분탄·AL-30·AL-40·포스코 AL-30. AL35B·AL65B·FeSi는 매입 계산서가 여러 장/건별이라 어느 장에서 뺄지 미확정 — UI에서 비활성 + 서버 액션이 거부한다. **규칙을 열려면 `DEP_POLICIES`에 항목을 추가하면 된다**(목록을 따로 두면 규칙과 어긋난다)
  - 2026-08 소괴탄 감가 212,078원이 분탄 product_id로 저장돼 동창 매입에서 차감된 사고가 있었다. 품목 선택 없는 전용 패널이 원인 — 다시 품목별 패널로 되돌리지 말 것
  - **패널 전체가 기본 접힘이다** — 이 페이지의 주인공은 계산서 목록이지 감가가 아니다. 펼치면 잔액 카드와 입력 폼이 먼저 나오고, 등록 내역은 그 안에서 한 번 더 접힌다(품목 단위, 접힌 줄은 품목·건수·합계). 감가가 쌓이면 행만 늘어나 계산서 표를 밀어낸다(사용자 피드백 2026-09-11)
  - **상단 미정산 감가는 회색 한 줄**이다(`InvoicesClient.tsx`). 빨간 경고 박스로 되돌리지 말 것 — 계산서 표보다 먼저 눈에 들어와 페이지 주목도가 뒤집힌다. 내역과 구성은 패널 안에 있으므로 여기엔 금액만 둔다
  - 패널의 각 감가 행 아래에 **그 감가가 실제 반영된 계산서의 배지·산식**을 붙인다(`depImpactsFor`) — 단 `<details>`로 **기본 접힘**. 감가가 여러 건이면 산식이 목록을 덮는다. 표를 스크롤하지 않고 "어느 품목 감가가 어느 계산서를 얼마로 바꿨는지"를 한 곳에서 확인하기 위한 것
  - **계산서 표에는 `badge.short` 한 줄만** 놓는다(전체 문구는 `badge.text` → title 툴팁, 산식은 툴팁과 감가 패널). 표에 산식 블록을 펼치면 행이 4줄로 늘어나 어느 줄에 뭐가 있는지 안 보인다 — 되돌리지 말 것
  - **매출이 여러 장인 품목(AL30 10일 단위 3구간)은 마지막 발행 구간 1장에만 감가가 반영된다**(`al30.ts`의 lastSale). 배지·산식도 그 1장에만 붙여야 하므로 `salesDepTargetIds(invoices)`를 만들어 `depBadgeFor`/`depBreakdownFor`에 넘긴다 — 안 넘기면 차감되지 않은 나머지 2장도 차감된 것처럼 보인다
- **포스코 AL-30** → 별도 품목 `POSCO_AL30`(대성금속 매입 → 한국에이원 → 포스코, 2026-11 테스트 물량 90.06톤). 이름이 `AL30`으로 시작하면 현대 AL30 규칙(`depPolicyFor` 접두어 매칭)에 잡히므로 바꾸지 말 것. 계산서는 `invoice-generator/posco.ts`: 매출 정방향 총액, **감가는 포스코 발행 감가 계산서로 따로**(한국에이원→포스코, 1건 1장), 대성 매입은 발행 전 감가를 차감, 발행 뒤 감가(`monthly_depreciations.cost_separate`, 026)는 한국에이원→대성 별도 감가 계산서. 감가는 전액 대성 부담 → 마진·커미션 불변(매출 감액월·매입 회수월이 납품월과 다르면 throw). 결제 조건 미정이라 기준일·지급일은 납품월 말일. 2026-11 실물: 매출 27,468,300 / 포스코 감가 322,460·304,259·1,151,192 / 대성 매입 25,490,681(총 28,039,749) / 대성 감가 1,151,192 / 커미션 450,300×2(미지급 → 연간 정산)
- **매입단가 2개 품목(AL40·AL30·AL35B)** → 같은 납품을 **매입단가별로 2건 입력**한다(매출단가는 단일). 현대 AL40·AL30은 물량 반반, **AL35B(2026-07~, 화림)는 화림 매입 실톤수대로 배분**(예: 2026-07 = 236,500원 × 202.905톤 + 330,000원 × 130.846톤). 두 계약의 `invoice_month_offset`을 **반드시 같게** 둘 것 — 다르면 `invoice_month`가 갈려 analytics에서 한쪽이 통째로 누락된다. 집계·계산서 모두 `invoice_month` 하나로만 판단하며 품목별 특수 분기는 없다. 계약 등록은 `contracts/validate.ts`가 `cost_price`가 다르면 기간 겹침을 허용하므로 그대로 2건 등록 가능
  - **AL 시리즈 3사 배분은 계산서에 적히는 금액(반올림 후)의 차액을 한 번만 나눈다**(`al-series.ts`). 금화→한국에이원 = `매입총액 + splitMargin(매출총액−매입총액).geumhwa`, 나성 커미션 = `.raseong`. 세 계산서가 서로 물려 있으므로 회사별로 다른 식을 쓰면 안 된다
    - 예전 금화 공식 `(원가 + floor(톤당마진/3)) × 톤`을 **되돌리지 말 것** — 톤당 절사분(최대 0.67원/톤)이 톤수만큼 쌓여 금화가 손해를 본다. 2026-07 AL35B(333.751톤)에서 155원 차이가 나 발행 직전에 발견됐다. 라인별 마진(`Math.round`) 합으로 나누는 것도 안 된다 — 매출−매입과 1원 어긋난다
    - analytics의 `geumhwaSellKrw`도 같은 이유로 절사 없이 누적한다(`analytics-compute.ts`). 단 `a1`/`gm`/`rs`는 여전히 **납품 건별** `splitMargin` 합이라 매입단가 2개 품목에서 계산서와 최대 몇 원 차이가 난다 — 발행 기준은 지급일정(계산서) 쪽
    - **금화→A1 실물 계산서는 "원가 2줄 + 마진 1/3 한 줄"로 발행**한다(2026-07: 47,987,033 / 43,179,180 / 8,548,879 = 99,715,092). 총액을 정수 단가 하나로 못 맞추고(99,715,092 ÷ 333.751 = 298,770.916…), 마진을 단가에 녹이면(274,333.33 / 336,666.67) 라인별 부가세 합이 9,971,510으로 1원 어긋난다. 앞 2줄은 화림 계산서와 동일해 줄 단위 대사가 된다. 상세 `SPEC.md` 4-1
- **AL30 감가(현대 감액 발행 → 화림 회수)** → 같은 `monthly_depreciations` 테이블. `sales_deduct_ym`=매출 감액 납품월, `cost_deduct_ym`=매입 회수 납품월. `al30.ts`가 매출·매입 각각 차감하고 커미션(마진 1/3)도 같이 움직인다. 실입금액 입력은 `invoices/PaymentDialog.tsx` → `recordPaymentShortfall`. 상세 `docs/al30-depreciation-2026-05.md`
- **거래처 부가세 관례가 안 맞으면 실물 세액을 입력** → `monthly_depreciations.cost_vat_actual`(감가 반영 **매입** 계산서의 실제 부가세). 값이 있으면 `genBuntan`·`genAL30`이 계산값을 덮어쓴다. 2026-06 분탄은 라인별 절사(39,233,044)가 실물, **2026-07 분탄은 같은 소수부 구조인데 차감 후 일괄 절사(37,061,476)가 실물** — 한 공식으로 둘 다 못 맞춘다. 공식을 또 바꾸지 말 것, 실물 값을 넣을 것
- **감가 반영 계산서의 부가세는 반드시 라인별** → 매출·매입·커미션 **모두** `vatOverride`로 `calcVat(감가 전) ∓ calcVat(감가분)`. 차감 후 공급가에 일괄 10%를 다시 매기면 실계산서와 1원 어긋난다(예: 커미션 5,161,107 → 일괄 516,111 vs 실제 516,110). 커미션은 `utils.ts`의 `commVat()`(al30·coal 공용), 감가 없는 달은 일괄 10% 그대로
- **지급일 규칙(휴일 보정 방향이 둘)** → `lib/date.ts`. 대금(매출·매입)은 `workingDayOnOrAfter`(휴일이면 **뒤로**), 소괴탄·분탄 **커미션(금화/나성)은 익월10일 + `workingDayOnOrBefore`(휴일이면 앞으로)**. 같은 "익월10일"이라도 방향이 반대다 — `coal.ts`의 `wDue10N`(대금)과 `wComm10N`(커미션)을 헷갈리지 말 것. 공휴일 원본은 `holidays` 테이블(아래 항목 참조)
- **로그인·권한** → Supabase Auth. 아이디(kim/choi/cho)를 `lib/account.ts`가 내부 이메일(`<id>@sales.local`)로 매핑하고 화면 표시 이름(`DISPLAY_NAMES`, 예: cho→"(주)금화 조중호 대표님")도 여기서 나온다. 역할은 `user_roles` 테이블(`owner`=cho 편집, `viewer`=kim·choi 조회 전용).
  - 실제 권한 경계는 **서버 액션의 `requireOwner()` 하나뿐**이다. `useCanEdit()`(RoleProvider)로 버튼을 숨기는 건 UX일 뿐 — 새 mutation 액션을 만들면 반드시 첫 줄에 `requireOwner()`
  - 세션 쿠키는 **httpOnly**(`lib/supabase/cookie-options.ts`). 그래서 로그인·로그아웃은 서버 액션으로만 한다 — 브라우저 supabase 클라이언트는 없앴다(`@supabase/ssr` 브라우저 클라이언트를 다시 쓰면 쿠키를 못 읽어 조용히 깨진다)
  - 계정 생성/비밀번호 변경 → `npm run seed:users -- "<비밀번호>"` (service-role 사용, 비밀번호는 소스에 넣지 않음)
  - 앱의 DB 접근은 전부 service-role이므로 RLS는 `authenticated`에 아무 권한도 주지 않는다(`017_user_roles_and_rls_lockdown.sql`). 새 테이블도 같은 원칙 — 정책 0개 + RLS on
- **공휴일** → `holidays` 테이블(018)이 원본, `date.ts`의 `SEED_VARIABLE_HOLIDAYS`는 시드/폴백. **지급일을 계산하는 경로에서는 계산 직전에 `hydrateHolidays()`를 부를 것** — 안 부르면 코드 시드(마지막 등록 연도까지)로 계산돼 조용히 틀린다. 현재 호출처는 `invoices/actions.ts:regenerateInvoices`와 `invoices/page.tsx`·`products/page.tsx`. 신정·삼일절 같은 고정 공휴일은 코드(`FIXED_HOLIDAYS_MD`)에 남는다. 미등록 연도는 `isHolidayYearCovered()`가 false → 지급일정·품목설정 화면에 경고
- **낙관적 잠금** → `updated_at`(019, 트리거 자동 갱신) + `.eq('updated_at', edit.updatedAt)`. 계약·입고·품목·비용·감가의 **전체 수정**에만 건다. 실패 시 `STALE_WRITE_ERROR`. 단일 필드 토글(정산완료·활성화·지불업체)은 마지막 값이 곧 의도라 걸지 않는다
- **실물 계산서 대사** → `invoice_instructions.actual_supply_amount/actual_vat_amount/reconciled_at`(020), 순수 판정은 `lib/reconcile.ts`, UI는 합계 숫자 옆 인라인 마커(`InvoiceTable.tsx`의 `ReconcileMark` — 미대사 ⊙ / 일치 ✓ / 차이 ⊙+금액) → `ReconcileDialog.tsx`. 합계 칸 **아래** 블록으로 붙이면 열이 두 줄로 늘어나 표가 깨진다. **재생성 시 보존 대상**이므로 `actions.ts:replaceInvoices`의 보존 쿼리(`is_paid.eq.true,reconciled_at.not.is.null`)와 복원 update에 새 필드를 빠뜨리지 말 것 — 빠뜨리면 재생성 한 번에 대사 기록이 통째로 사라진다. 부가세만 어긋나면 그 값이 곧 `monthly_depreciations.cost_vat_actual`에 넣을 값이다
- **마이그레이션은 수동** → CLI 연동 없음. `supabase/migrations/*.sql`을 Supabase SQL Editor에서 번호순 실행해야 하고, **새 컬럼에 의존하는 코드는 적용 후에 배포**한다. 적용 상태 점검은 `npm run check:schema`(읽기 전용) — 019 미적용 시 모든 수정이 낙관적 잠금 실패로, 020 미적용 시 계산서 재생성이 실패로 나타난다
- **홈택스 엑셀 일괄발급** → 지급일정 "홈택스 엑셀"(`invoices/HometaxDialog.tsx`) → `invoices/hometax/route.ts`가 DB 재조회·검증 후 xlsx 생성. 변환·검증은 `lib/hometax.ts`(순수), 양식 1~6행 원문은 `lib/hometax-template.ts`, 사업자정보는 `companies`(025, 품목 설정 `CompanyPanel`). **대상은 한국에이원이 지급하는 커미션뿐** — 매출·매입 행은 from/to의 공급자 의미가 품목마다 달라 넣지 않는다. 금액은 발행 지시 값 그대로(라인별 VAT 보존, 재계산 금지). 실물 대사(✓) 끝난 건은 중복 발급 방지로 제외. 나성 계정(kim)은 나성 발행분만 — `account.ts`의 `HOMETAX_ISSUER_LOCK`, route.ts가 403으로 강제. 국세청 발급/조회 공식 API는 없음, 유료 API 미사용
- **결제 일정 자동 재생성** → 페이지가 이미 조회한 입력으로 계산서를 메모리에서 만들어 저장본과 비교한다(`diffInvoices`, `invoices/page.tsx:computeDrift`). 결제·대사 기록이 없는 달은 차이가 있으면 자동 재생성, 있는 달은 **생성 뒤 입력이 바뀐 품목(`inputChanges`)의 금액 차이만** 배너로 알리고 담당자가 누른다
  - 이 조건을 넓히지 말 것 — 2026-04~07은 금화 AL 공식·석탄 커미션 지급일 규칙이 나중에 바뀌어 지금 계산과 다르지만, 저장값이 실제 발행·결제된 계산서다. 재생성하면 발행분과 어긋난다(2026-11-02 실데이터로 확인: 04~07 차이 있음·배너 0건, 08~11 차이 0)
  - 입력 변경 시각은 입고·계약 `updated_at`, 감가 `updated_at`, 커미션 `created_at`, 입고 삭제는 `audit_log`(`before->>invoice_month`). FeSi 환율은 시각 컬럼이 없어 감지 안 됨
  - `replaceInvoices`는 삭제→삽입→복원이 트랜잭션이 아니다. 복원 실패는 이제 오류로 알리고, 보존 대상 원본을 `audit_log.before.preserved`에 남긴다. 원자화하려면 DB 함수(RPC) 마이그레이션이 필요 — 적용 전 배포 금지
- **테스트** → `src/__tests__/` (`npm test`). 계산 로직 `margin.test.ts`·`invoice-generator.test.ts`, 지급일·공휴일 `date.test.ts`, 실물 대사 `reconcile.test.ts`, 입고 일괄 저장 `delivery-batch.test.ts`, 기간 필터·비용 월별 합계 `period.test.ts`, 재생성 감지 `regen-check.test.ts`, 연간 정산 `settlement.test.ts`
