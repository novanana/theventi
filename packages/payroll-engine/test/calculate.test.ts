import { describe, expect, it } from "vitest";
import {
  calculatePayroll,
  computeDeductions,
  diffTotals,
  KR_RULE_SETS,
  type PayrollInput,
  type PayrollSettings,
  type WageRate,
  type WorkEntry,
} from "../src";

/**
 * 법정 사례 기반 테스트. 날짜는 2026년(최저시급 10,320원), 주 시작 = 월요일.
 * 2026-12-07(월) ~ 2026-12-13(일)
 */
const W = 10320;
const MON = "2026-12-07";
const D = (n: number) => `2026-12-${String(7 + n).padStart(2, "0")}`; // D(0)=월 … D(6)=일

let seq = 0;
function shift(
  date: string,
  start: string,
  end: string,
  opts: { brk?: number; member?: string; holiday?: boolean; endDate?: string } = {},
): WorkEntry {
  return {
    id: `e${++seq}`,
    memberId: opts.member ?? "m1",
    businessDate: date,
    startAt: `${date}T${start}`,
    endAt: `${opts.endDate ?? date}T${end}`,
    breakMinutes: opts.brk ?? 0,
    isHolidayWork: opts.holiday,
  };
}

const wages: WageRate[] = [{ memberId: "m1", hourlyWage: W, effectiveFrom: "2026-01-01", effectiveTo: null }];
const settings5: PayrollSettings = { employeeScale: "5plus", weekStart: 1, rounding: { unit: 1, mode: "round" } };
const settingsU5: PayrollSettings = { ...settings5, employeeScale: "under5" };

function run(entries: WorkEntry[], extra: Partial<PayrollInput> = {}) {
  const report = calculatePayroll({
    entries,
    wages,
    ruleSets: KR_RULE_SETS,
    settings: settings5,
    period: { from: MON, to: D(6) },
    ...extra,
  });
  return report.members.find((m) => m.memberId === "m1")!;
}

describe("기본급", () => {
  it("09–18시, 휴게 60분 → 8시간 × 시급", () => {
    const r = run([shift(MON, "09:00", "18:00", { brk: 60 })]);
    expect(r.totals.workMinutes).toBe(480);
    expect(r.totals.basePay).toBe(82560);
    expect(r.totals.nightPremium + r.totals.overtimePremium).toBe(0);
  });

  it("분 단위로 계산하고 끝자리는 합계에서 1회 처리", () => {
    // 10,333원 × 7분 = 1,205.53… → 반올림 1,206 / 절사 1,205
    const odd: WageRate[] = [{ memberId: "m1", hourlyWage: 10333, effectiveFrom: "2026-01-01", effectiveTo: null }];
    const e = [shift(MON, "09:00", "09:07")];
    expect(run(e, { wages: odd }).totals.basePay).toBe(1206);
    expect(run(e, { wages: odd, settings: { ...settings5, rounding: { unit: 1, mode: "floor" } } }).totals.basePay).toBe(1205);
    expect(run(e, { wages: odd, settings: { ...settings5, rounding: { unit: 10, mode: "floor" } } }).totals.basePay).toBe(1200);
  });

  it("휴게는 근무 한가운데로 빠진다 (야간 구간 영향)", () => {
    // 18:00–02:00, 휴게 60분 → 실근무 420분, 휴게 21:30–22:30 → 야간 22:30–02:00 = 210분
    const r = run([shift(MON, "18:00", "02:00", { brk: 60, endDate: D(1) })]);
    expect(r.totals.workMinutes).toBe(420);
    expect(r.totals.nightMinutes).toBe(210);
  });
});

describe("야간 가산 (22–06시, 5인 이상)", () => {
  it("18:00–02:00 → 야간 4시간 × 0.5", () => {
    const e = [shift(MON, "18:00", "02:00", { endDate: D(1), brk: 0 })];
    const r = run(e);
    expect(r.totals.nightMinutes).toBe(240);
    expect(r.totals.nightPremium).toBe(20640);
    // 자정을 넘겨도 시작한 날로 귀속
    expect(Object.keys(r.daily)).toEqual([MON]);
  });

  it("5인 미만이면 가산 없음 (시간은 근거로 집계)", () => {
    const r = run([shift(MON, "18:00", "02:00", { endDate: D(1) })], { settings: settingsU5 });
    expect(r.totals.nightMinutes).toBe(240);
    expect(r.totals.nightPremium).toBe(0);
    expect(r.breakdown.map((l) => l.segmentType)).toEqual(["base"]);
  });
});

