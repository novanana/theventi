"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { addDays, isoToLocal, shiftSpan, todayInTz, type AttendanceEdit, type AttendanceRecord, type Shift } from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import { dayLabel, formatMinutes, shortDate, timeLabel } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { Avatar, Button, Card, EmptyState, ErrorText, SectionTitle, Spinner, buttonClass } from "@/components/ui";
import { BottomSheet, memberLookup, type MemberLookup } from "@/components/calendar/common";
import {
  AttendanceEditForm,
  FLAG_LABEL,
  StatusBadge,
  recordMinutes,
  recordTimes,
  recordToEdit,
} from "@/components/attendance/attendance-ui";

type Sheet =
  | { kind: "new" }
  | { kind: "edit"; record: AttendanceRecord }
  | { kind: "correct"; record: AttendanceRecord }
  | { kind: "approve-edit"; record: AttendanceRecord };

/**
 * 근무 기록 (PRD 8.1 변경): 직원이 실제 근무시간을 직접 입력한다.
 * 스케줄과 ±10분 이내면 자동 확정, 아니면 사장님·매니저 확인 후 확정.
 */
export default function WorkLogPage() {
  const { store, me, can } = useStore();
  const approver = can("attendance.approve");
  const today = todayInTz(new Date(), store.timezone);
  const from = addDays(today, -13);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  const records = useQuery((r) => r.listAttendance(store.id, addDays(today, -35), today), [store.id, today]);
  const shifts = useQuery((r) => r.listShifts(store.id, addDays(today, -35), today), [store.id, today]);
  const members = useQuery((r) => r.listMembers(store.id), [store.id]);
  const member = useMemo(() => memberLookup(members.data), [members.data]);

  const all = records.data ?? [];
  const mine = all.filter((r) => r.memberId === me.id);
  const myShifts = (shifts.data ?? []).filter((s) => s.memberId === me.id);
  const shiftOf = (r: AttendanceRecord) => (shifts.data ?? []).find((s) => s.id === r.shiftId) ?? null;
  // 끝났는데 아직 기록을 안 적은 내 근무 (최근 2주)
  const nowLocal = isoToLocal(new Date().toISOString(), store.timezone);
  const unlogged = myShifts
    .filter((s) => s.businessDate >= from && s.endAt <= nowLocal && !mine.some((r) => r.shiftId === s.id))
    .sort((a, b) => b.startAt.localeCompare(a.startAt));
  const [showAll, setShowAll] = useState(false);

  if (records.loading || shifts.loading) return <Spinner />;

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-bold">근무 기록</h1>
        <Button size="sm" onClick={() => setSheet({ kind: "new" })}>
          + 근무시간 입력
        </Button>
      </div>

      {unlogged.length > 0 && (
        <Card className="mb-3">
          <p className="text-sm font-semibold">
            아직 기록하지 않은 근무 <span className="text-warn">{unlogged.length}건</span>
          </p>
          <ul className="mt-2 divide-y divide-border">
            {(showAll ? unlogged : unlogged.slice(0, 3)).map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 py-2">
                <span className="min-w-0 text-[15px] tabular-nums">
                  <span className="block font-medium">{dayLabel(s.businessDate)}</span>
                  <span className="block text-sm text-muted">
                    스케줄 {timeLabel(shiftSpan(s).start)}–{timeLabel(shiftSpan(s).end)}
                  </span>
                </span>
                <QuickLog shift={s} />
              </li>
            ))}
          </ul>
          {unlogged.length > 3 && (
            <Button size="sm" variant="ghost" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "접기" : `${unlogged.length - 3}건 더 보기`}
            </Button>
          )}
          <p className="mt-2 text-[12px] text-muted">스케줄대로 일했으면 &lsquo;그대로 기록&rsquo;, 다르면 &lsquo;직접 입력&rsquo;을 눌러 주세요.</p>
        </Card>
      )}

      {approver && <ApproverSection records={all} me={me.id} member={member} shiftOf={shiftOf} onEdit={(record) => setSheet({ kind: "approve-edit", record })} />}

      <SectionTitle>내 기록 (최근 2주)</SectionTitle>
      {mine.filter((r) => r.businessDate >= from).length === 0 ? (
        <EmptyState title="기록이 없어요">근무를 마치면 &lsquo;근무시간 입력&rsquo;으로 실제 일한 시간을 적어 주세요.</EmptyState>
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-border">
            {mine
              .filter((r) => r.businessDate >= from)
              .map((r) => (
                <RecordRow
                  key={r.id}
                  record={r}
                  shift={shiftOf(r)}
                  action={
                    r.status === "pending" ? (
                      <Button size="sm" variant="ghost" onClick={() => setSheet({ kind: "edit", record: r })}>
                        수정
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setSheet({ kind: "correct", record: r })}>
                        정정 요청
                      </Button>
                    )
                  }
                />
              ))}
          </ul>
        </Card>
      )}
      <p className="mt-2 px-1 text-[12px] text-muted">
        스케줄과 10분 넘게 다르면 사장님·매니저가 확인한 뒤 확정돼요. 확인 전에는 직접 고칠 수 있고, 확정된 기록은 정정 요청으로 바꿔요.{" "}
        <Link href={`/store/${store.id}/requests`} className="underline">
          요청함 보기
        </Link>
      </p>

      {sheet?.kind === "new" && <EntrySheet today={today} myShifts={myShifts} onClose={() => setSheet(null)} />}
      {sheet?.kind === "edit" && <EntrySheet today={today} myShifts={myShifts} record={sheet.record} onClose={() => setSheet(null)} />}
      {sheet?.kind === "correct" && <CorrectionSheet record={sheet.record} onClose={() => setSheet(null)} />}
      {sheet?.kind === "approve-edit" && <ApproveEditSheet record={sheet.record} member={member} onClose={() => setSheet(null)} />}
    </div>
  );
}

