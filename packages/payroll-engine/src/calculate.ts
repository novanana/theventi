import { add, type Exact, minuteAmount, ROUND_WON, roundExact, sum, ZERO } from "./money";
import { normalizeEntries, segmentMember, weekEndOf, type SegmentedEntry } from "./segment";
import { computeWeeklyHoliday } from "./weekly-holiday";
import type {
  BreakdownLine,
  DailyTotal,
  DeductionLine,
  DeductionType,
  ISODate,
  MemberPayroll,
  PayrollInput,
  PayrollPeriod,
  PayrollReport,
  PayrollTotals,
  PayrollWarning,
  SegmentType,
} from "./types";

type Category = "basePay" | "nightPremium" | "overtimePremium" | "holidayPremium" | "weeklyHolidayPay";

const CATEGORY_OF: Record<SegmentType, Category> = {
  base: "basePay",
  night: "nightPremium",
  overtime: "overtimePremium",
  holiday: "holidayPremium",
  holiday_over: "holidayPremium",
  weekly_holiday: "weeklyHolidayPay",
};

const inPeriod = (date: ISODate, p: PayrollPeriod) => date >= p.from && date <= p.to;

/**
 * 인건비 계산 (PRD #sec-feature-payroll-engine)
 *   calculate(근무, 시급 이력, 규칙, 기간) → 직원별 결과 + 매장 합계
 *
 * 순수 함수: DB·타임존·현재 시각에 의존하지 않는다. 같은 입력이면 항상 같은 결과.
 * 금액은 분수로 정확히 더한 뒤 항목별 합계에서 1회만 끝자리 처리한다.
 */
export function calculatePayroll(input: PayrollInput): PayrollReport {
  const { period } = input;
  const memberIds = new Set<string>();
  for (const e of input.entries) memberIds.add(e.memberId);
  for (const e of input.schedule ?? []) memberIds.add(e.memberId);

  const members = [...memberIds].sort().map((memberId) =>
    calculateMember(memberId, {
      ...input,
      entries: input.entries.filter((e) => e.memberId === memberId),
      schedule: input.schedule?.filter((e) => e.memberId === memberId),
    }),
  );

  const daily: Record<ISODate, DailyTotal> = {};
  for (const m of members) {
    for (const [date, d] of Object.entries(m.daily)) {
      const t = (daily[date] ??= { workMinutes: 0, amount: 0 });
      t.workMinutes += d.workMinutes;
      t.amount += d.amount;
    }
  }

  return { period, members, totals: sumTotals(members.map((m) => m.totals)), daily: sortKeys(daily) };
}

