import { z } from "zod";
import { ROLES } from "./constants";

/**
 * 데이터 모델 (PRD #sec-data-model)
 * 1단계 범위: users, stores, store_members, wage_rates, invites, audit_logs
 * 필드명은 Supabase 테이블 컬럼(snake_case)과 1:1 매핑되도록 camelCase로 유지한다.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD 형식이어야 합니다");
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM 형식이어야 합니다");

export const roleSchema = z.enum(ROLES);

export const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string(),
  createdAt: z.string(),
});
export type User = z.infer<typeof userSchema>;

/** 하루 영업시간. null이면 그 요일은 휴무 */
export const dayHoursSchema = z.object({ open: hhmm, close: hhmm }).refine((h) => h.open !== h.close, "오픈과 마감 시간이 같아요");
export type DayHours = z.infer<typeof dayHoursSchema>;

/** 요일별 영업시간 (days[0]=일 … days[6]=토). from부터 다음 변경 전까지 적용 */
export const businessHoursPlanSchema = z.object({
  from: isoDate,
  days: z.array(dayHoursSchema.nullable()).length(7),
});
export type BusinessHoursPlan = z.infer<typeof businessHoursPlanSchema>;

export const storeSchema = z.object({
  id: z.string(),
  name: z.string(),
  ownerId: z.string(),
  timezone: z.string(),
  /** 기본 영업시간 (요일별 영업시간이 없을 때 모든 요일에 적용) */
  businessHours: z.object({ open: hhmm, close: hhmm }),
  /** 요일별 영업시간 변경 이력 (적용일 순). 날짜마다 그날 이전 가장 최근 것을 쓴다 */
  hoursPlans: z.array(businessHoursPlanSchema).optional(),
  /** 상시근로자 5인 이상 여부 → 가산수당 적용 여부 */
  employeeScale: z.enum(["under5", "5plus"]),
  payCycle: z.enum(["monthly", "biweekly", "weekly"]),
  /** 0=일 ~ 6=토 */
  weekStart: z.number().int().min(0).max(6),
  createdAt: z.string(),
});
export type Store = z.infer<typeof storeSchema>;

const hm = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));

/** 고정 스케줄의 요일별 근무 (weekday: 0=일 … 6=토). 종료가 시작 이하이면 다음 날 종료 */
export const fixedSlotSchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    start: hhmm,
    end: hhmm,
    breakMinutes: z.number().int().min(0).max(600),
  })
  .refine((v) => hm(v.start) % 15 === 0 && hm(v.end) % 15 === 0, { message: "시각은 15분 단위로 입력해 주세요" })
  .refine((v) => v.start !== v.end, { message: "시작과 종료 시각이 같아요" })
  .refine((v) => v.breakMinutes < (hm(v.end) - hm(v.start) + 1440) % 1440, { message: "휴게시간이 근무시간보다 길어요" });
export type FixedSlot = z.infer<typeof fixedSlotSchema>;

/**
 * 직원별 고정 스케줄. from 이 속한 주부터 매주 근무로 자동 채워져 게시된다 (오늘 기준 2주 뒤까지).
 * 주별로 바뀌는 건 달력에서 그 주 근무만 고치면 된다.
 */
export const fixedScheduleSchema = z.object({
  from: isoDate,
  slots: z.array(fixedSlotSchema).max(7).refine((s) => new Set(s.map((x) => x.weekday)).size === s.length, {
    message: "요일마다 하나씩 입력해 주세요",
  }),
});
export type FixedSchedule = z.infer<typeof fixedScheduleSchema>;

export const storeMemberSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  userId: z.string(),
  role: roleSchema,
  color: z.string(),
  position: z.string().nullable(),
  deductionType: z.enum(["none", "withholding33"]),
  status: z.enum(["active", "inactive"]),
  joinedAt: z.string(),
  fixedSchedule: fixedScheduleSchema.nullable().optional(),
  /** 이 매장에서 보이는 이름 (사장님·매니저가 바꿈). 없으면 가입 이름 */
  displayName: z.string().nullable().optional(),
  /** 내보낸 시각 (ISO). 이 시각 이후 근무는 달력에서 뺀다 */
  leftAt: z.string().nullable().optional(),
});
export type StoreMember = z.infer<typeof storeMemberSchema>;

export const wageRateSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  memberId: z.string(),
  hourlyWage: z.number().int().positive(),
  effectiveFrom: isoDate,
  effectiveTo: isoDate.nullable(),
  createdAt: z.string(),
  createdBy: z.string(),
});
export type WageRate = z.infer<typeof wageRateSchema>;

