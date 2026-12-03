"use client";

import type { DailyTotal } from "@theventi/payroll-engine";
import { addDays, todayInTz, WEEKDAY_LABEL, type Shift } from "@theventi/shared";
import { compactWon, weekdayOf } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { cx } from "@/components/ui";
import type { MemberLookup } from "./common";

/** 월간 달력 (PRD 6.1): 날짜 칸에 근무자 이니셜 · 인원 · 일 인건비 */
export function MonthGrid({
  month,
  weeks,
  shifts,
  member,
  daily,
  draftWeeks,
  onPickDay,
}: {
  /** YYYY-MM */
  month: string;
  weeks: string[];
  shifts: Shift[];
  member: MemberLookup;
  daily: Record<string, DailyTotal> | null;
  draftWeeks: Set<string>;
  onPickDay: (date: string) => void;
}) {
  const { store } = useStore();
  const today = todayInTz(new Date(), store.timezone);
  const byDate = new Map<string, string[]>();
  for (const s of shifts) {
    const list = byDate.get(s.businessDate) ?? [];
    if (!list.includes(s.memberId)) list.push(s.memberId);
    byDate.set(s.businessDate, list);
  }
  const header = Array.from({ length: 7 }, (_, i) => (store.weekStart + i) % 7);

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface">
      <div className="grid grid-cols-7 border-b border-border text-center text-[11px] text-muted">
        {header.map((wd) => (
          <span key={wd} className={cx("py-1.5", wd === 0 && "text-danger", wd === 6 && "text-accent")}>
            {WEEKDAY_LABEL[wd]}
          </span>
        ))}
      </div>
      {weeks.map((w) => (
        <div key={w} className={cx("grid grid-cols-7 border-b border-border/70 last:border-b-0", draftWeeks.has(w) && "bg-surface-2/50")}>
          {Array.from({ length: 7 }, (_, i) => addDays(w, i)).map((d) => {
            const people = byDate.get(d) ?? [];
            const inMonth = d.startsWith(month);
            const wd = weekdayOf(d);
            return (
              <button
                key={d}
                onClick={() => onPickDay(d)}
                className={cx(
                  "flex min-h-[4.75rem] flex-col items-stretch gap-0.5 border-l border-border/50 p-1 text-left first:border-l-0 hover:bg-surface-2",
                  !inMonth && "opacity-40",
                )}
                aria-label={`${d} 일간 보기, ${people.length}명 근무`}
              >
                <span
                  className={cx(
                    "flex h-5 w-5 items-center justify-center self-start rounded-full text-[12px] font-semibold tabular-nums",
                    d === today && "bg-accent text-accent-fg",
                    d !== today && wd === 0 && "text-danger",
                    d !== today && wd === 6 && "text-accent",
                  )}
                >
                  {Number(d.slice(8))}
                </span>
                <span className="flex flex-wrap gap-0.5">
                  {people.slice(0, 3).map((id) => {
                    const m = member(id);
                    return (
                      <span
                        key={id}
                        className="flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold text-white"
                        style={{ background: m.color }}
                        title={m.name}
                      >
                        {m.name.slice(0, 1)}
                      </span>
                    );
                  })}
                  {people.length > 3 && <span className="text-[9.5px] text-muted">+{people.length - 3}</span>}
                </span>
                {people.length > 0 && <span className="mt-auto text-[10px] text-muted">{people.length}명</span>}
                {daily?.[d] && inMonth && <span className="text-[10px] font-medium tabular-nums">{compactWon(daily[d].amount)}</span>}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
