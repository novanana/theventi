import type { Role } from "./constants";

/**
 * 권한 매트릭스 (PRD #sec-personas-roles-permissions)
 * 로컬 저장소에서는 이 함수로 권한을 검사하고,
 * Supabase 연결 시 같은 규칙을 RLS 정책으로 옮긴다. (테스트가 두 구현의 기준)
 */
export type Action =
  | "store.update"
  | "store.updateRules"
  | "member.invite.staff"
  | "member.invite.manager"
  | "member.update"
  | "member.deactivate"
  | "wage.set"
  | "audit.viewAll"
  | "schedule.edit"
  | "attendance.approve"
  | "request.create"
  | "request.decide"
  | "payroll.lock";

const MATRIX: Record<Role, ReadonlySet<Action>> = {
  owner: new Set<Action>([
    "store.update",
    "store.updateRules",
    "member.invite.staff",
    "member.invite.manager",
    "member.update",
    "member.deactivate",
    "wage.set",
    "audit.viewAll",
    "schedule.edit",
    "attendance.approve",
    "request.decide",
    "payroll.lock",
  ]),
  manager: new Set<Action>([
    "member.invite.staff",
    "audit.viewAll",
    "schedule.edit",
    "attendance.approve",
    "request.create",
    "request.decide",
  ]),
  // 교대·휴무 요청은 매니저·직원·알바 (PRD 3.2). 근무 기록·정정 요청은 본인 기록이라 모든 멤버 가능
  staff: new Set<Action>(["request.create"]),
  // 알바는 직원과 권한이 같다
  parttime: new Set<Action>(["request.create"]),
};

export function can(role: Role, action: Action): boolean {
  return MATRIX[role].has(action);
}

export interface Viewer {
  userId: string;
  role: Role;
}

/** 시급·급여 열람: 본인과 사장님만 (공개 범위는 사장님에게만) */
export function canViewWage(viewer: Viewer, targetUserId: string): boolean {
  return viewer.userId === targetUserId || viewer.role === "owner";
}

/** 연락처 열람: 본인, 사장님, 매니저 */
export function canViewPhone(viewer: Viewer, targetUserId: string): boolean {
  return viewer.userId === targetUserId || viewer.role === "owner" || viewer.role === "manager";
}

export class PermissionError extends Error {
  constructor(message = "권한이 없습니다") {
    super(message);
    this.name = "PermissionError";
  }
}

export class NotFoundError extends Error {
  constructor(message = "찾을 수 없습니다") {
    super(message);
    this.name = "NotFoundError";
  }
}

export class AuthRequiredError extends Error {
  constructor(message = "로그인이 필요합니다") {
    super(message);
    this.name = "AuthRequiredError";
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}
