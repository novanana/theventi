"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { MemberPayroll } from "@theventi/payroll-engine";
import { formatWon, todayInTz, type ActualPayroll, type PlannedPayroll } from "@theventi/shared";
import { useQuery } from "@/lib/hooks";
import { addMonths, formatMinutes, monthBounds, monthLabel, shortDate } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { Avatar, Button, Card, EmptyState, SectionTitle, Spinner, cx } from "@/components/ui";
import { memberLookup } from "@/components/calendar/common";
import { MemberBreakdown } from "@/components/payroll/breakdown";
import { MyPayslips, SettlementPanel, UnreadPayslipBanner } from "@/components/payroll/settlement";

/**
 * 인건비 (PAY-02): 예정(스케줄) vs 확정(확정된 근무 기록).
 * 사장님(및 설정 시 매니저)은 매장 전체·직원별, 직원은 본인만.
 */
export default function PayrollPage() {
  const { store, me } = useStore();
  const today = todayInTz(new Date(), store.timezone);
  const [month, setMonth] = useState(today.slice(0, 8) + "01");
  const { first, last } = monthBounds(month);

  const planned = useQuery((r) => r.getPlannedPayroll(store.id, first, last), [store.id, first, last]);
  const actual = useQuery((r) => r.getActualPayroll(store.id, first, last), [store.id, first, last]);
  const members = useQuery((r) => r.listMembers(store.id), [store.id]);
  const member = useMemo(() => memberLookup(members.data), [members.data]);

  const loading = planned.loading || actual.loading;
  const a = actual.data;
  const p = planned.data;
  const full = !!a?.fullAccess;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1">
        <h1 className="mr-auto text-xl font-bold">인건비</h1>
        <Button size="sm" variant="ghost" onClick={() => setMonth(addMonths(month, -1))} aria-label="이전 달">
          ‹
        </Button>
        <span className="text-base font-semibold">{monthLabel(month)}</span>
        <Button size="sm" variant="ghost" onClick={() => setMonth(addMonths(month, 1))} aria-label="다음 달">
          ›
        </Button>
      </div>

      <UnreadPayslipBanner myId={me.id} />

      {loading || !a || !p ? (
        <Spinner />
      ) : (
        <>
          {a.pendingCount > 0 && (
            <Link href={`/store/${store.id}/clock`} className="block rounded-xl bg-surface-2 px-4 py-2.5 text-sm text-warn">
              ⚠ 확인이 필요한 근무 기록 {a.pendingCount}건은 승인 전이라 확정 인건비에 빠져 있어요 →
            </Link>
          )}

          {full && <SettlementPanel month={first.slice(0, 7)} member={member} />}

          {a.storeTotals && p.storeTotals ? (
            <StoreView actual={a} planned={p} member={member} myMemberId={me.id} full={full} today={today} />
          ) : (
            <MyView
              actual={a.members.find((m) => m.memberId === me.id)}
              planned={p.members.find((m) => m.memberId === me.id)}
              member={member}
              cutoff={a.cutoff}
              first={first}
            />
          )}

          {!full && <MyPayslips />}

          <p className="px-1 text-[12px] text-muted">
            근로기준법 기준 참고용 계산이며 노무 자문을 대신하지 않아요. 확정 인건비는 확정된 근무 기록과 게시된 스케줄(주휴 개근 판정)로
            계산해요. 주휴수당은 그 주의 마지막 날이 속한 달에 잡혀요.
          </p>
        </>
      )}
    </div>
  );
}

function Stat({ label, amount, sub, accent }: { label: string; amount: number; sub?: string; accent?: boolean }) {
  return (
    <Card className={cx("p-3.5", accent && "border-accent/40")}>
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-0.5 text-xl font-bold tabular-nums">{formatWon(amount)}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
    </Card>
  );
}