export const inviteSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  code: z.string(),
  role: z.enum(["manager", "staff", "parttime"]),
  createdBy: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  revokedAt: z.string().nullable(),
});
export type Invite = z.infer<typeof inviteSchema>;

/* ---------- 3단계: 스케줄 ---------- */

/** 주 단위 게시 묶음. 근무가 처음 추가될 때 초안으로 생긴다. */
export const scheduleSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  weekStartDate: isoDate,
  status: z.enum(["draft", "published"]),
  publishedAt: z.string().nullable(),
  publishedBy: z.string().nullable(),
  createdAt: z.string(),
  /** 이 주에 고정 스케줄을 이미 채운 직원 (지운 근무가 다시 생기지 않게) */
  fixedApplied: z.array(z.string()).optional(),
});
export type Schedule = z.infer<typeof scheduleSchema>;

const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

/**
 * 예정 근무. 시각은 매장 현지 시각(YYYY-MM-DDTHH:mm)으로 저장한다.
 * Supabase 연결 시 timestamptz(UTC)로 바꾸고 business_date 를 함께 둔다 (PRD #sec-tech-architecture-decisions).
 */
export const shiftSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  scheduleId: z.string(),
  memberId: z.string(),
  businessDate: isoDate,
  startAt: localDateTime,
  endAt: localDateTime,
  breakMinutes: z.number().int().min(0),
  position: z.string().nullable(),
  note: z.string().nullable(),
  isHolidayWork: z.boolean(),
  /** fixed: 고정 스케줄에서 자동 생성 (수정하면 manual) */
  source: z.enum(["fixed", "manual"]).optional(),
  createdAt: z.string(),
  createdBy: z.string(),
  updatedAt: z.string(),
});
export type Shift = z.infer<typeof shiftSchema>;

/* ---------- 4단계: 출퇴근 · 요청 ---------- */

/**
 * 근무 기록 (PRD 8.1 변경): 게시된 근무는 끝나면 스케줄대로 일한 것으로 본다(기록 없음 = 스케줄대로).
 * 직원은 달라진 것만 기록한다: 시간 변동, 결근(absent), 스케줄 외 근무.
 * 시각은 근무와 같이 매장 현지 시각(YYYY-MM-DDTHH:mm)으로 저장한다.
 * - pending: 확인 필요 (스케줄과 차이가 기준 이상이거나 스케줄 없음) → 사장님·매니저 승인
 * - approved: 확정. 확정 인건비 계산에 들어간다. 이후 변경은 정정 요청으로만
 */
export const attendanceFlagSchema = z.enum(["no_shift", "early_in", "late_in", "early_out", "late_out", "edited"]);
export type AttendanceFlag = z.infer<typeof attendanceFlagSchema>;

export const attendanceRecordSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  memberId: z.string(),
  shiftId: z.string().nullable(),
  businessDate: isoDate,
  startAt: localDateTime,
  endAt: localDateTime,
  breakMinutes: z.number().int().min(0),
  /** 결근: 연결된 근무를 하지 않음 (근무시간 0) */
  absent: z.boolean().optional(),
  status: z.enum(["pending", "approved"]),
  flags: z.array(attendanceFlagSchema),
  approvedBy: z.string().nullable(),
  /** 스케줄과 일치해 자동 확정이면 approvedBy 는 null */
  approvedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AttendanceRecord = z.infer<typeof attendanceRecordSchema>;

/** 근무 기록 입력·정정 (현지 시각). 종료가 시작 이하이면 다음 날 종료 */
export const attendanceEditSchema = z
  .object({
    businessDate: isoDate,
    clockIn: hhmm,
    clockOut: hhmm,
    breakMinutes: z.number().int().min(0).max(600),
  })
  .refine((v) => v.clockIn !== v.clockOut, { message: "시작과 종료 시각이 같아요" })
  .refine(
    (v) => {
      const toM = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
      return v.breakMinutes < (toM(v.clockOut) - toM(v.clockIn) + 1440) % 1440;
    },
    { message: "휴게시간이 근무시간보다 길어요" },
  );
export type AttendanceEdit = z.input<typeof attendanceEditSchema>;

export const requestStatusSchema = z.enum(["pending", "accepted", "approved", "rejected", "cancelled"]);
export type RequestStatus = z.infer<typeof requestStatusSchema>;

/**
 * 변경 요청 (PRD 8.2)
 *   교대: 요청자 → 상대 수락(accepted) → 관리자 승인 → 근무 담당자 변경
 *   휴무: 요청자(사유) → 관리자 승인 → 그날 요청자 근무 삭제
 *   정정: 요청자(사유) → 관리자 승인 → 확정된 기록 갱신 (확인 전 기록은 본인이 바로 고친다)
 */
