"use client";

import { useEffect, useState } from "react";
import {
  formatWon,
  shiftInputSchema,
  shiftSpan,
  shiftToInput,
  shiftWorkMinutes,
  hhmmToMinutes,
  type Shift,
  type ShiftChange,
  type ShiftChangePreview,
  type ShiftInput,
} from "@theventi/shared";
import { getBackend } from "@/lib/backend";
import { useMutation, useQuery } from "@/lib/hooks";
import { formatDateTime } from "@/lib/format";
import { BREAK_OPTIONS, dayLabel, formatMinutes, POSITION_SUGGESTIONS, TIME_OPTIONS, timeLabel } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { Avatar, Button, ErrorText, Field, Input, Select } from "@/components/ui";
import { BottomSheet, WarningList, type MemberInfo, type MemberLookup } from "./common";

export type SheetTarget =
  | { kind: "create"; defaults: Partial<ShiftInput> & { businessDate: string } }
  | { kind: "edit"; shift: Shift };

export function ShiftSheet({
  target,
  members,
  member,
  onClose,
}: {
  target: SheetTarget;
  members: MemberInfo[];
  member: MemberLookup;
  onClose: () => void;
}) {
  const { can } = useStore();
  const editable = can("schedule.edit");
  if (!editable && target.kind === "edit") {
    return (
      <BottomSheet title="근무 상세" onClose={onClose}>
        <ShiftDetail shift={target.shift} member={member} />
        <ShiftHistory shiftId={target.shift.id} member={member} />
      </BottomSheet>
    );
  }
  return (
    <BottomSheet title={target.kind === "edit" ? "근무 수정" : "근무 추가"} onClose={onClose}>
      <ShiftForm target={target} members={members} member={member} onDone={onClose} />
      {target.kind === "edit" && <ShiftHistory shiftId={target.shift.id} member={member} />}
    </BottomSheet>
  );
}

function ShiftDetail({ shift, member }: { shift: Shift; member: MemberLookup }) {
  const m = member(shift.memberId);
  const { start, end } = shiftSpan(shift);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <Avatar name={m.name} color={m.color} />
        <div>
          <p className="font-semibold">{m.name}</p>
          <p className="text-sm text-muted">{dayLabel(shift.businessDate)}</p>
        </div>
      </div>
      <dl className="grid grid-cols-[5rem_1fr] gap-y-2 text-[15px]">
        <dt className="text-muted">시간</dt>
        <dd>
          {timeLabel(start)} – {timeLabel(end)}
        </dd>
        <dt className="text-muted">휴게</dt>
        <dd>{shift.breakMinutes}분</dd>
        <dt className="text-muted">실근무</dt>
        <dd>{formatMinutes(shiftWorkMinutes(shift))}</dd>
        {shift.position && (
          <>
            <dt className="text-muted">포지션</dt>
            <dd>{shift.position}</dd>
          </>
        )}
        {shift.note && (
          <>
            <dt className="text-muted">메모</dt>
            <dd>{shift.note}</dd>
          </>
        )}
        {shift.isHolidayWork && (
          <>
            <dt className="text-muted">구분</dt>
            <dd>휴일근로</dd>
          </>
        )}
      </dl>
    </div>
  );
}

