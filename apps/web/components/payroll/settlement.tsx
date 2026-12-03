"use client";

import Link from "next/link";
import { useState } from "react";
import type { MemberPayroll } from "@theventi/payroll-engine";
import { formatWon, type Payslip } from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import { formatDateTime } from "@/lib/format";
import { useStore } from "@/components/store-context";
import { Avatar, Badge, Button, Card, ErrorText, Field, Input, SectionTitle, Select, cx } from "@/components/ui";
import type { MemberLookup } from "@/components/calendar/common";

export function payslipStatus(p: Payslip): { label: string; tone: "ok" | "warn" | "neutral" } {
  if (p.acknowledgedAt) return { label: "확인함", tone: "ok" };
  if (p.disputedAt) return { label: "이의 제기", tone: "warn" };
  return { label: "확인 전", tone: "neutral" };
}

const monthNum = (month: string) => Number(month.slice(5));

/** 명세서 → CSV (엑셀에서 한글이 깨지지 않게 BOM) */
function downloadCsv(month: string, slips: Payslip[]) {
  const head = ["이름", "포지션", "근무시간", "기본급", "주휴수당", "야간가산", "연장가산", "휴일가산", "정정", "지급합계", "소득세", "지방소득세", "실지급액", "확인", "확인시각", "이의 제기"];
  const rows = slips.map((p) => {
    const t = (p.result as MemberPayroll | null)?.totals;
    const ded = (type: string) => p.deductions.find((d) => d.type === type)?.amount ?? 0;
    return [
      p.snapshot.memberName,
      p.snapshot.position ?? "",
      ((t?.workMinutes ?? 0) / 60).toFixed(2),
      t?.basePay ?? 0,
      t?.weeklyHolidayPay ?? 0,
      t?.nightPremium ?? 0,
      t?.overtimePremium ?? 0,
      t?.holidayPremium ?? 0,
      p.adjustments.reduce((a, x) => a + x.amount, 0),
      p.gross,
      ded("income_tax"),
      ded("local_income_tax"),
      p.net,
      p.acknowledgedAt ? "확인" : "",
      p.acknowledgedAt ? formatDateTime(p.acknowledgedAt) : "",
      p.disputeNote ?? "",
    ];
  });
  const esc = (v: unknown) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "﻿" + [head, ...rows].map((r) => r.map(esc).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `급여명세_${month}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * 사장님(및 급여 열람 매니저): 월 정산 (PAY-05·06)
 * 마감 전: 막는 이유 · 정정 항목 · 마감 버튼 / 마감 후: 명세서 목록 · 확인 현황 · CSV
 */
export function SettlementPanel({ month, member }: { month: string; member: MemberLookup }) {
  const { store, can } = useStore();
  const lockable = can("payroll.lock");
  const st = useQuery((r) => r.getSettlement(store.id, month), [store.id, month]);
  const slips = useQuery((r) => r.listPayslips(store.id, month), [store.id, month]);
  const lock = useMutation((r) => r.lockMonth(store.id, month));
  const removeAdj = useMutation((r, id: string) => r.deleteAdjustment(id));
  const [adding, setAdding] = useState(false);
  const s = st.data;
  if (!s) return null;
  const list = slips.data ?? [];

  if (s.period) {
    const acked = list.filter((p) => p.acknowledgedAt).length;
    const disputed = list.filter((p) => p.disputedAt && !p.acknowledgedAt).length;
    return (
      <>
        <SectionTitle
          action={
            list.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => downloadCsv(month, list)}>
                CSV 내보내기
              </Button>
            )
          }
        >
          {monthNum(month)}월 정산 · 명세서
        </SectionTitle>
        <Card className="p-0">
          <div className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm">
            <Badge tone="ok">마감</Badge>
            <span className="text-muted">{formatDateTime(s.period.lockedAt)}</span>
            <span className="ml-auto">
              확인 <b>{acked}</b>/{list.length}
              {disputed > 0 && <span className="text-warn"> · 이의 {disputed}</span>}
            </span>
          </div>
          {list.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">이 달은 지급할 명세서가 없었어요.</p>
          ) : (
            <ul className="divide-y divide-border">
              {list.map((p) => {
                const m = member(p.memberId);
                const status = payslipStatus(p);
                return (
                  <li key={p.id}>
                    <Link href={`/store/${store.id}/payslips/${p.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-2">
                      <Avatar name={p.snapshot.memberName} color={m.color} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold">{p.snapshot.memberName}</span>
                        {p.disputeNote && !p.acknowledgedAt && <span className="block truncate text-[12px] text-warn">“{p.disputeNote}”</span>}
                      </span>
                      <span className="text-right tabular-nums">
                        <span className="block font-semibold">{formatWon(p.net)}</span>
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <p className="px-1 text-[12px] text-muted">마감된 달은 근무·기록·시급을 바꿀 수 없어요. 잘못된 부분은 다음 달 정정 항목으로 반영해 주세요.</p>
      </>
    );
  }

  if (!lockable) return null;
  return (
    <>
      <SectionTitle>{monthNum(month)}월 정산 마감</SectionTitle>
      <Card className="space-y-3">
        {s.blockers.length > 0 ? (
          <ul className="space-y-1 text-sm">
            {s.blockers.map((b) => (
              <li key={b} className="text-warn">
                • {b}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">
            마감하면 직원별 <b>명세서가 만들어져 발송</b>되고, 이 달의 근무·기록·시급은 더 이상 바꿀 수 없어요.
          </p>
        )}
        {s.notes.map((n) => (
          <p key={n} className="text-[13px] text-muted">
            참고: {n}
          </p>
        ))}

        <div>
          <p className="text-sm font-semibold">정정 항목 {s.adjustments.length > 0 && `${s.adjustments.length}건`}</p>
          <p className="text-[12px] text-muted">지난달 마감 뒤 발견한 오류, 교통비 같은 추가 지급·차감을 이 달 명세서에 넣어요.</p>
          {s.adjustments.length > 0 && (
            <ul className="mt-2 divide-y divide-border rounded-xl bg-surface-2">
              {s.adjustments.map((a) => (
                <li key={a.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <span className="font-medium">{member(a.memberId).name}</span>
                  <span className="min-w-0 flex-1 truncate text-muted">{a.reason}</span>
                  <span className={cx("tabular-nums", a.amount < 0 && "text-danger")}>
                    {a.amount > 0 ? "+" : ""}
                    {formatWon(a.amount)}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => removeAdj.run(a.id)} disabled={removeAdj.pending} aria-label="정정 항목 삭제">
                    ✕
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {adding ? (
            <AdjustmentForm month={month} onDone={() => setAdding(false)} />
          ) : (
            <Button size="sm" variant="ghost" className="mt-1" onClick={() => setAdding(true)}>
              + 정정 항목 추가
            </Button>
          )}
        </div>

        <ErrorText>{lock.error ?? removeAdj.error}</ErrorText>
        <Button
          className="w-full"
          disabled={s.blockers.length > 0 || lock.pending}
          onClick={() => {
            if (confirm(`${monthNum(month)}월 정산을 마감하고 명세서를 보낼까요? 마감 후에는 이 달을 바꿀 수 없어요.`)) void lock.run();
          }}
        >
          {monthNum(month)}월 정산 마감하고 명세서 보내기
        </Button>
      </Card>
    </>
  );
}

function AdjustmentForm({ month, onDone }: { month: string; onDone: () => void }) {
  const { store } = useStore();
  const members = useQuery((r) => r.listMembers(store.id), [store.id]);
  const [memberId, setMemberId] = useState("");
  const [sign, setSign] = useState<1 | -1>(1);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const create = useMutation((r) => r.createAdjustment(store.id, { memberId, month, amount: sign * Number(amount.replace(/\D/g, "")), reason }));
  const value = Number(amount.replace(/\D/g, ""));
  return (
    <form
      className="mt-2 space-y-2 rounded-xl bg-surface-2 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await create.run()) onDone();
      }}
    >
      <div className="grid grid-cols-2 gap-2">
        <Field label="직원">
          <Select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
            <option value="">선택</option>
            {(members.data ?? []).map((m) => (
              <option key={m.member.id} value={m.member.id}>
                {m.user.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="금액 (원)">
          <div className="flex gap-1">
            <Select value={sign} onChange={(e) => setSign(Number(e.target.value) as 1 | -1)} className="w-16 shrink-0 px-2" aria-label="지급 또는 차감">
              <option value={1}>+</option>
              <option value={-1}>−</option>
            </Select>
            <Input inputMode="numeric" value={value ? value.toLocaleString("ko-KR") : ""} onChange={(e) => setAmount(e.target.value)} placeholder="5,000" />
          </div>
        </Field>
      </div>
      <Field label="사유 (명세서에 표시)">
        <Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="예: 10/12 30분 누락분" />
      </Field>
      <ErrorText>{create.error}</ErrorText>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!memberId || !value || !reason.trim() || create.pending}>
          추가
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          취소
        </Button>
      </div>
    </form>
  );
}

/** 직원: 내 명세서 목록 */
export function MyPayslips() {
  const { store } = useStore();
  const slips = useQuery((r) => r.listPayslips(store.id), [store.id]);
  const mine = slips.data ?? [];
  if (mine.length === 0) return null;
  return (
    <>
      <SectionTitle>내 급여명세서</SectionTitle>
      <Card className="p-0">
        <ul className="divide-y divide-border">
          {mine.map((p) => {
            const status = payslipStatus(p);
            return (
              <li key={p.id}>
                <Link href={`/store/${store.id}/payslips/${p.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-2">
                  <span className="flex-1 font-semibold">
                    {p.month.slice(0, 4)}년 {monthNum(p.month)}월
                  </span>
                  <span className="tabular-nums">{formatWon(p.net)}</span>
                  <Badge tone={status.tone}>{status.label}</Badge>
                  <span className="text-muted" aria-hidden>
                    ›
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
    </>
  );
}

/** 직원: 확인 안 한 명세서 알림 띠 */
export function UnreadPayslipBanner({ myId }: { myId: string }) {
  const { store } = useStore();
  const slips = useQuery((r) => r.listPayslips(store.id), [store.id]);
  const waiting = (slips.data ?? []).filter((p) => p.memberId === myId && !p.acknowledgedAt && !p.disputedAt);
  if (waiting.length === 0) return null;
  const p = waiting[0];
  return (
    <Link href={`/store/${store.id}/payslips/${p.id}`} className="block rounded-xl bg-accent-soft px-4 py-3 text-sm">
      🧾 <b>{monthNum(p.month)}월 급여명세서</b>가 도착했어요. 확인해 주세요 →
    </Link>
  );
}
