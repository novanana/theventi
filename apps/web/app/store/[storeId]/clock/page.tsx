"use client";

import { useState } from "react";
import { addDays, isoToLocal, shiftSpan, todayInTz, type AttendanceEdit, type AttendanceRecord, type Shift } from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import { dayLabel, formatMinutes, timeLabel } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { Badge, Button, Card, EmptyState, ErrorText, SectionTitle, Spinner, cx } from "@/components/ui";
import { BottomSheet } from "@/components/calendar/common";
import { MonthBoard } from "@/components/attendance/month-board";
import { AttendanceEditForm, FLAG_LABEL, StatusBadge, recordMinutes, recordTimes, recordToEdit } from "@/components/attendance/attendance-ui";

type Sheet =
  | { kind: "new" }
  | { kind: "change"; shift: Shift }
  | { kind: "edit"; record: AttendanceRecord }
  | { kind: "correct"; record: AttendanceRecord };

/** 하루 한 줄: 근무(있으면)와 그 근무에 달린 기록(있으면) */
interface DayItem {
  key: string;
  date: string;
  shift: Shift | null;
  record: AttendanceRecord | null;
}

const shiftEdit = (s: Shift): AttendanceEdit => ({
  businessDate: s.businessDate,
  clockIn: s.startAt.slice(11),
  clockOut: s.endAt.slice(11),
  breakMinutes: s.breakMinutes,
});
const shiftRange = (s: Shift) => `${timeLabel(shiftSpan(s).start)}–${timeLabel(shiftSpan(s).end)}`;

/**
 * 근무 기록 (PRD 8.1 변경): 게시된 근무는 끝나면 스케줄대로 일한 것으로 확정된다.
 * 직원은 달라진 날만 고친다 — 시간 변동, 안 한 날(결근), 스케줄 외 근무.
 * 사장님·매니저는 월간 기록판으로 한 번에 확인한다.
 */
