"use client";

import { useState } from "react";
import {
  attendanceEditSchema,
  minutesToHhmm,
  type AttendanceEdit,
  type AttendanceFlag,
  type AttendanceRecord,
} from "@theventi/shared";
import { BREAK_OPTIONS, formatMinutes } from "@/lib/calendar";
import { Badge, Button, ErrorText, Field, Input, Select } from "@/components/ui";

export const FLAG_LABEL: Record<AttendanceFlag, string> = {
  no_shift: "스케줄 없음",
  early_in: "일찍 시작",
  late_in: "늦게 시작",
  early_out: "일찍 끝남",
  late_out: "늦게 끝남",
  edited: "관리자 수정",
};

/** 근무 기록 시각 선택지: 5분 단위 */
const TIME_OPTIONS_5: string[] = Array.from({ length: 288 }, (_, i) => minutesToHhmm(i * 5));

export function StatusBadge({ record }: { record: AttendanceRecord }) {
  if (record.status === "pending") return <Badge tone="warn">확인 필요</Badge>;
  return <Badge tone="ok">확정</Badge>;
}

const toM = (local: string) => Date.parse(`${local}:00Z`) / 60000;

export function recordMinutes(r: AttendanceRecord): number {
  return Math.max(0, toM(r.endAt) - toM(r.startAt) - r.breakMinutes);
}

export function recordTimes(r: AttendanceRecord): string {
  const nextDay = r.endAt.slice(0, 10) !== r.businessDate;
  return `${r.startAt.slice(11)} – ${nextDay ? "익일 " : ""}${r.endAt.slice(11)}`;
}

export function recordToEdit(r: AttendanceRecord): AttendanceEdit {
  return { businessDate: r.businessDate, clockIn: r.startAt.slice(11), clockOut: r.endAt.slice(11), breakMinutes: r.breakMinutes };
}

/**
 * 근무시간 입력 폼 (직원 입력·정정 요청·관리자 수정 공용).
 * reasonLabel 을 주면 사유가 필수.
 */
export function AttendanceEditForm({
  initial,
  submitLabel,
  reasonLabel,
  pending,
  error,
  hint,
  onSubmit,
}: {
  initial: AttendanceEdit;
  submitLabel: string;
  reasonLabel?: string;
  pending: boolean;
  error: string | null;
  hint?: (form: AttendanceEdit) => React.ReactNode;
  onSubmit: (edit: AttendanceEdit, reason: string) => void;
}) {
  const [form, setForm] = useState<AttendanceEdit>(initial);
  const [reason, setReason] = useState("");
  const parsed = attendanceEditSchema.safeParse(form);
  const hm = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
  const span = (hm(form.clockOut) - hm(form.clockIn) + 1440) % 1440 || 1440;
  const overnight = hm(form.clockOut) <= hm(form.clockIn);
  const needReason = reasonLabel !== undefined;
  const options = (v: string) => (TIME_OPTIONS_5.includes(v) ? TIME_OPTIONS_5 : [...TIME_OPTIONS_5, v].sort());

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed.success && (!needReason || reason.trim())) onSubmit(form, reason.trim());
      }}
    >
      <Field label="근무일">
        <Input type="date" value={form.businessDate} onChange={(e) => e.target.value && setForm({ ...form, businessDate: e.target.value })} />
      </Field>
      {hint?.(form)}
      <div className="grid grid-cols-3 gap-2">
        <Field label="시작">
          <Select value={form.clockIn} onChange={(e) => setForm({ ...form, clockIn: e.target.value })}>
            {options(form.clockIn).map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        <Field label={overnight ? "종료(다음 날)" : "종료"}>
          <Select value={form.clockOut} onChange={(e) => setForm({ ...form, clockOut: e.target.value })}>
            {options(form.clockOut).map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        <Field label="휴게">
          <Select value={form.breakMinutes} onChange={(e) => setForm({ ...form, breakMinutes: Number(e.target.value) })}>
            {[...new Set([...BREAK_OPTIONS, form.breakMinutes])].sort((a, b) => a - b).map((b) => (
              <option key={b} value={b}>
                {b === 0 ? "없음" : `${b}분`}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <p className="text-sm text-muted">실근무 {formatMinutes(Math.max(0, span - form.breakMinutes))}</p>
      {needReason && (
        <Field label={reasonLabel}>
          <Input value={reason} maxLength={200} placeholder="예: 마감 정리로 30분 더 일했어요" onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
      <ErrorText>{(!parsed.success && parsed.error.issues[0]?.message) || error}</ErrorText>
      <Button type="submit" size="lg" disabled={!parsed.success || (needReason && !reason.trim()) || pending}>
        {submitLabel}
      </Button>
    </form>
  );
}