describe("연장 가산 (일 8h / 주 40h 초과, 5인 이상)", () => {
  it("하루 10시간 → 2시간 × 0.5", () => {
    const r = run([shift(MON, "09:00", "20:00", { brk: 60 })]);
    expect(r.totals.overtimeMinutes).toBe(120);
    expect(r.totals.overtimePremium).toBe(10320);
  });

  it("월–토 8시간씩(48h) → 토요일 8시간이 주 연장", () => {
    const e = [0, 1, 2, 3, 4, 5].map((i) => shift(D(i), "09:00", "18:00", { brk: 60 }));
    const r = run(e);
    expect(r.totals.overtimeMinutes).toBe(480);
    expect(r.breakdown.filter((l) => l.segmentType === "overtime").map((l) => l.date)).toEqual([D(5)]);
  });

  it("일 연장분은 주 40h 집계에서 빼서 이중 가산하지 않는다", () => {
    // 월–목 10h(일 연장 2h×4=8h, 일반 8h×4=32h) + 금 8h → 일반 40h, 연장 8h
    const e = [
      ...[0, 1, 2, 3].map((i) => shift(D(i), "09:00", "20:00", { brk: 60 })),
      shift(D(4), "09:00", "18:00", { brk: 60 }),
    ];
    expect(run(e).totals.overtimeMinutes).toBe(480);
  });

  it("야간과 연장은 겹쳐서 가산된다", () => {
    // 14:00–24:00, 휴게 60 → 실근무 540, 휴게 18:30–19:30. 마지막 60분(23–24시)은 연장이자 야간
    const r = run([shift(MON, "14:00", "00:00", { brk: 60, endDate: D(1) })]);
    expect(r.totals.overtimeMinutes).toBe(60);
    expect(r.totals.nightMinutes).toBe(120);
  });
});

describe("휴일 가산", () => {
  it("휴일 10시간 → 8h × 0.5 + 2h × 1.0, 연장으로 이중 계산 안 함", () => {
    const r = run([shift(D(6), "09:00", "20:00", { brk: 60, holiday: true })]);
    expect(r.totals.holidayMinutes).toBe(600);
    expect(r.totals.holidayPremium).toBe(41280 + 20640);
    expect(r.totals.overtimeMinutes).toBe(0);
  });

  it("휴일근로는 주 40h 연장 집계에 들어가지 않는다", () => {
    const e = [
      ...[0, 1, 2, 3, 4].map((i) => shift(D(i), "09:00", "18:00", { brk: 60 })),
      shift(D(6), "09:00", "13:00", { holiday: true }),
    ];
    expect(run(e).totals.overtimeMinutes).toBe(0);
  });
});