export default function WorkLogPage() {
  const { store, me, can } = useStore();
  const approver = can("attendance.approve");
  const today = todayInTz(new Date(), store.timezone);
  const from = addDays(today, -13);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  const records = useQuery((r) => r.listAttendance(store.id, from, today), [store.id, from, today]);
  const shifts = useQuery((r) => r.listShifts(store.id, from, today), [store.id, from, today]);
  // 최근 2주에 걸친 달 중 정산이 마감된 달 (그 날짜는 고칠 수 없다)
  const lockA = useQuery((r) => r.getSettlement(store.id, from.slice(0, 7)), [store.id, from]);
  const lockB = useQuery((r) => r.getSettlement(store.id, today.slice(0, 7)), [store.id, today]);
  const locked = (date: string) =>
    [lockA.data, lockB.data].some((x) => x?.period && x.from <= date && date <= x.to);

  if (records.loading || shifts.loading) return <Spinner />;

  const mine = (records.data ?? []).filter((r) => r.memberId === me.id);
  const myShifts = (shifts.data ?? []).filter((s) => s.memberId === me.id);
  const items: DayItem[] = [
    ...myShifts.map((s) => ({ key: s.id, date: s.businessDate, shift: s, record: mine.find((r) => r.shiftId === s.id) ?? null })),
    ...mine.filter((r) => !r.shiftId || !myShifts.some((s) => s.id === r.shiftId)).map((r) => ({ key: r.id, date: r.businessDate, shift: null, record: r })),
  ].sort((a, b) => b.date.localeCompare(a.date) || (b.shift?.startAt ?? b.record!.startAt).localeCompare(a.shift?.startAt ?? a.record!.startAt));
  // 사장님·매니저: 월간 기록판. 본인도 근무하면 아래에 내 기록
  const personal = !approver || items.length > 0;

  return (
    <div>
      {approver && <MonthBoard />}
      {personal && (
        <>
          <div className={cx("mb-2 flex items-center justify-between", approver && "mt-8")}>
            {approver ? <h2 className="text-lg font-bold">내 근무 기록</h2> : <h1 className="text-xl font-bold">근무 기록</h1>}
            <Button size="sm" variant="secondary" onClick={() => setSheet({ kind: "new" })}>
              + 스케줄 외 근무
            </Button>
          </div>
          <p className="mb-3 rounded-xl bg-surface-2 px-3.5 py-2.5 text-[13px] text-muted">
            스케줄대로 일했으면 <b className="text-text">아무것도 안 해도 돼요</b>. 끝나면 자동으로 확정돼요. 시간이 달랐거나 못 나온 날만 고쳐 주세요.
          </p>

          <SectionTitle>최근 2주</SectionTitle>
          {items.length === 0 ? (
            <EmptyState title="최근 근무가 없어요">달력에서 내 스케줄을 확인할 수 있어요.</EmptyState>
          ) : (
            <Card className="p-0">
              <ul className="divide-y divide-border">
                {items.map((it) => (
                  <DayRow key={it.key} item={it} onSheet={setSheet} locked={locked(it.date)} />
                ))}
              </ul>
            </Card>
          )}
          <p className="mt-2 px-1 text-[12px] text-muted">
            스케줄과 10분 넘게 다르게 고친 기록과 스케줄 외 근무는 사장님·매니저가 확인한 뒤 확정돼요. 확인 전에는 다시 고칠 수 있고, 확정된 기록은 정정
            요청으로 바꿔요. 앞으로의 근무를 쉬려면 요청함에서 휴무 요청을 해 주세요.
          </p>
        </>
      )}

      {sheet?.kind === "new" && (
        <EntrySheet title="스케줄 외 근무 추가" initial={{ businessDate: today, clockIn: "09:00", clockOut: "13:00", breakMinutes: 0 }} myShifts={myShifts} onClose={() => setSheet(null)} />
      )}
      {sheet?.kind === "change" && (
        <EntrySheet
          title={`${dayLabel(sheet.shift.businessDate)} 변동 입력`}
          initial={shiftEdit(sheet.shift)}
          myShifts={myShifts}
          absenceShift={sheet.shift}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "edit" && (
        <EntrySheet title="기록 수정" initial={recordToEdit(sheet.record)} myShifts={myShifts} record={sheet.record} onClose={() => setSheet(null)} />
      )}
      {sheet?.kind === "correct" && <CorrectionSheet record={sheet.record} onClose={() => setSheet(null)} />}
    </div>
  );
}

function DayRow({ item, onSheet, locked }: { item: DayItem; onSheet: (s: Sheet) => void; locked: boolean }) {
  const { store } = useStore();
  const { shift, record } = item;
  const nowLocal = isoToLocal(new Date().toISOString(), store.timezone);
  const ended = shift ? shift.endAt <= nowLocal : true;
  const absent = useMutation((r, id: string) => r.reportAbsence(id));
  const undo = useMutation((r, id: string) => r.deleteAttendance(id));

  let status: React.ReactNode;
  let detail: React.ReactNode = null;
  let actions: React.ReactNode = null;
  if (!record) {
    status = ended ? <Badge tone="ok">스케줄대로 확정</Badge> : <Badge>{shift!.startAt <= nowLocal ? "근무 중" : "오늘 예정"}</Badge>;
    actions = ended ? (
      <Button size="sm" variant="ghost" onClick={() => onSheet({ kind: "change", shift: shift! })}>
        변동 입력
      </Button>
    ) : (
      <Button
        size="sm"
        variant="ghost"
        disabled={absent.pending}
        onClick={() => confirm(`${dayLabel(item.date)} 근무를 안 한 것으로 기록할까요? 이날 근무시간은 0이 돼요.`) && absent.run(shift!.id)}
      >
        안 했어요
      </Button>
    );
  } else if (record.absent) {
    status = <Badge tone="warn">결근</Badge>;
    actions = (
      <Button size="sm" variant="ghost" disabled={undo.pending} onClick={() => undo.run(record.id)}>
        되돌리기
      </Button>
    );
  } else {
    status = <StatusBadge record={record} />;
    const flags = record.flags.filter((f) => f !== "no_shift");
    detail = (
      <p className="text-[15px] tabular-nums">
        <span className="text-muted">실제 </span>
        {recordTimes(record)}
        <span className="text-muted">
          {" "}
          · {formatMinutes(recordMinutes(record))}
          {flags.length > 0 && ` · ${flags.map((f) => FLAG_LABEL[f]).join(", ")}`}
        </span>
      </p>
    );
    actions =
      record.status === "pending" ? (
        <Button size="sm" variant="ghost" onClick={() => onSheet({ kind: "edit", record })}>
          수정
        </Button>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => onSheet({ kind: "correct", record })}>
          정정 요청
        </Button>
      );
  }

  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold">{dayLabel(item.date)}</span>
            {status}
          </div>
          <p className={cx("text-[13px] text-muted tabular-nums", record && !record.absent && shift && "line-through decoration-muted/60")}>
            {shift ? `스케줄 ${shiftRange(shift)}${shift.breakMinutes ? ` (휴게 ${shift.breakMinutes}분)` : ""}` : "스케줄 외 근무"}
          </p>
          {detail}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">{locked ? <span className="text-[12px] text-muted">🔒 정산 마감</span> : actions}</div>
      </div>
      <ErrorText>{absent.error ?? undo.error}</ErrorText>
    </li>
  );
}

