"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { addDays, shiftSpan, todayInTz, type AttendanceEdit, type AttendanceRecord, type Shift } from "@theventi/shared";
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
  | { kind: "correct"; record: AttendanceRecord | null }
  | { kind: "approve-edit"; record: AttendanceRecord };

/** 출퇴근 (PRD 8.1, SCR-CLOCK) */
export default function ClockPage() {
  const { store, me, can } = useStore();
  const approver = can("attendance.approve");
  const tz = store.timezone;
  const now = useNow();
  const today = todayInTz(new Date(now), tz);
  const from = addDays(today, -13);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  const records = useQuery((r) => r.listAttendance(store.id, addDays(today, -35), today), [store.id, today]);
  const shifts = useQuery((r) => r.listShifts(store.id, addDays(today, -35), today), [store.id, today]);
  const members = useQuery((r) => r.listMembers(store.id), [store.id]);
  const member = useMemo(() => memberLookup(members.data), [members.data]);

  const all = records.data ?? [];
  const mine = all.filter((r) => r.memberId === me.id);
  const open = mine.find((r) => r.status === "working");
  const myToday = (shifts.data ?? []).filter((s) => s.memberId === me.id && s.businessDate === today);
  const shiftOf = (r: AttendanceRecord) => (shifts.data ?? []).find((s) => s.id === r.shiftId) ?? null;

  const clockIn = useMutation((r) => r.clockIn(store.id));
  const clockOut = useMutation((r) => r.clockOut(store.id));

  if (records.loading || shifts.loading) return <Spinner />;

  return (
    <div>
      <h1 className="mb-4 text-xl font-bold">출퇴근</h1>

      <Card className="text-center">
        <p className="text-sm text-muted">{dayLabel(today)}</p>
        <p className="mt-1 text-4xl font-bold tabular-nums">
          {new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).format(now)}
        </p>
        <p className="mt-2 text-sm text-muted">
          {myToday.length > 0
            ? `오늘 근무 ${myToday.map((s) => `${timeLabel(shiftSpan(s).start)}–${timeLabel(shiftSpan(s).end)}`).join(", ")}`
            : "오늘 게시된 근무가 없어요"}
        </p>
        {open ? (
          <>
            <p className="mt-3 text-[15px]">
              {recordTimes(open, tz)} · <span className="font-semibold">{formatMinutes(recordMinutes(open, now))}째 근무 중</span>
            </p>
            <Button size="lg" variant="secondary" className="mt-4 h-16 text-lg" onClick={() => clockOut.run()} disabled={clockOut.pending}>
              퇴근하기
            </Button>
          </>
        ) : (
          <Button size="lg" className="mt-4 h-16 text-lg" onClick={() => clockIn.run()} disabled={clockIn.pending}>
            출근하기
          </Button>
        )}
        <ErrorText>{clockIn.error ?? clockOut.error}</ErrorText>
        <p className="mt-3 text-[12px] text-muted">
          시각은 휴대폰이 아니라 서버 시각으로 기록돼요. 스케줄과 10분 넘게 차이 나면 사장님·매니저 확인 후 확정돼요.
        </p>
      </Card>

      {approver && <ApproverSection records={all} me={me.id} member={member} shiftOf={shiftOf} onEdit={(record) => setSheet({ kind: "approve-edit", record })} />}

      <SectionTitle
        action={
          <Button size="sm" variant="ghost" onClick={() => setSheet({ kind: "correct", record: null })}>
            + 누락 기록 요청
          </Button>
        }
      >
        내 기록 (최근 2주)
      </SectionTitle>
      {mine.filter((r) => r.businessDate >= from).length === 0 ? (
        <EmptyState title="기록이 없어요" />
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
                    r.status !== "working" && (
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
        기록은 직접 고칠 수 없어요. 잘못된 기록은 정정 요청을 보내면 승인 후 반영돼요.{" "}
        <Link href={`/store/${store.id}/requests`} className="underline">
          요청함 보기
        </Link>
      </p>

      {sheet?.kind === "correct" && <CorrectionSheet record={sheet.record} today={today} onClose={() => setSheet(null)} />}
      {sheet?.kind === "approve-edit" && <ApproveEditSheet record={sheet.record} member={member} onClose={() => setSheet(null)} />}
    </div>
  );
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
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
  const { store } = useStore();
  const m = member?.(record.memberId);
  const sp = shift ? shiftSpan(shift) : null;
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
          {recordTimes(record, store.timezone)}
          {record.clockOutAt && (
            <span className="text-muted">
              {" "}
              · {formatMinutes(recordMinutes(record))}
              {record.breakMinutes > 0 && ` (휴게 ${record.breakMinutes}분)`}
            </span>
          )}
        </p>
        <p className="text-[12.5px] text-muted">
          {sp ? `스케줄 ${timeLabel(sp.start)}–${timeLabel(sp.end)}` : "스케줄 없음"}
          {record.flags.filter((f) => f !== "no_shift").length > 0 &&
            ` · ${record.flags
              .filter((f) => f !== "no_shift")
              .map((f) => FLAG_LABEL[f])
              .join(", ")}`}
        </p>
      </div>
      {action && <div className="flex shrink-0 flex-col gap-1">{action}</div>}
    </li>
  );
}

/** 사장님·매니저: 확인 필요 기록 승인, 지금 근무 중인 사람 */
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
  const working = records.filter((r) => r.status === "working");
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
                          const reason = prompt("이 기록을 삭제하는 사유를 입력해 주세요 (잘못 누른 기록 등)");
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

      {working.length > 0 && (
        <>
          <SectionTitle>지금 근무 중</SectionTitle>
          <Card>
            <ul className="flex flex-wrap gap-x-4 gap-y-2">
              {working.map((r) => {
                const m = member(r.memberId);
                return (
                  <li key={r.id} className="flex items-center gap-1.5 text-sm">
                    <Avatar name={m.name} color={m.color} size={22} />
                    {m.name}
                    <span className="text-muted tabular-nums">{recordTimes(r, store.timezone).split(" – ")[0]}~</span>
                  </li>
                );
              })}
            </ul>
          </Card>
        </>
      )}
      <Link href={`/store/${store.id}/payroll`} className={buttonClass("ghost", "sm", "mt-2")}>
        확정 인건비 보기 →
      </Link>
    </>
  );
}