describe("주휴수당", () => {
  it("주 20시간(5일 × 4h) → 4시간분", () => {
    const e = [0, 1, 2, 3, 4].map((i) => shift(D(i), "10:00", "14:00"));
    const r = run(e);
    expect(r.totals.weeklyHolidayPay).toBe(41280);
    expect(r.weeklyHoliday[0]).toMatchObject({ eligible: true, scheduledMinutes: 1200, paidMinutes: 240 });
    expect(r.breakdown.at(-1)).toMatchObject({ segmentType: "weekly_holiday", date: D(6) });
  });

  it("주 15시간 미만이면 없음", () => {
    const e = [0, 1].map((i) => shift(D(i), "09:00", "16:00")); // 14h
    const r = run(e);
    expect(r.totals.weeklyHolidayPay).toBe(0);
    expect(r.weeklyHoliday[0].reason).toBe("under_min_hours");
  });

  it("주 15시간 정확히 → 발생 (3시간분)", () => {
    const e = [0, 1, 2].map((i) => shift(D(i), "09:00", "14:00")); // 15h
    expect(run(e).totals.weeklyHolidayPay).toBe(W * 3);
  });

  it("40시간 넘게 일해도 최대 8시간분", () => {
    const e = [0, 1, 2, 3, 4, 5].map((i) => shift(D(i), "09:00", "18:00", { brk: 60 }));
    expect(run(e).totals.weeklyHolidayPay).toBe(82560);
  });

  it("5인 미만도 주휴수당은 발생", () => {
    const e = [0, 1, 2, 3, 4].map((i) => shift(D(i), "10:00", "14:00"));
    expect(run(e, { settings: settingsU5 }).totals.weeklyHolidayPay).toBe(41280);
  });

  it("확정 계산: 스케줄된 날 결근하면 없음", () => {
    const schedule = [0, 1, 2, 3, 4].map((i) => shift(D(i), "10:00", "14:00"));
    const actual = [0, 1, 2, 3].map((i) => shift(D(i), "10:00", "14:00"));
    const r = run(actual, { schedule });
    expect(r.totals.weeklyHolidayPay).toBe(0);
    expect(r.weeklyHoliday[0]).toMatchObject({ reason: "absent", absentDates: [D(4)] });
  });

  it("확정 계산: 소정근로는 스케줄 기준 (실제로 더 일해도 스케줄 시간으로)", () => {
    const schedule = [0, 1, 2, 3, 4].map((i) => shift(D(i), "10:00", "14:00"));
    const actual = [0, 1, 2, 3, 4].map((i) => shift(D(i), "10:00", "15:00"));
    expect(run(actual, { schedule }).totals.weeklyHolidayPay).toBe(41280);
  });

  it("주가 기간 끝을 넘으면 그 주 주휴는 다음 기간으로 (주 마지막 날 귀속)", () => {
    const e = [0, 1, 2, 3, 4].map((i) => shift(D(i), "10:00", "14:00"));
    const r = run(e, { period: { from: "2026-12-01", to: D(3) } });
    expect(r.totals.weeklyHolidayPay).toBe(0);
    expect(r.totals.workMinutes).toBe(4 * 240);
  });
});

describe("시급 이력", () => {
  it("월 중 시급 인상 → 근무 시점 시급 사용", () => {
    const hist: WageRate[] = [
      { memberId: "m1", hourlyWage: 10320, effectiveFrom: "2026-01-01", effectiveTo: D(1) },
      { memberId: "m1", hourlyWage: 12000, effectiveFrom: D(2), effectiveTo: null },
    ];
    const r = run([shift(D(1), "09:00", "10:00"), shift(D(2), "09:00", "10:00")], { wages: hist });
    expect(r.breakdown.filter((l) => l.segmentType === "base").map((l) => l.hourlyWage)).toEqual([10320, 12000]);
    expect(r.totals.basePay).toBe(22320);
  });

  it("시급이 없으면 0원 + 경고", () => {
    const r = run([shift(MON, "09:00", "10:00")], { wages: [] });
    expect(r.totals.basePay).toBe(0);
    expect(r.warnings.some((w) => w.code === "missing_wage")).toBe(true);
  });

  it("최저시급 미만 경고", () => {
    const low: WageRate[] = [{ memberId: "m1", hourlyWage: 9000, effectiveFrom: "2026-01-01", effectiveTo: null }];
    const r = run([shift(MON, "09:00", "10:00"), shift(D(1), "09:00", "10:00")], { wages: low });
    expect(r.warnings.filter((w) => w.code === "below_min_wage")).toEqual([
      { code: "below_min_wage", date: MON, hourlyWage: 9000, minWage: 10320 },
    ]);
  });

  it("규칙은 근무일 기준 연도 적용", () => {
    const low: WageRate[] = [{ memberId: "m1", hourlyWage: 10100, effectiveFrom: "2025-01-01", effectiveTo: null }];
    const r = run([shift("2025-12-31", "09:00", "10:00")], { wages: low, period: { from: "2025-12-01", to: "2025-12-31" } });
    expect(r.warnings.some((w) => w.code === "below_min_wage")).toBe(false);
  });
});