function EntrySheet({
  title,
  initial,
  myShifts,
  record,
  absenceShift,
  onClose,
}: {
  title: string;
  initial: AttendanceEdit;
  myShifts: Shift[];
  record?: AttendanceRecord;
  /** 주면 "이날 안 했어요" 버튼을 함께 보여 준다 */
  absenceShift?: Shift;
  onClose: () => void;
}) {
  const { store } = useStore();
  const absent = useMutation((r, id: string) => r.reportAbsence(id));
  const save = useMutation((r, edit: AttendanceEdit) => (record ? r.updateAttendance(record.id, edit) : r.submitAttendance(store.id, edit)));
  const remove = useMutation(async (r) => {
    if (record) await r.deleteAttendance(record.id);
    return true;
  });
  return (
    <BottomSheet title={title} onClose={onClose}>
      {absenceShift && <p className="mb-3 text-sm font-semibold">실제로 일한 시간</p>}
      <AttendanceEditForm
        initial={initial}
        submitLabel={record ? "저장" : "기록하기"}
        pending={save.pending}
        error={save.error ?? remove.error}
        hint={(form) => {
          const s = myShifts.filter((x) => x.businessDate === form.businessDate);
          return (
            <p className="-mt-2 text-sm text-muted">
              {s.length
                ? `이날 스케줄: ${s.map((x) => `${shiftRange(x)} (휴게 ${x.breakMinutes}분)`).join(", ")} · 10분 넘게 다르면 확인 후 확정돼요`
                : "이날 스케줄이 없어요 — 사장님·매니저 확인 후 확정돼요"}
            </p>
          );
        }}
        onSubmit={async (edit) => {
          if (await save.run(edit)) onClose();
        }}
      />
      {absenceShift && (
        <div className="mt-4 border-t border-border pt-4">
          <Button
            variant="secondary"
            className="w-full"
            disabled={absent.pending}
            onClick={async () => {
              if (confirm("이날 근무를 안 한 것으로 기록할까요? 근무시간은 0이 돼요.") && (await absent.run(absenceShift.id))) onClose();
            }}
          >
            이날 안 했어요 (결근)
          </Button>
          <ErrorText>{absent.error}</ErrorText>
        </div>
      )}
      {record && (
        <Button
          variant="danger"
          className="mt-2 w-full"
          onClick={async () => {
            if (confirm("이 기록을 지울까요? 스케줄이 있는 날이면 스케줄대로 확정돼요.") && (await remove.run())) onClose();
          }}
        >
          기록 삭제
        </Button>
      )}
    </BottomSheet>
  );
}

function CorrectionSheet({ record, onClose }: { record: AttendanceRecord; onClose: () => void }) {
  const { store } = useStore();
  const create = useMutation((r, edit: AttendanceEdit, reason: string) =>
    r.createRequest(store.id, { type: "correction", attendanceId: record.id, correction: edit, reason }),
  );
  return (
    <BottomSheet title="기록 정정 요청" onClose={onClose}>
      <p className="mb-4 text-sm text-muted">
        확정된 기록: {dayLabel(record.businessDate)} {recordTimes(record)}. 사장님·매니저가 승인하면 바뀌어요.
      </p>
      <AttendanceEditForm
        initial={recordToEdit(record)}
        submitLabel="요청 보내기"
        reasonLabel="사유 (필수)"
        pending={create.pending}
        error={create.error}
        onSubmit={async (edit, reason) => {
          if (await create.run(edit, reason)) onClose();
        }}
      />
    </BottomSheet>
  );
}
