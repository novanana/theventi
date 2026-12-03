"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import type { MemberPayroll } from "@theventi/payroll-engine";
import { formatWon, type Payslip } from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import { formatMinutes } from "@/lib/calendar";
import { formatDateTime } from "@/lib/format";
import { useStore } from "@/components/store-context";
import { Badge, Button, Card, EmptyState, ErrorText, Spinner, buttonClass, cx } from "@/components/ui";
import { MemberBreakdown } from "@/components/payroll/breakdown";
import { payslipStatus } from "@/components/payroll/settlement";

const DEDUCTION_LABEL: Record<string, string> = { income_tax: "소득세 (3%)", local_income_tax: "지방소득세 (0.3%)" };

/**
 * 급여명세서 (SCR-PAYSLIP, PRD 8.4): 정산 마감 시점 스냅샷.
 * 'PDF로 저장'은 브라우저 인쇄 → PDF 저장을 쓴다 (서버 PDF 생성은 Supabase 연결 단계).
 */
export default function PayslipPage() {
  const { payslipId } = useParams<{ payslipId: string }>();
  const { store, me, can } = useStore();
  const slip = useQuery((r) => r.getPayslip(payslipId), [payslipId]);

  if (slip.loading) return <Spinner />;
  if (!slip.data) return <EmptyState title="명세서를 볼 수 없어요">{slip.error?.message}</EmptyState>;
  const p = slip.data;
  const result = p.result as MemberPayroll | null;
  const t = result?.totals;
  const [y, m] = p.month.split("-");
  const mine = p.memberId === me.id;
  const status = payslipStatus(p);
  const deductionTotal = p.deductions.reduce((a, d) => a + d.amount, 0);
  const days = result ? Object.values(result.daily).filter((d) => d.workMinutes > 0).length : 0;

  const pay: Array<[string, number]> = t
    ? ([
        ["기본급", t.basePay],
        ["주휴수당", t.weeklyHolidayPay],
        ["야간근로 가산", t.nightPremium],
        ["연장근로 가산", t.overtimePremium],
        ["휴일근로 가산", t.holidayPremium],
      ] as Array<[string, number]>).filter(([, v], i) => i === 0 || v !== 0)
    : [];

  return (
    <div className="space-y-3 print:space-y-2 print:text-[12px]">
      <div className="flex items-center justify-between print:hidden">
        <Link href={`/store/${store.id}/payroll`} className="text-sm text-muted hover:text-text">
          ← 인건비
        </Link>
        <Button size="sm" variant="secondary" onClick={() => window.print()}>
          PDF로 저장 · 인쇄
        </Button>
      </div>

      <Card className="space-y-4 print:border-0 print:p-0 print:shadow-none">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm text-muted">{p.snapshot.storeName}</p>
            <h1 className="text-xl font-bold">
              {y}년 {Number(m)}월 급여명세서
            </h1>
            <p className="mt-1 text-[15px]">
              <b>{p.snapshot.memberName}</b>
              {p.snapshot.position && <span className="text-muted"> · {p.snapshot.position}</span>}
            </p>
          </div>
          <span className="print:hidden">
            <Badge tone={status.tone}>{status.label}</Badge>
          </span>
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl bg-surface-2 p-3 text-[13px] tabular-nums print:bg-transparent print:p-0">
          <dt className="text-muted">정산 기간</dt>
          <dd className="text-right">
            {y}.{m}.01 – {result?.period.to.slice(5).replace("-", ".") ?? ""}
          </dd>
          <dt className="text-muted">근무일 · 근무시간</dt>
          <dd className="text-right">
            {days}일 · {formatMinutes(t?.workMinutes ?? 0)}
          </dd>
          {(t?.nightMinutes ?? 0) > 0 && (
            <>
              <dt className="text-muted">야간근로</dt>
              <dd className="text-right">{formatMinutes(t!.nightMinutes)}</dd>
            </>
          )}
          {(t?.overtimeMinutes ?? 0) > 0 && (
            <>
              <dt className="text-muted">연장근로</dt>
              <dd className="text-right">{formatMinutes(t!.overtimeMinutes)}</dd>
            </>
          )}
          {(t?.holidayMinutes ?? 0) > 0 && (
            <>
              <dt className="text-muted">휴일근로</dt>
              <dd className="text-right">{formatMinutes(t!.holidayMinutes)}</dd>
            </>
          )}
          <dt className="text-muted">시급</dt>
          <dd className="text-right">
            {p.snapshot.hourlyWages.map((w, i) => (
              <span key={w.from} className="block">
                {formatWon(w.hourlyWage)}
                {p.snapshot.hourlyWages.length > 1 && i > 0 && <span className="text-muted"> ({w.from.slice(5).replace("-", "/")}~)</span>}
              </span>
            ))}
          </dd>
        </dl>

        <section>
          <h2 className="mb-1 text-sm font-semibold">지급</h2>
          <table className="w-full text-[14px] tabular-nums">
            <tbody>
              {pay.map(([label, v]) => (
                <Row key={label} label={label} value={v} />
              ))}
              {p.adjustments.map((a) => (
                <Row key={a.id} label={`정정: ${a.reason}`} value={a.amount} />
              ))}
              <Row label="지급 합계" value={p.gross} strong />
            </tbody>
          </table>
        </section>

        <section>
          <h2 className="mb-1 text-sm font-semibold">공제</h2>
          <table className="w-full text-[14px] tabular-nums">
            <tbody>
              {p.deductions.length === 0 ? (
                <Row label="공제 없음" value={0} />
              ) : (
                p.deductions.map((d) => <Row key={d.type} label={DEDUCTION_LABEL[d.type] ?? d.type} value={-d.amount} />)
              )}
              {p.deductions.length > 0 && <Row label="공제 합계" value={-deductionTotal} strong />}
            </tbody>
          </table>
        </section>

        <div className="flex items-baseline justify-between rounded-xl bg-accent-soft px-4 py-3 print:border print:border-border print:bg-transparent">
          <span className="font-semibold">실지급액</span>
          <span className="text-2xl font-bold tabular-nums">{formatWon(p.net)}</span>
        </div>

        {result && result.breakdown.length > 0 && (
          <MemberBreakdown
            result={result}
            member={() => ({ id: p.memberId, userId: "", name: p.snapshot.memberName, color: "#999", position: p.snapshot.position })}
            plainSummary
            open
          />
        )}

        <p className="text-[11.5px] text-muted">
          {formatDateTime(p.issuedAt)} 정산 마감 시점 기준으로 고정된 명세서예요. 근로기준법 기준 참고용 계산이며, 마감 후 정정은 다음 달 정정 항목으로 반영돼요.
          {p.acknowledgedAt && ` ${formatDateTime(p.acknowledgedAt)} ${p.snapshot.memberName}님 확인.`}
        </p>
      </Card>

      {p.disputeNote && (
        <Card className="border-warn/50 print:hidden">
          <p className="text-sm font-semibold text-warn">이의 제기 · {formatDateTime(p.disputedAt!)}</p>
          <p className="mt-1 whitespace-pre-wrap text-[15px]">{p.disputeNote}</p>
          {can("payroll.lock") && (
            <Link href={`/store/${store.id}/payroll`} className={buttonClass("secondary", "sm", "mt-3")}>
              다음 달 정정 항목 추가하기 →
            </Link>
          )}
        </Card>
      )}

      {mine && !p.acknowledgedAt && <Respond payslip={p} />}
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <tr className={cx(strong && "border-t border-border font-semibold")}>
      <td className={cx("py-1", !strong && "text-muted")}>{label}</td>
      <td className="py-1 text-right">{formatWon(value)}</td>
    </tr>
  );
}

