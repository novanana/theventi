/** staff: 직원(정규), parttime: 알바. 둘은 앱 권한이 같고 구분만 다르다 */
export const ROLES = ["owner", "manager", "staff", "parttime"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  owner: "사장님",
  manager: "매니저",
  staff: "직원",
  parttime: "알바",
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

/** 출퇴근이 스케줄과 이 시간(분) 이상 다르면 "확인 필요" (PRD 8.1) */
export const ATTENDANCE_TOLERANCE_MINUTES = 10;

/** 근무 시작 몇 분 전부터 출근을 그 근무와 연결할지 */
export const CLOCK_IN_EARLY_WINDOW_MINUTES = 120;
