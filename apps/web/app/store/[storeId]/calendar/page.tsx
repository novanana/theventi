"use client";

import { useMemo, useState } from "react";
import { addDays, shiftWorkMinutes, storeWeekStart, todayInTz, type WeekStatus } from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import {
  addMonths,
  dayLabel,
  monthBounds,
  monthLabel,
  monthWeeks,
  shortDate,
  weekDates,
  type CalendarView,
} from "@/lib/calendar";
import { formatDateTime } from "@/lib/format";
import { useStore } from "@/components/store-context";
import { Badge, Button, ErrorText, Spinner } from "@/components/ui";
import { memberLookup, Segmented, type MemberInfo } from "@/components/calendar/common";
import { DayTimeline } from "@/components/calendar/day-timeline";
import { WeekGrid } from "@/components/calendar/week-grid";
import { MonthGrid } from "@/components/calendar/month-grid";
import { MyShifts } from "@/components/calendar/my-shifts";
import { SummaryBar } from "@/components/calendar/summary-bar";
import { ShiftSheet, type SheetTarget } from "@/components/calendar/shift-sheet";

export default function CalendarPage() {
  const { store, me, can } = useStore();
  const editable = can("schedule.edit");
  const today = todayInTz(new Date(), store.timezone);
  const [view, setView] = useState<CalendarView>(editable ? "day" : "mine");
  const [date, setDate] = useState(today);
  const [sheet, setSheet] = useState<SheetTarget | null>(null);

  const weekStart = storeWeekStart(store, date);
  const range = useMemo(() => {
    switch (view) {
      case "mine":
        return { shiftsFrom: today, shiftsTo: addDays(today, 13), payFrom: storeWeekStart(store, today), payTo: addDays(storeWeekStart(store, today), 6), label: "이번 주" };
      case "day":
        return { shiftsFrom: addDays(date, -1), shiftsTo: date, payFrom: date, payTo: date, label: date === today ? "오늘" : shortDate(date) };
      case "week":
        return { shiftsFrom: addDays(weekStart, -1), shiftsTo: addDays(weekStart, 6), payFrom: weekStart, payTo: addDays(weekStart, 6), label: "이번 주" };
      case "month": {
        const { first, last } = monthBounds(date);
        const weeks = monthWeeks(store, date);
        return { shiftsFrom: weeks[0], shiftsTo: addDays(weeks[weeks.length - 1], 6), payFrom: first, payTo: last, label: `${Number(first.slice(5, 7))}월` };
      }
    }
  }, [view, date, today, weekStart, store]);

  const members = useQuery((r) => r.listMembers(store.id, { includeInactive: true }), [store.id]);
  const shifts = useQuery((r) => r.listShifts(store.id, range.shiftsFrom, range.shiftsTo), [store.id, range.shiftsFrom, range.shiftsTo]);
  const payroll = useQuery((r) => r.getPlannedPayroll(store.id, range.payFrom, range.payTo), [store.id, range.payFrom, range.payTo]);
  const statuses = useQuery((r) => r.listWeekStatuses(store.id, range.shiftsFrom, range.shiftsTo), [store.id, range.shiftsFrom, range.shiftsTo]);

  const member = useMemo(() => memberLookup(members.data), [members.data]);
  // 내보낸 멤버도 받아서 지난 근무에 원래 이름·색을 보여 주고, 근무 추가 목록은 재직자만
  const current = (members.data ?? []).filter((m) => m.member.status === "active");
  const activeMembers: MemberInfo[] = current.map((m) => member(m.member.id));
  const statusOf = (w: string): WeekStatus | undefined => statuses.data?.find((s) => s.weekStartDate === w);
  const draftWeeks = new Set((statuses.data ?? []).filter((s) => s.status === "draft").map((s) => s.weekStartDate));

  const all = shifts.data ?? [];
  const inPay = all.filter((s) => s.businessDate >= range.payFrom && s.businessDate <= range.payTo);
  const workMinutes = (view === "mine" ? inPay.filter((s) => s.memberId === me.id) : inPay).reduce((a, s) => a + shiftWorkMinutes(s), 0);

  const move = (dir: -1 | 1) => {
    if (view === "day") setDate(addDays(date, dir));
    else if (view === "week") setDate(addDays(date, dir * 7));
    else if (view === "month") setDate(addMonths(date, dir));
  };

  const navLabel =
    view === "day"
      ? dayLabel(date)
      : view === "week"
        ? `${shortDate(weekStart)} – ${shortDate(addDays(weekStart, 6))}`
        : view === "month"
          ? monthLabel(date)
          : "다가오는 2주";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented<CalendarView>
          value={view}
          onChange={setView}
          options={[
            { value: "mine", label: "내 근무" },
            { value: "day", label: "일" },
            { value: "week", label: "주" },
            { value: "month", label: "월" },
          ]}
        />
        {view !== "mine" && (
          <div className="flex items-center gap-2">
            {/* 오늘로 돌아가기: 자리를 고정해 날짜 줄이 흔들리지 않게 */}
            <Button size="sm" variant="secondary" onClick={() => setDate(today)} disabled={date === today} aria-label="오늘로 이동">
              오늘
            </Button>
            {editable && (
              <Button size="sm" onClick={() => setSheet({ kind: "create", defaults: { businessDate: date } })}>
                + 근무
              </Button>
            )}
          </div>
        )}
      </div>

      {view !== "mine" && (
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => move(-1)} aria-label="이전">
            ‹
          </Button>
          <h1 className="min-w-0 flex-1 text-center text-base font-bold">{navLabel}</h1>
          <Button size="sm" variant="ghost" onClick={() => move(1)} aria-label="다음">
            ›
          </Button>
        </div>
      )}

      {(view === "day" || view === "week") && (
        <WeekToolbar weekStart={weekStart} status={statusOf(weekStart)} />
      )}

      <SummaryBar
        label={range.label}
        payroll={payroll.data}
        workMinutes={workMinutes}
        dayAmount={view === "day" ? (payroll.data?.daily?.[date]?.amount ?? (payroll.data?.daily ? 0 : null)) : undefined}
        member={member}
        myMemberId={me.id}
      />

      {shifts.loading || members.loading ? (
        <Spinner />
      ) : view === "mine" ? (
        <MyShifts shifts={all} myMemberId={me.id} member={member} onOpen={setSheet} />
      ) : view === "day" ? (
        <DayTimeline
          date={date}
          shifts={all}
          member={member}
          myMemberId={me.id}
          draft={draftWeeks.has(weekStart)}
          onOpen={setSheet}
        />
      ) : view === "week" ? (
        <WeekGrid
          dates={weekDates(store, date)}
          shifts={all}
          member={member}
          daily={payroll.data?.daily ?? null}
          draft={draftWeeks.has(weekStart)}
          onOpen={setSheet}
          onPickDay={(d) => {
            setDate(d);
            setView("day");
          }}
        />
      ) : (
        <MonthGrid
          month={date.slice(0, 7)}
          weeks={monthWeeks(store, date)}
          shifts={all}
          member={member}
          daily={payroll.data?.daily ?? null}
          draftWeeks={draftWeeks}
          onPickDay={(d) => {
            setDate(d);
            setView("day");
          }}
        />
      )}

      {editable && view !== "mine" && (
        <p className="px-1 text-[12px] text-muted">
          달력에는 그날 근무가 있는 사람만 보여요. 근무는 &lsquo;+ 근무&rsquo;로 추가하고, 빈 칸을 누르면 그 시간에 바로 추가할 수 있어요. 점선 테두리는 아직 게시하지 않은 초안이에요.
        </p>
      )}

      {sheet && <ShiftSheet target={sheet} members={activeMembers} member={member} onClose={() => setSheet(null)} />}
    </div>
  );
}

