"use client";

import { useState } from "react";
import { fixedScheduleSchema, todayInTz, type FixedSchedule, type FixedSlot, type MemberView } from "@theventi/shared";
import { useMutation } from "@/lib/hooks";
import { BREAK_OPTIONS, TIME_OPTIONS, formatMinutes } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { Button, ErrorText, Field, Input, Select, cx } from "@/components/ui";

const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const hm = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
const slotMinutes = (s: FixedSlot) => ((hm(s.end) - hm(s.start) + 1440) % 1440 || 1440) - s.breakMinutes;

/** "월·수·금 09:00–13:00" 처럼 짧게. 요일마다 시간이 다르면 요일만 */
export function fixedSummary(fs: FixedSchedule | null | undefined, weekStart = 1): string | null {
  if (!fs?.slots.length) return null;
  const order = (d: number) => (d - weekStart + 7) % 7;
  const slots = [...fs.slots].sort((a, b) => order(a.weekday) - order(b.weekday));
  const days = slots.map((s) => DOW[s.weekday]).join("·");
  const same = slots.every((s) => s.start === slots[0].start && s.end === slots[0].end);
  const weekly = slots.reduce((a, s) => a + slotMinutes(s), 0);
  return `${days}${same ? ` ${slots[0].start}–${slots[0].end}` : ""} · 주 ${formatMinutes(weekly)}`;
}

type Row = { on: boolean; start: string; end: string; breakMinutes: number };

/**
 * 직원별 고정 스케줄 입력. 저장하면 시작일부터 매주 근무가 자동으로 채워지고 게시된다.
 * 주별 예외는 달력에서 그 주 근무만 고치면 된다.
 */
