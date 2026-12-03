"use client";

import { useMemo, useState } from "react";
import { addDays, shiftSpan, todayInTz, type ChangeRequest, type Shift } from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import { dayLabel, timeLabel } from "@/lib/calendar";
import { formatDateTime } from "@/lib/format";
import { useStore } from "@/components/store-context";
import { Avatar, Badge, Button, Card, EmptyState, ErrorText, Field, Input, Select, Spinner } from "@/components/ui";
import { BottomSheet, Segmented, memberLookup, type MemberLookup } from "@/components/calendar/common";

const TYPE_LABEL: Record<ChangeRequest["type"], string> = { swap: "교대", leave: "휴무", correction: "기록 정정" };

const STATUS: Record<ChangeRequest["status"], { label: string; tone: "neutral" | "accent" | "warn" | "ok" }> = {
  pending: { label: "대기", tone: "warn" },
  accepted: { label: "상대 수락 · 승인 대기", tone: "accent" },
  approved: { label: "승인", tone: "ok" },
  rejected: { label: "반려", tone: "neutral" },
  cancelled: { label: "취소", tone: "neutral" },
};

const isOpen = (r: ChangeRequest) => r.status === "pending" || r.status === "accepted";

/** 요청함 (PRD 8.2, SCR-REQUESTS): 교대 · 휴무 · 기록 정정 */
export default function RequestsPage() {
  const { store, me, can } = useStore();
  const today = todayInTz(new Date(), store.timezone);
  const [tab, setTab] = useState<"open" | "done">("open");
  const [sheet, setSheet] = useState<"leave" | "swap" | null>(null);

  const requests = useQuery((r) => r.listRequests(store.id), [store.id]);
  const members = useQuery((r) => r.listMembers(store.id), [store.id]);
  const shifts = useQuery((r) => r.listShifts(store.id, addDays(today, -60), addDays(today, 60)), [store.id, today]);
  const member = useMemo(() => memberLookup(members.data), [members.data]);

  const list = (requests.data ?? []).filter((r) => (tab === "open" ? isOpen(r) : !isOpen(r)));
  const needsMe = (requests.data ?? []).filter(
    (r) =>
      (r.status === "pending" && r.type === "swap" && r.targetMemberId === me.id) ||
      (can("request.decide") && r.requesterMemberId !== me.id && (r.type === "swap" ? r.status === "accepted" : r.status === "pending")),
  ).length;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">요청함</h1>
        {can("request.create") && (
          <span className="flex gap-1">
            <Button size="sm" variant="secondary" onClick={() => setSheet("leave")}>
              + 휴무
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setSheet("swap")}>
              + 교대
            </Button>
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: "open", label: "진행 중" },
            { value: "done", label: "완료" },
          ]}
        />
        {needsMe > 0 && <Badge tone="warn">내가 처리할 요청 {needsMe}건</Badge>}
      </div>

      {requests.loading ? (
        <Spinner />
      ) : list.length === 0 ? (
        <EmptyState title={tab === "open" ? "진행 중인 요청이 없어요" : "완료된 요청이 없어요"}>
          기록 정정은 출퇴근 탭의 내 기록에서 요청할 수 있어요.
        </EmptyState>
      ) : (
        <ul className="space-y-2">
          {list.map((r) => (
            <RequestCard key={r.id} request={r} member={member} shift={(shifts.data ?? []).find((s) => s.id === r.shiftId) ?? null} />
          ))}
        </ul>
      )}

      {sheet === "leave" && <LeaveSheet today={today} shifts={shifts.data ?? []} onClose={() => setSheet(null)} />}
      {sheet === "swap" && <SwapSheet today={today} shifts={shifts.data ?? []} member={member} onClose={() => setSheet(null)} />}
    </div>
  );
}

