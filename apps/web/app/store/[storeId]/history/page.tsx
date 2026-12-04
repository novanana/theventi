"use client";

import Link from "next/link";
import {
  ROLE_LABEL,
  formatWon,
  shiftSpan,
  type AttendanceRecord,
  type AuditLog,
  type ChangeRequest,
  type FixedSchedule,
  type Role,
  type Shift,
} from "@theventi/shared";
import { dayLabel, shortDate, timeLabel } from "@/lib/calendar";
import { useQuery } from "@/lib/hooks";
import { formatDateTime } from "@/lib/format";
import { hoursSummary } from "@/components/business-hours";
import { fixedSummary } from "@/components/calendar/fixed-schedule";
import { useStore } from "@/components/store-context";
import { Card, EmptyState, Spinner } from "@/components/ui";

type Obj = Record<string, unknown>;

const FIELD_LABEL: Record<string, string> = {
  name: "매장 이름",
  businessHours: "영업시간",
  hoursPlans: "요일별 영업시간",
  employeeScale: "근로자 수",
  payCycle: "급여 주기",
  weekStart: "주 시작 요일",
  visibility: "공개 범위",
  role: "역할",
  position: "포지션",
  displayName: "이름",
  deductionType: "공제 방식",
  status: "상태",
};

const VALUE_LABEL: Record<string, string> = {
  under5: "5인 미만",
  "5plus": "5인 이상",
  monthly: "월급",
  biweekly: "2주",
  weekly: "주급",
  none: "미적용",
  withholding33: "3.3%",
  active: "재직",
  inactive: "퇴사",
  ...ROLE_LABEL,
};

function show(v: unknown): string {
  if (v === null || v === undefined || v === "") return "없음";
  if (typeof v === "string") return VALUE_LABEL[v] ?? v;
  if (typeof v === "boolean") return v ? "켬" : "끔";
  if (Array.isArray(v)) {
    if (v.length === 0) return "없음";
    const plans = v as Array<{ from?: string; days?: Array<{ open: string; close: string } | null> }>;
    if (plans.every((p) => p.from && p.days)) return plans.map((p) => `${p.from!.replaceAll("-", ".")}부터 ${hoursSummary(p.days!, 1)}`).join(" / ");
    return v.map(show).join(", ");
  }
  if (typeof v === "object") {
    const o = v as Obj;
    if ("open" in o && "close" in o) return `${o.open}~${o.close}`;
    return Object.entries(o)
      .map(([k, val]) => `${k === "managerCanViewWages" ? "매니저 시급 열람" : k === "staffCanViewStoreTotal" ? "직원 총 인건비 열람" : k}: ${show(val)}`)
      .join(", ");
  }
  return String(v);
}

