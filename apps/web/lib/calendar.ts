import { addDays, minutesToHhmm, storeWeekStart, WEEKDAY_LABEL, type Store } from "@theventi/shared";

export type CalendarView = "mine" | "day" | "week" | "month";

export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** 12월 7일 (월) */
export function dayLabel(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${m}월 ${d}일 (${WEEKDAY_LABEL[weekdayOf(date)]})`;
}

/** 12/7 */
export function shortDate(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${m}/${d}`;
}

export function monthLabel(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return `${y}년 ${m}월`;
}

/** 7시간 30분 */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}분`;
  return m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
}

/** 근무일 0시 기준 분 → 시각 표시 (다음 날이면 "익일") */
export function timeLabel(minutes: number): string {
  return `${minutes >= 1440 ? "익일 " : ""}${minutesToHhmm(minutes)}`;
}

/** 7.8만 (달력 칸처럼 좁은 곳용) */
export function compactWon(amount: number): string {
  if (amount >= 10000) {
    const man = amount / 10000;
    return `${man >= 100 ? Math.round(man) : Math.round(man * 10) / 10}만`;
  }
  return amount.toLocaleString("ko-KR");
}

export function weekDates(store: Pick<Store, "weekStart">, date: string): string[] {
  const start = storeWeekStart(store, date);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function monthBounds(date: string): { first: string; last: string } {
  const [y, m] = date.split("-").map(Number);
  const first = `${y}-${String(m).padStart(2, "0")}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first, last: `${y}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}` };
}

/** 월간 달력에 그릴 주 시작일들 (주 시작 요일 기준) */
export function monthWeeks(store: Pick<Store, "weekStart">, date: string): string[] {
  const { first, last } = monthBounds(date);
  const weeks: string[] = [];
  for (let w = storeWeekStart(store, first); w <= last; w = addDays(w, 7)) weeks.push(w);
  return weeks;
}

export function addMonths(date: string, n: number): string {
  const [y, m] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return t.toISOString().slice(0, 10);
}

/** 15분 단위 시각 선택지 */
export const TIME_OPTIONS: string[] = Array.from({ length: 96 }, (_, i) => minutesToHhmm(i * 15));

export const BREAK_OPTIONS = [0, 15, 30, 45, 60, 90, 120];

export const POSITION_SUGGESTIONS = ["홀", "주방", "바", "카운터", "마감"];
