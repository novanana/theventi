import type { ISODate, LaborRuleSet, SegmentType, WageRate } from "./types";

/**
 * 한국 근로기준법 기본 규칙 (PRD #sec-feature-payroll-rules).
 * 법 개정·최저임금 고시 시 이 배열에 행을 추가한다 (Supabase 연결 후에는 labor_rule_sets 시드 데이터).
 */
const KR_BASE: Omit<LaborRuleSet, "id" | "effectiveFrom" | "minWage"> = {
  nightStartMinute: 22 * 60,
  nightEndMinute: 6 * 60,
  nightPremiumPct: 50,
  dailyRegularMinutes: 8 * 60,
  weeklyRegularMinutes: 40 * 60,
  overtimePremiumPct: 50,
  holidayRegularMinutes: 8 * 60,
  holidayPremiumPct: 50,
  holidayOverPremiumPct: 100,
  weeklyMaxMinutes: 52 * 60,
  weeklyHoliday: {
    minWeeklyMinutes: 15 * 60,
    fullWeekMinutes: 40 * 60,
    maxPaidMinutes: 8 * 60,
  },
};

export const KR_RULE_SETS: LaborRuleSet[] = [
  { id: "kr-2024", effectiveFrom: "2024-01-01", minWage: 9860, ...KR_BASE },
  { id: "kr-2025", effectiveFrom: "2025-01-01", minWage: 10030, ...KR_BASE },
  { id: "kr-2026", effectiveFrom: "2026-01-01", minWage: 10320, ...KR_BASE },
];

/** date 에 적용되는 규칙: effectiveFrom <= date 중 가장 최근 */
export function ruleSetFor(ruleSets: LaborRuleSet[], date: ISODate): LaborRuleSet | null {
  let best: LaborRuleSet | null = null;
  for (const r of ruleSets) {
    if (r.effectiveFrom <= date && (!best || r.effectiveFrom > best.effectiveFrom)) best = r;
  }
  return best;
}

/** date 에 유효한 직원 시급 (근무 시점 시급 사용 — 월 중 인상 대응) */
export function wageFor(wages: WageRate[], memberId: string, date: ISODate): number | null {
  let best: WageRate | null = null;
  for (const w of wages) {
    if (w.memberId !== memberId) continue;
    if (w.effectiveFrom > date) continue;
    if (w.effectiveTo !== null && w.effectiveTo < date) continue;
    if (!best || w.effectiveFrom > best.effectiveFrom) best = w;
  }
  return best ? best.hourlyWage : null;
}

/** 법정 최소 휴게시간 (근로기준법 54조: 4시간 30분, 8시간 1시간) */
export function requiredBreakMinutes(workMinutes: number): number {
  if (workMinutes >= 8 * 60) return 60;
  if (workMinutes >= 4 * 60) return 30;
  return 0;
}

export const SEGMENT_LABEL: Record<SegmentType, string> = {
  base: "기본급",
  night: "야간 가산",
  overtime: "연장 가산",
  holiday: "휴일 가산",
  holiday_over: "휴일 가산(8시간 초과)",
  weekly_holiday: "주휴수당",
};
