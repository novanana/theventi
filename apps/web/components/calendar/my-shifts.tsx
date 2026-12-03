"use client";

import { shiftSpan, shiftWorkMinutes, type Shift } from "@theventi/shared";
import { dayLabel, formatMinutes, timeLabel } from "@/lib/calendar";
import { Avatar, Card, EmptyState } from "@/components/ui";
import type { MemberLookup } from "./common";
import type { SheetTarget } from "./shift-sheet";

/** 내 근무 (US-03): 앞으로의 내 근무 + 같은 날 겹쳐 일하는 사람 */
export function MyShifts({
  shifts,
  myMemberId,
  member,
  onOpen,
}: {
  shifts: Shift[];
  myMemberId: string;
  member: MemberLookup;
  onOpen: (t: SheetTarget) => void;
}) {
  const mine = shifts.filter((s) => s.memberId === myMemberId);
  if (mine.length === 0) {
    return <EmptyState title="예정된 근무가 없어요">게시된 스케줄이 생기면 여기에 보여요.</EmptyState>;
  }
  return (
    <ul className="space-y-2">
      {mine.map((s) => {
        const sp = shiftSpan(s);
        const coworkers = shifts.filter((o) => {
          if (o.memberId === myMemberId || o.businessDate !== s.businessDate) return false;
          const osp = shiftSpan(o);
          return osp.start < sp.end && osp.end > sp.start;
        });
        return (
          <li key={s.id}>
            <Card className="p-0">
              <button className="w-full p-4 text-left" onClick={() => onOpen({ kind: "edit", shift: s })}>
                <div className="flex items-baseline justify-between gap-2">
                  <p className="font-semibold">{dayLabel(s.businessDate)}</p>
                  <p className="text-sm text-muted">{formatMinutes(shiftWorkMinutes(s))}</p>
                </div>
                <p className="mt-0.5 text-lg font-bold tabular-nums">
                  {timeLabel(sp.start)} – {timeLabel(sp.end)}
                </p>
                <p className="text-sm text-muted">
                  {[s.position, s.breakMinutes ? `휴게 ${s.breakMinutes}분` : null, s.isHolidayWork ? "휴일근로" : null]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {coworkers.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1.5 border-t border-border pt-3">
                    <span className="text-xs text-muted">같이 일해요</span>
                    {coworkers.map((o) => {
                      const m = member(o.memberId);
                      const osp = shiftSpan(o);
                      return (
                        <span key={o.id} className="flex items-center gap-1 text-[13px]">
                          <Avatar name={m.name} color={m.color} size={18} />
                          {m.name}
                          <span className="text-muted tabular-nums">
                            {timeLabel(osp.start)}–{timeLabel(osp.end)}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                )}
              </button>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}