function ShiftForm({
  target,
  members,
  member,
  onDone,
}: {
  target: SheetTarget;
  members: MemberInfo[];
  member: MemberLookup;
  onDone: () => void;
}) {
  const { store } = useStore();
  const initial: ShiftInput =
    target.kind === "edit"
      ? shiftToInput(target.shift)
      : {
          memberId: target.defaults.memberId ?? members[0]?.id ?? "",
          businessDate: target.defaults.businessDate,
          start: target.defaults.start ?? "09:00",
          end: target.defaults.end ?? "13:00",
          breakMinutes: target.defaults.breakMinutes ?? 30,
          position: target.defaults.position ?? (target.defaults.memberId ? member(target.defaults.memberId).position : null),
          note: null,
          isHolidayWork: false,
        };
  const [form, setForm] = useState<ShiftInput>(initial);
  const set = <K extends keyof ShiftInput>(k: K, v: ShiftInput[K]) => setForm((f) => ({ ...f, [k]: v }));

  const parsed = shiftInputSchema.safeParse(form);
  const formError = parsed.success ? null : parsed.error.issues[0]?.message;
  const overnight = hhmmToMinutes(form.end) <= hhmmToMinutes(form.start);
  const span = ((hhmmToMinutes(form.end) - hhmmToMinutes(form.start) + 1440) % 1440) || 1440;

  const change: ShiftChange | null = parsed.success
    ? target.kind === "edit"
      ? { kind: "update", shiftId: target.shift.id, input: form }
      : { kind: "create", input: form }
    : null;
  const preview = usePreview(store.id, change);

  const save = useMutation((r, input: ShiftInput) =>
    target.kind === "edit" ? r.updateShift(target.shift.id, input) : r.createShift(store.id, input),
  );
  const remove = useMutation(async (r) => {
    if (target.kind === "edit") await r.deleteShift(target.shift.id);
    return true;
  });

  const submit = async () => {
    if (!parsed.success) return;
    const ok = await save.run(form);
    if (ok) onDone();
  };
  const del = async () => {
    if (!confirm("이 근무를 삭제할까요?")) return;
    if (await remove.run()) onDone();
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field label="직원">
        <Select
          value={form.memberId}
          onChange={(e) => {
            const id = e.target.value;
            setForm((f) => ({ ...f, memberId: id, position: f.position || member(id).position }));
          }}
        >
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.position ? ` · ${m.position}` : ""}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="근무일">
        <Input type="date" value={form.businessDate} onChange={(e) => e.target.value && set("businessDate", e.target.value)} />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="시작">
          <Select value={form.start} onChange={(e) => set("start", e.target.value)}>
            {TIME_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={overnight ? "종료 (다음 날)" : "종료"}>
          <Select value={form.end} onChange={(e) => set("end", e.target.value)}>
            {TIME_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="휴게" hint={`실근무 ${formatMinutes(Math.max(0, span - form.breakMinutes))}`}>
          <Select value={form.breakMinutes} onChange={(e) => set("breakMinutes", Number(e.target.value))}>
            {BREAK_OPTIONS.map((b) => (
              <option key={b} value={b}>
                {b === 0 ? "없음" : `${b}분`}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="포지션">
          <Input
            list="position-suggestions"
            value={form.position ?? ""}
            maxLength={20}
            placeholder="홀, 주방…"
            onChange={(e) => set("position", e.target.value || null)}
          />
          <datalist id="position-suggestions">
            {POSITION_SUGGESTIONS.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </Field>
      </div>

      <Field label="메모">
        <Input value={form.note ?? ""} maxLength={100} placeholder="선택" onChange={(e) => set("note", e.target.value || null)} />
      </Field>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="h-4 w-4 accent-[var(--accent)]"
          checked={form.isHolidayWork ?? false}
          onChange={(e) => set("isHolidayWork", e.target.checked)}
        />
        휴일근로 <span className="text-muted">(주휴일·공휴일 근무, 5인 이상 매장은 가산)</span>
      </label>

      <ErrorText>{formError}</ErrorText>

      {preview && (
        <div className="space-y-2">
          <CostDelta preview={preview} />
          <WarningList warnings={preview.warnings} member={member} />
        </div>
      )}

      <ErrorText>{save.error ?? remove.error}</ErrorText>

      <div className="flex gap-2 pt-1">
        {target.kind === "edit" && (
          <Button type="button" variant="danger" onClick={del} disabled={remove.pending}>
            삭제
          </Button>
        )}
        <Button type="submit" className="flex-1" disabled={!parsed.success || save.pending}>
          {target.kind === "edit" ? "저장" : "추가"}
        </Button>
      </div>
    </form>
  );
}

/** 편집 내용으로 이번 주 예정 인건비를 미리 계산 (저장하지 않음, SCH-08) */
function usePreview(storeId: string, change: ShiftChange | null): ShiftChangePreview | null {
  const [result, setResult] = useState<{ key: string; value: ShiftChangePreview } | null>(null);
  const key = change ? JSON.stringify(change) : "";
  useEffect(() => {
    if (!change) return;
    let cancelled = false;
    const t = setTimeout(() => {
      getBackend()
        .repo.previewShiftChange(storeId, change)
        .then(
          (value) => !cancelled && setResult({ key, value }),
          () => !cancelled && setResult(null),
        );
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, key]);
  return result && result.key === key ? result.value : null;
}

function CostDelta({ preview }: { preview: ShiftChangePreview }) {
  if (!preview.before || !preview.after) return null;
  const diff = preview.after.gross - preview.before.gross;
  return (
    <div className="rounded-xl bg-accent-soft px-3 py-2 text-sm">
      <p className="text-xs text-muted">저장하면 이번 주 예정 인건비</p>
      <p className="font-semibold tabular-nums">
        {formatWon(preview.before.gross)} → {formatWon(preview.after.gross)}{" "}
        <span className={diff > 0 ? "text-danger" : diff < 0 ? "text-ok" : "text-muted"}>
          ({diff > 0 ? "+" : ""}
          {diff.toLocaleString("ko-KR")})
        </span>
      </p>
    </div>
  );
}

function ShiftHistory({ shiftId, member }: { shiftId: string; member: MemberLookup }) {
  const { store } = useStore();
  const logs = useQuery((r) => r.listAuditLogs(store.id), [store.id]);
  const mine = (logs.data ?? []).filter((l) => l.entityId === shiftId);
  if (mine.length === 0) return null;
  return (
    <details className="mt-5 border-t border-border pt-3">
      <summary className="cursor-pointer text-sm font-semibold text-muted">변경 이력 {mine.length}건</summary>
      <ol className="mt-2 space-y-2 text-[13px]">
        {mine.map((l) => {
          const after = l.after as Shift | null;
          const before = l.before as Shift | null;
          const describe = (s: Shift) => {
            const sp = shiftSpan(s);
            return `${member(s.memberId).name} ${dayLabel(s.businessDate)} ${timeLabel(sp.start)}–${timeLabel(sp.end)}`;
          };
          return (
            <li key={l.id}>
              <span className="text-muted">{formatDateTime(l.createdAt)}</span>{" "}
              {l.action === "create" && after && <>추가: {describe(after)}</>}
              {l.action === "update" && before && after && (
                <>
                  수정: {describe(before)} → {describe(after)}
                </>
              )}
              {l.action === "delete" && before && <>삭제: {describe(before)}</>}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
