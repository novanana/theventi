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

export const auditEntitySchema = z.enum(["store", "member", "wage_rate", "invite"]);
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
