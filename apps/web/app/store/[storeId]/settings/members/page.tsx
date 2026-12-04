"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  ROLE_LABEL,
  formatWon,
  minWageFor,
  todayInTz,
  type Invite,
  type MemberView,
  type Role,
  type UpdateMemberInput,
} from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import { formatDate, formatDateTime, formatPhone } from "@/lib/format";
import { useStore } from "@/components/store-context";
import { Badge, Button, Card, EmptyState, ErrorText, Field, Input, NameTag, SectionTitle, Select, Spinner } from "@/components/ui";
import { FixedSchedulePanel, fixedSummary } from "@/components/calendar/fixed-schedule";

/* ------------------------------- 초대 ------------------------------- */

function InviteRow({ invite }: { invite: Invite }) {
  const [copied, setCopied] = useState(false);
  const revoke = useMutation((r) => r.revokeInvite(invite.id));
  const link = typeof window !== "undefined" ? `${window.location.origin}/invite/${invite.code}` : "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 클립보드 권한 없음: 코드를 직접 보여주므로 무시 */
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
      <span className="font-mono text-lg font-bold tracking-widest">{invite.code}</span>
      <Badge tone={invite.role === "manager" ? "accent" : "neutral"}>{ROLE_LABEL[invite.role]}</Badge>
      <span className="text-xs text-muted">~{formatDateTime(invite.expiresAt)} 까지</span>
      <span className="ml-auto flex gap-1">
        <Button size="sm" variant="secondary" onClick={copy}>
          {copied ? "복사됨 ✓" : "링크 복사"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => revoke.run()} disabled={revoke.pending}>
          취소
        </Button>
      </span>
    </div>
  );
}

function InviteSection() {
  const { store, can } = useStore();
  const invites = useQuery((r) => r.listInvites(store.id), [store.id]);
  const create = useMutation((r, role: Exclude<Role, "owner">) => r.createInvite(store.id, role));

  return (
    <>
      <SectionTitle>초대</SectionTitle>
      <Card>
        <p className="text-sm text-muted">초대 코드나 링크를 직원에게 보내 주세요. 7일 동안 여러 명이 사용할 수 있어요.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => create.run("staff")} disabled={create.pending}>
            + 직원 초대
          </Button>
          <Button size="sm" onClick={() => create.run("parttime")} disabled={create.pending}>
            + 알바 초대
          </Button>
          {can("member.invite.manager") && (
            <Button size="sm" variant="secondary" onClick={() => create.run("manager")} disabled={create.pending}>
              + 매니저 초대
            </Button>
          )}
        </div>
        <ErrorText>{create.error}</ErrorText>
        {invites.data && invites.data.length > 0 && (
          <div className="mt-2 divide-y divide-border border-t border-border">
            {invites.data.map((i) => (
              <InviteRow key={i.id} invite={i} />
            ))}
          </div>
        )}
      </Card>
    </>
  );
}

/* ------------------------------- 시급 ------------------------------- */

