import { DEFAULT_TIMEZONE, MIN_WAGE_BY_YEAR } from "./constants";

/** 매장 타임존 기준 오늘 날짜 (YYYY-MM-DD) */
export function todayInTz(now: Date = new Date(), timeZone: string = DEFAULT_TIMEZONE): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** YYYY-MM-DD 에 일수 더하기 */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/** 해당 날짜에 적용되는 최저시급 (없으면 가장 가까운 과거 연도) */
export function minWageFor(date: string): number | null {
  const year = Number(date.slice(0, 4));
  const years = Object.keys(MIN_WAGE_BY_YEAR)
    .map(Number)
    .filter((y) => y <= year)
    .sort((a, b) => b - a);
  return years.length ? MIN_WAGE_BY_YEAR[years[0]] : null;
}

export function formatWon(amount: number): string {
  return `${amount.toLocaleString("ko-KR")}원`;
}
