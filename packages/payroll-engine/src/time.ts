import type { ISODate, LocalDateTime } from "./types";

/**
 * 현지 벽시계 시각을 "기준점부터의 분"으로 바꾼다.
 * Date.UTC 를 달력 계산기로만 쓰므로 실행 환경의 타임존과 무관하다.
 */
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseLocal(value: LocalDateTime): number | null {
  const m = LOCAL_RE.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi) / 60000;
}

export function parseDate(value: ISODate): number | null {
  const m = DATE_RE.exec(value);
  if (!m) return null;
  const [, y, mo, d] = m.map(Number);
  return Date.UTC(y, mo - 1, d) / 86400000;
}

export function dayNumberToDate(day: number): ISODate {
  return new Date(day * 86400000).toISOString().slice(0, 10);
}

export function addDays(date: ISODate, days: number): ISODate {
  return dayNumberToDate((parseDate(date) ?? 0) + days);
}

/** 0=일 ~ 6=토 */
export function weekday(date: ISODate): number {
  return new Date((parseDate(date) ?? 0) * 86400000).getUTCDay();
}

/** date 가 속한 주의 시작일 */
export function weekStartOf(date: ISODate, weekStart: number): ISODate {
  const offset = (weekday(date) - weekStart + 7) % 7;
  return addDays(date, -offset);
}

/** 그날 0시부터 몇 분째인지 */
export function minuteOfDay(absMinute: number): number {
  return ((absMinute % 1440) + 1440) % 1440;
}

export function isInWindow(minuteOfDayValue: number, start: number, end: number): boolean {
  // start > end 면 자정을 넘는 구간(22:00–06:00)
  return start <= end
    ? minuteOfDayValue >= start && minuteOfDayValue < end
    : minuteOfDayValue >= start || minuteOfDayValue < end;
}
