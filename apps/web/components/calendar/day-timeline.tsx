"use client";

import { businessSpan, headcountBySlot, minutesToHhmm, shiftSpan, type Shift } from "@theventi/shared";
import { formatMinutes, timeLabel } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { NameTag, cx, memberTint } from "@/components/ui";
import type { MemberLookup } from "./common";
import type { SheetTarget } from "./shift-sheet";

const SLOT = 30;

/** 일간 타임라인 (PRD 6.1): 가로 = 시간, 세로 = 직원, 아래 시간대별 인원 히트맵 */
export function DayTimeline({
  date,
  shifts,
  member,
  myMemberId,
  draft,
  onOpen,
}: {
  date: string;
  shifts: Shift[];
  member: MemberLookup;
  myMemberId: string;
  draft: boolean;
  onOpen: (t: SheetTarget) => void;
}) {
  const { store, can } = useStore();
  const editable = can("schedule.edit");
  const today = shifts.filter((s) => s.businessDate === date);
  // 그날 요일별 영업시간 (휴무일이면 null)
  const biz = businessSpan(store, date);

  let axisStart = biz?.open ?? (today.length ? Infinity : 9 * 60);
  let axisEnd = biz?.close ?? (today.length ? -Infinity : 18 * 60);
  for (const s of today) {
    const sp = shiftSpan(s);
    axisStart = Math.min(axisStart, sp.start);
    axisEnd = Math.max(axisEnd, sp.end);
  }
  axisStart = Math.floor(axisStart / 60) * 60;
  axisEnd = Math.ceil(axisEnd / 60) * 60;
  const len = axisEnd - axisStart;
  const pct = (m: number) => `${((m - axisStart) / len) * 100}%`;
  const hours = Array.from({ length: len / 60 + 1 }, (_, i) => axisStart + i * 60);
  const labelEvery = len / 60 > 14 ? 2 : 1;

  // 행: 그날 근무가 있는 직원(시작 순) → 편집자는 나머지 직원도 표시해 빈 칸을 눌러 추가
  const firstStart = new Map<string, number>();
  for (const s of today) {
    const st = shiftSpan(s).start;
    firstStart.set(s.memberId, Math.min(firstStart.get(s.memberId) ?? Infinity, st));
  }
  const working = [...firstStart.keys()].sort((a, b) => firstStart.get(a)! - firstStart.get(b)!);
  // 그날 근무가 있는 사람만 (근무가 없는 멤버는 줄을 만들지 않는다. 추가는 '+ 근무'로)
  const rows = working.map((id) => member(id));

  const heat = headcountBySlot(shifts, date, axisStart, axisEnd, SLOT);
  const maxHeat = Math.max(1, ...heat);
  const gapSlots = heat.filter((c, i) => {
    const t = axisStart + i * SLOT;
    return !!biz && c === 0 && t >= biz.open && t < biz.close;
  }).length;

  const createAt = (memberId: string, e: React.MouseEvent<HTMLDivElement>) => {
    if (!editable) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const startMin = Math.min(axisEnd - 60, Math.max(axisStart, axisStart + Math.floor((ratio * len) / 30) * 30));
    onOpen({
      kind: "create",
      defaults: {
        memberId,
        businessDate: date,
        start: minutesToHhmm(startMin),
        end: minutesToHhmm(Math.min(startMin + 240, axisEnd)),
      },
    });
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface">
      {/* 시간 눈금 */}
      <div className="grid grid-cols-[5.75rem_1fr] border-b border-border text-[10.5px] text-muted">
        <div />
        <div className="relative h-6">
          {hours.map((h, i) =>
            i > 0 && i % labelEvery === 0 && i < hours.length - 1 ? (
              <span key={h} className="absolute top-1 -translate-x-1/2 tabular-nums" style={{ left: pct(h) }}>
                {String(Math.floor(h / 60) % 24).padStart(2, "0")}
              </span>
            ) : null,
          )}
        </div>
      </div>

      {rows.length === 0 && <p className="px-4 py-10 text-center text-sm text-muted">이날은 근무가 없어요</p>}

      {rows.map((m) => {
        const mine = today.filter((s) => s.memberId === m.id);
        return (
          <div
            key={m.id}
            className={cx("grid grid-cols-[5.75rem_1fr] border-b border-border/70", m.id === myMemberId && "bg-accent-soft/40")}
          >
            <div className="flex min-w-0 items-center px-1.5 py-2">
              <NameTag name={m.name} color={m.color} size="sm" />
            </div>
            <div
              className={cx("relative h-12", editable && "cursor-copy")}
              onClick={(e) => createAt(m.id, e)}
              aria-label={editable ? `${m.name} 근무 추가` : undefined}
            >
              {hours.map((h) => (
                <span key={h} className="absolute inset-y-0 w-px bg-border/50" style={{ left: pct(h) }} />
              ))}
              {mine.map((s) => {
                const sp = shiftSpan(s);
                return (
                  <button
                    key={s.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpen({ kind: "edit", shift: s });
                    }}
                    className={cx(
                      "absolute inset-y-1.5 overflow-hidden rounded-lg px-1.5 text-left text-[11px] font-semibold leading-tight shadow-sm",
                      draft && "outline-2 outline-dashed outline-offset-[-2px] outline-current/50",
                    )}
                    style={{ left: pct(sp.start), width: `calc(${pct(sp.end)} - ${pct(sp.start)})`, ...memberTint(m.color) }}
                    title={`${m.name} ${timeLabel(sp.start)}–${timeLabel(sp.end)}`}
                  >
                    <span className="block truncate pt-1">
                      {minutesToHhmm(sp.start)}–{minutesToHhmm(sp.end)}
                    </span>
                    <span className="block truncate font-normal opacity-90">
                      {[s.position, s.isHolidayWork ? "휴일" : null].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      {/* 시간대별 인원 히트맵 (SCH-06) */}
      <div className="grid grid-cols-[5.75rem_1fr] items-center">
        <div className="px-2 py-2 text-[12px] font-semibold text-muted">인원</div>
        <div className="flex h-7 gap-px py-1 pr-px">
          {heat.map((c, i) => {
            const t = axisStart + i * SLOT;
            const inBiz = !!biz && t >= biz.open && t < biz.close;
            return (
              <span
                key={t}
                className={cx(
                  "flex flex-1 items-center justify-center rounded-[3px] text-[9px] font-bold tabular-nums",
                  c === 0 ? (inBiz ? "bg-danger/25 text-danger" : "bg-surface-2") : "text-text",
                )}
                style={c > 0 ? { background: `color-mix(in srgb, var(--accent) ${18 + (47 * c) / maxHeat}%, var(--surface))` } : undefined}
                title={`${minutesToHhmm(t)}–${minutesToHhmm(t + SLOT)} ${c}명`}
              >
                {c > 0 && heat.length <= 32 ? c : ""}
              </span>
            );
          })}
        </div>
      </div>
      {!biz && <p className="border-t border-border px-3 py-2 text-[12.5px] text-muted">이날은 영업 휴무일이에요.</p>}
      {gapSlots > 0 && (
        <p className="border-t border-border px-3 py-2 text-[12.5px] text-danger">
          영업시간 중 근무자가 없는 시간 {formatMinutes(gapSlots * SLOT)}
        </p>
      )}
    </div>
  );
}
