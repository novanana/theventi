"use client";

import { useState } from "react";
import { SEGMENT_LABEL, type MemberPayroll } from "@theventi/payroll-engine";
import { formatWon, type PlannedPayroll } from "@theventi/shared";
import { formatMinutes, shortDate } from "@/lib/calendar";
import { Avatar, cx } from "@/components/ui";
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

function MemberBreakdown({ result, member }: { result: MemberPayroll; member: MemberLookup }) {
  const m = member(result.memberId);
  return (
    <details className="group rounded-xl bg-surface-2 px-3 py-2">
      <summary className="flex cursor-pointer list-none items-center gap-2">
        <Avatar name={m.name} color={m.color} size={24} />
        <span className="font-medium">{m.name}</span>
        <span className="text-xs text-muted">{formatMinutes(result.totals.workMinutes)}</span>
        <span className="ml-auto font-semibold tabular-nums">{formatWon(result.totals.gross)}</span>
      </summary>
      <table className="mt-2 w-full text-[12.5px] tabular-nums">
        <tbody>
          {result.breakdown.map((l, i) => (
            <tr key={i} className="border-t border-border/60">
              <td className="py-1 pr-2 text-muted">{shortDate(l.date)}</td>
              <td className="py-1 pr-2">{SEGMENT_LABEL[l.segmentType]}</td>
              <td className="py-1 pr-2 text-muted">
                {formatMinutes(l.minutes)} × {l.hourlyWage.toLocaleString("ko-KR")}
                {l.ratePct !== 100 && ` × ${l.ratePct / 100}`}
              </td>
              <td className="py-1 text-right">{formatWon(l.amount)}</td>
            </tr>
          ))}
          {result.weeklyHoliday
            .filter((w) => !w.eligible)
            .map((w) => (
              <tr key={w.weekStart} className="border-t border-border/60 text-muted">
                <td className="py-1 pr-2">{shortDate(w.weekEnd)}</td>
                <td className="py-1 pr-2" colSpan={3}>
                  주휴수당 없음 —{" "}
                  {w.reason === "under_min_hours"
                    ? `주 소정근로 ${formatMinutes(w.scheduledMinutes)} (15시간 미만)`
                    : w.reason === "absent"
                      ? "결근"
                      : "시급 미설정"}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      {result.warnings.some((w) => w.code === "missing_wage") && (
        <p className="mt-1 text-[12px] text-warn">시급이 설정되지 않은 근무가 있어 0원으로 계산했어요.</p>
      )}
      {result.warnings.some((w) => w.code === "below_min_wage") && (
        <p className="mt-1 text-[12px] text-warn">시급이 최저임금보다 낮아요.</p>
      )}
    </details>
  );
}
