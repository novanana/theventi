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

export const storeSchema = z.object({
  id: z.string(),
  name: z.string(),
  ownerId: z.string(),
  timezone: z.string(),
  businessHours: z.object({ open: hhmm, close: hhmm }),
  /** 상시근로자 5인 이상 여부 → 가산수당 적용 여부 */
  employeeScale: z.enum(["under5", "5plus"]),
  payCycle: z.enum(["monthly", "biweekly", "weekly"]),
  /** 0=일 ~ 6=토 */
  weekStart: z.number().int().min(0).max(6),
  visibility: z.object({
    /** 매니저가 직원 시급·급여를 볼 수 있는지 */
    managerCanViewWages: z.boolean(),
    /** 직원에게 매장 총 인건비를 공개할지 */
    staffCanViewStoreTotal: z.boolean(),
  }),
  createdAt: z.string(),
});
export type Store = z.infer<typeof storeSchema>;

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
  role: z.enum(["manager", "staff"]),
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
  createdAt: z.string(),
  createdBy: z.string(),
  updatedAt: z.string(),
});
export type Shift = z.infer<typeof shiftSchema>;

export const auditEntitySchema = z.enum(["store", "member", "wage_rate", "invite", "shift", "schedule"]);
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

export const updateStoreInputSchema = createStoreInputSchema.partial().extend({
  visibility: storeSchema.shape.visibility.partial().optional(),
});
export type UpdateStoreInput = z.input<typeof updateStoreInputSchema>;

export const setWageInputSchema = z.object({
  memberId: z.string(),
  hourlyWage: z.number().int("원 단위 정수로 입력해 주세요").positive("시급을 입력해 주세요").max(1_000_000),
  effectiveFrom: isoDate,
  reason: z.string().trim().max(200).optional(),
});
export type SetWageInput = z.input<typeof setWageInputSchema>;

export const updateMemberInputSchema = z.object({
  role: z.enum(["manager", "staff"]).optional(),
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
