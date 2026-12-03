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