describe("경고", () => {
  it("휴게 미부여 (4h → 30분, 8h → 60분)", () => {
    const r = run([shift(MON, "09:00", "13:00"), shift(D(1), "09:00", "17:30", { brk: 30 })]);
    const w = r.warnings.filter((x) => x.code === "insufficient_break");
    expect(w).toHaveLength(2);
    expect(w[1]).toMatchObject({ requiredMinutes: 60, breakMinutes: 30 });
  });

  it("같은 직원 중복 배정", () => {
    const r = run([shift(MON, "09:00", "13:00", { brk: 30 }), shift(MON, "12:00", "15:00")]);
    expect(r.warnings.some((w) => w.code === "overlapping_entries")).toBe(true);
  });

  it("주 52시간 초과", () => {
    const e = [0, 1, 2, 3, 4, 5].map((i) => shift(D(i), "08:00", "18:00", { brk: 60 })); // 54h
    expect(run(e).warnings.some((w) => w.code === "weekly_max_exceeded")).toBe(true);
  });

  it("잘못된 근무는 계산에서 빼고 경고", () => {
    const r = run([shift(MON, "18:00", "09:00"), shift(MON, "09:00", "10:00", { brk: 60 })]);
    expect(r.totals.workMinutes).toBe(0);
    expect(r.warnings.filter((w) => w.code === "invalid_entry")).toHaveLength(2);
  });
});

describe("공제", () => {
  it("3.3% 원천징수: 소득세·지방세 10원 미만 절사", () => {
    expect(computeDeductions(1_000_000, "withholding33")).toEqual([
      { type: "income_tax", amount: 30000 },
      { type: "local_income_tax", amount: 3000 },
    ]);
    expect(computeDeductions(123_456, "withholding33").map((d) => d.amount)).toEqual([3700, 370]);
    expect(computeDeductions(123_456, "none")).toEqual([]);
  });

  it("직원별 공제 설정이 net 에 반영", () => {
    const e = [0, 1, 2, 3, 4].map((i) => shift(D(i), "10:00", "14:00"));
    const r = run(e, { settings: { ...settings5, deductions: { m1: "withholding33" } } });
    // 기본 206,400 + 주휴 41,280 = 247,680 → 소득세 7,430 지방세 740
    expect(r.totals.gross).toBe(247680);
    expect(r.totals.deductions).toBe(8170);
    expect(r.totals.net).toBe(239510);
  });
});

describe("매장 합계", () => {
  it("직원별 합계와 일별 합계를 모은다", () => {
    const report = calculatePayroll({
      entries: [shift(MON, "09:00", "13:00", { brk: 30 }), shift(MON, "13:00", "17:00", { brk: 30, member: "m2" })],
      wages: [...wages, { memberId: "m2", hourlyWage: 12000, effectiveFrom: "2026-01-01", effectiveTo: null }],
      ruleSets: KR_RULE_SETS,
      settings: settings5,
      period: { from: MON, to: D(6) },
    });
    expect(report.members.map((m) => m.memberId)).toEqual(["m1", "m2"]);
    expect(report.totals.basePay).toBe(36120 + 42000);
    expect(report.daily[MON]).toEqual({ workMinutes: 420, amount: 78120 });
  });

  it("편집 전/후 차액", () => {
    const before = run([shift(MON, "09:00", "13:00", { brk: 30 })]).totals;
    const after = run([shift(MON, "09:00", "14:00", { brk: 30 })]).totals;
    expect(diffTotals(before, after).basePay).toBe(W);
  });

  it("계산 근거 줄 = 시간 × 시급 × 배율", () => {
    const r = run([shift(MON, "18:00", "02:00", { endDate: D(1) })]);
    for (const l of r.breakdown) {
      expect(l.amount).toBe(Math.round((l.minutes * l.hourlyWage * l.ratePct) / 6000));
    }
    expect(r.breakdown.map((l) => l.ruleRef)).toEqual(["kr-2026#base", "kr-2026#night"]);
  });
});
