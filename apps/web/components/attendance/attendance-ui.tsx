"use client";

import { useState } from "react";
import {
  attendanceEditSchema,
  isoToLocal,
  type AttendanceEdit,
  type AttendanceFlag,
  type AttendanceRecord,
} from "@theventi/shared";
import { BREAK_OPTIONS, formatMinutes, TIME_OPTIONS } from "@/lib/calendar";
import { formatClock } from "@/lib/format";
import { Badge, Button, ErrorText, Field, Input, Select } from "@/components/ui";

export const FLAG_LABEL: Record<AttendanceFlag, string> = {
  no_shift: "스케줄 없음",
  early_in: "일찍 출근",
  late_in: "늦게 출근",
  early_out: "일찍 퇴근",
  late_out: "늦게 퇴근",
  edited: "수정됨",
};

export function StatusBadge({ record }: { record: AttendanceRecord }) {
  if (record.status === "working") return <Badge tone="accent">근무 중</Badge>;
  if (record.status === "pending") return <Badge tone="warn">확인 필요</Badge>;
  return <Badge tone="ok">확정</Badge>;
}

export function recordMinutes(r: AttendanceRecord, now = Date.now()): number {
  const end = r.clockOutAt ? Date.parse(r.clockOutAt) : now;
  return Math.max(0, Math.round((end - Date.parse(r.clockInAt)) / 60000) - (r.clockOutAt ? r.breakMinutes : 0));
}

export function recordTimes(r: AttendanceRecord, tz: string): string {
  return `${formatClock(r.clockInAt, tz)} – ${r.clockOutAt ? formatClock(r.clockOutAt, tz) : "근무 중"}`;
}

/** 기록 → 편집 폼 초기값 (현지 시각) */
export function recordToEdit(r: AttendanceRecord, tz: string): AttendanceEdit {
  const out = r.clockOutAt ?? new Date().toISOString();
  return {
    businessDate: r.businessDate,
    clockIn: roundTo15(isoToLocal(r.clockInAt, tz, "floor").slice(11)),
    clockOut: roundTo15(isoToLocal(out, tz, "ceil").slice(11)),
    breakMinutes: r.breakMinutes,
  };
}

function roundTo15(hhmm: string): string {
  const m = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const r = (Math.round(m / 15) * 15) % 1440;
  return `${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
}

/** 출퇴근 시각 편집 폼 (정정 요청·관리자 수정 공용). 사유 필수 */
export function AttendanceEditForm({
  initial,
  submitLabel,
  reasonLabel,
  pending,
  error,
  onSubmit,
}: {
  initial: AttendanceEdit;
  submitLabel: string;
  reasonLabel: string;
  pending: boolean;
  error: string | null;
  onSubmit: (edit: AttendanceEdit, reason: string) => void;
}) {
  const [form, setForm] = useState<AttendanceEdit>(initial);
  const [reason, setReason] = useState("");
  const parsed = attendanceEditSchema.safeParse(form);
  const toM = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
  const span = (toM(form.clockOut) - toM(form.clockIn) + 1440) % 1440 || 1440;
  const overnight = toM(form.clockOut) <= toM(form.clockIn);
  // 시간 선택지: 15분 단위 + 현재 값 (분 단위 기록을 그대로 둘 수 있게)
  const options = (v: string) => (TIME_OPTIONS.includes(v) ? TIME_OPTIONS : [...TIME_OPTIONS, v].sort());

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed.success && reason.trim()) onSubmit(form, reason.trim());
      }}
    >
      <Field label="근무일">
        <Input type="date" value={form.businessDate} onChange={(e) => e.target.value && setForm({ ...form, businessDate: e.target.value })} />
      </Field>
      <div className="grid grid-cols-3 gap-2">
        <Field label="출근">
          <Select value={form.clockIn} onChange={(e) => setForm({ ...form, clockIn: e.target.value })}>
            {options(form.clockIn).map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        <Field label={overnight ? "퇴근(다음 날)" : "퇴근"}>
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
      <Field label={reasonLabel}>
        <Input value={reason} maxLength={200} placeholder="예: 퇴근 버튼을 늦게 눌렀어요" onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorText>{(!parsed.success && parsed.error.issues[0]?.message) || error}</ErrorText>
      <Button type="submit" size="lg" disabled={!parsed.success || !reason.trim() || pending}>
        {submitLabel}
      </Button>
    </form>
  );
}