/** 스케줄대로 일했으면 한 번에 기록 */
function QuickLog({ shift }: { shift: Shift }) {
  const { store } = useStore();
  const [open, setOpen] = useState(false);
  const submit = useMutation((r) =>
    r.submitAttendance(store.id, {
      businessDate: shift.businessDate,
      clockIn: shift.startAt.slice(11),
      clockOut: shift.endAt.slice(11),
      breakMinutes: shift.breakMinutes,
    }),
  );
  return (
    <span className="flex shrink-0 flex-col items-end">
      <span className="flex gap-1">
        <Button size="sm" onClick={() => submit.run()} disabled={submit.pending}>
          그대로 기록
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
          직접 입력
        </Button>
      </span>
      <ErrorText>{submit.error}</ErrorText>
      {open && (
        <BottomSheet title="근무시간 입력" onClose={() => setOpen(false)}>
          <EntryForm
            initial={{ businessDate: shift.businessDate, clockIn: shift.startAt.slice(11), clockOut: shift.endAt.slice(11), breakMinutes: shift.breakMinutes }}
            myShifts={[shift]}
            onDone={() => setOpen(false)}
          />
        </BottomSheet>
      )}
    </span>
  );
}

function EntrySheet({
  today,
  myShifts,
  record,
  onClose,
}: {
  today: string;
  myShifts: Shift[];
  record?: AttendanceRecord;
  onClose: () => void;
}) {
  const todays = myShifts.find((s) => s.businessDate === today);
  const initial: AttendanceEdit = record
    ? recordToEdit(record)
    : todays
      ? { businessDate: today, clockIn: todays.startAt.slice(11), clockOut: todays.endAt.slice(11), breakMinutes: todays.breakMinutes }
      : { businessDate: today, clockIn: "09:00", clockOut: "13:00", breakMinutes: 0 };
  return (
    <BottomSheet title={record ? "근무 기록 수정" : "근무시간 입력"} onClose={onClose}>
      <EntryForm initial={initial} myShifts={myShifts} record={record} onDone={onClose} />
    </BottomSheet>
  );
}

function EntryForm({
  initial,
  myShifts,
  record,
  onDone,
}: {
  initial: AttendanceEdit;
  myShifts: Shift[];
  record?: AttendanceRecord;
  onDone: () => void;
}) {
  const { store } = useStore();
  const save = useMutation((r, edit: AttendanceEdit) =>
    record ? r.updateAttendance(record.id, edit) : r.submitAttendance(store.id, edit),
  );
  const remove = useMutation(async (r) => {
    if (record) await r.deleteAttendance(record.id);
    return true;
  });
  return (
    <>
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
                ? `이날 스케줄: ${s.map((x) => `${timeLabel(shiftSpan(x).start)}–${timeLabel(shiftSpan(x).end)} (휴게 ${x.breakMinutes}분)`).join(", ")}`
                : "이날 게시된 스케줄이 없어요 — 사장님·매니저 확인 후 확정돼요"}
            </p>
          );
        }}
        onSubmit={async (edit) => {
          if (await save.run(edit)) onDone();
        }}
      />
      {record && (
        <Button
          variant="danger"
          className="mt-2 w-full"
          onClick={async () => {
            if (confirm("이 기록을 지울까요?") && (await remove.run())) onDone();
          }}
        >
          기록 삭제
        </Button>
      )}
    </>
  );
}

