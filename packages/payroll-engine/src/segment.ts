import { requiredBreakMinutes, ruleSetFor, wageFor } from "./rules";
import { addDays, isInWindow, minuteOfDay, parseDate, parseLocal, weekStartOf } from "./time";
import type { ISODate, LaborRuleSet, PayrollWarning, WageRate, WorkEntry } from "./types";

/** 검증을 통과하고 실제 근무 구간으로 펼친 근무 */
export interface NormalizedEntry {
  entry: WorkEntry;
  start: number;
  end: number;
  /** 휴게를 뺀 실근무 구간 [시작, 끝) (분) */
  workIntervals: Array<[number, number]>;
  workMinutes: number;
  rule: LaborRuleSet;
  /** 근무일에 유효한 시급. 없으면 null (금액 0 + 경고) */
  wage: number | null;
  weekStart: ISODate;
}

/** 근무 1건을 구간 유형별로 나눈 분 수 */
export interface SegmentMinutes {
  /** 전체 실근무 (= 기본급 대상) */
  base: number;
  night: number;
  overtime: number;
  /** 휴일근로 중 기준(8h) 이내 */
  holiday: number;
  /** 휴일근로 중 기준(8h) 초과 */
  holidayOver: number;
}

export interface SegmentedEntry extends NormalizedEntry {
  minutes: SegmentMinutes;
}

/**
 * 입력 검증 + 실근무 구간 계산.
 * 휴게 위치를 따로 받지 않으므로 근무 한가운데에 둔다 (예: 09–18시, 휴게 60분 → 13:00–14:00).
 */
export function normalizeEntries(
  entries: WorkEntry[],
  ruleSets: LaborRuleSet[],
  wages: WageRate[],
  weekStart: number,
  warnings: PayrollWarning[],
): NormalizedEntry[] {
  const out: NormalizedEntry[] = [];
  for (const entry of entries) {
    const date = entry.businessDate;
    const invalid = (message: string) => warnings.push({ code: "invalid_entry", entryId: entry.id, date, message });

    const start = parseLocal(entry.startAt);
    const end = parseLocal(entry.endAt);
    const day = parseDate(date);
    if (start === null || end === null || day === null) {
      invalid("날짜·시각 형식이 올바르지 않습니다");
      continue;
    }
    const duration = end - start;
    if (duration <= 0) {
      invalid("종료 시각이 시작 시각보다 늦어야 합니다");
      continue;
    }
    if (duration > 24 * 60) {
      invalid("한 근무는 24시간을 넘을 수 없습니다");
      continue;
    }
    // 귀속일은 시작일 당일(또는 자정 직후 시작한 야간조를 위해 전날)이어야 한다
    const startDay = Math.floor(start / 1440);
    if (startDay !== day && startDay !== day + 1) {
      invalid("근무 귀속일과 시작 시각이 맞지 않습니다");
      continue;
    }
    const brk = entry.breakMinutes;
    if (!Number.isInteger(brk) || brk < 0 || brk >= duration) {
      invalid("휴게시간이 올바르지 않습니다");
      continue;
    }

    const rule = ruleSetFor(ruleSets, date);
    if (!rule) {
      warnings.push({ code: "missing_rule_set", entryId: entry.id, date });
      continue;
    }
    const wage = wageFor(wages, entry.memberId, date);
    if (wage === null) warnings.push({ code: "missing_wage", entryId: entry.id, date });

    const workMinutes = duration - brk;
    const breakStart = start + Math.floor(workMinutes / 2);
    const workIntervals: Array<[number, number]> =
      brk === 0
        ? [[start, end]]
        : [
            [start, breakStart],
            [breakStart + brk, end],
          ];

    const required = requiredBreakMinutes(workMinutes);
    if (brk < required) {
      warnings.push({
        code: "insufficient_break",
        entryId: entry.id,
        date,
        workMinutes,
        breakMinutes: brk,
        requiredMinutes: required,
      });
    }

    out.push({
      entry,
      start,
      end,
      workIntervals: workIntervals.filter(([a, b]) => b > a),
      workMinutes,
      rule,
      wage,
      weekStart: weekStartOf(date, weekStart),
    });
  }
  return out;
}

/**
 * 한 직원의 근무를 시간순으로 1분씩 훑으며 일반/야간/연장/휴일 구간으로 분류한다.
 * - 야간: 규칙의 야간 구간(22–06시)에 속한 분
 * - 연장: 같은 귀속일 누적 8h 초과분, 또는 (일 연장이 아닌 분 기준) 주 누적 40h 초과분
 * - 휴일: 휴일근로는 연장 계산에서 빼고 따로 8h 이내/초과로 나눈다
 * 한 달 근무라도 수만 회 반복이라 미리보기 성능(200ms)에 충분하고, 경계 계산 실수가 없다.
 */
export function segmentMember(entries: NormalizedEntry[], warnings: PayrollWarning[]): SegmentedEntry[] {
  const sorted = [...entries].sort((a, b) => a.start - b.start || a.end - b.end);
  const dailyCount = new Map<ISODate, number>();
  const weeklyRegular = new Map<ISODate, number>();
  const holidayDaily = new Map<ISODate, number>();
  const weeklyTotal = new Map<ISODate, { minutes: number; max: number }>();

  let prev: NormalizedEntry | null = null;
  const result: SegmentedEntry[] = [];

  for (const n of sorted) {
    if (prev && n.start < prev.end) {
      warnings.push({
        code: "overlapping_entries",
        entryId: n.entry.id,
        date: n.entry.businessDate,
        otherEntryId: prev.entry.id,
      });
    }
    if (!prev || n.end > prev.end) prev = n;

    const { rule } = n;
    const date = n.entry.businessDate;
    const minutes: SegmentMinutes = { base: 0, night: 0, overtime: 0, holiday: 0, holidayOver: 0 };

    for (const [a, b] of n.workIntervals) {
      for (let m = a; m < b; m++) {
        minutes.base++;
        if (isInWindow(minuteOfDay(m), rule.nightStartMinute, rule.nightEndMinute)) minutes.night++;

        if (n.entry.isHolidayWork) {
          const h = (holidayDaily.get(date) ?? 0) + 1;
          holidayDaily.set(date, h);
          if (h > rule.holidayRegularMinutes) minutes.holidayOver++;
          else minutes.holiday++;
          continue;
        }

        const d = (dailyCount.get(date) ?? 0) + 1;
        dailyCount.set(date, d);
        if (d > rule.dailyRegularMinutes) {
          minutes.overtime++;
          continue;
        }
        const w = (weeklyRegular.get(n.weekStart) ?? 0) + 1;
        weeklyRegular.set(n.weekStart, w);
        if (w > rule.weeklyRegularMinutes) minutes.overtime++;
      }
    }

    const wt = weeklyTotal.get(n.weekStart) ?? { minutes: 0, max: rule.weeklyMaxMinutes };
    wt.minutes += minutes.base;
    weeklyTotal.set(n.weekStart, wt);

    result.push({ ...n, minutes });
  }

  for (const [weekStart, { minutes, max }] of weeklyTotal) {
    if (minutes > max) warnings.push({ code: "weekly_max_exceeded", weekStart, workMinutes: minutes, maxMinutes: max });
  }

  return result;
}

export function weekEndOf(weekStart: ISODate): ISODate {
  return addDays(weekStart, 6);
}