function CorrectionSheet({ record, today, onClose }: { record: AttendanceRecord | null; today: string; onClose: () => void }) {
  const { store } = useStore();
  const create = useMutation((r, edit: AttendanceEdit, reason: string) =>
    r.createRequest(store.id, { type: "correction", attendanceId: record?.id ?? null, correction: edit, reason }),
  );
  const initial = record
    ? recordToEdit(record, store.timezone)
    : { businessDate: today, clockIn: "09:00", clockOut: "13:00", breakMinutes: 0 };
  return (
    <BottomSheet title={record ? "기록 정정 요청" : "누락 기록 요청"} onClose={onClose}>
      {record && (
        <p className="mb-4 text-sm text-muted">
          현재 기록: {dayLabel(record.businessDate)} {recordTimes(record, store.timezone)}
        </p>
      )}
      <AttendanceEditForm
        initial={initial}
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
  const { store } = useStore();
  const approve = useMutation((r, edit: AttendanceEdit, reason: string) =>
    r.approveAttendance(record.id, { ...edit, reason }),
  );
  return (
    <BottomSheet title={`${member(record.memberId).name}님 기록 수정 후 승인`} onClose={onClose}>
      <p className="mb-4 text-sm text-muted">
        기록: {dayLabel(record.businessDate)} {recordTimes(record, store.timezone)}. 수정 내용과 사유는 변경 이력에 남고 직원도 볼 수 있어요.
      </p>
      <AttendanceEditForm
        initial={recordToEdit(record, store.timezone)}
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
