"use client";

import type { DailyTotal } from "@theventi/payroll-engine";
import { businessSpan, minutesToHhmm, shiftSpan, todayInTz, WEEKDAY_LABEL, type Shift } from "@theventi/shared";
import { compactWon, timeLabel, weekdayOf } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { cx, memberTint } from "@/components/ui";
import type { MemberLookup } from "./common";
import type { SheetTarget } from "./shift-sheet";

const HOUR_PX = 36;

/** 겹치는 근무를 나란히 놓을 칸(lane) 배정 */
function assignLanes(items: Array<{ id: string; start: number; end: number }>) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const laneEnds: number[] = [];
  const lane = new Map<string, number>();
  for (const it of sorted) {
    let l = laneEnds.findIndex((e) => e <= it.start);
    if (l === -1) l = laneEnds.push(0) - 1;
    laneEnds[l] = it.end;
    lane.set(it.id, l);
  }
  return { lane, lanes: Math.max(1, laneEnds.length) };
}

/** 주간 그리드 (PRD 6.1): 열 = 요일, 행 = 시간. 근무는 직원 색 블록 + 이니셜 */
export function WeekGrid({
  dates,
  shifts,
  member,
  daily,
  draft,
  onOpen,
  onPickDay,
}: {
  dates: string[];
  shifts: Shift[];
  member: MemberLookup;
  daily: Record<string, DailyTotal> | null;
  draft: boolean;
  onOpen: (t: SheetTarget) => void;
  onPickDay: (date: string) => void;
}) {
  const { store, can } = useStore();
  const editable = can("schedule.edit");
  const today = todayInTz(new Date(), store.timezone);
  // 요일별 영업시간 (휴무일은 null). 축은 그 주 영업시간과 근무를 모두 덮도록
  const bizOf = new Map(dates.map((d) => [d, businessSpan(store, d)]));
  const spans = [...bizOf.values()].filter((b): b is { open: number; close: number } => !!b);
  const inWeek = shifts.filter((s) => dates.includes(s.businessDate));

  let axisStart = spans.length ? Math.min(...spans.map((b) => b.open)) : 9 * 60;
  let axisEnd = spans.length ? Math.max(...spans.map((b) => b.close)) : 18 * 60;
  for (const s of inWeek) {
    const sp = shiftSpan(s);
    axisStart = Math.min(axisStart, sp.start);
    axisEnd = Math.max(axisEnd, sp.end);
  }
  axisStart = Math.floor(axisStart / 60) * 60;
  axisEnd = Math.ceil(axisEnd / 60) * 60;
  const hours = Array.from({ length: (axisEnd - axisStart) / 60 }, (_, i) => axisStart + i * 60);
  const height = hours.length * HOUR_PX;
  const y = (m: number) => ((m - axisStart) / 60) * HOUR_PX;

  const createAt = (date: string, e: React.MouseEvent<HTMLDivElement>) => {
    if (!editable) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const minute = axisStart + Math.floor(((e.clientY - rect.top) / HOUR_PX) * 2) * 30;
    const start = Math.min(Math.max(minute, axisStart), axisEnd - 60);
    onOpen({
      kind: "create",
      defaults: { businessDate: date, start: minutesToHhmm(start), end: minutesToHhmm(Math.min(start + 240, axisEnd)) },
    });
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface">
      {/* 요일 헤더 */}
      <div className="grid grid-cols-[2rem_repeat(7,1fr)] border-b border-border">
        <div />
        {dates.map((d) => {
          const count = new Set(inWeek.filter((s) => s.businessDate === d).map((s) => s.memberId)).size;
          const wd = weekdayOf(d);
          return (
            <button
              key={d}
              onClick={() => onPickDay(d)}
              className="flex flex-col items-center py-1.5 text-center hover:bg-surface-2"
              aria-label={`${d} 일간 보기`}
            >
              <span className={cx("text-[11px]", wd === 0 ? "text-danger" : wd === 6 ? "text-accent" : "text-muted")}>
                {WEEKDAY_LABEL[wd]}
              </span>
              <span
                className={cx(
                  "flex h-6 w-6 items-center justify-center rounded-full text-[13px] font-bold tabular-nums",
                  d === today && "bg-accent text-accent-fg",
                )}
              >
                {Number(d.slice(8))}
              </span>
              <span className="text-[10px] text-muted">{count > 0 ? `${count}명` : bizOf.get(d) ? " " : "휴무"}</span>
              {daily && <span className="text-[10px] font-medium tabular-nums">{daily[d] ? compactWon(daily[d].amount) : " "}</span>}
            </button>
          );
        })}
      </div>

      {/* 본문 */}
      <div className="grid grid-cols-[2rem_repeat(7,1fr)]">
        <div className="relative" style={{ height }}>
          {hours.map((h) => (
            <span key={h} className="absolute right-1 -translate-y-1/2 text-[10px] tabular-nums text-muted" style={{ top: y(h) }}>
              {h === axisStart ? "" : String(Math.floor(h / 60) % 24).padStart(2, "0")}
            </span>
          ))}
        </div>
        {dates.map((d) => {
          const dayShifts = inWeek.filter((s) => s.businessDate === d);
          const items = dayShifts.map((s) => ({ id: s.id, ...shiftSpan(s) }));
          const { lane, lanes } = assignLanes(items);
          return (
            <div
              key={d}
              className={cx("relative border-l border-border/70", editable && "cursor-copy")}
              style={{ height }}
              onClick={(e) => createAt(d, e)}
            >
              {/* 영업시간 밖은 옅게 (휴무일은 전체) */}
              {(() => {
                const b = bizOf.get(d);
                if (!b) return <span className="absolute inset-0 bg-surface-2/70" aria-hidden />;
                return (
                  <>
                    {b.open > axisStart && <span className="absolute inset-x-0 top-0 bg-surface-2/70" style={{ height: y(b.open) }} aria-hidden />}
                    {b.close < axisEnd && <span className="absolute inset-x-0 bottom-0 bg-surface-2/70" style={{ top: y(b.close) }} aria-hidden />}
                  </>
                );
              })()}
              {hours.map((h) => (
                <span key={h} className="absolute inset-x-0 h-px bg-border/50" style={{ top: y(h) }} />
              ))}
              {dayShifts.map((s) => {
                const sp = shiftSpan(s);
                const m = member(s.memberId);
                const l = lane.get(s.id)!;
                return (
                  <button
                    key={s.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpen({ kind: "edit", shift: s });
                    }}
                    className={cx(
                      "absolute overflow-hidden rounded-md px-0.5 pt-0.5 text-center text-[10px] font-bold leading-tight",
                      draft && "outline-1 outline-dashed outline-offset-[-2px] outline-current/60",
                    )}
                    style={{
                      top: y(sp.start) + 1,
                      height: Math.max(14, y(sp.end) - y(sp.start) - 2),
                      left: `calc(${(l / lanes) * 100}% + 1px)`,
                      width: `calc(${100 / lanes}% - 2px)`,
                      ...memberTint(m.color),
                    }}
                    title={`${m.name} ${timeLabel(sp.start)}–${timeLabel(sp.end)}`}
                  >
                    <span className="block">{m.name.slice(0, 1)}</span>
                    {lanes <= 2 && <span className="block font-normal opacity-90">{minutesToHhmm(sp.start).replace(/:00$/, "")}</span>}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