function diff(before: unknown, after: unknown): string[] {
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return [];
  const b = before as Obj;
  const a = after as Obj;
  return Object.keys(FIELD_LABEL)
    .filter((k) => k in a && JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .map((k) => `${FIELD_LABEL[k]}: ${show(b[k])} → ${show(a[k])}`);
}

function shiftText(s: Shift): string {
  const sp = shiftSpan(s);
  const extra = [s.breakMinutes ? `휴게 ${s.breakMinutes}분` : null, s.position, s.isHolidayWork ? "휴일근로" : null].filter(Boolean);
  return `${dayLabel(s.businessDate)} ${timeLabel(sp.start)}–${timeLabel(sp.end)}${extra.length ? ` (${extra.join(", ")})` : ""}`;
}

function attendanceText(r: AttendanceRecord): string {
  const nextDay = r.endAt.slice(0, 10) !== r.businessDate;
  return `${dayLabel(r.businessDate)} ${r.startAt.slice(11)}–${nextDay ? "익일 " : ""}${r.endAt.slice(11)}${r.breakMinutes ? ` (휴게 ${r.breakMinutes}분)` : ""}`;
}

const REQUEST_LABEL: Record<ChangeRequest["type"], string> = { swap: "교대", leave: "휴무", correction: "기록 정정" };
const STATUS_LABEL: Record<ChangeRequest["status"], string> = {
  pending: "대기",
  accepted: "상대 수락",
  approved: "승인",
  rejected: "반려",
  cancelled: "취소",
};

function describe(log: AuditLog, nameOf: (id: string | null) => string): { title: string; lines: string[] } {
  const subject = nameOf(log.subjectUserId);
  const after = log.after as Obj | null;
  const before = log.before as Obj | null;
  switch (log.entity) {
    case "store":
      return log.action === "create"
        ? { title: "매장을 만들었습니다", lines: [] }
        : { title: "매장 설정을 변경했습니다", lines: diff(before, after) };
    case "invite":
      return log.action === "create"
        ? { title: `${show(after?.role)} 초대 코드를 만들었습니다`, lines: [String(after?.code ?? "")] }
        : { title: "초대 코드를 취소했습니다", lines: [String(before?.code ?? "")] };
    case "member":
      if (log.action === "create") return { title: `${subject}님이 매장에 참여했습니다`, lines: [`역할: ${show(after?.role)}`] };
      if (after?.status === "inactive" && before?.status === "active") return { title: `${subject}님을 매장에서 내보냈습니다`, lines: [] };
      if (JSON.stringify(before?.fixedSchedule ?? null) !== JSON.stringify(after?.fixedSchedule ?? null)) {
        const fs = after?.fixedSchedule as FixedSchedule | null | undefined;
        return {
          title: `${subject}님의 고정 스케줄을 ${fs ? "설정" : "해제"}했습니다`,
          lines: fs ? [`${fixedSummary(fs) ?? ""}`, `${fs.from}부터`] : [],
        };
      }
      return { title: `${subject}님의 정보를 변경했습니다`, lines: diff(before, after) };
    case "wage_rate":
      if (!after) return { title: `${subject}님의 시급을 변경했습니다`, lines: [] };
      return {
        title: `${subject}님의 시급을 설정했습니다`,
        lines: [
          `${before ? formatWon(before.hourlyWage as number) : "없음"} → ${formatWon(after.hourlyWage as number)}`,
          `적용 시작일 ${after.effectiveFrom}`,
        ],
      };
    case "shift": {
      const a = log.after as Shift | null;
      const b = log.before as Shift | null;
      if (log.action === "create" && a) return { title: `${subject}님 근무를 추가했습니다`, lines: [shiftText(a)] };
      if (log.action === "delete" && b) return { title: `${subject}님 근무를 삭제했습니다`, lines: [shiftText(b)] };
      return { title: `${subject}님 근무를 변경했습니다`, lines: b && a ? [`${shiftText(b)} → ${shiftText(a)}`] : [] };
    }
    case "attendance": {
      const a = log.after as AttendanceRecord | null;
      const b = log.before as AttendanceRecord | null;
      if (log.action === "create" && a?.absent) {
        return { title: `${subject}님 ${dayLabel(a.businessDate)} 근무를 결근으로 기록했습니다`, lines: [] };
      }
      if (log.action === "create" && a) {
        return {
          title: `${subject}님이 근무시간을 기록했습니다`,
          lines: [attendanceText(a), a.status === "approved" ? "스케줄과 일치해 자동 확정" : "확인 필요"],
        };
      }
      if (log.action === "delete" && b) return { title: `${subject}님 근무 기록을 삭제했습니다`, lines: [attendanceText(b)] };
      if (a && b) {
        const changed = attendanceText(a) !== attendanceText(b);
        const verb = a.status === "approved" && b.status !== "approved" ? `${changed ? "수정해 " : ""}확정했습니다` : "수정했습니다";
        return { title: `${subject}님 근무 기록을 ${verb}`, lines: changed ? [`${attendanceText(b)} → ${attendanceText(a)}`] : [attendanceText(a)] };
      }
      return { title: "근무 기록 변경", lines: [] };
    }
    case "request": {
      const a = log.after as ChangeRequest | null;
      if (!a) return { title: "요청 변경", lines: [] };
      const kind = REQUEST_LABEL[a.type];
      if (log.action === "create") return { title: `${subject}님이 ${kind} 요청을 보냈습니다`, lines: [a.date ? dayLabel(a.date) : ""].filter(Boolean) };
      return { title: `${subject}님의 ${kind} 요청: ${STATUS_LABEL[a.status]}`, lines: a.decisionNote ? [a.decisionNote] : [] };
    }
    case "payroll_period":
      return {
        title: log.reason ?? "정산을 마감했습니다",
        lines: [`명세서 ${String(after?.payslips ?? 0)}건 · 지급 합계 ${formatWon(Number(after?.total ?? 0))}`],
      };
    case "payslip": {
      const m = Number(String(after?.month ?? "").slice(5));
      if (after?.disputeNote) return { title: `${subject}님이 ${m}월 명세서에 이의를 제기했습니다`, lines: [String(after.disputeNote)] };
      return { title: `${subject}님이 ${m}월 명세서를 확인했습니다`, lines: [] };
    }
    case "adjustment": {
      const x = (after ?? before) as Obj | null;
      const amount = Number(x?.amount ?? 0);
      return {
        title: `${subject}님 ${Number(String(x?.month ?? "").slice(5))}월 정정 항목을 ${log.action === "delete" ? "삭제" : "추가"}했습니다`,
        lines: [`${amount > 0 ? "+" : ""}${formatWon(amount)}`],
      };
    }
    case "schedule": {
      const week = String(after?.weekStartDate ?? "");
      if (log.reason === "스케줄 게시") return { title: `${shortDate(week)} 주 스케줄을 게시했습니다`, lines: [] };
      return {
        title: `${shortDate(week)} 주에 스케줄을 복사했습니다`,
        lines: [`${shortDate(String(after?.copiedFrom ?? ""))} 주 근무 ${String(after?.shiftCount ?? 0)}건`],
      };
    }
  }
}

export default function HistoryPage() {
  const { store, can } = useStore();
  const logs = useQuery((r) => r.listAuditLogs(store.id), [store.id]);
  const members = useQuery((r) => r.listMembers(store.id, { includeInactive: true }), [store.id]);

  const names = new Map<string, { name: string; role: Role }>(
    (members.data ?? []).map((m) => [m.user.id, { name: m.user.name, role: m.member.role }]),
  );
  const nameOf = (id: string | null) => (id ? (names.get(id)?.name ?? "(퇴사자)") : "");

  return (
    <div>
      <Link href={`/store/${store.id}/settings`} className="text-sm text-muted hover:text-text">
        ← 설정
      </Link>
      <h1 className="mt-2 text-xl font-bold">변경 이력</h1>
      <p className="mb-4 mt-1 text-sm text-muted">
        {can("audit.viewAll") ? "매장의 모든 변경 기록입니다." : "나와 관련된 변경 기록입니다."} 기록은 수정·삭제할 수 없어요.
      </p>

      {logs.loading ? (
        <Spinner />
      ) : !logs.data || logs.data.length === 0 ? (
        <EmptyState title="아직 기록이 없어요" />
      ) : (
        <Card className="p-0">
          <ol className="divide-y divide-border">
            {logs.data.map((log) => {
              const { title, lines } = describe(log, nameOf);
              const actor = names.get(log.actorId);
              return (
                <li key={log.id} className="px-4 py-3">
                  <p className="text-[15px] font-medium">{title}</p>
                  {lines.filter(Boolean).map((l) => (
                    <p key={l} className="text-sm text-muted">
                      {l}
                    </p>
                  ))}
                  {log.reason && <p className="text-sm text-muted">사유: {log.reason}</p>}
                  <p className="mt-1 text-xs text-muted">
                    {actor ? `${actor.name} (${ROLE_LABEL[actor.role]})` : nameOf(log.actorId)} · {formatDateTime(log.createdAt)}
                  </p>
                </li>
              );
            })}
          </ol>
        </Card>
      )}
    </div>
  );
}
