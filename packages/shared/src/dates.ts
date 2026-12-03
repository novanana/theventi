import { KR_RULE_SETS, ruleSetFor } from "@theventi/payroll-engine";
import { DEFAULT_TIMEZONE } from "./constants";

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

/** 해당 날짜에 적용되는 최저시급 (계산 엔진의 노동 규칙 데이터 기준) */
export function minWageFor(date: string): number | null {
  return ruleSetFor(KR_RULE_SETS, date)?.minWage ?? null;
}

export function formatWon(amount: number): string {
  return `${amount.toLocaleString("ko-KR")}원`;
}