function StoreView({
  actual,
  planned,
  member,
  myMemberId,
  full,
  today,
}: {
  actual: ActualPayroll;
  planned: PlannedPayroll;
  member: ReturnType<typeof memberLookup>;
  myMemberId: string;
  full: boolean;
  today: string;
}) {
  const at = actual.storeTotals!;
  const pt = planned.storeTotals!;
  const ids = [...new Set([...planned.members.map((m) => m.memberId), ...actual.members.map((m) => m.memberId)])];
  const byId = (list: MemberPayroll[], id: string) => list.find((m) => m.memberId === id);
  const inProgress = actual.cutoff < actual.period.to;

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Stat
          label="확정 인건비"
          amount={at.gross}
          sub={`${formatMinutes(at.workMinutes)}${inProgress ? ` · ${shortDate(actual.cutoff)}까지` : ""}`}
          accent
        />
        <Stat label="예정 인건비" amount={pt.gross} sub={`${formatMinutes(pt.workMinutes)} · 스케줄 기준`} />
      </div>
      <Card className="p-3.5">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[13px] tabular-nums">
          {(
            [
              ["기본급", at.basePay, pt.basePay],
              ["주휴수당", at.weeklyHolidayPay, pt.weeklyHolidayPay],
              ["야간 가산", at.nightPremium, pt.nightPremium],
              ["연장 가산", at.overtimePremium, pt.overtimePremium],
              ["휴일 가산", at.holidayPremium, pt.holidayPremium],
            ] as const
          ).map(([label, av, pv]) => (
            <div key={label} className="col-span-2 flex justify-between">
              <dt className="text-muted">{label}</dt>
              <dd>
                {formatWon(av)} <span className="text-muted">/ {formatWon(pv)}</span>
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-1 text-right text-[11px] text-muted">확정 / 예정</p>
      </Card>

      {full ? (
        <>
          <SectionTitle>직원별</SectionTitle>
          {ids.length === 0 ? (
            <EmptyState title="이 달 근무가 없어요" />
          ) : (
            <div className="space-y-2">
              {ids.map((id) => {
                const am = byId(actual.members, id);
                const pm = byId(planned.members, id);
                const m = member(id);
                return (
                  <Card key={id} className="p-3">
                    <div className="flex items-center gap-2">
                      <Avatar name={m.name} color={m.color} size={28} />
                      <span className="font-semibold">{m.name}</span>
                      <span className="ml-auto text-right tabular-nums">
                        <span className="block font-bold">{formatWon(am?.totals.gross ?? 0)}</span>
                        <span className="block text-xs text-muted">예정 {formatWon(pm?.totals.gross ?? 0)}</span>
                      </span>
                    </div>
                    {am && am.breakdown.length > 0 && (
                      <div className="mt-2">
                        <MemberBreakdown result={am} member={member} showDeductions plainSummary />
                      </div>
                    )}
                  </Card>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <>
          <SectionTitle>내 급여</SectionTitle>
          <MyView
            actual={byId(actual.members, myMemberId)}
            planned={byId(planned.members, myMemberId)}
            member={member}
            cutoff={actual.cutoff}
            first={actual.period.from}
          />
        </>
      )}
      <p className="px-1 text-[12px] text-muted">오늘({shortDate(today)}) 이후 근무는 아직 확정되지 않아요.</p>
    </>
  );
}

function MyView({
  actual,
  planned,
  member,
  cutoff,
  first,
}: {
  actual: MemberPayroll | undefined;
  planned: MemberPayroll | undefined;
  member: ReturnType<typeof memberLookup>;
  cutoff: string;
  first: string;
}) {
  if (!actual && !planned) return <EmptyState title="이 달 근무가 없어요" />;
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Stat
          label="확정 급여 (세전)"
          amount={actual?.totals.gross ?? 0}
          sub={`${formatMinutes(actual?.totals.workMinutes ?? 0)}${cutoff >= first ? ` · ${shortDate(cutoff)}까지` : ""}`}
          accent
        />
        <Stat label="이번 달 예상 (스케줄)" amount={planned?.totals.gross ?? 0} sub={formatMinutes(planned?.totals.workMinutes ?? 0)} />
      </div>
      {actual && actual.breakdown.length > 0 ? (
        <MemberBreakdown result={actual} member={member} showDeductions open />
      ) : (
        <p className="px-1 text-sm text-muted">아직 확정된 근무 기록이 없어요.</p>
      )}
    </>
  );
}