function WagePanel({ view }: { view: MemberView }) {
  const { store, can } = useStore();
  const history = useQuery((r) => r.listWageHistory(view.member.id), [view.member.id]);
  const setWage = useMutation((r, input: Parameters<typeof r.setWage>[0]) => r.setWage(input));
  const [wage, setWageText] = useState("");
  const [from, setFrom] = useState(() => todayInTz(new Date(), store.timezone));
  const [reason, setReason] = useState("");

  const amount = Number(wage.replace(/\D/g, ""));
  const min = minWageFor(from);
  const belowMin = amount > 0 && min !== null && amount < min;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await setWage.run({ memberId: view.member.id, hourlyWage: amount, effectiveFrom: from, reason: reason || undefined });
    if (ok) {
      setWageText("");
      setReason("");
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold">시급</p>
      {history.loading ? (
        <p className="text-sm text-muted">불러오는 중…</p>
      ) : history.data && history.data.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {history.data.map((h) => (
            <li key={h.id} className="flex justify-between">
              <span className="text-muted">
                {formatDate(h.effectiveFrom)} ~ {h.effectiveTo ? formatDate(h.effectiveTo) : "현재"}
              </span>
              <span className="font-semibold tabular-nums">{formatWon(h.hourlyWage)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">아직 시급이 설정되지 않았어요.</p>
      )}

      {can("wage.set") && (
        <form onSubmit={submit} className="space-y-3 rounded-xl bg-surface-2 p-3">
          <div className="grid grid-cols-2 gap-2">
            <Field label="새 시급 (원)">
              <Input
                inputMode="numeric"
                value={wage ? Number(wage.replace(/\D/g, "")).toLocaleString("ko-KR") : ""}
                onChange={(e) => setWageText(e.target.value)}
                placeholder={min ? min.toLocaleString("ko-KR") : ""}
              />
            </Field>
            <Field label="적용 시작일">
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
          </div>
          <Field label="사유 (선택)">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 3개월 근속 인상" />
          </Field>
          {belowMin && (
            <p className="text-sm text-warn" role="alert">
              ⚠ {from.slice(0, 4)}년 최저시급({formatWon(min!)})보다 낮아요.
            </p>
          )}
          <ErrorText>{setWage.error}</ErrorText>
          <Button type="submit" size="sm" disabled={!amount || setWage.pending}>
            시급 저장
          </Button>
        </form>
      )}
    </div>
  );
}

/* ------------------------------- 직원 ------------------------------- */

function MemberDetail({ view, isSelf }: { view: MemberView; isSelf: boolean }) {
  const { can } = useStore();
  const update = useMutation((r, input: UpdateMemberInput) => r.updateMember(view.member.id, input));
  const deactivate = useMutation((r) => r.deactivateMember(view.member.id));
  const [position, setPosition] = useState(view.member.position ?? "");
  const [name, setName] = useState(view.user.name);
  const editable = can("member.update");
  const isOwner = view.member.role === "owner";

  return (
    <div className="space-y-4 border-t border-border px-4 py-4">
      {editable && (
        <div className="grid grid-cols-2 gap-2">
          <div className="col-span-2">
          <Field label="이름" hint="이 매장에서만 바뀌어요. 비우면 가입할 때 쓴 이름으로 돌아가요.">
            <Input
              value={name}
              maxLength={20}
              onChange={(e) => setName(e.target.value)}
              onBlur={async () => {
                if (name.trim() === view.user.name) return;
                await update.run({ displayName: name.trim() || null });
              }}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              placeholder="이름"
            />
          </Field>
          </div>
          {!isOwner && (
            <Field label="역할">
              <Select value={view.member.role} onChange={(e) => update.run({ role: e.target.value as Exclude<Role, "owner"> })}>
                <option value="parttime">알바</option>
                <option value="staff">직원</option>
                <option value="manager">매니저</option>
              </Select>
            </Field>
          )}
          <Field label="공제 방식">
            <Select
              value={view.member.deductionType}
              onChange={(e) => update.run({ deductionType: e.target.value as "none" | "withholding33" })}
            >
              <option value="none">미적용</option>
              <option value="withholding33">3.3% 원천징수</option>
            </Select>
          </Field>
          <Field label="포지션">
            <Input
              value={position}
              onChange={(e) => setPosition(e.target.value)}
              onBlur={() => position !== (view.member.position ?? "") && update.run({ position: position || null })}
              placeholder="홀 / 주방 / 바"
            />
          </Field>
        </div>
      )}
      <ErrorText>{update.error}</ErrorText>

      {can("schedule.edit") && view.member.status === "active" && <FixedSchedulePanel view={view} />}

      {view.currentWage !== undefined && <WagePanel view={view} />}

      {can("member.deactivate") && !isOwner && !isSelf && (
        <div className="pt-1">
          <Button
            size="sm"
            variant="danger"
            disabled={deactivate.pending}
            onClick={() => {
              if (
                confirm(
                  `${view.user.name}님을 매장에서 내보낼까요?\n\n지금 이후 잡혀 있는 근무와 고정 스케줄은 달력에서 빠지고, 처리 안 된 요청은 취소돼요. 지난 근무와 근무 기록, 급여 기록은 그대로 남아요.`,
                )
              )
                deactivate.run();
            }}
          >
            매장에서 내보내기
          </Button>
          <ErrorText>{deactivate.error}</ErrorText>
        </div>
      )}
    </div>
  );
}

export default function MembersPage() {
  const { store, me, can } = useStore();
  const members = useQuery((r) => r.listMembers(store.id), [store.id]);
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <div>
      <Link href={`/store/${store.id}/settings`} className="text-sm text-muted hover:text-text">
        ← 설정
      </Link>
      <h1 className="mt-2 text-xl font-bold">직원 관리</h1>

      {can("member.invite.staff") && <InviteSection />}

      <SectionTitle>멤버 {members.data ? `${members.data.length}명` : ""}</SectionTitle>
      {members.loading ? (
        <Spinner />
      ) : !members.data || members.data.length === 0 ? (
        <EmptyState title="멤버가 없어요" />
      ) : (
        <Card className="divide-y divide-border overflow-hidden p-0">
          {members.data.map((v) => {
            const open = openId === v.member.id;
            const isSelf = v.member.id === me.id;
            const expandable = can("member.update") || can("schedule.edit") || v.currentWage !== undefined;
            const fixed = fixedSummary(v.member.fixedSchedule, store.weekStart);
            return (
              <div key={v.member.id}>
                <button
                  className="flex w-full items-center gap-3 px-4 py-3 text-left enabled:hover:bg-surface-2"
                  onClick={() => setOpenId(open ? null : v.member.id)}
                  disabled={!expandable}
                  aria-expanded={expandable ? open : undefined}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <NameTag name={v.user.name} color={v.member.color} size="lg" />
                      {isSelf && <span className="text-xs text-muted">(나)</span>}
                      <Badge tone={v.member.role === "owner" ? "accent" : "neutral"}>{ROLE_LABEL[v.member.role]}</Badge>
                      {v.member.position && <Badge>{v.member.position}</Badge>}
                    </span>
                    {v.user.phone && <span className="block text-xs text-muted">{formatPhone(v.user.phone)}</span>}
                    {fixed && <span className="block text-xs text-muted">고정 {fixed}</span>}
                  </span>
                  {v.currentWage !== undefined && (
                    <span className="text-right text-sm tabular-nums">
                      {v.currentWage === null ? <span className="text-warn">시급 미설정</span> : formatWon(v.currentWage)}
                    </span>
                  )}
                  {expandable && (
                    <span className={`text-muted transition-transform ${open ? "rotate-90" : ""}`} aria-hidden>
                      ›
                    </span>
                  )}
                </button>
                {open && <MemberDetail key={v.user.name} view={v} isSelf={isSelf} />}
              </div>
            );
          })}
        </Card>
      )}
      <p className="mt-3 px-1 text-xs text-muted">
        시급·급여는 본인과 사장님만 볼 수 있어요. 모든 변경은 변경 이력에 기록됩니다.
      </p>
    </div>
  );
}