function RequestCard({ request: r, member, shift }: { request: ChangeRequest; member: MemberLookup; shift: Shift | null }) {
  const { me, can } = useStore();
  const requester = member(r.requesterMemberId);
  const respond = useMutation((repo, accept: boolean) => repo.respondSwap(r.id, accept));
  const decide = useMutation((repo, approve: boolean, note?: string) => repo.decideRequest(r.id, approve, note));
  const cancel = useMutation((repo) => repo.cancelRequest(r.id));

  const isTarget = r.type === "swap" && r.targetMemberId === me.id && r.status === "pending";
  const canDecide =
    can("request.decide") &&
    (r.requesterMemberId !== me.id || me.role === "owner") &&
    (r.type === "swap" ? r.status === "accepted" || r.status === "pending" : r.status === "pending");
  const canApprove = canDecide && (r.type !== "swap" || r.status === "accepted");
  const isMine = r.requesterMemberId === me.id && isOpen(r);

  const sp = shift ? shiftSpan(shift) : null;

  return (
    <li>
      <Card>
        <div className="flex items-center gap-2">
          <Avatar name={requester.name} color={requester.color} size={28} />
          <span className="font-semibold">{requester.name}</span>
          <Badge tone="accent">{TYPE_LABEL[r.type]}</Badge>
          <span className="ml-auto">
            <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
          </span>
        </div>

        <div className="mt-2 text-[15px]">
          {r.type === "leave" && r.date && <p>{dayLabel(r.date)} 휴무</p>}
          {r.type === "swap" && (
            <p>
              {r.date && dayLabel(r.date)} {sp && `${timeLabel(sp.start)}–${timeLabel(sp.end)}`} 근무를{" "}
              <span className="font-semibold">{member(r.targetMemberId ?? "").name}</span>님에게
            </p>
          )}
          {r.type === "correction" && r.correction && (
            <p>
              {dayLabel(r.correction.businessDate)} {r.correction.clockIn}–{r.correction.clockOut}
              {r.correction.breakMinutes > 0 && ` (휴게 ${r.correction.breakMinutes}분)`}
              <span className="text-muted"> {r.attendanceId ? "으로 정정" : " 누락 기록 추가"}</span>
            </p>
          )}
          <p className="mt-1 text-sm text-muted">사유: {r.reason}</p>
          {r.decisionNote && <p className="mt-1 text-sm text-muted">처리 메모: {r.decisionNote}</p>}
          <p className="mt-1 text-[12px] text-muted">
            {formatDateTime(r.createdAt)} 요청{r.decidedAt && ` · ${formatDateTime(r.decidedAt)} 처리`}
          </p>
        </div>

        {(isTarget || canDecide || isMine) && (
          <div className="mt-3 flex flex-wrap gap-2 border-t border-border pt-3">
            {isTarget && (
              <>
                <Button size="sm" onClick={() => respond.run(true)} disabled={respond.pending}>
                  교대 수락
                </Button>
                <Button size="sm" variant="secondary" onClick={() => respond.run(false)} disabled={respond.pending}>
                  거절
                </Button>
              </>
            )}
            {canDecide && (
              <>
                {canApprove ? (
                  <Button size="sm" onClick={() => decide.run(true)} disabled={decide.pending}>
                    승인
                  </Button>
                ) : (
                  <span className="self-center text-xs text-muted">교대 상대 수락을 기다리는 중</span>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const note = prompt("반려 사유 (선택)");
                    if (note !== null) void decide.run(false, note);
                  }}
                  disabled={decide.pending}
                >
                  반려
                </Button>
              </>
            )}
            {isMine && (
              <Button size="sm" variant="ghost" onClick={() => cancel.run()} disabled={cancel.pending}>
                요청 취소
              </Button>
            )}
          </div>
        )}
        <ErrorText>{respond.error ?? decide.error ?? cancel.error}</ErrorText>
      </Card>
    </li>
  );
}

function LeaveSheet({ today, shifts, onClose }: { today: string; shifts: Shift[]; onClose: () => void }) {
  const { store, me } = useStore();
  const [date, setDate] = useState(addDays(today, 1));
  const [reason, setReason] = useState("");
  const create = useMutation((r) => r.createRequest(store.id, { type: "leave", date, reason }));
  const that = shifts.filter((s) => s.memberId === me.id && s.businessDate === date);
  return (
    <BottomSheet title="휴무 요청" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await create.run()) onClose();
        }}
      >
        <Field label="날짜" hint={that.length ? `이날 내 근무: ${that.map((s) => `${timeLabel(shiftSpan(s).start)}–${timeLabel(shiftSpan(s).end)}`).join(", ")} → 승인되면 삭제돼요` : "이날 내 근무는 없어요"}>
          <Input type="date" min={today} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </Field>
        <Field label="사유 (필수)">
          <Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="예: 병원 진료" />
        </Field>
        <ErrorText>{create.error}</ErrorText>
        <Button type="submit" size="lg" disabled={!reason.trim() || create.pending}>
          요청 보내기
        </Button>
      </form>
    </BottomSheet>
  );
}

function SwapSheet({ today, shifts, member, onClose }: { today: string; shifts: Shift[]; member: MemberLookup; onClose: () => void }) {
  const { store, me } = useStore();
  const members = useQuery((r) => r.listMembers(store.id), [store.id]);
  const mine = shifts.filter((s) => s.memberId === me.id && s.businessDate >= today);
  const others = (members.data ?? []).filter((m) => m.member.id !== me.id && m.member.role !== "owner");
  const [shiftId, setShiftId] = useState(mine[0]?.id ?? "");
  const [targetId, setTargetId] = useState("");
  const [reason, setReason] = useState("");
  const create = useMutation((r) =>
    r.createRequest(store.id, { type: "swap", shiftId, targetMemberId: targetId, reason }),
  );
  return (
    <BottomSheet title="교대 요청" onClose={onClose}>
      {mine.length === 0 ? (
        <EmptyState title="교대할 수 있는 내 근무가 없어요">게시된 앞으로의 근무만 교대할 수 있어요.</EmptyState>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await create.run()) onClose();
          }}
        >
          <Field label="내 근무">
            <Select value={shiftId} onChange={(e) => setShiftId(e.target.value)}>
              {mine.map((s) => (
                <option key={s.id} value={s.id}>
                  {dayLabel(s.businessDate)} {timeLabel(shiftSpan(s).start)}–{timeLabel(shiftSpan(s).end)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="교대할 사람" hint="상대가 수락하면 사장님·매니저가 승인해요">
            <Select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              <option value="">선택</option>
              {others.map((m) => (
                <option key={m.member.id} value={m.member.id}>
                  {member(m.member.id).name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="사유 (필수)">
            <Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <ErrorText>{create.error}</ErrorText>
          <Button type="submit" size="lg" disabled={!targetId || !reason.trim() || create.pending}>
            요청 보내기
          </Button>
        </form>
      )}
    </BottomSheet>
  );
}
