export const ROLES = ["owner", "manager", "staff"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  owner: "사장님",
  manager: "매니저",
  staff: "직원",
};

export const DEFAULT_TIMEZONE = "Asia/Seoul";

/** 초대 코드 유효 기간(일) */
export const INVITE_TTL_DAYS = 7;

/**
 * 연도별 최저시급(원). 시급 입력 시 경고용.
 * 2단계에서 labor_rule_sets(유효기간 포함)로 이동한다. (PRD #sec-feature-payroll-rules)
 */
export const MIN_WAGE_BY_YEAR: Record<number, number> = {
  2024: 9860,
  2025: 10030,
  2026: 10320,
};

/** 직원 구분 색상. 색만으로 구분하지 않도록 UI에서 이니셜을 함께 표시한다. */
export const MEMBER_COLORS = [
  "#d9822b",
  "#3f7fbf",
  "#4f9a6a",
  "#9a5fb0",
  "#c0504d",
  "#2a9d9a",
  "#b08a2e",
  "#6a6fc9",
] as const;

export const WEEKDAY_LABEL = ["일", "월", "화", "수", "목", "금", "토"] as const;
