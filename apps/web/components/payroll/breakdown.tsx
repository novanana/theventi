"use client";

import { SEGMENT_LABEL, type MemberPayroll } from "@theventi/payroll-engine";
import { formatWon } from "@theventi/shared";
import { formatMinutes, shortDate } from "@/lib/calendar";
import { Avatar } from "@/components/ui";
import type { MemberLookup } from "@/components/calendar/common";

/** 직원 1명의 계산 근거 (PAY-03): 구간별 시간 × 시급 × 배율 */
export function MemberBreakdown({
  result,
  member,
  showDeductions = false,
  open = false,
  plainSummary = false,
}: {
  result: MemberPayroll;
  member: MemberLookup;
  showDeductions?: boolean;
  open?: boolean;
  /** 이름이 이미 보이는 곳에서는 "계산 근거" 로만 표시 */
  plainSummary?: boolean;
}) {
  const m = member(result.memberId);
  return (
    <details className="group rounded-xl bg-surface-2 px-3 py-2" open={open}>
      {plainSummary ? (
        <summary className="cursor-pointer text-[13px] font-medium text-muted">
          계산 근거 · {formatMinutes(result.totals.workMinutes)}
        </summary>
      ) : (
        <summary className="flex cursor-pointer list-none items-center gap-2">
        <Avatar name={m.name} color={m.color} size={24} />
        <span className="font-medium">{m.name}</span>
        <span className="text-xs text-muted">{formatMinutes(result.totals.workMinutes)}</span>
        <span className="ml-auto font-semibold tabular-nums">{formatWon(result.totals.gross)}</span>
      </summary>
      )}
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
      {showDeductions && (
        <dl className="mt-2 space-y-0.5 border-t border-border pt-2 text-[13px] tabular-nums">
          <div className="flex justify-between">
            <dt className="text-muted">지급 합계</dt>
            <dd className="font-semibold">{formatWon(result.totals.gross)}</dd>
          </div>
          {result.deductionLines.map((d) => (
            <div key={d.type} className="flex justify-between text-muted">
              <dt>{d.type === "income_tax" ? "소득세 (3%)" : "지방소득세 (0.3%)"}</dt>
              <dd>−{formatWon(d.amount)}</dd>
            </div>
          ))}
          <div className="flex justify-between">
            <dt className="text-muted">실지급 예상</dt>
            <dd className="font-bold">{formatWon(result.totals.net)}</dd>
          </div>
        </dl>
      )}
      {result.warnings.some((w) => w.code === "missing_wage") && (
        <p className="mt-1 text-[12px] text-warn">시급이 설정되지 않은 근무가 있어 0원으로 계산했어요.</p>
      )}
      {result.warnings.some((w) => w.code === "below_min_wage") && (
        <p className="mt-1 text-[12px] text-warn">시급이 최저임금보다 낮아요.</p>
      )}
    </details>
  );
}