function RecordRow({
  record,
  shift,
  member,
  action,
}: {
  record: AttendanceRecord;
  shift: Shift | null;
  member?: MemberLookup;
  action?: React.ReactNode;
}) {
  const m = member?.(record.memberId);
  const sp = shift ? shiftSpan(shift) : null;
  const flags = record.flags.filter((f) => f !== "no_shift");
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      {m && <Avatar name={m.name} color={m.color} size={32} />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {m && <span className="font-semibold">{m.name}</span>}
          <span className="text-sm text-muted">{shortDate(record.businessDate)}</span>
          <StatusBadge record={record} />
        </div>
        <p className="mt-0.5 text-[15px] tabular-nums">
          {recordTimes(record)}
          <span className="text-muted">
            {" "}
            · {formatMinutes(recordMinutes(record))}
            {record.breakMinutes > 0 && ` (휴게 ${record.breakMinutes}분)`}
          </span>
        </p>
        <p className="text-[12.5px] text-muted">
          {sp ? `스케줄 ${timeLabel(sp.start)}–${timeLabel(sp.end)}` : "스케줄 없음"}
          {flags.length > 0 && ` · ${flags.map((f) => FLAG_LABEL[f]).join(", ")}`}
        </p>
      </div>
      {action && <div className="flex shrink-0 flex-col gap-1">{action}</div>}
    </li>
  );
}

/** 사장님·매니저: 확인 필요 기록 승인 */
function ApproverSection({
  records,
  me,
  member,
  shiftOf,
  onEdit,
}: {
  records: AttendanceRecord[];
  me: string;
  member: MemberLookup;
  shiftOf: (r: AttendanceRecord) => Shift | null;
  onEdit: (r: AttendanceRecord) => void;
}) {
  const { store, me: myMembership } = useStore();
  const approve = useMutation((r, id: string) => r.approveAttendance(id));
  const remove = useMutation((r, id: string, reason: string) => r.deleteAttendance(id, reason));
  const pending = records.filter((r) => r.status === "pending");
  const canDecide = (r: AttendanceRecord) => r.memberId !== me || myMembership.role === "owner";

  return (
    <>
      <SectionTitle>확인 필요 {pending.length > 0 && <span className="text-warn">{pending.length}건</span>}</SectionTitle>
      {pending.length === 0 ? (
        <p className="px-1 text-sm text-muted">확인할 기록이 없어요.</p>
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-border">
            {pending.map((r) => (
              <RecordRow
                key={r.id}
                record={r}
                shift={shiftOf(r)}
                member={member}
                action={
                  canDecide(r) ? (
                    <>
                      <Button size="sm" onClick={() => approve.run(r.id)} disabled={approve.pending}>
                        승인
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => onEdit(r)}>
                        수정
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const reason = prompt("이 기록을 삭제하는 사유를 입력해 주세요 (중복 입력 등)");
                          if (reason?.trim()) void remove.run(r.id, reason);
                        }}
                      >
                        삭제
                      </Button>
                    </>
                  ) : (
                    <span className="text-xs text-muted">사장님 승인</span>
                  )
                }
              />
            ))}
          </ul>
        </Card>
      )}
      <ErrorText>{approve.error ?? remove.error}</ErrorText>
      <Link href={`/store/${store.id}/payroll`} className={buttonClass("ghost", "sm", "mt-2")}>
        확정 인건비 보기 →
      </Link>
    </>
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

function ApproveEditSheet({ record, member, onClose }: { record: AttendanceRecord; member: MemberLookup; onClose: () => void }) {
  const approve = useMutation((r, edit: AttendanceEdit, reason: string) => r.approveAttendance(record.id, { ...edit, reason }));
  return (
    <BottomSheet title={`${member(record.memberId).name}님 기록 수정 후 승인`} onClose={onClose}>
      <p className="mb-4 text-sm text-muted">
        입력한 기록: {dayLabel(record.businessDate)} {recordTimes(record)}. 수정 내용과 사유는 변경 이력에 남고 직원도 볼 수 있어요.
      </p>
      <AttendanceEditForm
        initial={recordToEdit(record)}
        submitLabel="수정해서 승인"
        reasonLabel="수정 사유 (필수)"
        pending={approve.pending}
        error={approve.error}
        onSubmit={async (edit, reason) => {
          if (await approve.run(edit, reason)) onClose();
        }}
      />
    </BottomSheet>
  );
}
