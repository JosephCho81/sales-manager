-- 026: 감가 매입 회수 방식 — 매입 계산서 차감 vs 별도 감가 계산서
--
-- 포스코 AL-30(대성금속 매입, 2026-11 테스트 물량)은 대성 매입 계산서를 발행한 뒤에 들어온
-- 감가를 매입 계산서에서 빼지 않고, 한국에이원이 대성금속에 감가 계산서를 따로 발행해 회수했다.
-- 같은 달에 회수되므로 마진·커미션은 같고 계산서 장수만 다르다.
-- 규칙(lib/depreciation.ts DEP_POLICIES.costSeparateChoosable)이 허용하는 품목에서만 true로 저장된다.
ALTER TABLE monthly_depreciations
  ADD COLUMN IF NOT EXISTS cost_separate BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN monthly_depreciations.cost_separate IS
  'true = 매입 계산서에서 차감하지 않고 한국에이원→매입처 별도 감가 계산서로 회수';
