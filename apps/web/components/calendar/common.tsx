"use client";

import { useEffect, type ReactNode } from "react";
import type { MemberView, ScheduleWarning } from "@theventi/shared";
import { formatMinutes, shortDate } from "@/lib/calendar";
import { cx } from "@/components/ui";

export interface MemberInfo {
  id: string;
  userId: string;
  name: string;
  color: string;
  position: string | null;
}

export type MemberLookup = (memberId: string) => MemberInfo;

export function memberLookup(members: MemberView[] | undefined): MemberLookup {
  const map = new Map(
    (members ?? []).map((m) => [
      m.member.id,
      { id: m.member.id, userId: m.user.id, name: m.user.name, color: m.member.color, position: m.member.position },
    ]),
  );
  return (id) => map.get(id) ?? { id, userId: "", name: "(퇴사자)", color: "#8a857c", position: null };
}

export function warningText(w: ScheduleWarning, member: MemberLookup): string {
  const name = member(w.memberId).name;
  switch (w.code) {
    case "overlapping_entries":
      return `${name}: ${shortDate(w.date)} 근무 시간이 겹쳐요`;
    case "insufficient_break":
      return `${name}: ${shortDate(w.date)} ${formatMinutes(w.workMinutes)} 근무에 휴게 ${w.requiredMinutes}분 이상 필요 (현재 ${w.breakMinutes}분)`;
    case "weekly_max_exceeded":
      return `${name}: ${shortDate(w.weekStart)} 주 ${formatMinutes(w.workMinutes)} — 주 52시간 초과`;
    case "invalid_entry":
      return `${name}: ${shortDate(w.date)} ${w.message}`;
    case "on_leave":
      return `${name}: ${shortDate(w.date)} 휴무가 승인된 날에 근무가 있어요`;
  }
}

export function WarningList({ warnings, member }: { warnings: ScheduleWarning[]; member: MemberLookup }) {
  if (warnings.length === 0) return null;
  return (
    <ul className="space-y-1 rounded-xl bg-surface-2 px-3 py-2 text-[13px] text-warn" role="alert">
      {warnings.map((w, i) => (
        <li key={i}>⚠ {warningText(w, member)}</li>
      ))}
    </ul>
  );
}

/** 하단에서 올라오는 시트 (모바일 편집 UI, PRD SCH-02) */
export function BottomSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center sm:items-center" role="dialog" aria-modal aria-label={title}>
      <button aria-label="닫기" className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-3xl">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-border sm:hidden" />
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">{title}</h2>
          <button onClick={onClose} className="rounded-lg px-2 py-1 text-muted hover:bg-surface-2 hover:text-text" aria-label="닫기">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-xl bg-surface-2 p-1" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            "h-8 rounded-lg px-3 text-sm font-semibold transition-colors",
            value === o.value ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
