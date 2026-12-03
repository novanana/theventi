# 더벤티 스케줄

사장님과 직원이 함께 보는 근무 스케줄 달력 + 인건비 자동 계산 웹앱. 요구사항은 [PRD.html](./PRD.html) 참고.

## 실행

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # 공유 패키지 테스트 (권한 · 감사 로그 · 시급 이력)
npm run typecheck
```

## 구조

```
apps/web/                 Next.js 16 웹앱 (PWA)
  lib/backend.ts          ★ 백엔드 선택 지점 (현재: localStorage → 이후: Supabase)
  lib/hooks.ts            useSession / useQuery / useMutation
  app/                    로그인 · 매장 목록/생성 · 초대 · 매장 화면(하단 탭 5개)
packages/shared/          화면·서버 공용 코드
  src/schemas.ts          데이터 모델 + 입력 검증 (zod)
  src/permissions.ts      권한 매트릭스 (→ Supabase RLS 정책의 기준)
  src/data/repository.ts  데이터 접근 인터페이스
  src/data/local-backend.ts  로컬 구현 (권한 검사 + 감사 로그)
```

## 진행 상황

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 기반: 로그인(임시), 매장·초대·역할, 시급 이력, 권한, 변경 이력, 다크 모드 | ✅ |
| 2 | 인건비 계산 엔진 (`packages/payroll-engine`) | |
| 3 | 스케줄 달력 + 예정 인건비 | |
| 4 | 출퇴근 + 확정 인건비 + 요청함 | |
| 5 | 정산·명세서·알림 | |
| 마지막 | Supabase 연결 (`SupabaseRepository`, RLS, 트리거, 실제 인증) | |

> 현재 데이터는 브라우저 localStorage에만 저장됩니다. 같은 브라우저에서 로그인 화면의 "계정 전환"으로 사장님/직원 역할을 오가며 테스트할 수 있습니다.