export function calculateMember(memberId: string, input: PayrollInput): MemberPayroll {
  const { settings, period, wages, ruleSets } = input;
  const warnings: PayrollWarning[] = [];
  const premiumsApply = settings.employeeScale === "5plus";

  const entries = input.entries.filter((e) => e.memberId === memberId);
  const normalized = normalizeEntries(entries, ruleSets, wages, settings.weekStart, warnings);
  const segmented = segmentMember(normalized, warnings);

  // 주휴수당: 스케줄이 따로 있으면 그것이 소정근로, 실제 근무일로 개근 판정
  let weekly;
  if (input.schedule) {
    const schedNorm = normalizeEntries(
      input.schedule.filter((e) => e.memberId === memberId),
      ruleSets,
      wages,
      settings.weekStart,
      [], // 스케줄 자체의 경고는 예정 계산에서 낸다
    );
    const actualDates = new Set(normalized.map((n) => n.entry.businessDate));
    weekly = computeWeeklyHoliday(memberId, schedNorm, actualDates, wages, ruleSets);
  } else {
    weekly = computeWeeklyHoliday(memberId, normalized, null, wages, ruleSets);
  }

  // 계산 근거 줄 만들기
  const lines: Array<{ line: BreakdownLine; exact: Exact }> = [];
  const push = (seg: SegmentedEntry, type: SegmentType, minutes: number, ratePct: number) => {
    if (minutes <= 0) return;
    const wage = seg.wage ?? 0;
    const ex = minuteAmount(minutes, wage, ratePct);
    lines.push({
      exact: ex,
      line: {
        date: seg.entry.businessDate,
        entryId: seg.entry.id,
        segmentType: type,
        minutes,
        hourlyWage: wage,
        ratePct,
        amount: roundExact(ex, ROUND_WON),
        ruleRef: `${seg.rule.id}#${type}`,
      },
    });
  };

  const inScope = segmented.filter((s) => inPeriod(s.entry.businessDate, period));
  for (const s of inScope) {
    const r = s.rule;
    push(s, "base", s.minutes.base, 100);
    if (premiumsApply) {
      push(s, "night", s.minutes.night, r.nightPremiumPct);
      push(s, "overtime", s.minutes.overtime, r.overtimePremiumPct);
      push(s, "holiday", s.minutes.holiday, r.holidayPremiumPct);
      push(s, "holiday_over", s.minutes.holidayOver, r.holidayOverPremiumPct);
    }
  }

  const weeklyInScope = weekly.filter((w) => inPeriod(w.weekEnd, period));
  for (const w of weeklyInScope) {
    if (!w.eligible) continue;
    lines.push({
      exact: w.exactAmount,
      line: {
        date: w.weekEnd,
        entryId: null,
        segmentType: "weekly_holiday",
        minutes: w.paidMinutes,
        hourlyWage: w.hourlyWage,
        ratePct: 100,
        amount: w.amount,
        ruleRef: w.ruleRef,
      },
    });
  }

  lines.sort((a, b) => a.line.date.localeCompare(b.line.date));

  // 최저임금 미만 경고 (근무일 기준 규칙과 비교, 같은 시급·규칙은 1회)
  const seenMin = new Set<string>();
  for (const s of inScope) {
    if (s.wage !== null && s.wage < s.rule.minWage) {
      const key = `${s.wage}|${s.rule.id}`;
      if (seenMin.has(key)) continue;
      seenMin.add(key);
      warnings.push({ code: "below_min_wage", date: s.entry.businessDate, hourlyWage: s.wage, minWage: s.rule.minWage });
    }
  }

  // 합계: 항목별 정확한 합 → 1회 끝자리 처리
  const exactBy: Record<Category, Exact> = {
    basePay: ZERO,
    nightPremium: ZERO,
    overtimePremium: ZERO,
    holidayPremium: ZERO,
    weeklyHolidayPay: ZERO,
  };
  for (const { line, exact: ex } of lines) {
    const c = CATEGORY_OF[line.segmentType];
    exactBy[c] = add(exactBy[c], ex);
  }
  const r = settings.rounding;
  const basePay = roundExact(exactBy.basePay, r);
  const nightPremium = roundExact(exactBy.nightPremium, r);
  const overtimePremium = roundExact(exactBy.overtimePremium, r);
  const holidayPremium = roundExact(exactBy.holidayPremium, r);
  const weeklyHolidayPay = roundExact(exactBy.weeklyHolidayPay, r);
  const gross = basePay + nightPremium + overtimePremium + holidayPremium + weeklyHolidayPay;

  const deductionLines = computeDeductions(gross, settings.deductions?.[memberId] ?? "none");
  const deductions = deductionLines.reduce((a, d) => a + d.amount, 0);

  const totals: PayrollTotals = {
    workMinutes: inScope.reduce((a, s) => a + s.minutes.base, 0),
    nightMinutes: inScope.reduce((a, s) => a + s.minutes.night, 0),
    overtimeMinutes: inScope.reduce((a, s) => a + s.minutes.overtime, 0),
    holidayMinutes: inScope.reduce((a, s) => a + s.minutes.holiday + s.minutes.holidayOver, 0),
    basePay,
    weeklyHolidayPay,
    nightPremium,
    overtimePremium,
    holidayPremium,
    gross,
    deductions,
    net: gross - deductions,
  };

  // 일별 합계 (주휴 제외)
  const dailyExact = new Map<ISODate, { minutes: number; amounts: Exact[] }>();
  for (const s of inScope) {
    const d = dailyExact.get(s.entry.businessDate) ?? { minutes: 0, amounts: [] };
    d.minutes += s.minutes.base;
    dailyExact.set(s.entry.businessDate, d);
  }
  for (const { line, exact: ex } of lines) {
    if (line.segmentType === "weekly_holiday") continue;
    dailyExact.get(line.date)!.amounts.push(ex);
  }
  const daily: Record<ISODate, DailyTotal> = {};
  for (const [date, d] of [...dailyExact].sort(([a], [b]) => a.localeCompare(b))) {
    daily[date] = { workMinutes: d.minutes, amount: roundExact(sum(d.amounts), ROUND_WON) };
  }

  return {
    memberId,
    period,
    totals,
    breakdown: lines.map((l) => l.line),
    weeklyHoliday: weeklyInScope.map(({ exactAmount: _e, ruleRef: _r, ...rest }) => rest),
    deductionLines,
    daily,
    warnings: warnings.filter((w) => warningInPeriod(w, period)),
  };
}

/**
 * 3.3% 원천징수 = 소득세 3% + 지방소득세(소득세의 10%).
 * 세액의 10원 미만은 절사한다 (국세 끝수 처리).
 */
export function computeDeductions(gross: number, type: DeductionType): DeductionLine[] {
  if (type !== "withholding33" || gross <= 0) return [];
  const incomeTax = Math.floor((gross * 3) / 100 / 10) * 10;
  const localTax = Math.floor(incomeTax / 10 / 10) * 10;
  return [
    { type: "income_tax", amount: incomeTax },
    { type: "local_income_tax", amount: localTax },
  ];
}

function warningInPeriod(w: PayrollWarning, p: PayrollPeriod): boolean {
  if (w.code === "weekly_max_exceeded") return w.weekStart <= p.to && weekEndOf(w.weekStart) >= p.from;
  return inPeriod(w.date, p);
}

export function emptyTotals(): PayrollTotals {
  return {
    workMinutes: 0,
    nightMinutes: 0,
    overtimeMinutes: 0,
    holidayMinutes: 0,
    basePay: 0,
    weeklyHolidayPay: 0,
    nightPremium: 0,
    overtimePremium: 0,
    holidayPremium: 0,
    gross: 0,
    deductions: 0,
    net: 0,
  };
}

export function sumTotals(list: PayrollTotals[]): PayrollTotals {
  const t = emptyTotals();
  for (const x of list) for (const k of Object.keys(t) as Array<keyof PayrollTotals>) t[k] += x[k];
  return t;
}

/** 편집 전/후 차액 (SCH-08 인건비 실시간 미리보기) */
export function diffTotals(before: PayrollTotals, after: PayrollTotals): PayrollTotals {
  const t = emptyTotals();
  for (const k of Object.keys(t) as Array<keyof PayrollTotals>) t[k] = after[k] - before[k];
  return t;
}

function sortKeys<T>(o: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
}