/** 직원: 확인 또는 이의 제기 */
function Respond({ payslip }: { payslip: Payslip }) {
  const ack = useMutation((r) => r.acknowledgePayslip(payslip.id));
  const dispute = useMutation((r, note: string) => r.disputePayslip(payslip.id, note));
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState(payslip.disputeNote ?? "");

  return (
    <Card className="space-y-3 print:hidden">
      <p className="text-sm">
        내용이 맞으면 <b>확인</b>을 눌러 주세요. 확인한 시각이 남아 사장님과 합의한 근거가 돼요. 다른 점이 있으면 이의 제기로 알려 주세요.
      </p>
      {writing ? (
        <form
          className="space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await dispute.run(note)) setWriting(false);
          }}
        >
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            rows={3}
            placeholder="예: 11/12에 30분 더 일했는데 빠졌어요"
            className="w-full rounded-xl border border-border bg-surface p-3 text-[15px] outline-none focus:border-accent"
          />
          <ErrorText>{dispute.error}</ErrorText>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={!note.trim() || dispute.pending}>
              이의 제기 보내기
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setWriting(false)}>
              취소
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          <Button className="flex-1" onClick={() => ack.run()} disabled={ack.pending}>
            확인했어요
          </Button>
          <Button variant="secondary" onClick={() => setWriting(true)}>
            {payslip.disputeNote ? "이의 내용 고치기" : "이의 제기"}
          </Button>
        </div>
      )}
      <ErrorText>{ack.error}</ErrorText>
    </Card>
  );
}
