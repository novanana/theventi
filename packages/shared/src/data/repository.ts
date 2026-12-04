import type { PayrollReport, PayrollTotals, PayrollWarning } from "@theventi/payroll-engine";
import type { Role } from "../constants";
import type {
  Adjustment,
  AdjustmentInput,
  AttendanceEdit,
  AttendanceRecord,
  AuditLog,
  BusinessHoursPlan,
  ChangeRequest,
  CreateRequestInput,
  CreateStoreInput,
  FixedSchedule,
  Invite,
  Notification,
  Payslip,
  Schedule,
  SetWageInput,
  SettlementPeriod,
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
export type ScheduleWarning =
  | (Extract<
      PayrollWarning,
      { code: "overlapping_entries" | "insufficient_break" | "weekly_max_exceeded" | "invalid_entry" }
    > & { memberId: string })
  /** 휴무가 승인된 날에 근무 배정 (SCH-07) */
  | { code: "on_leave"; memberId: string; entryId: string; date: string };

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

/** 확정 인건비 (승인된 출퇴근 기록 기준) */
export interface ActualPayroll extends PlannedPayroll {
  /** 확정 계산에 반영한 마지막 날 (오늘 이후는 아직 확정 아님) */
  cutoff: string;
  /** 승인 대기라 확정에서 빠진 기록 수 (볼 수 있는 범위) */
  pendingCount: number;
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
  /** 요일별 영업시간을 from부터 적용 (같은 날짜 계획은 덮어씀). 사장님만 */
  setBusinessHours(storeId: string, plan: BusinessHoursPlan): Promise<Store>;
  /** 예정된(아직 적용 전) 영업시간 변경 취소 */
  deleteBusinessHoursPlan(storeId: string, from: string): Promise<Store>;

  /** 기본은 재직 중인 멤버만. includeInactive면 내보낸 멤버도 (지난 근무에 이름·색을 보여 주려고) */
  listMembers(storeId: string, opts?: { includeInactive?: boolean }): Promise<MemberView[]>;
  updateMember(memberId: string, input: UpdateMemberInput): Promise<StoreMember>;
  /**
   * 고정 스케줄 설정 (null = 해제). 오늘 이후 자동 생성된 근무는 새 고정 스케줄로 다시 채운다.
   * 기록이 달린 근무와 직접 고친 근무는 그대로 둔다.
   */
  setFixedSchedule(memberId: string, input: FixedSchedule | null): Promise<StoreMember>;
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

  /* 출퇴근 (4단계) */
  /**
   * 내 근무 기록 입력 (직원 본인이 실제 근무시간을 적는다).
   * 그날 게시된 내 근무와 연결하고, ±10분 이내면 자동 확정, 아니면 확인 필요.
   */
  submitAttendance(storeId: string, input: AttendanceEdit): Promise<AttendanceRecord>;
  /** 게시된 근무를 안 했다고 기록 (본인 또는 사장님·매니저). 바로 확정 */
  reportAbsence(shiftId: string, reason?: string): Promise<AttendanceRecord>;
  /** 사장님·매니저가 직원 대신 기록 추가 (월말 점검 때 누락분). 사유 필수, 바로 확정 */
  addAttendanceFor(storeId: string, memberId: string, input: AttendanceEdit & { reason: string }): Promise<AttendanceRecord>;
  /** 확인 전(pending) 내 기록 수정. 확정된 기록은 정정 요청으로 */
  updateAttendance(recordId: string, input: AttendanceEdit): Promise<AttendanceRecord>;
  /** 직원은 본인 기록만, 사장님·매니저는 전체 */
  listAttendance(storeId: string, from: string, to: string): Promise<AttendanceRecord[]>;
  /** 승인 (edit 를 주면 고쳐서 승인 — 사유 필수, 이력에 남음) */
  approveAttendance(recordId: string, edit?: AttendanceEdit & { reason: string }): Promise<AttendanceRecord>;
  /** 본인은 확인 전 기록을 지울 수 있고, 관리자는 사유를 남기고 지운다 */
  deleteAttendance(recordId: string, reason?: string): Promise<void>;
  getActualPayroll(storeId: string, from: string, to: string): Promise<ActualPayroll>;

  /* 요청함 (4단계) */
  listRequests(storeId: string): Promise<ChangeRequest[]>;
  createRequest(storeId: string, input: CreateRequestInput): Promise<ChangeRequest>;
  /** 교대 상대의 수락/거절 */
  respondSwap(requestId: string, accept: boolean): Promise<ChangeRequest>;
  /** 관리자 승인/반려 → 승인 시 스케줄·기록에 반영 */
  decideRequest(requestId: string, approve: boolean, note?: string): Promise<ChangeRequest>;
  cancelRequest(requestId: string): Promise<ChangeRequest>;

  /* ---------- 5단계: 정산 · 명세서 · 알림 ---------- */

  /** 한 달 정산 상태: 마감 여부, 마감을 막는 이유, 정정 항목 */
  getSettlement(storeId: string, month: string): Promise<SettlementStatus>;
  /** 월 정산 마감 → 직원별 명세서 스냅샷 생성·발송. 이후 그 달은 바꿀 수 없다 */
  lockMonth(storeId: string, month: string): Promise<SettlementPeriod>;
  /** 명세서 목록 (사장님·급여 열람 매니저는 전체, 직원은 본인) */
  listPayslips(storeId: string, month?: string): Promise<Payslip[]>;
  getPayslip(payslipId: string): Promise<Payslip>;
  /** 직원 본인: 확인 */
  acknowledgePayslip(payslipId: string): Promise<Payslip>;
  /** 직원 본인: 이의 제기 (코멘트 필수) */
  disputePayslip(payslipId: string, note: string): Promise<Payslip>;
  /** 마감 후 정정 항목: 아직 마감 전인 달에 금액으로 반영 (PAY-06) */
  createAdjustment(storeId: string, input: AdjustmentInput): Promise<Adjustment>;
  deleteAdjustment(adjustmentId: string): Promise<void>;

  /** 내 알림 (최근 순) */
  listNotifications(storeId: string): Promise<Notification[]>;
  /** ids 생략 시 모두 읽음 */
  markNotificationsRead(storeId: string, ids?: string[]): Promise<void>;
}

export interface SettlementStatus {
  month: string;
  from: string;
  to: string;
  period: SettlementPeriod | null;
  /** 마감을 막는 이유 (비어 있으면 마감 가능) */
  blockers: string[];
  /** 마감 전에 확인할 것 (막지는 않음) */
  notes: string[];
  adjustments: Adjustment[];
}

export interface Backend {
  auth: AuthService;
  repo: Repository;
  /** 데이터가 바뀌면 호출 (Supabase에서는 Realtime 구독으로 대체) */
  subscribe(listener: () => void): () => void;
  getVersion(): number;
}
