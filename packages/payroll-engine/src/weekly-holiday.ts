import { exact, type Exact, ROUND_WON, roundExact, ZERO } from "./money";
import { ruleSetFor, wageFor } from "./rules";
import { weekEndOf, type NormalizedEntry } from "./segment";
import type { ISODate, LaborRuleSet, WageRate, WeeklyHolidayResult } from "./types";

export interface WeeklyHolidayComputed extends WeeklyHolidayResult {
  exactAmount: Exact;
  ruleRef: string;
}

/**
 * 주휴수당 (근로기준법 55조, 시행령 30조)
 *   (주 소정근로시간 ÷ 40) × 8h × 시급, 최대 8h
 *   조건: 주 소정근로 15h 이상 + 소정근로일 개근
 *
 * - 소정근로시간은 스케줄(약속한 근무) 기준. 휴일근로로 잡힌 근무는 소정근로가 아니므로 뺀다.
 *   하루 8h, 주 40h 를 넘는 부분은 소정근로가 될 수 없어 상한을 둔다.
 * - actualDates 가 있으면(확정 계산) 스케줄된 날마다 실제 근무가 있어야 개근.
 * - 시급은 그 주 마지막 소정근로일 기준, 금액은 주의 마지막 날에 귀속.
 */
export function computeWeeklyHoliday(
  memberId: string,
  schedule: NormalizedEntry[],
  actualDates: Set<ISODate> | null,
  wages: WageRate[],
  ruleSets: LaborRuleSet[],
): WeeklyHolidayComputed[] {
  const weeks = new Map<ISODate, Map<ISODate, number>>();
  for (const n of schedule) {
    if (n.entry.isHolidayWork) continue;
    const days = weeks.get(n.weekStart) ?? new Map<ISODate, number>();
    days.set(n.entry.businessDate, (days.get(n.entry.businessDate) ?? 0) + n.workMinutes);
    weeks.set(n.weekStart, days);
  }

  const results: WeeklyHolidayComputed[] = [];
  for (const [weekStart, days] of [...weeks].sort(([a], [b]) => a.localeCompare(b))) {
    const dates = [...days.keys()].sort();
    const lastDate = dates[dates.length - 1];
    const rule = ruleSetFor(ruleSets, lastDate);
    if (!rule) continue; // 근무 단계에서 이미 missing_rule_set 경고

    let scheduled = 0;
    for (const m of days.values()) scheduled += Math.min(m, rule.dailyRegularMinutes);
    scheduled = Math.min(scheduled, rule.weeklyRegularMinutes);

    const { minWeeklyMinutes, fullWeekMinutes, maxPaidMinutes } = rule.weeklyHoliday;
    const absentDates = actualDates ? dates.filter((d) => !actualDates.has(d)) : [];
    const wage = wageFor(wages, memberId, lastDate);

    const base = {
      weekStart,
      weekEnd: weekEndOf(weekStart),
      scheduledMinutes: scheduled,
      absentDates,
      ruleRef: `${rule.id}#weekly_holiday`,
    };

    let reason: WeeklyHolidayResult["reason"] = null;
    if (scheduled < minWeeklyMinutes) reason = "under_min_hours";
    else if (absentDates.length > 0) reason = "absent";
    else if (wage === null) reason = "no_wage";

    if (reason) {
      results.push({ ...base, eligible: false, reason, paidMinutes: 0, hourlyWage: wage ?? 0, amount: 0, exactAmount: ZERO });
      continue;
    }

    const paidExact = exact(scheduled * maxPaidMinutes, fullWeekMinutes); // 분
    const amountExact = exact(BigInt(scheduled) * BigInt(maxPaidMinutes) * BigInt(wage!), BigInt(fullWeekMinutes) * 60n);
    results.push({
      ...base,
      eligible: true,
      reason: null,
      paidMinutes: Math.round(Number(paidExact.n) / Number(paidExact.d)),
      hourlyWage: wage!,
      amount: roundExact(amountExact, ROUND_WON),
      exactAmount: amountExact,
    });
  }
  return results;
}
