import type { PayrollReport, PayrollTotals, PayrollWarning } from "@theventi/payroll-engine";
import type { Role } from "../constants";
import type {
  AuditLog,
  CreateStoreInput,
  Invite,
  Schedule,
  SetWageInput,
  Shift,
  ShiftInput,
  SignInInput,
  Store,
  StoreMember,
  UpdateMemberInput,
  UpdateStoreInput,
  User,
  WageRate,
} from "../schemas";

/**
 * 데이터 접근 계층의 계약(Contract).
 *
 * 지금은 LocalRepository(브라우저 localStorage)가 구현하고,
 * 마지막 단계에서 SupabaseRepository가 같은 인터페이스를 구현해 교체한다.
 * - 모든 메서드는 async (네트워크 구현과 동일한 형태)
 * - 호출자는 actor를 넘기지 않는다: 세션에서 꺼낸다 (Supabase auth.uid()와 같은 방식)
 * - 권한 위반은 PermissionError, 입력 오류는 ValidationError
 */

export interface Session {
  userId: string;
}

export interface AuthService {
  getSession(): Session | null;
  signIn(input: SignInInput): Promise<User>;
  signOut(): Promise<void>;
  /** 개발용: 이 기기에 저장된 계정 목록 (Supabase 연결 시 제거) */
  listDevAccounts(): Promise<User[]>;
}

export interface StoreSummary {
  store: Store;
  membership: StoreMember;
}

export interface MemberView {
  member: StoreMember;
  user: Pick<User, "id" | "name"> & { phone: string | null };
  /** 열람 권한이 없으면 undefined, 권한은 있으나 미설정이면 null */
  currentWage: number | null | undefined;
}

export interface InvitePreview {
  storeName: string;
  role: Invite["role"];
  status: "valid" | "expired" | "revoked";
  alreadyMember: boolean;
}

export interface WeekStatus {
  weekStartDate: string;
  /** empty: 아직 근무가 없는 주 */
  status: Schedule["status"] | "empty";
  publishedAt: string | null;
  shiftCount: number;
}

/** 스케줄 충돌·법정 기준 경고 (시급과 무관한 것만: 중복 배정, 휴게 미부여, 주 52시간) */
export type ScheduleWarning = Extract<
  PayrollWarning,
  { code: "overlapping_entries" | "insufficient_break" | "weekly_max_exceeded" | "invalid_entry" }
> & { memberId: string };

/**
 * 예정 인건비 (PAY-02). 열람 범위는 권한에 따라 서버(백엔드)가 자른다.
 * - members: 시급 열람 권한이 있는 직원만 (사장님=전체, 매니저=설정, 직원=본인)
 * - storeTotals/daily: 매장 전체 합계. 볼 수 없으면 null
 */
export interface PlannedPayroll {
  period: { from: string; to: string };
  members: PayrollReport["members"];
  storeTotals: PayrollTotals | null;
  daily: PayrollReport["daily"] | null;
  /** 매장 전체 직원의 인건비를 다 볼 수 있는지 */
  fullAccess: boolean;
  warnings: ScheduleWarning[];
}

export type ShiftChange =
  | { kind: "create"; input: ShiftInput }
  | { kind: "update"; shiftId: string; input: ShiftInput }
  | { kind: "delete"; shiftId: string };

/** 편집 중 미리보기 (SCH-08): 해당 주 매장 예정 인건비 변경 전/후 */
export interface ShiftChangePreview {
  weekStartDate: string;
  /** 매장 전체 인건비 열람 권한이 없으면 null */
  before: PayrollTotals | null;
  after: PayrollTotals | null;
  /** 변경 후 해당 직원의 경고 */
  warnings: ScheduleWarning[];
}

export interface Repository {
  getMe(): Promise<User>;

  listMyStores(): Promise<StoreSummary[]>;
  getStore(storeId: string): Promise<StoreSummary>;
  createStore(input: CreateStoreInput): Promise<Store>;
  updateStore(storeId: string, input: UpdateStoreInput): Promise<Store>;

  listMembers(storeId: string): Promise<MemberView[]>;
  updateMember(memberId: string, input: UpdateMemberInput): Promise<StoreMember>;
  deactivateMember(memberId: string): Promise<void>;

  createInvite(storeId: string, role: Exclude<Role, "owner">): Promise<Invite>;
  listInvites(storeId: string): Promise<Invite[]>;
  revokeInvite(inviteId: string): Promise<void>;
  previewInvite(code: string): Promise<InvitePreview | null>;
  acceptInvite(code: string): Promise<StoreMember>;

  setWage(input: SetWageInput): Promise<WageRate>;
  listWageHistory(memberId: string): Promise<WageRate[]>;

  listAuditLogs(storeId: string): Promise<AuditLog[]>;

  /* 스케줄 (3단계) */
  /** 기간 내 근무. 직원은 게시된 주의 근무만 본다. */
  listShifts(storeId: string, from: string, to: string): Promise<Shift[]>;
  listWeekStatuses(storeId: string, from: string, to: string): Promise<WeekStatus[]>;
  createShift(storeId: string, input: ShiftInput): Promise<Shift>;
  updateShift(shiftId: string, input: ShiftInput): Promise<Shift>;
  deleteShift(shiftId: string): Promise<void>;
  /** 주 게시 (SCH-05) */
  publishWeek(storeId: string, weekStartDate: string): Promise<Schedule>;
  /** 주간 복사 (SCH-04). replace=true 면 대상 주의 기존 근무를 지우고 복사 */
  copyWeek(storeId: string, fromWeekStart: string, toWeekStart: string, opts?: { replace?: boolean }): Promise<number>;
  /** 예정 인건비: 보이는 근무 기준 (사장님·매니저는 초안 포함) */
  getPlannedPayroll(storeId: string, from: string, to: string): Promise<PlannedPayroll>;
  previewShiftChange(storeId: string, change: ShiftChange): Promise<ShiftChangePreview>;
}

export interface Backend {
  auth: AuthService;
  repo: Repository;
  /** 데이터가 바뀌면 호출 (Supabase에서는 Realtime 구독으로 대체) */
  subscribe(listener: () => void): () => void;
  getVersion(): number;
}
