import { calculatePayroll, KR_RULE_SETS, type PayrollReport, type PayrollSettings, type WorkEntry } from "@theventi/payroll-engine";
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
  createStoreInputSchema,
  setWageInputSchema,
  shiftInputSchema,
  fixedScheduleSchema,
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
      // 고정 스케줄 → 주별 근무 자동 채움 (변경분만 저장, 알림은 보내지 않음: 읽기마다 같은 결과)
      if (materializeFixed(db)) storage.setItem(DB_KEY, JSON.stringify(db));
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
            if (!slot || date < fs.from) continue;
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
        .filter((m) => m.storeId === store.id && canViewWage(viewer, m.userId, store))
        .map((m) => m.id),
    );
    const fullAccess = me.role === "owner" || (me.role === "manager" && store.visibility.managerCanViewWages);
    const storeTotal = fullAccess || store.visibility.staffCanViewStoreTotal;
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
          visibility: { managerCanViewWages: false, staffCanViewStoreTotal: false },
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
        const { visibility, ...rest } = data;
        Object.assign(store, rest);
        if (visibility) store.visibility = { ...store.visibility, ...visibility };
        audit(db, { storeId, entity: "store", entityId: storeId, action: "update", before, after: store });
        return store;
      });
    },

    async listMembers(storeId) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const viewer = { userId: me.userId, role: me.role };
      const date = today(store);
      const roleOrder = { owner: 0, manager: 1, staff: 2 } as const;
      return db.members
        .filter((m) => m.storeId === storeId && m.status === "active")
        .map((member): MemberView => {
          const user = db.users.find((u) => u.id === member.userId)!;
          return {
            member,
            user: {
              id: user.id,
              name: user.name,
              phone: canViewPhone(viewer, user.id) ? user.phone : null,
            },
            currentWage: canViewWage(viewer, user.id, store) ? currentWageOf(db, member.id, date) : undefined,
          };
        })
        .sort((a, b) => roleOrder[a.member.role] - roleOrder[b.member.role] || a.member.joinedAt.localeCompare(b.member.joinedAt));
    },

    async updateMember(memberId, input) {
      const data = parse(updateMemberInputSchema, input);
      return tx((db) => {
        const target = memberById(db, memberId);
        const me = membershipOf(db, target.storeId);
        assertCan(me, "member.update");
        if (target.role === "owner" && data.role) throw new ValidationError("사장님의 역할은 변경할 수 없습니다");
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
            deductionType: "none",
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
      if (!canViewWage({ userId: me.userId, role: me.role }, target.userId, store)) throw new PermissionError();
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
          if (l.entity === "wage_rate" && l.subjectUserId && !canViewWage(viewer, l.subjectUserId, store)) {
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
        db.shifts = db.shifts.filter((x) => x.id !== shiftId);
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
        const before = structuredClone(sch);
        sch.status = "published";
        sch.publishedAt = iso();
        sch.publishedBy = me.userId;
        audit(db, { storeId, entity: "schedule", entityId: sch.id, action: "update", before, after: sch, reason: "스케줄 게시" });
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
        db.attendance = db.attendance.filter((r) => r.id !== recordId);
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

      const range = weekRange(store, from, cutoff);
      const published = publishedScheduleIds(db, storeId);
      const schedule = db.shifts.filter(
        (s) => s.storeId === storeId && published.has(s.scheduleId) && s.businessDate >= range.from && s.businessDate <= range.to,
      );
      const records = db.attendance.filter((r) => r.storeId === storeId && r.businessDate >= range.from && r.businessDate <= range.to);
      // 끝난 근무 중 기록이 없는 것 = 스케줄대로 일함
      const nowLocal = isoToLocal(iso(), store.timezone);
      const linked = new Set(db.attendance.filter((r) => r.storeId === storeId).map((r) => r.shiftId));
      const entries = [
        ...records.filter((r) => r.status === "approved" && !r.absent).map((r) => attendanceToEntry(db, r)),
        ...schedule.filter((s) => s.endAt <= nowLocal && !linked.has(s.id)).map(shiftToEntry),
      ];
      const report = computeReport(db, store, schedule, from, cutoff, entries);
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
          Object.assign(base, { attendanceId: data.attendanceId, date: correction.businessDate, correction });
        }

        db.requests.push(base);
        audit(db, { storeId, entity: "request", entityId: base.id, action: "create", subjectUserId: me.userId, after: base });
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
            if (shift.memberId !== req.requesterMemberId) throw new ValidationError("근무가 이미 바뀌었어요");
            activeMemberOf(db, req.storeId, req.targetMemberId!);
            const sBefore = structuredClone(shift);
            shift.memberId = req.targetMemberId!;
            shift.updatedAt = t;
            audit(db, { storeId: req.storeId, entity: "shift", entityId: shift.id, action: "update", subjectUserId: userIdOfMember(db, shift.memberId), before: sBefore, after: shift, reason: `교대 ${reason}` });
          } else if (req.type === "leave") {
            const removed = db.shifts.filter((s) => s.storeId === req.storeId && s.memberId === req.requesterMemberId && s.businessDate === req.date);
            db.shifts = db.shifts.filter((s) => !removed.includes(s));
            for (const s of removed) {
              audit(db, { storeId: req.storeId, entity: "shift", entityId: s.id, action: "delete", subjectUserId: userIdOfMember(db, s.memberId), before: s, reason: `휴무 ${reason}` });
            }
          } else {
            const record = db.attendance.find((r) => r.id === req.attendanceId);
            if (!record) throw new ValidationError("정정할 기록이 삭제됐어요");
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
