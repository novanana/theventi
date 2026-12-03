# 더벤티 스케줄

사장님과 직원이 함께 보는 근무 스케줄 달력 + 인건비 자동 계산 웹앱. 요구사항은 [PRD.html](./PRD.html) 참고.

## 실행

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # 패키지 테스트 (권한 · 감사 로그 · 시급 이력 · 인건비 계산)
npm run typecheck
```

## 구조

```
apps/web/                 Next.js 16 웹앱 (PWA)
  lib/backend.ts          ★ 백엔드 선택 지점 (현재: localStorage → 이후: Supabase)
  lib/hooks.ts            useSession / useQuery / useMutation
  app/                    로그인 · 매장 목록/생성 · 초대 · 매장 화면(하단 탭 5개)
  components/calendar/    내 근무 · 일간 타임라인(히트맵) · 주간 그리드 · 월간 달력 · 근무 편집 시트 · 요약바
packages/payroll-engine/  인건비 계산 엔진 (순수 함수, 외부 의존성 없음)
  src/calculate.ts        calculatePayroll(근무, 시급 이력, 규칙, 기간) → 직원별 결과 + 매장·일별 합계
  src/segment.ts          근무를 일반/야간/연장/휴일 구간으로 분해
  src/weekly-holiday.ts   주휴수당 (소정근로 15h·개근 판정)
  src/rules.ts            노동 규칙 데이터(연도별 최저임금·가산율) → 이후 labor_rule_sets 시드
  src/money.ts            금액 정확 계산(분수) + 끝자리 처리 1회
packages/shared/          화면·서버 공용 코드
  src/schemas.ts          데이터 모델 + 입력 검증 (zod)
  src/permissions.ts      권한 매트릭스 (→ Supabase RLS 정책의 기준)
  src/data/repository.ts  데이터 접근 인터페이스
  src/schedule.ts         근무 시각 계산(자정 넘김) · 시간대별 인원
  src/data/local-backend.ts  로컬 구현 (권한 검사 + 감사 로그 + 예정 인건비 계산)
```

## 진행 상황

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 기반: 로그인(임시), 매장·초대·역할, 시급 이력, 권한, 변경 이력, 다크 모드 | ✅ |
| 2 | 인건비 계산 엔진 (`packages/payroll-engine`) | ✅ (화면 연결은 3단계) |
| 3 | 스케줄 달력 + 예정 인건비 | ✅ (드래그 편집·반복 템플릿·공휴일은 추후) |
| 4 | 출퇴근 + 확정 인건비 + 요청함 | |
| 5 | 정산·명세서·알림 | |
| 마지막 | Supabase 연결 (`SupabaseRepository`, RLS, 트리거, 실제 인증) | |

> 현재 데이터는 브라우저 localStorage에만 저장됩니다. 같은 브라우저에서 로그인 화면의 "계정 전환"으로 사장님/직원 역할을 오가며 테스트할 수 있습니다.

## 인건비 계산 규칙 메모

PRD #sec-feature-payroll-rules 기준. 아래는 PRD에 없어서 엔진에서 정한 기본 동작입니다 (참고용 계산, 노무 자문 대체 아님).

- 휴게시간은 근무 한가운데에 있다고 보고 뺍니다 (야간·연장 구간 판정에 영향).
- 연장: 같은 근무일 누적 8h 초과분, 그리고 일 연장이 아닌 시간 기준 주 40h 초과분. 둘을 이중으로 가산하지 않습니다.
- 휴일근로는 연장 집계에서 빼고 8h 이내 ×0.5, 초과 ×1.0 으로 가산합니다. 휴일 여부는 근무에 표시합니다(`isHolidayWork`).
- 주휴수당 소정근로시간은 스케줄 기준(하루 8h·주 40h 상한). 확정 계산은 스케줄된 날마다 출근 기록이 있어야 개근입니다. 금액은 그 주의 마지막 날에 귀속되어, 월말에 걸친 주의 주휴는 다음 달에 잡힙니다.
- 5인 미만 사업장: 야간·연장·휴일 가산 없음, 주휴수당은 적용.
- 금액 끝자리 처리(매장 설정)는 항목별 합계에 1회 적용하고, 총액은 항목 합계의 합입니다.
- 3.3% 원천징수: 소득세 3%·지방소득세(소득세의 10%), 각각 10원 미만 절사.
