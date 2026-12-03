/**
 * 인건비 계산 엔진 타입 (PRD #sec-feature-payroll-engine)
 *
 * 시간 표기: 모든 시각은 "매장 현지 벽시계 시각" 문자열(YYYY-MM-DDTHH:mm)로 받는다.
 * 타임존 변환(timestamptz → 현지 시각)은 엔진 바깥(앱/서버)에서 한다.
 * 그래서 엔진은 시간대·현재 시각에 의존하지 않는 순수 함수로 남는다.
 */

/** YYYY-MM-DD */
export type ISODate = string;
/** YYYY-MM-DDTHH:mm (매장 현지 시각) */
export type LocalDateTime = string;

/** 근무 1건. 예정(스케줄 shift)과 확정(출퇴근 기록) 모두 이 형태로 넣는다. */
export interface WorkEntry {
  id: string;
  memberId: string;
  /** 근무 귀속일. 자정을 넘기는 근무도 시작한 날로 귀속된다. */
  businessDate: ISODate;
  startAt: LocalDateTime;
  endAt: LocalDateTime;
  /** 휴게시간(분). 위치를 따로 주지 않으면 근무 한가운데에 둔다. */
  breakMinutes: number;
  /** 휴일근로 여부 (주휴일·공휴일 등. 판정은 호출하는 쪽에서) */
  isHolidayWork?: boolean;
}

/** 시급 이력. effectiveTo 는 포함(inclusive), null 이면 현재까지. */
export interface WageRate {
  memberId: string;
  hourlyWage: number;
  effectiveFrom: ISODate;
  effectiveTo: ISODate | null;
}

/**
 * 법령·매장 규칙 묶음 (labor_rule_sets 테이블 1행).
 * 수치는 코드에 하드코딩하지 않고 이 데이터로만 계산한다.
 * 비율은 부동소수점을 피하려고 정수 퍼센트(50 = 0.5배)로 둔다.
 */
export interface LaborRuleSet {
  id: string;
  /** 이 날짜(포함)부터 적용. 근무일에 가장 최근에 시작된 규칙을 쓴다. */
  effectiveFrom: ISODate;
  minWage: number;
  /** 야간 구간 시작·끝 (자정 기준 분). 22:00 → 1320, 06:00 → 360 */
  nightStartMinute: number;
  nightEndMinute: number;
  nightPremiumPct: number;
  /** 1일 기준근로시간(분). 넘으면 연장 */
  dailyRegularMinutes: number;
  /** 1주 기준근로시간(분). 넘으면 연장 */
  weeklyRegularMinutes: number;
  overtimePremiumPct: number;
  /** 휴일근로 중 가산율이 낮은 구간 길이(분) */
  holidayRegularMinutes: number;
  holidayPremiumPct: number;
  holidayOverPremiumPct: number;
  /** 주 최대 근로시간(분). 넘으면 경고 */
  weeklyMaxMinutes: number;
  weeklyHoliday: {
    /** 주 소정근로시간이 이 이상이어야 주휴수당 발생 */
    minWeeklyMinutes: number;
    /** 이 시간을 일하면 maxPaidMinutes 를 다 받는다 (40h) */
    fullWeekMinutes: number;
    /** 주휴 최대 인정 시간 (8h) */
    maxPaidMinutes: number;
  };
}

export type EmployeeScale = "under5" | "5plus";
export type DeductionType = "none" | "withholding33";

/** 금액 끝자리 처리. 항목별 합계에 1회 적용한다. */
export interface RoundingRule {
  unit: 1 | 10 | 100;
  mode: "floor" | "round" | "ceil";
}

export interface PayrollSettings {
  employeeScale: EmployeeScale;
  /** 주 시작 요일 0=일 ~ 6=토 */
  weekStart: number;
  rounding: RoundingRule;
  /** 직원별 공제 방식. 없으면 미적용 */
  deductions?: Record<string, DeductionType>;
}

export interface PayrollPeriod {
  from: ISODate;
  to: ISODate;
}