export const changeRequestSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  type: z.enum(["swap", "leave", "correction"]),
  requesterMemberId: z.string(),
  /** 교대 상대 */
  targetMemberId: z.string().nullable(),
  /** 교대·휴무 대상 근무 */
  shiftId: z.string().nullable(),
  /** 정정 대상 기록 */
  attendanceId: z.string().nullable(),
  /** 휴무일 / 정정 근무일 */
  date: isoDate.nullable(),
  correction: z
    .object({ businessDate: isoDate, clockIn: hhmm, clockOut: hhmm, breakMinutes: z.number().int() })
    .nullable(),
  reason: z.string(),
  status: requestStatusSchema,
  acceptedAt: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  createdAt: z.string(),
});
export type ChangeRequest = z.infer<typeof changeRequestSchema>;

const reasonSchema = z.string().trim().min(1, "사유를 입력해 주세요").max(200);

export const createRequestInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("swap"), shiftId: z.string(), targetMemberId: z.string().min(1, "교대할 사람을 선택해 주세요"), reason: reasonSchema }),
  z.object({ type: z.literal("leave"), date: isoDate, reason: reasonSchema }),
  z.object({
    type: z.literal("correction"),
    attendanceId: z.string().min(1),
    correction: attendanceEditSchema,
    reason: reasonSchema,
  }),
]);
export type CreateRequestInput = z.input<typeof createRequestInputSchema>;

export const auditEntitySchema = z.enum([
  "payroll_period",
  "payslip",
  "adjustment",
  "store",
  "member",
  "wage_rate",
  "invite",
  "shift",
  "schedule",
  "attendance",
  "request",
]);
export type AuditEntity = z.infer<typeof auditEntitySchema>;

export const auditLogSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  actorId: z.string(),
  entity: auditEntitySchema,
  entityId: z.string(),
  action: z.enum(["create", "update", "delete"]),
  /** 이 변경과 관련된 사람(직원 본인 열람 필터용) */
  subjectUserId: z.string().nullable(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  reason: z.string().nullable(),
  createdAt: z.string(),
});
export type AuditLog = z.infer<typeof auditLogSchema>;

/* ---------- 입력 스키마 (폼 검증 · 서버 검증 공용) ---------- */

export const signInInputSchema = z.object({
  name: z.string().trim().min(1, "이름을 입력해 주세요").max(20),
  phone: z
    .string()
    .transform((v) => v.replace(/\D/g, ""))
    .pipe(z.string().regex(/^01\d{8,9}$/, "휴대폰 번호를 확인해 주세요")),
});
export type SignInInput = z.input<typeof signInInputSchema>;

export const createStoreInputSchema = z.object({
  name: z.string().trim().min(1, "매장 이름을 입력해 주세요").max(40),
  businessHours: z.object({ open: hhmm, close: hhmm }),
  employeeScale: z.enum(["under5", "5plus"]),
  payCycle: z.enum(["monthly", "biweekly", "weekly"]),
  weekStart: z.number().int().min(0).max(6),
});
export type CreateStoreInput = z.input<typeof createStoreInputSchema>;

export const updateStoreInputSchema = createStoreInputSchema.partial();
export type UpdateStoreInput = z.input<typeof updateStoreInputSchema>;

export const setWageInputSchema = z.object({
  memberId: z.string(),
  hourlyWage: z.number().int("원 단위 정수로 입력해 주세요").positive("시급을 입력해 주세요").max(1_000_000),
  effectiveFrom: isoDate,
  reason: z.string().trim().max(200).optional(),
});
export type SetWageInput = z.input<typeof setWageInputSchema>;

export const updateMemberInputSchema = z.object({
  /** 빈 문자열이나 null이면 가입 이름으로 되돌림 */
  displayName: z
    .string()
    .trim()
    .max(20, "이름은 20자까지 쓸 수 있어요")
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null)),
  role: z.enum(["manager", "staff", "parttime"]).optional(),
  position: z.string().trim().max(20).nullable().optional(),
  deductionType: z.enum(["none", "withholding33"]).optional(),
});
export type UpdateMemberInput = z.input<typeof updateMemberInputSchema>;

const toMinutes = (hhmmValue: string) => Number(hhmmValue.slice(0, 2)) * 60 + Number(hhmmValue.slice(3, 5));

/**
 * 근무 입력 (SCH-01). 시각은 15분 단위.
 * 종료가 시작보다 이르거나 같으면 다음 날 종료로 본다 (SCH-03, 예: 18:00–02:00).
 */