export function FixedSchedulePanel({ view }: { view: MemberView }) {
  const { store } = useStore();
  const current = view.member.fixedSchedule ?? null;
  const today = todayInTz(new Date(), store.timezone);
  const weekdays = Array.from({ length: 7 }, (_, i) => (store.weekStart + i) % 7);
  const initial = (): Record<number, Row> =>
    Object.fromEntries(
      weekdays.map((d) => {
        const s = current?.slots.find((x) => x.weekday === d);
        return [d, s ? { on: true, start: s.start, end: s.end, breakMinutes: s.breakMinutes } : { on: false, start: "09:00", end: "13:00", breakMinutes: 0 }];
      }),
    );
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState(initial);
  const [from, setFrom] = useState(today);
  const save = useMutation((r, input: FixedSchedule | null) => r.setFixedSchedule(view.member.id, input));

  const input: FixedSchedule = {
    from,
    slots: weekdays.filter((d) => rows[d].on).map((d) => ({ weekday: d, start: rows[d].start, end: rows[d].end, breakMinutes: rows[d].breakMinutes })),
  };
  const parsed = fixedScheduleSchema.safeParse(input);
  const set = (d: number, patch: Partial<Row>) => setRows({ ...rows, [d]: { ...rows[d], ...patch } });
  const firstOn = weekdays.find((d) => rows[d].on);

  if (!editing) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-semibold">고정 스케줄</p>
        <p className="text-sm">{fixedSummary(current, store.weekStart) ?? <span className="text-muted">없음 — 매주 달력에서 직접 짜요.</span>}</p>
        {current && (
          <p className="text-[13px]">
            <span className="text-muted">적용 시작일</span> <b className="tabular-nums">{current.from.replaceAll("-", ".")}</b>
            <span className="text-muted">부터</span>
          </p>
        )}
        {current && (
          <ul className="space-y-0.5 text-[13px] text-muted tabular-nums">
            {weekdays
              .map((d) => current.slots.find((s) => s.weekday === d))
              .filter((s): s is FixedSlot => !!s)
              .map((s) => (
                <li key={s.weekday}>
                  {DOW[s.weekday]} {s.start}–{s.end}
                  {s.breakMinutes > 0 && ` (휴게 ${s.breakMinutes}분)`}
                </li>
              ))}
          </ul>
        )}
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setRows(initial());
            setFrom(today);
            setEditing(true);
          }}
        >
          {current ? "고정 스케줄 바꾸기" : "고정 스케줄 입력"}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl bg-surface-2 p-3">
      <p className="text-sm font-semibold">고정 스케줄</p>
      <Field
        label="적용 시작일"
        hint={
          <>
            이날이 속한 주부터 매주 근무가 자동으로 채워지고 게시돼요. 이미 시작한 근무와 직접 고친 근무는 그대로 둬요.
            {current && ` 지금 스케줄은 ${current.from.replaceAll("-", ".")}부터 적용 중이에요.`}
          </>
        }
      >
        <Input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
      </Field>
      <p className="grid grid-cols-[2rem_1fr_1fr_3.6rem] gap-1.5 text-[12px] text-muted">
        <span />
        <span>시작</span>
        <span>종료</span>
        <span>휴게</span>
      </p>
      <ul className="space-y-1.5">
        {weekdays.map((d) => {
          const r = rows[d];
          return (
            <li key={d} className="grid grid-cols-[2rem_1fr_1fr_3.6rem] items-center gap-1.5">
              <button
                type="button"
                onClick={() => set(d, { on: !r.on })}
                aria-pressed={r.on}
                className={cx(
                  "h-8 w-8 shrink-0 rounded-full text-sm font-semibold",
                  r.on ? "bg-accent text-accent-fg" : "border border-border bg-surface text-muted",
                  d === 0 && !r.on && "text-danger",
                )}
              >
                {DOW[d]}
              </button>
              {r.on ? (
                <>
                  <Select className="min-w-0 appearance-none px-1 text-center text-[15px] tabular-nums" value={r.start} onChange={(e) => set(d, { start: e.target.value })} aria-label={`${DOW[d]} 시작`}>
                    {TIME_OPTIONS.map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </Select>
                  <Select className="min-w-0 appearance-none px-1 text-center text-[15px] tabular-nums" value={r.end} onChange={(e) => set(d, { end: e.target.value })} aria-label={`${DOW[d]} 종료`}>
                    {TIME_OPTIONS.map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </Select>
                  <Select
                    className="min-w-0 appearance-none px-1 text-center text-[15px] tabular-nums"
                    value={r.breakMinutes}
                    onChange={(e) => set(d, { breakMinutes: Number(e.target.value) })}
                    aria-label={`${DOW[d]} 휴게`}
                  >
                    {BREAK_OPTIONS.map((b) => (
                      <option key={b} value={b}>
                        {b === 0 ? "휴게0" : `${b}분`}
                      </option>
                    ))}
                  </Select>
                </>
              ) : (
                <span className="col-span-3 text-sm text-muted">쉬는 날</span>
              )}
            </li>
          );
        })}
      </ul>
      {firstOn !== undefined && weekdays.filter((d) => rows[d].on).length > 1 && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const f = rows[firstOn];
            setRows(Object.fromEntries(weekdays.map((d) => [d, rows[d].on ? { ...f } : rows[d]])));
          }}
        >
          모든 요일 {DOW[firstOn]}요일과 같은 시간으로
        </Button>
      )}
      {input.slots.length > 0 && (
        <p className="text-sm text-muted">
          {from.replaceAll("-", ".")}부터 · {fixedSummary(input, store.weekStart)}
        </p>
      )}
      <ErrorText>{(input.slots.length > 0 && !parsed.success && parsed.error.issues[0]?.message) || save.error}</ErrorText>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={save.pending || (input.slots.length > 0 && !parsed.success)}
          onClick={async () => {
            if (await save.run(input.slots.length ? input : null)) setEditing(false);
          }}
        >
          {input.slots.length ? "저장" : "고정 스케줄 해제"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
          취소
        </Button>
      </div>
    </div>
  );
}