export interface PayrollInput {
  /** 계산 대상 근무. 예정이면 스케줄, 확정이면 승인된 출퇴근 기록. */
  entries: WorkEntry[];
  /**
   * 주휴수당 판정 기준 스케줄(소정근로).
   * 확정 계산일 때 넘기면 "스케줄된 날에 모두 출근했는지(개근)"를 확인한다.
   * 생략하면 entries 를 소정근로로 보고 개근으로 간주한다(예정 계산).
   */
  schedule?: WorkEntry[];
  wages: WageRate[];
  ruleSets: LaborRuleSet[];
  settings: PayrollSettings;
  /**
   * 결과에 담을 기간. 주 단위 계산(주 40h 연장, 주휴)이 정확하려면
   * entries/schedule 은 이 기간과 겹치는 주 전체를 담아야 한다.
   */
  period: PayrollPeriod;
}

export type SegmentType =
  | "base"
  | "night"
  | "overtime"
  | "holiday"
  | "holiday_over"
  | "weekly_holiday";

/** 계산 근거 1줄: 시간 × 시급 × 배율 = 금액 */
export interface BreakdownLine {
  date: ISODate;
  /** 근무 id. 주휴수당은 null */
  entryId: string | null;
  segmentType: SegmentType;
  minutes: number;
  hourlyWage: number;
  /** 100 = 1배, 50 = 0.5배 */
  ratePct: number;
  /** 표시용 금액(원, 반올림). 합계는 반올림 전 정확한 값으로 낸다. */
  amount: number;
  /** 근거 규칙 (규칙 id#항목) */
  ruleRef: string;
}

export interface WeeklyHolidayResult {
  weekStart: ISODate;
  weekEnd: ISODate;
  /** 주 소정근로시간(분, 1일 8h·1주 40h 상한 적용 후) */
  scheduledMinutes: number;
  eligible: boolean;
  /** 미발생 사유 */
  reason: "under_min_hours" | "absent" | "no_wage" | null;
  /** 결근한 소정근로일 */
  absentDates: ISODate[];
  paidMinutes: number;
  hourlyWage: number;
  amount: number;
}

export type PayrollWarning =
  | { code: "invalid_entry"; entryId: string; date: ISODate; message: string }
  | { code: "missing_wage"; entryId: string; date: ISODate }
  | { code: "missing_rule_set"; entryId: string; date: ISODate }
  | { code: "below_min_wage"; date: ISODate; hourlyWage: number; minWage: number }
  | { code: "overlapping_entries"; entryId: string; date: ISODate; otherEntryId: string }
  | { code: "insufficient_break"; entryId: string; date: ISODate; workMinutes: number; breakMinutes: number; requiredMinutes: number }
  | { code: "weekly_max_exceeded"; weekStart: ISODate; workMinutes: number; maxMinutes: number };

export interface DeductionLine {
  type: "income_tax" | "local_income_tax";
  amount: number;
}

export interface PayrollTotals {
  workMinutes: number;
  nightMinutes: number;
  overtimeMinutes: number;
  holidayMinutes: number;
  basePay: number;
  weeklyHolidayPay: number;
  nightPremium: number;
  overtimePremium: number;
  holidayPremium: number;
  gross: number;
  deductions: number;
  net: number;
}

export interface DailyTotal {
  workMinutes: number;
  /** 그날 근무분 인건비(주휴 제외, 원 반올림) */
  amount: number;
}

export interface MemberPayroll {
  memberId: string;
  period: PayrollPeriod;
  totals: PayrollTotals;
  breakdown: BreakdownLine[];
  weeklyHoliday: WeeklyHolidayResult[];
  deductionLines: DeductionLine[];
  daily: Record<ISODate, DailyTotal>;
  warnings: PayrollWarning[];
}

export interface PayrollReport {
  period: PayrollPeriod;
  members: MemberPayroll[];
  /** 매장 전체 합계 (직원별 합계의 합) */
  totals: PayrollTotals;
  daily: Record<ISODate, DailyTotal>;
}