export const shiftInputSchema = z
  .object({
    memberId: z.string().min(1, "직원을 선택해 주세요"),
    businessDate: isoDate,
    start: hhmm,
    end: hhmm,
    breakMinutes: z.number().int().min(0, "휴게시간을 확인해 주세요").max(600),
    position: z.string().trim().max(20).nullable().optional(),
    note: z.string().trim().max(100).nullable().optional(),
    isHolidayWork: z.boolean().optional(),
  })
  .refine((v) => toMinutes(v.start) % 15 === 0 && toMinutes(v.end) % 15 === 0, {
    message: "시각은 15분 단위로 입력해 주세요",
  })
  .refine((v) => v.start !== v.end, { message: "시작과 종료 시각이 같아요" })
  .refine(
    (v) => {
      const dur = (toMinutes(v.end) - toMinutes(v.start) + 1440) % 1440;
      return v.breakMinutes < dur;
    },
    { message: "휴게시간이 근무시간보다 길어요" },
  );
export type ShiftInput = z.input<typeof shiftInputSchema>;

/* ---------- 5단계: 정산 · 명세서 · 알림 ---------- */

/** 월 정산 마감 (PAY-05). 마감된 달의 근무·기록·시급은 바꿀 수 없다 */
export const payrollPeriodSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  /** YYYY-MM */
  month: z.string().regex(/^\d{4}-\d{2}$/),
  from: isoDate,
  to: isoDate,
  status: z.literal("locked"),
  lockedAt: z.string(),
  lockedBy: z.string(),
});
export type SettlementPeriod = z.infer<typeof payrollPeriodSchema>;

/**
 * 마감 후 정정 항목 (PAY-06): 마감된 달의 오류는 원본을 고치지 않고
 * 다음 정산(아직 마감 전인 달)에 금액으로 더하거나 뺀다.
 */
export const adjustmentSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  memberId: z.string(),
  /** 반영할 정산 달 YYYY-MM */
  month: z.string().regex(/^\d{4}-\d{2}$/),
  /** 원 단위. 음수면 차감 */
  amount: z.number().int(),
  reason: z.string(),
  /** 마감 후 지급한 정산 id (반영 전 null) */
  payslipId: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.string(),
});
export type Adjustment = z.infer<typeof adjustmentSchema>;

export const adjustmentInputSchema = z.object({
  memberId: z.string().min(1, "직원을 선택해 주세요"),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  amount: z
    .number()
    .int("원 단위로 입력해 주세요")
    .refine((v) => v !== 0, { message: "금액을 입력해 주세요" })
    .refine((v) => Math.abs(v) <= 10_000_000, { message: "금액이 너무 커요" }),
  reason: z.string().trim().min(1, "사유를 입력해 주세요").max(200),
});
export type AdjustmentInput = z.input<typeof adjustmentInputSchema>;

/** 명세서 = 마감 시점 계산 결과 스냅샷 (규칙이 바뀌어도 과거 명세서는 그대로) */
export const payslipSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  periodId: z.string(),
  month: z.string(),
  memberId: z.string(),
  /** 마감 시점 이름·포지션·매장명 (나중에 바뀌어도 명세서는 그대로) */
  snapshot: z.object({
    storeName: z.string(),
    memberName: z.string(),
    position: z.string().nullable(),
    deductionType: z.enum(["none", "withholding33"]),
    employeeScale: z.string(),
    hourlyWages: z.array(z.object({ hourlyWage: z.number(), from: isoDate })),
  }),
  /** payroll-engine MemberPayroll (JSON) */
  result: z.any(),
  adjustments: z.array(z.object({ id: z.string(), amount: z.number().int(), reason: z.string() })),
  /** 계산 결과 지급액 + 정정 항목 */
  gross: z.number().int(),
  deductions: z.array(z.object({ type: z.string(), amount: z.number().int() })),
  net: z.number().int(),
  issuedAt: z.string(),
  acknowledgedAt: z.string().nullable(),
  disputeNote: z.string().nullable(),
  disputedAt: z.string().nullable(),
});
export type Payslip = z.infer<typeof payslipSchema>;

/** 앱 안 알림 (웹 푸시·알림톡은 서버 연결 단계에서) */
export const notificationKindSchema = z.enum([
  "schedule_published",
  "shift_changed",
  "request",
  "attendance",
  "payslip",
  "payslip_response",
]);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

export const notificationSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  userId: z.string(),
  kind: notificationKindSchema,
  title: z.string(),
  body: z.string(),
  /** 매장 안 경로 (예: "requests", "payslips/abc") */
  link: z.string().nullable(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
});
export type Notification = z.infer<typeof notificationSchema>;
