import { calculatePayroll, computeDeductions, KR_RULE_SETS, type PayrollReport, type PayrollSettings, type WorkEntry } from "@theventi/payroll-engine";
import {
  ATTENDANCE_TOLERANCE_MINUTES,
  CLOCK_IN_EARLY_WINDOW_MINUTES,
  DEFAULT_TIMEZONE,
  INVITE_TTL_DAYS,
  MEMBER_COLORS,
} from "../constants";
import { addDays } from "../dates";
import {
  AuthRequiredError,
  NotFoundError,
  PermissionError,
  ValidationError,
  can,
  canViewPhone,
  canViewWage,
  type Action,
} from "../permissions";
import {
  attendanceEditSchema,
  createRequestInputSchema,
  businessHoursPlanSchema,
  createStoreInputSchema,
  setWageInputSchema,
  shiftInputSchema,
  fixedScheduleSchema,
  adjustmentInputSchema,
  type Adjustment,
  type Notification,
  type NotificationKind,
  type Payslip,
  type SettlementPeriod,
  type FixedSlot,
  signInInputSchema,
  updateMemberInputSchema,
  updateStoreInputSchema,
  type AttendanceEdit,
  type AttendanceFlag,
  type AttendanceRecord,
  type AuditEntity,
  type ChangeRequest,
  type AuditLog,
  type Invite,
  type Schedule,
  type Shift,
  type ShiftInput,
  type Store,
  type StoreMember,
  type User,
  type WageRate,
} from "../schemas";
import { shiftTimes, shiftToEntry, storeWeekStart } from "../schedule";
import { isoToLocal, localMinutes } from "../time-zone";
import type {
  ActualPayroll,
  AuthService,
  Backend,
  MemberView,
  PlannedPayroll,
  Repository,
  ScheduleWarning,
  Session,
  ShiftChange,
} from "./repository";
import type { z } from "zod";

