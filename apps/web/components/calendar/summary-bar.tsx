"use client";

import { useState } from "react";
import { formatWon, type PlannedPayroll } from "@theventi/shared";
import { formatMinutes } from "@/lib/calendar";
import { MemberBreakdown } from "@/components/payroll/breakdown";
import { cx } from "@/components/ui";
import { WarningList, type MemberLookup } from "./common";

/**
 * 상단 요약바 (PRD 9장): 예정 인건비 · 총 근무시간 · 경고.
 * 눌러서 직원별 금액과 계산 근거(시간 × 시급 × 배율)를 펼친다 (PAY-03).
 */
export function SummaryBar({
  label,
  payroll,
  workMinutes,
  dayAmount,
  member,
  myMemberId,
}: {
  label: string;
  payroll: PlannedPayroll | undefined;
  workMinutes: number;
  /** 일간 보기: 그날 근무분 금액 (주휴 제외) */
  dayAmount?: number | null;
  member: MemberLookup;
  myMemberId: string;
}) {
  const [open, setOpen] = useState(false);
  const warnings = payroll?.warnings ?? [];
  const self = payroll?.members.find((m) => m.memberId === myMemberId);
  const storeAmount = dayAmount !== undefined ? dayAmount : (payroll?.storeTotals?.gross ?? null);

  let headline: { title: string; amount: number; minutes: number } | null = null;
  if (storeAmount !== null && payroll?.storeTotals) {
    headline = { title: `${label} 예정 인건비`, amount: storeAmount, minutes: workMinutes };
  } else if (self) {
    // 매장 합계를 볼 수 없으면 금액·시간 모두 내 것 기준
    const day = dayAmount !== undefined ? self.daily[payroll!.period.from] : undefined;
    headline = {
      title: `${label} 내 예상 급여`,
      amount: dayAmount !== undefined ? (day?.amount ?? 0) : self.totals.gross,
      minutes: dayAmount !== undefined ? (day?.workMinutes ?? 0) : self.totals.workMinutes,
    };
  }

  const canExpand = (payroll?.members.length ?? 0) > 0;

  return (
    <div className="rounded-2xl border border-border bg-surface">
      <button
        className="flex w-full items-center gap-3 px-4 py-3 text-left disabled:cursor-default"
        onClick={() => setOpen((o) => !o)}
        disabled={!canExpand}
        aria-expanded={open}
      >
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted">{headline?.title ?? `${label} 총 근무`}</p>
          <p className="text-xl font-bold tabular-nums">{headline ? formatWon(headline.amount) : formatMinutes(workMinutes)}</p>
        </div>
        <div className="text-right text-xs text-muted">
          {headline && <p>{storeAmount !== null && payroll?.storeTotals ? "총 근무" : "내 근무"} {formatMinutes(headline.minutes)}</p>}
          {warnings.length > 0 && <p className="font-semibold text-warn">경고 {warnings.length}건</p>}
        </div>
        {canExpand && <span className={cx("text-muted transition-transform", open && "rotate-180")}>▾</span>}
      </button>
      {open && payroll && (
        <div className="space-y-3 border-t border-border px-4 py-3">
          <WarningList warnings={warnings} member={member} />
          {payroll.members
            .filter((m) => m.totals.gross > 0 || m.totals.workMinutes > 0)
            .map((m) => (
              <MemberBreakdown key={m.memberId} result={m} member={member} />
            ))}
          <p className="text-[11.5px] text-muted">
            예정 인건비는 스케줄 기준 참고용 계산이에요. 주휴수당은 그 주 마지막 날에 잡히고, 공제 전 금액이에요.
          </p>
        </div>
      )}
      {!open && warnings.length > 0 && (
        <div className="border-t border-border px-4 py-2">
          <WarningList warnings={warnings.slice(0, 2)} member={member} />
        </div>
      )}
    </div>
  );
}