/** 주 단위 상태 · 게시 · 지난주 복사 (SCH-04, SCH-05) */
function WeekToolbar({ weekStart, status }: { weekStart: string; status: WeekStatus | undefined }) {
  const { store, can } = useStore();
  const editable = can("schedule.edit");
  const prevWeek = addDays(weekStart, -7);
  const prev = useQuery((r) => r.listWeekStatuses(store.id, prevWeek, prevWeek), [store.id, prevWeek]);
  const publish = useMutation((r) => r.publishWeek(store.id, weekStart));
  const copy = useMutation((r, replace: boolean) => r.copyWeek(store.id, prevWeek, weekStart, { replace }));

  if (!status) return null;
  const prevCount = prev.data?.[0]?.shiftCount ?? 0;

  const onCopy = async () => {
    const replace = status.shiftCount > 0;
    if (replace && !confirm(`이번 주 근무 ${status.shiftCount}건을 지우고 지난주 근무 ${prevCount}건으로 바꿀까요?`)) return;
    await copy.run(replace);
  };

  return (
    <div className="flex flex-wrap items-center gap-2 px-1">
      <span className="text-sm font-semibold">
        {shortDate(weekStart)} 주
      </span>
      {status.status === "published" ? (
        <Badge tone="ok">게시됨</Badge>
      ) : status.status === "draft" ? (
        <Badge tone="warn">초안 · 직원에게 안 보임</Badge>
      ) : (
        <Badge>근무 없음</Badge>
      )}
      {status.status === "published" && status.publishedAt && (
        <span className="text-xs text-muted">{formatDateTime(status.publishedAt)}</span>
      )}
      {editable && (
        <span className="ml-auto flex gap-1">
          {prevCount > 0 && (
            <Button size="sm" variant="secondary" onClick={onCopy} disabled={copy.pending}>
              지난주 복사
            </Button>
          )}
          {status.status === "draft" && (
            <Button size="sm" onClick={() => publish.run()} disabled={publish.pending}>
              게시하기
            </Button>
          )}
        </span>
      )}
      <div className="w-full">
        <ErrorText>{publish.error ?? copy.error}</ErrorText>
      </div>
      {editable && status.status === "published" && (
        <p className="w-full text-[12px] text-muted">게시 후 변경도 바로 직원에게 보이고 변경 이력에 남아요.</p>
      )}
    </div>
  );
}