/**
 * 로컬 백엔드: localStorage(또는 테스트용 메모리 저장소)에 전체 DB를 JSON으로 저장.
 * Supabase 연결 전까지 사용. 권한 검사·감사 로그를 여기서 수행하며,
 * 이후 같은 규칙이 RLS 정책과 DB 트리거로 옮겨간다.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface DbState {
  version: 1;
  users: User[];
  stores: Store[];
  members: StoreMember[];
  wageRates: WageRate[];
  invites: Invite[];
  auditLogs: AuditLog[];
  schedules: Schedule[];
  shifts: Shift[];
  attendance: AttendanceRecord[];
  requests: ChangeRequest[];
  periods: SettlementPeriod[];
  payslips: Payslip[];
  adjustments: Adjustment[];
  notifications: Notification[];
}

const DB_KEY = "theventi:db:v1";
const SESSION_KEY = "theventi:session";

const emptyDb = (): DbState => ({
  version: 1,
  users: [],
  stores: [],
  members: [],
  wageRates: [],
  invites: [],
  auditLogs: [],
  schedules: [],
  shifts: [],
  attendance: [],
  requests: [],
  periods: [],
  payslips: [],
  adjustments: [],
  notifications: [],
});

export interface LocalBackendOptions {
  now?: () => Date;
  id?: () => string;
}

export function createMemoryStorage(): StorageLike {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues[0]?.message ?? "입력값을 확인해 주세요");
  return r.data;
}

function randomCode(len = 8): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 헷갈리는 문자(0,O,1,I) 제외
  let s = "";
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export function createLocalBackend(storage: StorageLike, opts: LocalBackendOptions = {}): Backend & {
  /** 다른 탭에서 바뀐 경우 등 외부 변경 알림 */
  notifyExternalChange(): void;
} {
  const now = opts.now ?? (() => new Date());
  const newId = opts.id ?? (() => crypto.randomUUID());
  const listeners = new Set<() => void>();
  let version = 0;

  const emit = () => {
    version++;
    listeners.forEach((l) => l());
  };

  /**
   * 내보낸 멤버 정리: leftAt 이후 시작하는 근무(기록 안 붙은 것)를 지우고, 고정 스케줄을 멈추고,
   * 처리 안 된 요청을 취소한다. 지운 근무를 돌려준다.
   */
  const removeAfterLeave = (db: DbState, target: StoreMember, leftAt: string, actorId: string | null) => {
    const store = db.stores.find((x) => x.id === target.storeId);
    const leftLocal = isoToLocal(leftAt, store?.timezone ?? DEFAULT_TIMEZONE);
    target.fixedSchedule = null;
    const linked = new Set(db.attendance.map((r) => r.shiftId));
    const removed = db.shifts.filter((x) => x.memberId === target.id && x.startAt > leftLocal && !linked.has(x.id));
    const removedIds = new Set(removed.map((x) => x.id));
    db.shifts = db.shifts.filter((x) => !removedIds.has(x.id));
    const cancelled: Array<{ before: ChangeRequest; after: ChangeRequest }> = [];
    for (const r of db.requests) {
      if (r.storeId !== target.storeId || (r.status !== "pending" && r.status !== "accepted")) continue;
      if (r.requesterMemberId === target.id || r.targetMemberId === target.id || (r.shiftId && removedIds.has(r.shiftId))) {
        const before = structuredClone(r);
        Object.assign(r, { status: "cancelled", decidedBy: actorId, decidedAt: leftAt, decisionNote: "퇴사로 취소" });
        cancelled.push({ before, after: r });
      }
    }
    return { removed, cancelled };
  };

  const load = (): DbState => {
    const raw = storage.getItem(DB_KEY);
    if (!raw) return emptyDb();
    try {
      const db = JSON.parse(raw) as DbState;
      if (db.version !== 1) return emptyDb();
      // 3단계에서 추가된 테이블 (기존 데이터 호환)
      db.schedules ??= [];
      db.shifts ??= [];
      // 4단계
      db.attendance ??= [];
      // 출퇴근 버튼 방식(서버 시각 ISO)으로 저장된 기록 → 직접 입력 방식(현지 시각)으로 변환
      db.attendance = db.attendance.flatMap((r) => {
        const old = r as AttendanceRecord & { clockInAt?: string; clockOutAt?: string | null; status: string };
        if (!old.clockInAt) return [r];
        if (!old.clockOutAt) return []; // 퇴근 전 기록은 버린다
        const tz = db.stores.find((x) => x.id === r.storeId)?.timezone ?? DEFAULT_TIMEZONE;
        const { clockInAt, clockOutAt, ...rest } = old;
        return [{ ...rest, status: old.status === "approved" ? "approved" : "pending", startAt: isoToLocal(clockInAt, tz, "floor"), endAt: isoToLocal(clockOutAt, tz, "ceil") } as AttendanceRecord];
      });
      db.requests ??= [];
      // 5단계
      db.periods ??= [];
      db.payslips ??= [];
      db.adjustments ??= [];
      db.notifications ??= [];
      // 예전에 내보낸 멤버(leftAt 없음): 변경 이력의 내보낸 시각 이후 근무를 정리
      let migrated = false;
      for (const m of db.members) {
        if (m.status !== "inactive" || m.leftAt) continue;
        const log = db.auditLogs
          .filter((l) => l.entity === "member" && l.entityId === m.id && l.reason === "퇴사/내보내기")
          .sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
        m.leftAt = log?.createdAt ?? now().toISOString();
        removeAfterLeave(db, m, m.leftAt, log?.actorId ?? null);
        migrated = true;
      }
      // 고정 스케줄 → 주별 근무 자동 채움 (변경분만 저장, 알림은 보내지 않음: 읽기마다 같은 결과)
      if (materializeFixed(db) || migrated) storage.setItem(DB_KEY, JSON.stringify(db));
      return db;
    } catch {
      return emptyDb();
    }
  };
  const save = (db: DbState) => {
    storage.setItem(DB_KEY, JSON.stringify(db));
    emit();
  };

  /** 하나의 트랜잭션 단위로 읽고 쓰기 */
  const tx = <T>(fn: (db: DbState) => T): T => {
    const db = load();
    const result = fn(db);
    save(db);
    return result;
  };

  const iso = () => now().toISOString();

  const getSession = (): Session | null => {
    const raw = storage.getItem(SESSION_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Session;
    } catch {
      return null;
    }
  };

  const requireUserId = (): string => {
    const s = getSession();
    if (!s) throw new AuthRequiredError();
    return s.userId;
  };

  const audit = (
    db: DbState,
    entry: {
      storeId: string;
      entity: AuditEntity;
      entityId: string;
      action: AuditLog["action"];
      subjectUserId?: string | null;
      before?: unknown;
      after?: unknown;
      reason?: string | null;
    },
  ) => {
    db.auditLogs.push({
      id: newId(),
      actorId: requireUserId(),
      subjectUserId: entry.subjectUserId ?? null,
      before: entry.before ?? null,
      after: entry.after ?? null,
      reason: entry.reason ?? null,
      createdAt: iso(),
      storeId: entry.storeId,
      entity: entry.entity,
      entityId: entry.entityId,
      action: entry.action,
    });
  };

  /** 현재 사용자의 해당 매장 활성 멤버십 (없으면 PermissionError) */
  const membershipOf = (db: DbState, storeId: string): StoreMember => {
    const userId = requireUserId();
    const m = db.members.find((x) => x.storeId === storeId && x.userId === userId && x.status === "active");
    if (!m) throw new PermissionError("이 매장의 멤버가 아닙니다");
    return m;
  };

  const assertCan = (m: StoreMember, action: Action) => {
    if (!can(m.role, action)) throw new PermissionError();
  };

  const storeById = (db: DbState, storeId: string): Store => {
    const s = db.stores.find((x) => x.id === storeId);
    if (!s) throw new NotFoundError("매장을 찾을 수 없습니다");
    return s;
  };

  const memberById = (db: DbState, memberId: string): StoreMember => {
    const m = db.members.find((x) => x.id === memberId);
    if (!m) throw new NotFoundError("직원을 찾을 수 없습니다");
    return m;
  };

  const currentWageOf = (db: DbState, memberId: string, date: string): number | null => {
    const rates = db.wageRates
      .filter((r) => r.memberId === memberId && r.effectiveFrom <= date && (r.effectiveTo === null || r.effectiveTo >= date))
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    return rates[0]?.hourlyWage ?? null;
  };

  const today = (store: Store) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: store.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now());

  const nextColor = (db: DbState, storeId: string) => {
    const used = db.members.filter((m) => m.storeId === storeId).length;
    return MEMBER_COLORS[used % MEMBER_COLORS.length];
  };

  /* ----------------------------- 스케줄 ----------------------------- */

  const SCHEDULE_WARNING_CODES = new Set(["overlapping_entries", "insufficient_break", "weekly_max_exceeded", "invalid_entry"]);

  const activeMemberOf = (db: DbState, storeId: string, memberId: string): StoreMember => {
    const m = db.members.find((x) => x.id === memberId && x.storeId === storeId && x.status === "active");
    if (!m) throw new ValidationError("이 매장의 재직 중인 직원이 아닙니다");
    return m;
  };

  const shiftById = (db: DbState, shiftId: string): Shift => {
    const s = db.shifts.find((x) => x.id === shiftId);
    if (!s) throw new NotFoundError("근무를 찾을 수 없습니다");
    return s;
  };

  const ensureSchedule = (db: DbState, storeId: string, weekStartDate: string): Schedule => {
    let sch = db.schedules.find((x) => x.storeId === storeId && x.weekStartDate === weekStartDate);
    if (!sch) {
      sch = { id: newId(), storeId, weekStartDate, status: "draft", publishedAt: null, publishedBy: null, createdAt: iso() };
      db.schedules.push(sch);
    }
    return sch;
  };

  /** 직원은 게시된 주의 근무만, 사장님·매니저는 초안 포함 */
  const visibleShifts = (db: DbState, me: StoreMember, from: string, to: string): Shift[] => {
    const published = new Set(
      db.schedules.filter((x) => x.storeId === me.storeId && x.status === "published").map((x) => x.id),
    );
    const editor = can(me.role, "schedule.edit");
    return db.shifts
      .filter((x) => x.storeId === me.storeId && x.businessDate >= from && x.businessDate <= to)
      .filter((x) => editor || published.has(x.scheduleId))
      .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.memberId.localeCompare(b.memberId));
  };

  const buildShift = (db: DbState, store: Store, input: ShiftInput, base?: Shift): Shift => {
    const data = parse(shiftInputSchema, input);
    activeMemberOf(db, store.id, data.memberId);
    assertOpen(db, store.id, data.businessDate, base?.businessDate);
    const { startAt, endAt } = shiftTimes(data);
    const schedule = ensureSchedule(db, store.id, storeWeekStart(store, data.businessDate));
    const t = iso();
    return {
      id: base?.id ?? newId(),
      storeId: store.id,
      scheduleId: schedule.id,
      memberId: data.memberId,
      businessDate: data.businessDate,
      startAt,
      endAt,
      breakMinutes: data.breakMinutes,
      position: data.position || null,
      note: data.note || null,
      isHolidayWork: data.isHolidayWork ?? false,
      createdAt: base?.createdAt ?? t,
      createdBy: base?.createdBy ?? requireUserId(),
      updatedAt: t,
    };
  };

  /* --------------------------- 고정 스케줄 --------------------------- */

  /** 고정 스케줄을 오늘 기준 몇 주 뒤까지 채울지 */
  const FIXED_WEEKS_AHEAD = 2;
  const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

  const fixedShift = (store: Store, sch: Schedule, m: StoreMember, date: string, slot: FixedSlot): Shift => {
    const { startAt, endAt } = shiftTimes({ businessDate: date, start: slot.start, end: slot.end });
    const t = iso();
    return {
      id: newId(),
      storeId: store.id,
      scheduleId: sch.id,
      memberId: m.id,
      businessDate: date,
      startAt,
      endAt,
      breakMinutes: slot.breakMinutes,
      position: m.position,
      note: null,
      isHolidayWork: false,
      source: "fixed",
      createdAt: t,
      createdBy: "system",
      updatedAt: t,
    };
  };

  /** 그 주에 아직 고정 스케줄을 채우지 않은 직원의 근무를 만든다. 바뀐 게 있으면 true */
  const materializeFixed = (db: DbState): boolean => {
    let changed = false;
    for (const store of db.stores) {
      const members = db.members.filter((m) => m.storeId === store.id && m.status === "active" && m.fixedSchedule?.slots.length);
      if (members.length === 0) continue;
      const lastWeek = addDays(storeWeekStart(store, today(store)), 7 * FIXED_WEEKS_AHEAD);
      for (const m of members) {
        const fs = m.fixedSchedule!;
        for (let w = storeWeekStart(store, fs.from); w <= lastWeek; w = addDays(w, 7)) {
          const existing = db.schedules.find((x) => x.storeId === store.id && x.weekStartDate === w);
          if (existing?.fixedApplied?.includes(m.id)) continue;
          const isNew = !existing || !db.shifts.some((x) => x.scheduleId === existing.id);
          const sch = ensureSchedule(db, store.id, w);
          // 비어 있던 주는 바로 게시 (고정 스케줄은 매주 따로 게시할 필요 없게)
          if (isNew && sch.status === "draft") Object.assign(sch, { status: "published", publishedAt: iso(), publishedBy: null });
          for (let d = 0; d < 7; d++) {
            const date = addDays(w, d);
            const slot = fs.slots.find((x) => x.weekday === weekdayOf(date));
            if (!slot || date < fs.from || lockedPeriod(db, store.id, date)) continue;
            if (db.shifts.some((x) => x.memberId === m.id && x.businessDate === date)) continue;
            db.shifts.push(fixedShift(store, sch, m, date, slot));
          }
          sch.fixedApplied = [...(sch.fixedApplied ?? []), m.id];
          changed = true;
        }
      }
    }
    return changed;
  };

  /** 기간과 겹치는 주 전체 근무로 계산해야 주 40h 연장·주휴가 정확하다 */
  const computeReport = (
    db: DbState,
    store: Store,
    shifts: Shift[],
    from: string,
    to: string,
    actualEntries?: WorkEntry[],
  ): PayrollReport => {
    const settings: PayrollSettings = {
      employeeScale: store.employeeScale,
      weekStart: store.weekStart,
      rounding: { unit: 1, mode: "round" },
      deductions: Object.fromEntries(
        db.members.filter((m) => m.storeId === store.id).map((m) => [m.id, m.deductionType]),
      ),
    };
    return calculatePayroll({
      // 확정: 승인된 기록이 근무, 게시된 스케줄이 소정근로(주휴 개근 판정)
      entries: actualEntries ?? shifts.map(shiftToEntry),
      schedule: actualEntries ? shifts.map(shiftToEntry) : undefined,
      wages: db.wageRates.filter((w) => w.storeId === store.id),
      ruleSets: KR_RULE_SETS,
      settings,
      period: { from, to },
    });
  };

  const weekRange = (store: Store, from: string, to: string) => ({
    from: storeWeekStart(store, from),
    to: addDays(storeWeekStart(store, to), 6),
  });

  const scheduleWarnings = (report: PayrollReport): ScheduleWarning[] =>
    report.members.flatMap((m) =>
      m.warnings
        .filter((w): w is Exclude<typeof w, { code: "missing_wage" | "missing_rule_set" | "below_min_wage" }> =>
          SCHEDULE_WARNING_CODES.has(w.code),
        )
        .map((w) => ({ ...w, memberId: m.memberId }) as ScheduleWarning),
    );

  const payrollAccess = (db: DbState, store: Store, me: StoreMember) => {
    const viewer = { userId: me.userId, role: me.role };
    const visibleMembers = new Set(
      db.members
        .filter((m) => m.storeId === store.id && canViewWage(viewer, m.userId))
        .map((m) => m.id),
    );
    // 다른 사람의 급여·매장 총 인건비는 사장님만
    const fullAccess = me.role === "owner";
    const storeTotal = fullAccess;
    return { visibleMembers, fullAccess, storeTotal };
  };

  /** 휴무 승인된 날 배정된 근무 (SCH-07) */
  const leaveWarnings = (db: DbState, storeId: string, shifts: Shift[]): ScheduleWarning[] => {
    const leaves = db.requests.filter((r) => r.storeId === storeId && r.type === "leave" && r.status === "approved");
    if (leaves.length === 0) return [];
    return shifts
      .filter((s) => leaves.some((l) => l.requesterMemberId === s.memberId && l.date === s.businessDate))
      .map((s) => ({ code: "on_leave" as const, memberId: s.memberId, entryId: s.id, date: s.businessDate }));
  };

  /* ------------------------- 정산 마감 · 알림 ------------------------- */

  const monthOf = (date: string) => date.slice(0, 7);
  const monthRange = (month: string) => {
    const [y, m] = month.split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
  };
  const lockedPeriod = (db: DbState, storeId: string, date: string) =>
    db.periods.find((p) => p.storeId === storeId && p.from <= date && date <= p.to) ?? null;

  /** 마감된 달의 날짜면 막는다 (PAY-05: 마감 후 수정 불가, 정정 항목으로만) */
  const assertOpen = (db: DbState, storeId: string, ...dates: Array<string | null | undefined>) => {
    for (const d of dates) {
      if (!d) continue;
      const p = lockedPeriod(db, storeId, d);
      if (p) {
        const [, m] = p.month.split("-");
        throw new ValidationError(`${Number(m)}월은 정산이 마감돼 바꿀 수 없어요. 사장님께 정정 항목으로 요청해 주세요`);
      }
    }
  };

  const activeUserIds = (db: DbState, storeId: string, pred: (m: StoreMember) => boolean = () => true) =>
    db.members.filter((m) => m.storeId === storeId && m.status === "active" && pred(m)).map((m) => m.userId);
  const approverUserIds = (db: DbState, storeId: string) => activeUserIds(db, storeId, (m) => can(m.role, "request.decide"));
  const ownerUserIds = (db: DbState, storeId: string) => activeUserIds(db, storeId, (m) => can(m.role, "payroll.lock"));

  /** 앱 안 알림. 행동한 본인에게는 보내지 않는다 */
  const notify = (
    db: DbState,
    storeId: string,
    userIds: Array<string | null | undefined>,
    kind: NotificationKind,
    title: string,
    body = "",
    link: string | null = null,
  ) => {
    const actor = getSession()?.userId;
    const t = iso();
    for (const userId of new Set(userIds)) {
      if (!userId || userId === actor) continue;
      db.notifications.push({ id: newId(), storeId, userId, kind, title, body, link, createdAt: t, readAt: null });
    }
    // 오래된 알림 정리 (사용자당 최근 200개)
    if (db.notifications.length > 2000) db.notifications = db.notifications.slice(-2000);
  };
  /** 확정 인건비 계산: 확정 기록 + 기록 없이 끝난 근무(스케줄대로), 주휴 개근은 게시된 스케줄 기준 */
  const actualReport = (db: DbState, store: Store, from: string, to: string): PayrollReport => {
    const range = weekRange(store, from, to);
    const published = publishedScheduleIds(db, store.id);
    const schedule = db.shifts.filter(
      (s) => s.storeId === store.id && published.has(s.scheduleId) && s.businessDate >= range.from && s.businessDate <= range.to,
    );
    const records = db.attendance.filter((r) => r.storeId === store.id && r.businessDate >= range.from && r.businessDate <= range.to);
    const nowLocal = isoToLocal(iso(), store.timezone);
    const linked = new Set(db.attendance.filter((r) => r.storeId === store.id).map((r) => r.shiftId));
    const entries = [
      ...records.filter((r) => r.status === "approved" && !r.absent).map((r) => attendanceToEntry(db, r)),
      ...schedule.filter((s) => s.endAt <= nowLocal && !linked.has(s.id)).map(shiftToEntry),
    ];
    return computeReport(db, store, schedule, from, to, entries);
  };

  /** 정산 마감 전 확인: 막는 이유와 참고 사항 */
  const settlementCheck = (db: DbState, store: Store, month: string) => {
    const { from, to } = monthRange(month);
    const blockers: string[] = [];
    const notes: string[] = [];
    if (to >= today(store)) blockers.push("달이 끝난 다음 날부터 마감할 수 있어요");
    const pendingRecords = db.attendance.filter((r) => r.storeId === store.id && r.status === "pending" && r.businessDate >= from && r.businessDate <= to);
    if (pendingRecords.length) blockers.push(`확인 필요한 근무 기록 ${pendingRecords.length}건을 먼저 처리해 주세요`);
    const openCorrections = db.requests.filter(
      (r) => r.storeId === store.id && r.type === "correction" && r.status === "pending" && r.date && r.date >= from && r.date <= to,
    );
    if (openCorrections.length) blockers.push(`처리 안 된 기록 정정 요청 ${openCorrections.length}건이 있어요`);
    const earlier = db.periods.some((p) => p.storeId === store.id && p.month > month);
    if (earlier) blockers.push("이후 달이 이미 마감됐어요");
    const report = actualReport(db, store, from, to);
    const noWage = new Set(report.members.filter((m) => m.warnings.some((w) => w.code === "missing_wage")).map((m) => m.memberId));
    if (noWage.size) {
      const names = [...noWage].map((id) => nameInStore(db, store.id, userIdOfMember(db, id))).join(", ");
      blockers.push(`시급이 없는 직원이 있어요: ${names}`);
    }
    const belowMin = report.members.filter((m) => m.warnings.some((w) => w.code === "below_min_wage"));
    if (belowMin.length) notes.push(`최저시급보다 낮은 시급이 적용된 직원이 ${belowMin.length}명 있어요`);
    const prevMonth = monthOf(addDays(from, -1));
    const prevActive = db.shifts.some((x) => x.storeId === store.id && monthOf(x.businessDate) === prevMonth);
    if (prevActive && !db.periods.some((p) => p.storeId === store.id && p.month === prevMonth)) notes.push("지난달 정산이 아직 마감되지 않았어요");
    return { from, to, blockers, notes, report };
  };

  const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

  /* ----------------------------- 출퇴근 ----------------------------- */

  const attendanceById = (db: DbState, id: string): AttendanceRecord => {
    const r = db.attendance.find((x) => x.id === id);
    if (!r) throw new NotFoundError("출퇴근 기록을 찾을 수 없습니다");
    return r;
  };

  const publishedScheduleIds = (db: DbState, storeId: string) =>
    new Set(db.schedules.filter((x) => x.storeId === storeId && x.status === "published").map((x) => x.id));

  const attendanceToEntry = (db: DbState, r: AttendanceRecord): WorkEntry => ({
    id: r.id,
    memberId: r.memberId,
    businessDate: r.businessDate,
    startAt: r.startAt,
    endAt: r.endAt,
    breakMinutes: r.breakMinutes,
    isHolidayWork: r.shiftId ? (db.shifts.find((x) => x.id === r.shiftId)?.isHolidayWork ?? false) : false,
  });

  /** 스케줄과 비교해 확인 필요 사유를 만든다 */
  const evaluateAttendance = (r: Pick<AttendanceRecord, "startAt" | "endAt">, shift: Shift | null): AttendanceFlag[] => {
    if (!shift) return ["no_shift"];
    const flags: AttendanceFlag[] = [];
    const t = ATTENDANCE_TOLERANCE_MINUTES;
    const inM = localMinutes(r.startAt);
    const outM = localMinutes(r.endAt);
    const startM = localMinutes(shift.startAt);
    const endM = localMinutes(shift.endAt);
    if (inM < startM - t) flags.push("early_in");
    if (inM > startM + t) flags.push("late_in");
    if (outM < endM - t) flags.push("early_out");
    if (outM > endM + t) flags.push("late_out");
    return flags;
  };

  /** 입력(근무일 + HH:MM ~ HH:MM) → 현지 시각. 종료가 시작 이하이면 다음 날 */
  const attendanceTimes = (edit: AttendanceEdit) => {
    const data = parse(attendanceEditSchema, edit);
    const overnight = data.clockOut <= data.clockIn;
    return {
      data,
      startAt: `${data.businessDate}T${data.clockIn}`,
      endAt: `${overnight ? addDays(data.businessDate, 1) : data.businessDate}T${data.clockOut}`,
    };
  };

  /** 관리자 수정·정정 승인 시 기록에 적용 */
  const applyAttendanceEdit = (r: AttendanceRecord, edit: AttendanceEdit) => {
    const { data, startAt, endAt } = attendanceTimes(edit);
    r.businessDate = data.businessDate;
    r.startAt = startAt;
    r.endAt = endAt;
    r.breakMinutes = data.breakMinutes;
    delete r.absent; // 시간을 넣으면 결근이 아니다
    if (!r.flags.includes("edited")) r.flags = [...r.flags, "edited"];
  };

  /** 그날 게시된 내 근무 중 시작 시각이 가장 가까운 것 */
  const matchShift = (db: DbState, memberId: string, businessDate: string, startAt: string, selfId?: string): Shift | null => {
    const published = publishedScheduleIds(db, db.members.find((m) => m.id === memberId)!.storeId);
    const m = localMinutes(startAt);
    // 이미 다른 기록이 달린 근무는 건너뛴다
    const taken = new Set(db.attendance.filter((r) => r.id !== selfId && r.shiftId).map((r) => r.shiftId));
    return (
      db.shifts
        .filter((s) => s.memberId === memberId && s.businessDate === businessDate && published.has(s.scheduleId) && !taken.has(s.id))
        .sort((a, b) => Math.abs(m - localMinutes(a.startAt)) - Math.abs(m - localMinutes(b.startAt)))[0] ?? null
    );
  };

  /** 입력 검증: 미래 시각 금지, 내 다른 기록과 겹침 금지 */
  const checkAttendance = (db: DbState, store: Store, memberId: string, startAt: string, endAt: string, selfId?: string) => {
    const nowLocal = isoToLocal(iso(), store.timezone, "ceil");
    if (localMinutes(endAt) > localMinutes(nowLocal)) throw new ValidationError("아직 끝나지 않은 시간은 기록할 수 없어요");
    const overlap = db.attendance.find(
      (r) =>
        r.memberId === memberId &&
        r.id !== selfId &&
        !r.absent &&
        localMinutes(r.startAt) < localMinutes(endAt) &&
        localMinutes(r.endAt) > localMinutes(startAt),
    );
    if (overlap) throw new ValidationError("그 시간에 이미 기록이 있어요");
  };

  /** 요청자·결정자 이름이 아닌 멤버 → 사용자 id (감사 로그 subject) */
  const userIdOfMember = (db: DbState, memberId: string) => db.members.find((m) => m.id === memberId)?.userId ?? null;
  /** 매장 안에서 보이는 이름: 매장에서 바꾼 이름 → 가입 이름 */
  const nameInStore = (db: DbState, storeId: string, userId: string | null | undefined) => {
    const member = db.members.find((m) => m.storeId === storeId && m.userId === userId);
    return member?.displayName || db.users.find((u) => u.id === userId)?.name || "";
  };

  /* ------------------------------ Auth ------------------------------ */

  const auth: AuthService = {
    getSession,
    async signIn(input) {
      const { name, phone } = parse(signInInputSchema, input);
      const db = load();
      let user = db.users.find((u) => u.phone === phone);
      if (!user) {
        user = { id: newId(), name, phone, createdAt: iso() };
        db.users.push(user);
        storage.setItem(DB_KEY, JSON.stringify(db));
      }
      storage.setItem(SESSION_KEY, JSON.stringify({ userId: user.id } satisfies Session));
      emit();
      return user;
    },
    async signOut() {
      storage.removeItem(SESSION_KEY);
      emit();
    },
    async listDevAccounts() {
      return load().users;
    },
  };

  /* --------------------------- Repository --------------------------- */

  const repo: Repository = {
    async getMe() {
      const userId = requireUserId();
      const user = load().users.find((u) => u.id === userId);
      if (!user) throw new AuthRequiredError();
      return user;
    },

    async listMyStores() {
      const userId = requireUserId();
      const db = load();
      return db.members
        .filter((m) => m.userId === userId && m.status === "active")
        .map((membership) => ({ store: storeById(db, membership.storeId), membership }))
        .sort((a, b) => a.store.name.localeCompare(b.store.name, "ko"));
    },

    async getStore(storeId) {
      const db = load();
      const store = storeById(db, storeId);
      return { store, membership: membershipOf(db, storeId) };
    },

    async createStore(input) {
      const data = parse(createStoreInputSchema, input);
      const userId = requireUserId();
      return tx((db) => {
        const store: Store = {
          id: newId(),
          ownerId: userId,
          timezone: DEFAULT_TIMEZONE,
          createdAt: iso(),
          ...data,
        };
        db.stores.push(store);
        const owner: StoreMember = {
          id: newId(),
          storeId: store.id,
          userId,
          role: "owner",
          color: nextColor(db, store.id),
          position: null,
          deductionType: "none",
          status: "active",
          joinedAt: iso(),
        };
        db.members.push(owner);
        audit(db, { storeId: store.id, entity: "store", entityId: store.id, action: "create", after: store });
        return store;
      });
    },

    async updateStore(storeId, input) {
      const data = parse(updateStoreInputSchema, input);
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "store.update");
        const store = storeById(db, storeId);
        const before = structuredClone(store);
        Object.assign(store, data);
        audit(db, { storeId, entity: "store", entityId: storeId, action: "update", before, after: store });
        return store;
      });
    },

    async setBusinessHours(storeId, input) {
      const plan = parse(businessHoursPlanSchema, input);
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "store.update");
        const store = storeById(db, storeId);
        const before = structuredClone(store);
        store.hoursPlans = [...(store.hoursPlans ?? []).filter((p) => p.from !== plan.from), plan].sort((x, y) => x.from.localeCompare(y.from));
        audit(db, { storeId, entity: "store", entityId: storeId, action: "update", before: { hoursPlans: before.hoursPlans ?? [] }, after: { hoursPlans: store.hoursPlans }, reason: `영업시간 ${plan.from}부터` });
        return store;
      });
    },

    async deleteBusinessHoursPlan(storeId, from) {
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "store.update");
        const store = storeById(db, storeId);
        if (from <= today(store)) throw new ValidationError("이미 적용된 영업시간은 지울 수 없어요. 새 적용일로 바꿔 주세요");
        const before = structuredClone(store.hoursPlans ?? []);
        if (!before.some((p) => p.from === from)) throw new NotFoundError("예정된 영업시간 변경이 없어요");
        store.hoursPlans = before.filter((p) => p.from !== from);
        audit(db, { storeId, entity: "store", entityId: storeId, action: "update", before: { hoursPlans: before }, after: { hoursPlans: store.hoursPlans }, reason: `${from} 영업시간 변경 취소` });
        return store;
      });
    },

    async listMembers(storeId, opts) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const viewer = { userId: me.userId, role: me.role };
      const date = today(store);
      const roleOrder = { owner: 0, manager: 1, staff: 2, parttime: 3 } as const;
      return db.members
        .filter((m) => m.storeId === storeId && (m.status === "active" || opts?.includeInactive))
        .map((member): MemberView => {
          const user = db.users.find((u) => u.id === member.userId)!;
          return {
            member,
            user: {
              id: user.id,
              name: member.displayName || user.name,
              phone: canViewPhone(viewer, user.id) ? user.phone : null,
            },
            currentWage: canViewWage(viewer, user.id) ? currentWageOf(db, member.id, date) : undefined,
          };
        })
        .sort(
          (a, b) =>
            Number(a.member.status !== "active") - Number(b.member.status !== "active") ||
            roleOrder[a.member.role] - roleOrder[b.member.role] ||
            a.member.joinedAt.localeCompare(b.member.joinedAt),
        );
    },

    async updateMember(memberId, input) {
      const data = parse(updateMemberInputSchema, input);
      return tx((db) => {
        const target = memberById(db, memberId);
        const me = membershipOf(db, target.storeId);
        assertCan(me, "member.update");
        if (target.role === "owner" && data.role) throw new ValidationError("사장님의 역할은 변경할 수 없습니다");
        if (data.displayName !== undefined) {
          const own = db.users.find((u) => u.id === target.userId)?.name;
          if (data.displayName === own) data.displayName = null;
        }
        const before = structuredClone(target);
        Object.assign(target, data);
        audit(db, {
          storeId: target.storeId,
          entity: "member",
          entityId: target.id,
          action: "update",
          subjectUserId: target.userId,
          before,
          after: target,
        });
        return target;
      });
    },

    async setFixedSchedule(memberId, input) {
      return tx((db) => {
        const target = memberById(db, memberId);
        const me = membershipOf(db, target.storeId);
        assertCan(me, "schedule.edit");
        if (target.status !== "active") throw new ValidationError("재직 중인 직원만 설정할 수 있어요");
        const data = input ? parse(fixedScheduleSchema, input) : null;
        const store = storeById(db, target.storeId);
        const t = today(store);
        if (data && data.from < addDays(t, -62)) throw new ValidationError("시작일은 최근 두 달 안에서 골라 주세요");
        const before = structuredClone(target);
        const nowLocal = isoToLocal(iso(), store.timezone);
        const linked = new Set(db.attendance.map((r) => r.shiftId));

        // 아직 시작 전인 자동 생성 근무는 지우고 새 고정 스케줄로 다시 채운다
        db.shifts = db.shifts.filter(
          (x) => !(x.memberId === target.id && x.source === "fixed" && x.startAt > nowLocal && !linked.has(x.id)),
        );
        target.fixedSchedule = data && data.slots.length ? data : null;
        if (target.fixedSchedule) {
          const fs = target.fixedSchedule;
          for (const sch of db.schedules) {
            if (sch.storeId !== store.id || sch.weekStartDate < storeWeekStart(store, t) || !sch.fixedApplied?.includes(target.id)) continue;
            for (let d = 0; d < 7; d++) {
              const date = addDays(sch.weekStartDate, d);
              const slot = fs.slots.find((x) => x.weekday === weekdayOf(date));
              if (!slot || date < fs.from || db.shifts.some((x) => x.memberId === target.id && x.businessDate === date)) continue;
              const shift = fixedShift(store, sch, target, date, slot);
              if (shift.startAt > nowLocal) db.shifts.push(shift);
            }
          }
          materializeFixed(db);
        }
        audit(db, {
          storeId: target.storeId,
          entity: "member",
          entityId: target.id,
          action: "update",
          subjectUserId: target.userId,
          before,
          after: target,
          reason: target.fixedSchedule ? "고정 스케줄 설정" : "고정 스케줄 해제",
        });
        return target;
      });
    },

    async deactivateMember(memberId) {
      tx((db) => {
        const target = memberById(db, memberId);
        const me = membershipOf(db, target.storeId);
        assertCan(me, "member.deactivate");
        if (target.role === "owner") throw new ValidationError("사장님 계정은 내보낼 수 없습니다");
        const before = structuredClone(target);
        target.status = "inactive";
        target.leftAt = iso();
        // 내보낸 시점 이후 근무는 달력에서 빼고, 고정 스케줄을 멈추고, 처리 안 된 요청은 취소
        const { removed, cancelled } = removeAfterLeave(db, target, target.leftAt, me.userId);
        audit(db, {
          storeId: target.storeId,
          entity: "member",
          entityId: target.id,
          action: "update",
          subjectUserId: target.userId,
          before,
          after: target,
          reason: "퇴사/내보내기",
        });
        for (const x of removed) {
          audit(db, { storeId: x.storeId, entity: "shift", entityId: x.id, action: "delete", subjectUserId: target.userId, before: x, reason: "퇴사" });
        }
        for (const c of cancelled) {
          audit(db, { storeId: c.after.storeId, entity: "request", entityId: c.after.id, action: "update", subjectUserId: userIdOfMember(db, c.after.requesterMemberId), before: c.before, after: c.after, reason: "퇴사" });
        }
      });
    },

    async createInvite(storeId, role) {
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, role === "manager" ? "member.invite.manager" : "member.invite.staff");
        let code = randomCode();
        while (db.invites.some((i) => i.code === code)) code = randomCode();
        const createdAt = now();
        const invite: Invite = {
          id: newId(),
          storeId,
          code,
          role,
          createdBy: me.userId,
          createdAt: createdAt.toISOString(),
          expiresAt: new Date(createdAt.getTime() + INVITE_TTL_DAYS * 86_400_000).toISOString(),
          revokedAt: null,
        };
        db.invites.push(invite);
        audit(db, { storeId, entity: "invite", entityId: invite.id, action: "create", after: { code, role } });
        return invite;
      });
    },

    async listInvites(storeId) {
      const db = load();
      const me = membershipOf(db, storeId);
      assertCan(me, "member.invite.staff");
      const t = iso();
      return db.invites
        .filter((i) => i.storeId === storeId && !i.revokedAt && i.expiresAt > t)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async revokeInvite(inviteId) {
      tx((db) => {
        const invite = db.invites.find((i) => i.id === inviteId);
        if (!invite) throw new NotFoundError("초대를 찾을 수 없습니다");
        const me = membershipOf(db, invite.storeId);
        assertCan(me, invite.role === "manager" ? "member.invite.manager" : "member.invite.staff");
        invite.revokedAt = iso();
        audit(db, { storeId: invite.storeId, entity: "invite", entityId: invite.id, action: "delete", before: { code: invite.code } });
      });
    },

    async previewInvite(code) {
      const db = load();
      const invite = db.invites.find((i) => i.code === code.toUpperCase());
      if (!invite) return null;
      const store = db.stores.find((s) => s.id === invite.storeId);
      if (!store) return null;
      const userId = getSession()?.userId;
      return {
        storeName: store.name,
        role: invite.role,
        status: invite.revokedAt ? "revoked" : invite.expiresAt <= iso() ? "expired" : "valid",
        alreadyMember: !!userId && db.members.some((m) => m.storeId === store.id && m.userId === userId && m.status === "active"),
      };
    },

    async acceptInvite(code) {
      const userId = requireUserId();
      return tx((db) => {
        const invite = db.invites.find((i) => i.code === code.toUpperCase());
        if (!invite || invite.revokedAt) throw new NotFoundError("유효하지 않은 초대 코드입니다");
        if (invite.expiresAt <= iso()) throw new ValidationError("만료된 초대 코드입니다");
        const existing = db.members.find((m) => m.storeId === invite.storeId && m.userId === userId);
        if (existing?.status === "active") return existing;

        let member: StoreMember;
        if (existing) {
          existing.status = "active";
          existing.leftAt = null;
          existing.role = invite.role;
          member = existing;
        } else {
          member = {
            id: newId(),
            storeId: invite.storeId,
            userId,
            role: invite.role,
            color: nextColor(db, invite.storeId),
            position: null,
            // 알바는 3.3% 원천징수를 기본으로 (직원 관리에서 바꿀 수 있음)
            deductionType: invite.role === "parttime" ? "withholding33" : "none",
            status: "active",
            joinedAt: iso(),
          };
          db.members.push(member);
        }
        audit(db, {
          storeId: invite.storeId,
          entity: "member",
          entityId: member.id,
          action: existing ? "update" : "create",
          subjectUserId: userId,
          after: member,
          reason: `초대 코드 ${invite.code}로 가입`,
        });
        return member;
      });
    },

    async setWage(input) {
      const data = parse(setWageInputSchema, input);
      return tx((db) => {
        const target = memberById(db, data.memberId);
        const me = membershipOf(db, target.storeId);
        assertCan(me, "wage.set");
        const lastLocked = db.periods.filter((p) => p.storeId === target.storeId).sort((a, b) => b.to.localeCompare(a.to))[0];
        if (lastLocked && data.effectiveFrom <= lastLocked.to) {
          throw new ValidationError(`${Number(lastLocked.month.slice(5))}월까지 정산이 마감돼 그 이후 날짜부터 적용할 수 있어요`);
        }

        const history = db.wageRates
          .filter((r) => r.memberId === target.id)
          .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
        const latest = history[0];
        if (latest && data.effectiveFrom <= latest.effectiveFrom) {
          throw new ValidationError(`적용 시작일은 기존 시급 적용일(${latest.effectiveFrom}) 이후여야 합니다`);
        }
        const before = latest ? structuredClone(latest) : null;
        if (latest) latest.effectiveTo = addDays(data.effectiveFrom, -1);

        const rate: WageRate = {
          id: newId(),
          storeId: target.storeId,
          memberId: target.id,
          hourlyWage: data.hourlyWage,
          effectiveFrom: data.effectiveFrom,
          effectiveTo: null,
          createdAt: iso(),
          createdBy: me.userId,
        };
        db.wageRates.push(rate);
        audit(db, {
          storeId: target.storeId,
          entity: "wage_rate",
          entityId: rate.id,
          action: "create",
          subjectUserId: target.userId,
          before,
          after: rate,
          reason: data.reason || null,
        });
        return rate;
      });
    },

    async listWageHistory(memberId) {
      const db = load();
      const target = memberById(db, memberId);
      const me = membershipOf(db, target.storeId);
      const store = storeById(db, target.storeId);
      if (!canViewWage({ userId: me.userId, role: me.role }, target.userId)) throw new PermissionError();
      return db.wageRates
        .filter((r) => r.memberId === memberId)
        .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    },

    async listAuditLogs(storeId) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const viewer = { userId: me.userId, role: me.role };
      const all = can(me.role, "audit.viewAll");
      return db.auditLogs
        .filter((l) => l.storeId === storeId)
        .filter((l) => all || l.subjectUserId === me.userId || l.actorId === me.userId)
        .map((l) => {
          // 시급 열람 권한이 없는 사람에게는 금액을 가린다
          if (l.entity === "wage_rate" && l.subjectUserId && !canViewWage(viewer, l.subjectUserId)) {
            return { ...l, before: null, after: null, reason: "(시급 정보 비공개)" };
          }
          return l;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    /* ----------------------------- 스케줄 ----------------------------- */

    async listShifts(storeId, from, to) {
      const db = load();
      return visibleShifts(db, membershipOf(db, storeId), from, to);
    },

    async listWeekStatuses(storeId, from, to) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const editor = can(me.role, "schedule.edit");
      const out = [];
      for (let w = storeWeekStart(store, from); w <= to; w = addDays(w, 7)) {
        const sch = db.schedules.find((x) => x.storeId === storeId && x.weekStartDate === w);
        const count = sch ? db.shifts.filter((x) => x.scheduleId === sch.id).length : 0;
        const status = !sch || count === 0 ? "empty" : sch.status;
        // 직원에게 초안 주는 빈 주처럼 보인다
        out.push({
          weekStartDate: w,
          status: !editor && status === "draft" ? ("empty" as const) : status,
          publishedAt: sch?.publishedAt ?? null,
          shiftCount: !editor && status === "draft" ? 0 : count,
        });
      }
      return out;
    },

    async createShift(storeId, input) {
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "schedule.edit");
        const shift = buildShift(db, storeById(db, storeId), input);
        db.shifts.push(shift);
        const member = memberById(db, shift.memberId);
        audit(db, { storeId, entity: "shift", entityId: shift.id, action: "create", subjectUserId: member.userId, after: shift });
        if (publishedScheduleIds(db, storeId).has(shift.scheduleId)) {
          notify(db, storeId, [member.userId], "shift_changed", `${md(shift.businessDate)} 근무가 추가됐어요`, `${shift.startAt.slice(11)}–${shift.endAt.slice(11)}`, "calendar");
        }
        return shift;
      });
    },

    async updateShift(shiftId, input) {
      return tx((db) => {
        const current = shiftById(db, shiftId);
        const me = membershipOf(db, current.storeId);
        assertCan(me, "schedule.edit");
        const before = structuredClone(current);
        const next = buildShift(db, storeById(db, current.storeId), input, current);
        Object.assign(current, next, { source: "manual" });
        const pub = publishedScheduleIds(db, current.storeId);
        if (pub.has(current.scheduleId) || pub.has(before.scheduleId)) {
          const text = `${md(current.businessDate)} ${current.startAt.slice(11)}–${current.endAt.slice(11)}`;
          if (before.memberId !== current.memberId) {
            notify(db, current.storeId, [userIdOfMember(db, before.memberId)], "shift_changed", `${md(before.businessDate)} 근무가 다른 사람에게 넘어갔어요`, "", "calendar");
            notify(db, current.storeId, [userIdOfMember(db, current.memberId)], "shift_changed", `${md(current.businessDate)} 근무가 추가됐어요`, text, "calendar");
          } else {
            notify(db, current.storeId, [userIdOfMember(db, current.memberId)], "shift_changed", `${md(before.businessDate)} 근무가 바뀌었어요`, `→ ${text}`, "calendar");
          }
        }
        const member = memberById(db, current.memberId);
        audit(db, {
          storeId: current.storeId,
          entity: "shift",
          entityId: current.id,
          action: "update",
          subjectUserId: member.userId,
          before,
          after: current,
        });
        return current;
      });
    },

    async deleteShift(shiftId) {
      tx((db) => {
        const current = shiftById(db, shiftId);
        const me = membershipOf(db, current.storeId);
        assertCan(me, "schedule.edit");
        assertOpen(db, current.storeId, current.businessDate);
        db.shifts = db.shifts.filter((x) => x.id !== shiftId);
        if (publishedScheduleIds(db, current.storeId).has(current.scheduleId)) {
          notify(db, current.storeId, [userIdOfMember(db, current.memberId)], "shift_changed", `${md(current.businessDate)} 근무가 삭제됐어요`, `${current.startAt.slice(11)}–${current.endAt.slice(11)}`, "calendar");
        }
        const member = memberById(db, current.memberId);
        audit(db, {
          storeId: current.storeId,
          entity: "shift",
          entityId: current.id,
          action: "delete",
          subjectUserId: member.userId,
          before: current,
        });
      });
    },

    async publishWeek(storeId, weekStartDate) {
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "schedule.edit");
        const store = storeById(db, storeId);
        if (storeWeekStart(store, weekStartDate) !== weekStartDate) throw new ValidationError("주 시작일이 올바르지 않습니다");
        const sch = db.schedules.find((x) => x.storeId === storeId && x.weekStartDate === weekStartDate);
        if (!sch || !db.shifts.some((x) => x.scheduleId === sch.id)) throw new ValidationError("게시할 근무가 없어요");
        assertOpen(db, storeId, ...db.shifts.filter((x) => x.scheduleId === sch.id).map((x) => x.businessDate));
        const before = structuredClone(sch);
        sch.status = "published";
        sch.publishedAt = iso();
        sch.publishedBy = me.userId;
        audit(db, { storeId, entity: "schedule", entityId: sch.id, action: "update", before, after: sch, reason: "스케줄 게시" });
        const workers = new Set(db.shifts.filter((x) => x.scheduleId === sch.id).map((x) => userIdOfMember(db, x.memberId)));
        const all = activeUserIds(db, storeId);
        for (const u of all) {
          notify(db, storeId, [u], "schedule_published", `${md(weekStartDate)} 주 스케줄이 게시됐어요`, workers.has(u) ? "내 근무를 확인해 주세요." : "이번 주 내 근무는 없어요.", "calendar");
        }
        return sch;
      });
    },

    async copyWeek(storeId, fromWeekStart, toWeekStart, opts = {}) {
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "schedule.edit");
        const store = storeById(db, storeId);
        if (storeWeekStart(store, fromWeekStart) !== fromWeekStart || storeWeekStart(store, toWeekStart) !== toWeekStart) {
          throw new ValidationError("주 시작일이 올바르지 않습니다");
        }
        if (fromWeekStart === toWeekStart) throw new ValidationError("같은 주로는 복사할 수 없어요");
        assertOpen(db, storeId, ...Array.from({ length: 7 }, (_, i) => addDays(toWeekStart, i)));
        const source = db.schedules.find((x) => x.storeId === storeId && x.weekStartDate === fromWeekStart);
        const sourceShifts = source
          ? db.shifts.filter(
              (x) =>
                x.scheduleId === source.id &&
                db.members.some((m) => m.id === x.memberId && m.status === "active"),
            )
          : [];
        if (sourceShifts.length === 0) throw new ValidationError("복사할 근무가 없어요");

        const target = ensureSchedule(db, storeId, toWeekStart);
        const existing = db.shifts.filter((x) => x.scheduleId === target.id);
        if (existing.length > 0 && !opts.replace) throw new ValidationError("대상 주에 이미 근무가 있어요");
        db.shifts = db.shifts.filter((x) => x.scheduleId !== target.id);

        const days = Math.round(
          (Date.parse(`${toWeekStart}T00:00Z`) - Date.parse(`${fromWeekStart}T00:00Z`)) / 86_400_000,
        );
        const t = iso();
        for (const s of sourceShifts) {
          db.shifts.push({
            ...s,
            id: newId(),
            scheduleId: target.id,
            businessDate: addDays(s.businessDate, days),
            startAt: `${addDays(s.startAt.slice(0, 10), days)}${s.startAt.slice(10)}`,
            endAt: `${addDays(s.endAt.slice(0, 10), days)}${s.endAt.slice(10)}`,
            source: "manual",
            createdAt: t,
            createdBy: me.userId,
            updatedAt: t,
          });
        }
        audit(db, {
          storeId,
          entity: "schedule",
          entityId: target.id,
          action: "update",
          before: { shiftCount: existing.length },
          after: { shiftCount: sourceShifts.length, copiedFrom: fromWeekStart, weekStartDate: toWeekStart },
          reason: `${fromWeekStart} 주 스케줄 복사`,
        });
        return sourceShifts.length;
      });
    },

    async getPlannedPayroll(storeId, from, to) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const range = weekRange(store, from, to);
      const report = computeReport(db, store, visibleShifts(db, me, range.from, range.to), from, to);
      const access = payrollAccess(db, store, me);
      const editor = can(me.role, "schedule.edit");
      const visible = visibleShifts(db, me, from, to);
      const warnings = [...scheduleWarnings(report), ...leaveWarnings(db, storeId, visible)].filter(
        (w) => editor || w.memberId === me.id,
      );
      const result: PlannedPayroll = {
        period: { from, to },
        members: report.members.filter((m) => access.visibleMembers.has(m.memberId)),
        storeTotals: access.storeTotal ? report.totals : null,
        daily: access.storeTotal ? report.daily : null,
        fullAccess: access.fullAccess,
        warnings,
      };
      return result;
    },

    async previewShiftChange(storeId, change: ShiftChange) {
      const db = load();
      const me = membershipOf(db, storeId);
      assertCan(me, "schedule.edit");
      const store = storeById(db, storeId);

      // 변경을 메모리 사본에만 적용
      const scratch = structuredClone(db);
      let targetDate: string;
      let memberId: string;
      if (change.kind === "delete") {
        const s = shiftById(scratch, change.shiftId);
        targetDate = s.businessDate;
        memberId = s.memberId;
        scratch.shifts = scratch.shifts.filter((x) => x.id !== s.id);
      } else {
        const base = change.kind === "update" ? shiftById(scratch, change.shiftId) : undefined;
        const next = buildShift(scratch, store, change.input, base);
        targetDate = next.businessDate;
        memberId = next.memberId;
        scratch.shifts = scratch.shifts.filter((x) => x.id !== next.id).concat(next);
      }

      const weekStartDate = storeWeekStart(store, targetDate);
      const to = addDays(weekStartDate, 6);
      const beforeReport = computeReport(db, store, visibleShifts(db, me, weekStartDate, to), weekStartDate, to);
      const afterReport = computeReport(scratch, store, visibleShifts(scratch, me, weekStartDate, to), weekStartDate, to);
      const { fullAccess } = payrollAccess(db, store, me);
      return {
        weekStartDate,
        before: fullAccess ? beforeReport.totals : null,
        after: fullAccess ? afterReport.totals : null,
        warnings: [
          ...scheduleWarnings(afterReport),
          ...leaveWarnings(scratch, storeId, visibleShifts(scratch, me, weekStartDate, to)),
        ].filter((w) => w.memberId === memberId),
      };
    },

    /* ----------------------------- 출퇴근 ----------------------------- */

    async submitAttendance(storeId, input) {
      return tx((db) => {
        const me = membershipOf(db, storeId);
        const store = storeById(db, storeId);
        const { data, startAt, endAt } = attendanceTimes(input);
        assertOpen(db, storeId, data.businessDate);
        checkAttendance(db, store, me.id, startAt, endAt);
        const shift = matchShift(db, me.id, data.businessDate, startAt);
        const flags = evaluateAttendance({ startAt, endAt }, shift);
        const t = iso();
        const record: AttendanceRecord = {
          id: newId(),
          storeId,
          memberId: me.id,
          shiftId: shift?.id ?? null,
          businessDate: data.businessDate,
          startAt,
          endAt,
          breakMinutes: data.breakMinutes,
          // 스케줄과 기준 이내 → 자동 확정
          status: flags.length === 0 ? "approved" : "pending",
          flags,
          approvedBy: null,
          approvedAt: flags.length === 0 ? t : null,
          createdAt: t,
          updatedAt: t,
        };
        db.attendance.push(record);
        audit(db, { storeId, entity: "attendance", entityId: record.id, action: "create", subjectUserId: me.userId, after: record });
        return record;
      });
    },

    async addAttendanceFor(storeId, memberId, input) {
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "attendance.approve");
        if (memberId === me.id && me.role !== "owner") throw new PermissionError("본인 기록은 직접 입력해 주세요");
        const target = activeMemberOf(db, storeId, memberId);
        if (!input.reason?.trim()) throw new ValidationError("추가 사유를 입력해 주세요");
        const store = storeById(db, storeId);
        const { data, startAt, endAt } = attendanceTimes(input);
        assertOpen(db, storeId, data.businessDate);
        checkAttendance(db, store, target.id, startAt, endAt);
        const shift = matchShift(db, target.id, data.businessDate, startAt);
        const t = iso();
        const record: AttendanceRecord = {
          id: newId(),
          storeId,
          memberId: target.id,
          shiftId: shift?.id ?? null,
          businessDate: data.businessDate,
          startAt,
          endAt,
          breakMinutes: data.breakMinutes,
          status: "approved",
          flags: [...evaluateAttendance({ startAt, endAt }, shift).filter((f) => f === "no_shift"), "edited"],
          approvedBy: me.userId,
          approvedAt: t,
          createdAt: t,
          updatedAt: t,
        };
        db.attendance.push(record);
        audit(db, {
          storeId,
          entity: "attendance",
          entityId: record.id,
          action: "create",
          subjectUserId: target.userId,
          after: record,
          reason: input.reason.trim(),
        });
        notify(db, storeId, [target.userId], "attendance", `${md(record.businessDate)} 근무 기록이 수정됐어요`, `사유: ${input.reason.trim()}`, "clock");
        return record;
      });
    },

    async reportAbsence(shiftId, reason) {
      return tx((db) => {
        const shift = shiftById(db, shiftId);
        const me = membershipOf(db, shift.storeId);
        const own = shift.memberId === me.id;
        if (!own) {
          assertCan(me, "attendance.approve");
          if (!reason?.trim()) throw new ValidationError("결근 처리 사유를 입력해 주세요");
        }
        if (!publishedScheduleIds(db, shift.storeId).has(shift.scheduleId)) throw new ValidationError("게시된 근무만 결근으로 기록할 수 있어요");
        const store = storeById(db, shift.storeId);
        if (shift.businessDate > today(store)) throw new ValidationError("앞으로의 근무는 요청함에서 휴무 요청해 주세요");
        if (db.attendance.some((r) => r.shiftId === shift.id)) throw new ValidationError("이 근무에 이미 기록이 있어요");
        assertOpen(db, shift.storeId, shift.businessDate);
        const t = iso();
        const record: AttendanceRecord = {
          id: newId(),
          storeId: shift.storeId,
          memberId: shift.memberId,
          shiftId: shift.id,
          businessDate: shift.businessDate,
          startAt: shift.startAt,
          endAt: shift.endAt,
          breakMinutes: 0,
          absent: true,
          status: "approved",
          flags: own ? [] : ["edited"],
          approvedBy: own ? null : me.userId,
          approvedAt: t,
          createdAt: t,
          updatedAt: t,
        };
        db.attendance.push(record);
        audit(db, {
          storeId: shift.storeId,
          entity: "attendance",
          entityId: record.id,
          action: "create",
          subjectUserId: userIdOfMember(db, shift.memberId),
          after: record,
          reason: reason?.trim() || "결근",
        });
        if (!own) notify(db, shift.storeId, [userIdOfMember(db, shift.memberId)], "attendance", `${md(shift.businessDate)} 근무가 결근으로 처리됐어요`, `사유: ${reason!.trim()}`, "clock");
        return record;
      });
    },

    async updateAttendance(recordId, input) {
      return tx((db) => {
        const record = attendanceById(db, recordId);
        const me = membershipOf(db, record.storeId);
        if (record.memberId !== me.id) throw new PermissionError("내 기록만 고칠 수 있어요");
        if (record.status === "approved") throw new ValidationError("확정된 기록은 정정 요청으로 바꿀 수 있어요");
        if (record.absent) throw new ValidationError("결근 기록은 지우고 다시 입력해 주세요");
        const store = storeById(db, record.storeId);
        const { data, startAt, endAt } = attendanceTimes(input);
        assertOpen(db, record.storeId, record.businessDate, data.businessDate);
        checkAttendance(db, store, me.id, startAt, endAt, record.id);
        const before = structuredClone(record);
        const shift = matchShift(db, me.id, data.businessDate, startAt, record.id);
        const flags = evaluateAttendance({ startAt, endAt }, shift);
        const t = iso();
        Object.assign(record, {
          shiftId: shift?.id ?? null,
          businessDate: data.businessDate,
          startAt,
          endAt,
          breakMinutes: data.breakMinutes,
          status: flags.length === 0 ? "approved" : "pending",
          flags,
          approvedAt: flags.length === 0 ? t : null,
          updatedAt: t,
        });
        audit(db, {
          storeId: record.storeId,
          entity: "attendance",
          entityId: record.id,
          action: "update",
          subjectUserId: me.userId,
          before,
          after: record,
        });
        return record;
      });
    },

    async listAttendance(storeId, from, to) {
      const db = load();
      const me = membershipOf(db, storeId);
      const all = can(me.role, "attendance.approve");
      return db.attendance
        .filter((r) => r.storeId === storeId && r.businessDate >= from && r.businessDate <= to)
        .filter((r) => all || r.memberId === me.id)
        .sort((a, b) => b.startAt.localeCompare(a.startAt));
    },

    async approveAttendance(recordId, edit) {
      return tx((db) => {
        const record = attendanceById(db, recordId);
        const me = membershipOf(db, record.storeId);
        assertCan(me, "attendance.approve");
        if (record.memberId === me.id && me.role !== "owner") throw new PermissionError("본인 기록은 사장님이 승인해요");
        assertOpen(db, record.storeId, record.businessDate, edit?.businessDate);
        const before = structuredClone(record);
        if (edit) {
          if (!edit.reason?.trim()) throw new ValidationError("수정 사유를 입력해 주세요");
          applyAttendanceEdit(record, edit);
        }
        const t = iso();
        record.status = "approved";
        record.approvedBy = me.userId;
        record.approvedAt = t;
        record.updatedAt = t;
        audit(db, {
          storeId: record.storeId,
          entity: "attendance",
          entityId: record.id,
          action: "update",
          subjectUserId: userIdOfMember(db, record.memberId),
          before,
          after: record,
          reason: edit ? edit.reason.trim() : "승인",
        });
        notify(
          db,
          record.storeId,
          [userIdOfMember(db, record.memberId)],
          "attendance",
          `${md(record.businessDate)} 근무 기록이 ${edit ? "수정돼 " : ""}확정됐어요`,
          edit ? `사유: ${edit.reason.trim()}` : "",
          "clock",
        );
        return record;
      });
    },

    async deleteAttendance(recordId, reason) {
      tx((db) => {
        const record = attendanceById(db, recordId);
        const me = membershipOf(db, record.storeId);
        const ownPending = record.memberId === me.id && (record.status === "pending" || !!record.absent);
        if (!ownPending) {
          assertCan(me, "attendance.approve");
          if (!reason?.trim()) throw new ValidationError("삭제 사유를 입력해 주세요");
        }
        assertOpen(db, record.storeId, record.businessDate);
        db.attendance = db.attendance.filter((r) => r.id !== recordId);
        if (!ownPending) notify(db, record.storeId, [userIdOfMember(db, record.memberId)], "attendance", `${md(record.businessDate)} 근무 기록이 삭제됐어요`, `사유: ${reason!.trim()}`, "clock");
        audit(db, {
          storeId: record.storeId,
          entity: "attendance",
          entityId: record.id,
          action: "delete",
          subjectUserId: userIdOfMember(db, record.memberId),
          before: record,
          reason: reason?.trim() || null,
        });
      });
    },

    async getActualPayroll(storeId, from, to) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const access = payrollAccess(db, store, me);
      const t = today(store);
      const cutoff = to < t ? to : t;
      const approver = can(me.role, "attendance.approve");
      const pendingCount = db.attendance.filter(
        (r) =>
          r.storeId === storeId &&
          r.status === "pending" &&
          r.businessDate >= from &&
          r.businessDate <= to &&
          (approver || r.memberId === me.id),
      ).length;

      if (cutoff < from) {
        const empty = computeReport(db, store, [], from, from, []);
        return { period: { from, to }, members: [], storeTotals: access.storeTotal ? empty.totals : null, daily: access.storeTotal ? {} : null, fullAccess: access.fullAccess, warnings: [], cutoff, pendingCount };
      }

      const report = actualReport(db, store, from, cutoff);
      const result: ActualPayroll = {
        period: { from, to },
        members: report.members.filter((m) => access.visibleMembers.has(m.memberId)),
        storeTotals: access.storeTotal ? report.totals : null,
        daily: access.storeTotal ? report.daily : null,
        fullAccess: access.fullAccess,
        warnings: [],
        cutoff,
        pendingCount,
      };
      return result;
    },

    /* ----------------------------- 요청함 ----------------------------- */

    async listRequests(storeId) {
      const db = load();
      const me = membershipOf(db, storeId);
      const all = can(me.role, "request.decide");
      return db.requests
        .filter((r) => r.storeId === storeId)
        .filter((r) => all || r.requesterMemberId === me.id || r.targetMemberId === me.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async createRequest(storeId, input) {
      const data = parse(createRequestInputSchema, input);
      return tx((db) => {
        const me = membershipOf(db, storeId);
        const store = storeById(db, storeId);
        const todayStr = today(store);
        const pending = (r: ChangeRequest) => r.status === "pending" || r.status === "accepted";
        const base: ChangeRequest = {
          id: newId(),
          storeId,
          type: data.type,
          requesterMemberId: me.id,
          targetMemberId: null,
          shiftId: null,
          attendanceId: null,
          date: null,
          correction: null,
          reason: data.reason,
          status: "pending",
          acceptedAt: null,
          decidedBy: null,
          decidedAt: null,
          decisionNote: null,
          createdAt: iso(),
        };

        if (data.type === "swap") {
          assertCan(me, "request.create");
          const shift = shiftById(db, data.shiftId);
          if (shift.storeId !== storeId || shift.memberId !== me.id) throw new ValidationError("내 근무만 교대 요청할 수 있어요");
          if (!publishedScheduleIds(db, storeId).has(shift.scheduleId)) throw new ValidationError("게시된 근무만 교대할 수 있어요");
          if (shift.businessDate < todayStr) throw new ValidationError("지난 근무는 교대할 수 없어요");
          const target = activeMemberOf(db, storeId, data.targetMemberId);
          if (target.id === me.id || target.role === "owner") throw new ValidationError("교대할 수 없는 상대예요");
          if (db.requests.some((r) => r.type === "swap" && r.shiftId === shift.id && pending(r))) {
            throw new ValidationError("이 근무에 진행 중인 교대 요청이 있어요");
          }
          Object.assign(base, { targetMemberId: target.id, shiftId: shift.id, date: shift.businessDate });
        } else if (data.type === "leave") {
          assertCan(me, "request.create");
          if (data.date < todayStr) throw new ValidationError("지난 날짜는 휴무 요청할 수 없어요");
          if (db.requests.some((r) => r.type === "leave" && r.requesterMemberId === me.id && r.date === data.date && pending(r))) {
            throw new ValidationError("그날 진행 중인 휴무 요청이 있어요");
          }
          base.date = data.date;
        } else {
          const correction = parse(attendanceEditSchema, data.correction);
          const rec = attendanceById(db, data.attendanceId);
          if (rec.memberId !== me.id) throw new ValidationError("내 기록만 정정 요청할 수 있어요");
          if (rec.status !== "approved") throw new ValidationError("확인 전 기록은 직접 고칠 수 있어요");
          if (db.requests.some((r) => r.type === "correction" && r.attendanceId === rec.id && pending(r))) {
            throw new ValidationError("이 기록에 진행 중인 정정 요청이 있어요");
          }
          if (correction.businessDate > todayStr) throw new ValidationError("앞으로의 날짜는 정정할 수 없어요");
          assertOpen(db, storeId, rec.businessDate, correction.businessDate);
          Object.assign(base, { attendanceId: data.attendanceId, date: correction.businessDate, correction });
        }

        db.requests.push(base);
        audit(db, { storeId, entity: "request", entityId: base.id, action: "create", subjectUserId: me.userId, after: base });
        const who = nameInStore(db, storeId, me.userId);
        if (base.type === "swap") {
          notify(db, storeId, [userIdOfMember(db, base.targetMemberId!)], "request", `${who}님이 교대를 요청했어요`, `${md(base.date!)} 근무 · ${base.reason}`, "requests");
        } else {
          const label = base.type === "leave" ? "휴무" : "기록 정정";
          notify(db, storeId, approverUserIds(db, storeId), "request", `${who}님의 ${label} 요청`, `${md(base.date!)} · ${base.reason}`, "requests");
        }
        return base;
      });
    },

    async respondSwap(requestId, accept) {
      return tx((db) => {
        const req = db.requests.find((r) => r.id === requestId);
        if (!req) throw new NotFoundError("요청을 찾을 수 없습니다");
        const me = membershipOf(db, req.storeId);
        if (req.type !== "swap" || req.targetMemberId !== me.id) throw new PermissionError();
        if (req.status !== "pending") throw new ValidationError("이미 처리된 요청이에요");
        const before = structuredClone(req);
        if (accept) {
          req.status = "accepted";
          req.acceptedAt = iso();
        } else {
          req.status = "rejected";
          req.decidedAt = iso();
          req.decisionNote = "교대 상대가 거절";
        }
        const who = nameInStore(db, req.storeId, me.userId);
        notify(db, req.storeId, [userIdOfMember(db, req.requesterMemberId)], "request", `${who}님이 교대를 ${accept ? "수락" : "거절"}했어요`, accept ? "사장님·매니저 승인을 기다려요." : "", "requests");
        if (accept) notify(db, req.storeId, approverUserIds(db, req.storeId), "request", "교대 승인 요청이 있어요", `${md(req.date!)} 근무`, "requests");
        audit(db, {
          storeId: req.storeId,
          entity: "request",
          entityId: req.id,
          action: "update",
          subjectUserId: userIdOfMember(db, req.requesterMemberId),
          before,
          after: req,
        });
        return req;
      });
    },

    async decideRequest(requestId, approve, note) {
      return tx((db) => {
        const req = db.requests.find((r) => r.id === requestId);
        if (!req) throw new NotFoundError("요청을 찾을 수 없습니다");
        const me = membershipOf(db, req.storeId);
        assertCan(me, "request.decide");
        if (req.requesterMemberId === me.id && me.role !== "owner") throw new PermissionError("본인 요청은 사장님이 처리해요");
        const decidable = req.type === "swap" ? (approve ? ["accepted"] : ["pending", "accepted"]) : ["pending"];
        if (!decidable.includes(req.status)) {
          throw new ValidationError(req.type === "swap" && req.status === "pending" ? "교대 상대가 아직 수락하지 않았어요" : "이미 처리된 요청이에요");
        }
        const store = storeById(db, req.storeId);
        const before = structuredClone(req);
        const t = iso();
        const reason = `요청 승인: ${req.reason}`;

        if (approve) {
          if (req.type === "swap") {
            const shift = shiftById(db, req.shiftId!);
            assertOpen(db, req.storeId, shift.businessDate);
            if (shift.memberId !== req.requesterMemberId) throw new ValidationError("근무가 이미 바뀌었어요");
            activeMemberOf(db, req.storeId, req.targetMemberId!);
            const sBefore = structuredClone(shift);
            shift.memberId = req.targetMemberId!;
            shift.updatedAt = t;
            audit(db, { storeId: req.storeId, entity: "shift", entityId: shift.id, action: "update", subjectUserId: userIdOfMember(db, shift.memberId), before: sBefore, after: shift, reason: `교대 ${reason}` });
          } else if (req.type === "leave") {
            assertOpen(db, req.storeId, req.date);
            const removed = db.shifts.filter((s) => s.storeId === req.storeId && s.memberId === req.requesterMemberId && s.businessDate === req.date);
            db.shifts = db.shifts.filter((s) => !removed.includes(s));
            for (const s of removed) {
              audit(db, { storeId: req.storeId, entity: "shift", entityId: s.id, action: "delete", subjectUserId: userIdOfMember(db, s.memberId), before: s, reason: `휴무 ${reason}` });
            }
          } else {
            const record = db.attendance.find((r) => r.id === req.attendanceId);
            if (!record) throw new ValidationError("정정할 기록이 삭제됐어요");
            assertOpen(db, req.storeId, record.businessDate, req.correction?.businessDate);
            const recBefore = structuredClone(record);
            applyAttendanceEdit(record, req.correction!);
            Object.assign(record, { status: "approved", approvedBy: me.userId, approvedAt: t, updatedAt: t });
            audit(db, {
              storeId: req.storeId,
              entity: "attendance",
              entityId: record.id,
              action: "update",
              subjectUserId: userIdOfMember(db, record.memberId),
              before: recBefore,
              after: record,
              reason: `정정 ${reason}`,
            });
          }
        }

        req.status = approve ? "approved" : "rejected";
        req.decidedBy = me.userId;
        req.decidedAt = t;
        req.decisionNote = note?.trim() || null;
        {
          const label = req.type === "swap" ? "교대" : req.type === "leave" ? "휴무" : "기록 정정";
          const title = `${md(req.date!)} ${label} 요청이 ${approve ? "승인" : "반려"}됐어요`;
          notify(db, req.storeId, [userIdOfMember(db, req.requesterMemberId)], "request", title, req.decisionNote ?? "", "requests");
          if (req.type === "swap" && req.targetMemberId) notify(db, req.storeId, [userIdOfMember(db, req.targetMemberId)], "request", title, "", "requests");
        }
        audit(db, {
          storeId: req.storeId,
          entity: "request",
          entityId: req.id,
          action: "update",
          subjectUserId: userIdOfMember(db, req.requesterMemberId),
          before,
          after: req,
          reason: req.decisionNote,
        });
        return req;
      });
    },

    async cancelRequest(requestId) {
      return tx((db) => {
        const req = db.requests.find((r) => r.id === requestId);
        if (!req) throw new NotFoundError("요청을 찾을 수 없습니다");
        const me = membershipOf(db, req.storeId);
        if (req.requesterMemberId !== me.id) throw new PermissionError();
        if (req.status !== "pending" && req.status !== "accepted") throw new ValidationError("이미 처리된 요청이에요");
        const before = structuredClone(req);
        req.status = "cancelled";
        req.decidedAt = iso();
        audit(db, { storeId: req.storeId, entity: "request", entityId: req.id, action: "update", subjectUserId: me.userId, before, after: req });
        return req;
      });
    },

    /* ------------------------- 정산 · 명세서 · 알림 ------------------------- */

    async getSettlement(storeId, month) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const { from, to } = monthRange(month);
      const period = db.periods.find((p) => p.storeId === storeId && p.month === month) ?? null;
      const lockable = can(me.role, "payroll.lock");
      const check = period || !lockable ? null : settlementCheck(db, store, month);
      return {
        month,
        from,
        to,
        period,
        blockers: check?.blockers ?? [],
        notes: check?.notes ?? [],
        adjustments: db.adjustments.filter((a) => a.storeId === storeId && a.month === month && (lockable || a.memberId === me.id)),
      };
    },

    async lockMonth(storeId, month) {
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "payroll.lock");
        const store = storeById(db, storeId);
        if (db.periods.some((p) => p.storeId === storeId && p.month === month)) throw new ValidationError("이미 마감된 달이에요");
        const { from, to, blockers, report } = settlementCheck(db, store, month);
        if (blockers.length) throw new ValidationError(blockers[0]);
        const t = iso();
        const period: SettlementPeriod = { id: newId(), storeId, month, from, to, status: "locked", lockedAt: t, lockedBy: me.userId };
        db.periods.push(period);

        const adjustments = db.adjustments.filter((a) => a.storeId === storeId && a.month === month);
        const memberIds = new Set([
          ...report.members.filter((m) => m.totals.gross > 0 || m.totals.workMinutes > 0).map((m) => m.memberId),
          ...adjustments.map((a) => a.memberId),
        ]);
        const [, mm] = month.split("-");
        for (const memberId of memberIds) {
          const member = memberById(db, memberId);
          const result = report.members.find((m) => m.memberId === memberId) ?? null;
          const mine = adjustments.filter((a) => a.memberId === memberId);
          const gross = (result?.totals.gross ?? 0) + mine.reduce((a, x) => a + x.amount, 0);
          const deductions = computeDeductions(gross, member.deductionType);
          const slip: Payslip = {
            id: newId(),
            storeId,
            periodId: period.id,
            month,
            memberId,
            snapshot: {
              storeName: store.name,
              memberName: nameInStore(db, store.id, member.userId),
              position: member.position,
              deductionType: member.deductionType,
              employeeScale: store.employeeScale,
              hourlyWages: db.wageRates
                .filter((w) => w.memberId === memberId && w.effectiveFrom <= to && (!w.effectiveTo || w.effectiveTo >= from))
                .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
                .map((w) => ({ hourlyWage: w.hourlyWage, from: w.effectiveFrom })),
            },
            result: result ? structuredClone(result) : null,
            adjustments: mine.map((a) => ({ id: a.id, amount: a.amount, reason: a.reason })),
            gross,
            deductions,
            net: gross - deductions.reduce((a, d) => a + d.amount, 0),
            issuedAt: t,
            acknowledgedAt: null,
            disputeNote: null,
            disputedAt: null,
          };
          db.payslips.push(slip);
          for (const a of mine) a.payslipId = slip.id;
          notify(db, storeId, [member.userId], "payslip", `${Number(mm)}월 급여명세서가 도착했어요`, "내용을 확인하고 '확인' 또는 '이의 제기'를 눌러 주세요.", `payslips/${slip.id}`);
        }
        audit(db, {
          storeId,
          entity: "payroll_period",
          entityId: period.id,
          action: "create",
          after: { month, payslips: memberIds.size, total: db.payslips.filter((x) => x.periodId === period.id).reduce((a, x) => a + x.gross, 0) },
          reason: `${Number(mm)}월 정산 마감`,
        });
        return period;
      });
    },

    async listPayslips(storeId, month) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const access = payrollAccess(db, store, me);
      return db.payslips
        .filter((x) => x.storeId === storeId && (!month || x.month === month))
        .filter((x) => x.memberId === me.id || (access.fullAccess && access.visibleMembers.has(x.memberId)))
        .sort((a, b) => b.month.localeCompare(a.month) || a.snapshot.memberName.localeCompare(b.snapshot.memberName));
    },

    async getPayslip(payslipId) {
      const db = load();
      const slip = db.payslips.find((x) => x.id === payslipId);
      if (!slip) throw new NotFoundError("명세서를 찾을 수 없습니다");
      const me = membershipOf(db, slip.storeId);
      const access = payrollAccess(db, storeById(db, slip.storeId), me);
      if (slip.memberId !== me.id && !(access.fullAccess && access.visibleMembers.has(slip.memberId))) throw new PermissionError();
      return slip;
    },

    async acknowledgePayslip(payslipId) {
      return tx((db) => {
        const slip = db.payslips.find((x) => x.id === payslipId);
        if (!slip) throw new NotFoundError("명세서를 찾을 수 없습니다");
        const me = membershipOf(db, slip.storeId);
        if (slip.memberId !== me.id) throw new PermissionError("본인 명세서만 확인할 수 있어요");
        if (slip.acknowledgedAt) return slip;
        const before = structuredClone(slip);
        slip.acknowledgedAt = iso();
        audit(db, { storeId: slip.storeId, entity: "payslip", entityId: slip.id, action: "update", subjectUserId: me.userId, before: { acknowledgedAt: before.acknowledgedAt, month: slip.month }, after: { acknowledgedAt: slip.acknowledgedAt, month: slip.month }, reason: "명세서 확인" });
        notify(db, slip.storeId, ownerUserIds(db, slip.storeId), "payslip_response", `${slip.snapshot.memberName}님이 ${Number(slip.month.slice(5))}월 명세서를 확인했어요`, "", `payslips/${slip.id}`);
        return slip;
      });
    },

    async disputePayslip(payslipId, note) {
      return tx((db) => {
        const slip = db.payslips.find((x) => x.id === payslipId);
        if (!slip) throw new NotFoundError("명세서를 찾을 수 없습니다");
        const me = membershipOf(db, slip.storeId);
        if (slip.memberId !== me.id) throw new PermissionError("본인 명세서만 이의 제기할 수 있어요");
        if (slip.acknowledgedAt) throw new ValidationError("이미 확인한 명세서예요");
        const text = note.trim();
        if (!text) throw new ValidationError("어떤 점이 다른지 적어 주세요");
        if (text.length > 500) throw new ValidationError("500자까지 적을 수 있어요");
        slip.disputeNote = text;
        slip.disputedAt = iso();
        audit(db, { storeId: slip.storeId, entity: "payslip", entityId: slip.id, action: "update", subjectUserId: me.userId, after: { month: slip.month, disputeNote: text }, reason: "명세서 이의 제기" });
        notify(db, slip.storeId, ownerUserIds(db, slip.storeId), "payslip_response", `${slip.snapshot.memberName}님이 ${Number(slip.month.slice(5))}월 명세서에 이의를 제기했어요`, text, `payslips/${slip.id}`);
        return slip;
      });
    },

    async createAdjustment(storeId, input) {
      const data = parse(adjustmentInputSchema, input);
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "payroll.lock");
        const member = memberById(db, data.memberId);
        if (member.storeId !== storeId) throw new ValidationError("이 매장 직원이 아니에요");
        if (db.periods.some((p) => p.storeId === storeId && p.month === data.month)) throw new ValidationError("마감된 달에는 추가할 수 없어요. 다음 달에 반영해 주세요");
        const adj: Adjustment = {
          id: newId(),
          storeId,
          memberId: member.id,
          month: data.month,
          amount: data.amount,
          reason: data.reason,
          payslipId: null,
          createdBy: me.userId,
          createdAt: iso(),
        };
        db.adjustments.push(adj);
        audit(db, { storeId, entity: "adjustment", entityId: adj.id, action: "create", subjectUserId: member.userId, after: adj, reason: adj.reason });
        notify(db, storeId, [member.userId], "payslip", `${Number(data.month.slice(5))}월 급여에 정정 항목이 추가됐어요`, `${adj.amount > 0 ? "+" : ""}${adj.amount.toLocaleString("ko-KR")}원 · ${adj.reason}`, "payroll");
        return adj;
      });
    },

    async deleteAdjustment(adjustmentId) {
      tx((db) => {
        const adj = db.adjustments.find((a) => a.id === adjustmentId);
        if (!adj) throw new NotFoundError("정정 항목을 찾을 수 없습니다");
        const me = membershipOf(db, adj.storeId);
        assertCan(me, "payroll.lock");
        if (adj.payslipId) throw new ValidationError("이미 명세서에 반영된 항목이에요");
        db.adjustments = db.adjustments.filter((a) => a.id !== adjustmentId);
        audit(db, { storeId: adj.storeId, entity: "adjustment", entityId: adj.id, action: "delete", subjectUserId: userIdOfMember(db, adj.memberId), before: adj });
      });
    },

    async listNotifications(storeId) {
      const db = load();
      const userId = requireUserId();
      membershipOf(db, storeId);
      return db.notifications
        .filter((n) => n.storeId === storeId && n.userId === userId)
        .reverse() // 같은 시각이면 나중에 만든 것이 먼저
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 100);
    },

    async markNotificationsRead(storeId, ids) {
      const db = load();
      const userId = requireUserId();
      const t = iso();
      let changed = false;
      for (const n of db.notifications) {
        if (n.storeId === storeId && n.userId === userId && !n.readAt && (!ids || ids.includes(n.id))) {
          n.readAt = t;
          changed = true;
        }
      }
      if (changed) save(db);
    },
  };

  return {
    auth,
    repo,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
    notifyExternalChange: emit,
  };
}
