import { addDaysLocal, weekStartOf, type WorkEntry } from "@theventi/payroll-engine";
import type { BusinessHoursPlan, DayHours, Shift, ShiftInput, Store } from "./schemas";

/** 스케줄 계산 공용 헬퍼 (화면·백엔드 공용) */

export function hhmmToMinutes(v: string): number {
  return Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
}

export function minutesToHhmm(m: number): string {
  const x = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
}

/** 입력(근무일 + HH:MM ~ HH:MM) → 저장용 현지 시각. 종료가 시작 이하이면 다음 날 */
export function shiftTimes(input: Pick<ShiftInput, "businessDate" | "start" | "end">): { startAt: string; endAt: string } {
  const overnight = hhmmToMinutes(input.end) <= hhmmToMinutes(input.start);
  return {
    startAt: `${input.businessDate}T${input.start}`,
    endAt: `${overnight ? addDaysLocal(input.businessDate, 1) : input.businessDate}T${input.end}`,
  };
}

/** 근무일 0시 기준 시작·종료 분 (자정 넘김이면 종료 > 1440) */
export function shiftSpan(shift: Pick<Shift, "businessDate" | "startAt" | "endAt">): { start: number; end: number } {
  const start = hhmmToMinutes(shift.startAt.slice(11));
  let end = hhmmToMinutes(shift.endAt.slice(11));
  if (shift.endAt.slice(0, 10) !== shift.businessDate) end += 1440;
  return { start, end };
}

export function shiftWorkMinutes(shift: Pick<Shift, "businessDate" | "startAt" | "endAt" | "breakMinutes">): number {
  const { start, end } = shiftSpan(shift);
  return end - start - shift.breakMinutes;
}

export function shiftToInput(shift: Shift): ShiftInput {
  return {
    memberId: shift.memberId,
    businessDate: shift.businessDate,
    start: shift.startAt.slice(11),
    end: shift.endAt.slice(11),
    breakMinutes: shift.breakMinutes,
    position: shift.position,
    note: shift.note,
    isHolidayWork: shift.isHolidayWork,
  };
}

/** 계산 엔진 입력으로 변환 */
export function shiftToEntry(shift: Shift): WorkEntry {
  return {
    id: shift.id,
    memberId: shift.memberId,
    businessDate: shift.businessDate,
    startAt: shift.startAt,
    endAt: shift.endAt,
    breakMinutes: shift.breakMinutes,
    isHolidayWork: shift.isHolidayWork,
  };
}

/** 매장 주 시작 요일 기준 그 주의 시작일 */
export function storeWeekStart(store: Pick<Store, "weekStart">, date: string): string {
  return weekStartOf(date, store.weekStart);
}

/** 그날 적용되는 요일별 영업시간 계획 (없으면 null → 기본 영업시간) */
export function hoursPlanOn(store: Pick<Store, "hoursPlans">, date: string): BusinessHoursPlan | null {
  let found: BusinessHoursPlan | null = null;
  for (const p of store.hoursPlans ?? []) if (p.from <= date && (!found || p.from > found.from)) found = p;
  return found;
}

/** 그날 영업시간. 휴무일이면 null */
export function businessHoursOn(store: Pick<Store, "businessHours" | "hoursPlans">, date: string): DayHours | null {
  const plan = hoursPlanOn(store, date);
  if (!plan) return store.businessHours;
  return plan.days[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? null;
}

/** 영업시간 (근무일 0시 기준 분). 마감이 오픈 이하면 다음 날 마감. date를 주면 그날 요일별 영업시간, 휴무일이면 null */
export function businessSpan(store: Pick<Store, "businessHours" | "hoursPlans">, date?: string): { open: number; close: number } | null {
  const h = date ? businessHoursOn(store, date) : store.businessHours;
  if (!h) return null;
  const open = hhmmToMinutes(h.open);
  let close = hhmmToMinutes(h.close);
  if (close <= open) close += 1440;
  return { open, close };
}

/**
 * 시간대별 근무 인원 (SCH-06). slotMinutes 단위로 [from, to) 구간을 나눠
 * 각 칸에 걸친 근무 수를 센다. 휴게 위치는 알 수 없으므로 근무 전체 구간 기준.
 */
export function headcountBySlot(
  shifts: Array<Pick<Shift, "businessDate" | "startAt" | "endAt">>,
  date: string,
  from: number,
  to: number,
  slotMinutes = 30,
): number[] {
  const slots: number[] = [];
  const spans = shifts.map((s) => {
    const sp = shiftSpan(s);
    // 전날 근무가 자정을 넘어 오늘로 이어지는 경우
    const offset = s.businessDate === date ? 0 : s.businessDate === addDaysLocal(date, -1) ? -1440 : null;
    return offset === null ? null : { start: sp.start + offset, end: sp.end + offset };
  });
  for (let t = from; t < to; t += slotMinutes) {
    const slotEnd = Math.min(t + slotMinutes, to);
    slots.push(spans.filter((sp) => sp && sp.start < slotEnd && sp.end > t).length);
  }
  return slots;
}
