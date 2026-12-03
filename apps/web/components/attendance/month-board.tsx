"use client";

import { useMemo, useState } from "react";
import {
  addDays,
  isoToLocal,
  shiftSpan,
  shiftWorkMinutes,
  storeWeekStart,
  todayInTz,
  type AttendanceEdit,
  type AttendanceRecord,
  type Shift,
} from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import { addMonths, dayLabel, formatMinutes, monthBounds, monthLabel, timeLabel } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { Avatar, Button, Card, EmptyState, ErrorText, SectionTitle, Spinner, cx } from "@/components/ui";
import { BottomSheet, memberLookup, type MemberLookup } from "@/components/calendar/common";
import { AttendanceEditForm, FLAG_LABEL, StatusBadge, recordMinutes, recordTimes, recordToEdit } from "./attendance-ui";

/** auto: 기록 없이 끝난 근무 = 스케줄대로 확정 · changed: 시간을 고친 확정 기록 */
type CellState = "auto" | "changed" | "pending" | "absent" | "planned" | "none";

interface Cell {
  date: string;
  memberId: string;
  state: CellState;
  records: AttendanceRecord[];
  shifts: Shift[];
  /** 확정·확인 대상 근무시간 (스케줄대로면 근무 시간) */
  minutes: number;
  /** 기록 없이 끝난 근무 (스케줄대로 확정) */
  autoShifts: Shift[];
}

/** 시간 소수 표기: 270분 → "4.5" */
const hours = (m: number) => String(Math.round((m / 60) * 10) / 10);
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

/**
 * 사장님·매니저용 월간 근무 기록판.
 * 한 달에 한 번 몰아서 확인하는 용도: 날짜 × 직원 표로 확정·확인 필요·기록 없음을 한눈에 보고,
 * 칸을 눌러 그 자리에서 승인·수정·추가한다.
 */
export function MonthBoard() {
  const { store, me } = useStore();
  const today = todayInTz(new Date(), store.timezone);
  // 월초(10일까지)에는 지난달을 마감 점검하는 경우가 많아 지난달을 먼저 보여 준다
  const [month, setMonth] = useState(() => (Number(today.slice(8)) <= 10 ? addMonths(today, -1) : today.slice(0, 8) + "01"));
  const { first, last } = monthBounds(month);
  const [open, setOpen] = useState<{ date: string; memberId: string } | null>(null);

  const records = useQuery((r) => r.listAttendance(store.id, first, last), [store.id, first, last]);
  const shifts = useQuery((r) => r.listShifts(store.id, first, last), [store.id, first, last]);
  const weeks = useQuery((r) => r.listWeekStatuses(store.id, storeWeekStart(store, first), last), [store.id, first, last]);
  const members = useQuery((r) => r.listMembers(store.id), [store.id]);
  const settlement = useQuery((r) => r.getSettlement(store.id, first.slice(0, 7)), [store.id, first]);
  const locked = !!settlement.data?.period;
  const member = useMemo(() => memberLookup(members.data), [members.data]);
  const approve = useMutation(async (r, ids: string[]) => {
    for (const id of ids) await r.approveAttendance(id);
    return true;
  });

  const board = useMemo(() => {
    const published = new Set((weeks.data ?? []).filter((w) => w.status === "published").map((w) => w.weekStartDate));
    const nowLocal = isoToLocal(new Date().toISOString(), store.timezone);
    const shiftList = (shifts.data ?? []).filter((s) => published.has(storeWeekStart(store, s.businessDate)));
    const recs = records.data ?? [];
    // 이 달에 근무나 기록이 있는 사람만, 직원 목록 순서대로
    const order = (members.data ?? []).map((m) => m.member.id);
    const present = new Set([...shiftList.map((s) => s.memberId), ...recs.map((r) => r.memberId)]);
    const ids = [...order.filter((id) => present.has(id)), ...[...present].filter((id) => !order.includes(id))];
    const dates: string[] = [];
    for (let d = first; d <= last; d = addDays(d, 1)) dates.push(d);

    const cells = new Map<string, Cell>();
    for (const date of dates)
      for (const memberId of ids) {
        const rs = recs.filter((r) => r.businessDate === date && r.memberId === memberId);
        const ss = shiftList.filter((s) => s.businessDate === date && s.memberId === memberId);
        const autoShifts = ss.filter((s) => s.endAt <= nowLocal && !rs.some((r) => r.shiftId === s.id));
        const worked = rs.filter((r) => !r.absent);
        let state: CellState = "none";
        if (rs.some((r) => r.status === "pending")) state = "pending";
        else if (worked.length) state = "changed";
        else if (autoShifts.length) state = "auto";
        else if (rs.length) state = "absent";
        else if (ss.length) state = "planned";
        const minutes =
          worked.reduce((a, r) => a + recordMinutes(r), 0) + autoShifts.reduce((a, s) => a + shiftWorkMinutes(s), 0);
        cells.set(`${date}|${memberId}`, { date, memberId, state, records: rs, shifts: ss, minutes, autoShifts } as Cell);
      }

    const totals = ids.map((id) => {
      const mine = [...cells.values()].filter((c) => c.memberId === id);
      const confirmedRecs = mine.flatMap((c) => c.records).filter((r) => r.status === "approved" && !r.absent);
      const autoShifts = mine.flatMap((c) => c.autoShifts);
      return {
        id,
        days: new Set([...confirmedRecs.map((r) => r.businessDate), ...autoShifts.map((s) => s.businessDate)]).size,
        confirmed: confirmedRecs.reduce((a, r) => a + recordMinutes(r), 0) + autoShifts.reduce((a, s) => a + shiftWorkMinutes(s), 0),
        scheduled: mine.flatMap((c) => c.shifts).filter((s) => s.endAt <= nowLocal).reduce((a, s) => a + shiftWorkMinutes(s), 0),
        pending: mine.filter((c) => c.state === "pending").length,
        changed: mine.filter((c) => c.state === "changed" || c.state === "absent").length,
        absent: mine.flatMap((c) => c.records).filter((r) => r.absent).length,
      };
    });
    return { ids, dates, cells, totals, pending: recs.filter((r) => r.status === "pending") };
  }, [records.data, shifts.data, weeks.data, members.data, first, last, store]);

  const canDecide = (memberId: string) => !locked && (memberId !== me.id || me.role === "owner");
  const decidable = board.pending.filter((r) => canDecide(r.memberId));
  const sum = (k: "confirmed" | "pending" | "changed") => board.totals.reduce((a, t) => a + t[k], 0);
  const cell = open ? board.cells.get(`${open.date}|${open.memberId}`) : undefined;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1">
        <h1 className="mr-auto text-xl font-bold">근무 기록</h1>
        <Button size="sm" variant="ghost" onClick={() => setMonth(addMonths(month, -1))} aria-label="이전 달">
          ‹
        </Button>
        <span className="text-base font-semibold">{monthLabel(month)}</span>
        <Button size="sm" variant="ghost" onClick={() => setMonth(addMonths(month, 1))} aria-label="다음 달">
          ›
        </Button>
      </div>

      {records.loading || shifts.loading || weeks.loading ? (
        <Spinner />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Summary label="확정 근무" value={`${hours(sum("confirmed"))}시간`} />
            <Summary label="확인 필요" value={`${sum("pending")}건`} tone={sum("pending") ? "warn" : undefined} />
            <Summary label="변동·결근" value={`${sum("changed")}건`} />
          </div>

          {locked && (
            <p className="rounded-xl bg-surface-2 px-4 py-2.5 text-sm text-muted">
              🔒 {Number(first.slice(5, 7))}월은 정산이 마감돼 보기만 할 수 있어요. 잘못된 부분은 다음 달 정정 항목으로 반영해 주세요.
            </p>
          )}
          {decidable.length > 0 && (
            <Card className="flex items-center gap-3 p-3">
              <p className="flex-1 text-sm">
                확인 필요 <b className="text-warn">{decidable.length}건</b> — 표에서 노란 칸을 눌러 하나씩 보거나, 입력한 시간 그대로 한 번에 확정할 수 있어요.
              </p>
              <Button
                size="sm"
                disabled={approve.pending}
                onClick={() => {
                  if (confirm(`${decidable.length}건을 직원이 입력한 시간 그대로 확정할까요?`)) void approve.run(decidable.map((r) => r.id));
                }}
              >
                모두 승인
              </Button>
            </Card>
          )}
          <ErrorText>{approve.error}</ErrorText>

          {board.ids.length === 0 ? (
            <EmptyState title="이 달 근무가 없어요">게시된 스케줄이나 근무 기록이 있으면 여기에 보여요.</EmptyState>
          ) : (
            <>
              <Legend />
              <Card className="overflow-x-auto p-0">
                <table className="w-full border-collapse text-center text-[13px] tabular-nums">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="sticky left-0 z-10 w-14 bg-surface px-1 py-2 text-left text-[12px] font-normal text-muted">날짜</th>
                      {board.ids.map((id) => (
                        <th key={id} className="min-w-14 px-0.5 py-2 font-semibold">
                          <span className="flex flex-col items-center gap-0.5">
                            <Avatar name={member(id).name} color={member(id).color} size={22} />
                            <span className="max-w-16 truncate text-[12px]">{member(id).name}</span>
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {board.dates.map((date) => {
                      const w = dow(date);
                      const empty = board.ids.every((id) => board.cells.get(`${date}|${id}`)!.state === "none");
                      return (
                        <tr key={date} className={cx("border-b border-border/60", date === today && "bg-accent-soft/50")}>
                          <td
                            className={cx(
                              "sticky left-0 z-10 bg-surface px-1 text-left",
                              empty ? "py-0 text-[10.5px] leading-4 opacity-60" : "py-0.5 text-[12px]",
                              w === 0 ? "text-danger" : w === 6 ? "text-accent" : "text-muted",
                            )}
                          >
                            {Number(date.slice(8))} {DOW[w]}
                          </td>
                          {board.ids.map((id) => (
                            <td key={id} className={empty ? "p-0" : "p-0.5"}>
                              <CellButton cell={board.cells.get(`${date}|${id}`)!} onOpen={() => setOpen({ date, memberId: id })} />
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Card>

              <SectionTitle>직원별 합계</SectionTitle>
              <Card className="overflow-x-auto p-0">
                <table className="w-full text-[13px] tabular-nums">
                  <thead>
                    <tr className="border-b border-border text-[12px] text-muted">
                      <th className="px-3 py-2 text-left font-normal">이름</th>
                      <th className="px-2 py-2 text-right font-normal">근무일</th>
                      <th className="px-2 py-2 text-right font-normal">확정</th>
                      <th className="px-2 py-2 text-right font-normal">스케줄</th>
                      <th className="px-3 py-2 text-right font-normal">차이</th>
                    </tr>
                  </thead>
                  <tbody>
                    {board.totals.map((t) => {
                      const diff = t.confirmed - t.scheduled;
                      return (
                        <tr key={t.id} className="border-b border-border/60 last:border-0">
                          <td className="px-3 py-2 text-left">
                            <span className="font-semibold">{member(t.id).name}</span>
                            {(t.pending > 0 || t.absent > 0) && (
                              <span className="block text-[11px]">
                                {t.pending > 0 && <span className="text-warn">확인 {t.pending} </span>}
                                {t.absent > 0 && <span className="text-danger">결근 {t.absent}</span>}
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right">{t.days}일</td>
                          <td className="px-2 py-2 text-right font-semibold">{hours(t.confirmed)}h</td>
                          <td className="px-2 py-2 text-right text-muted">{hours(t.scheduled)}h</td>
                          <td className={cx("px-3 py-2 text-right", diff > 0 ? "text-accent" : diff < 0 ? "text-muted" : "text-muted")}>
                            {diff === 0 ? "—" : `${diff > 0 ? "+" : "−"}${hours(Math.abs(diff))}h`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Card>
              <p className="px-1 text-[12px] text-muted">
                기록이 없는 지난 근무는 스케줄대로 확정돼요. 스케줄은 지난 근무만 세고, 확인 필요가 남아 있으면 그만큼 확정이 적게 나와요.
              </p>
            </>
          )}
        </>
      )}

      {cell && <DaySheet cell={cell} member={member} canDecide={canDecide(cell.memberId)} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Summary({ label, value, tone }: { label: string; value: string; tone?: "warn" | "danger" }) {
  return (
    <Card className="p-3">
      <p className="text-[12px] text-muted">{label}</p>
      <p className={cx("mt-0.5 text-[17px] font-bold tabular-nums", tone === "warn" && "text-warn", tone === "danger" && "text-danger")}>{value}</p>
    </Card>
  );
}

const CELL_STYLE: Record<CellState, string> = {
  auto: "bg-ok/10 text-text",
  changed: "bg-ok/10 font-semibold text-accent ring-1 ring-accent/40",
  pending: "bg-warn/20 font-semibold text-warn ring-1 ring-warn/50",
  absent: "border border-dashed border-danger/60 text-danger",
  planned: "text-muted/70",
  none: "",
};

function CellButton({ cell, onOpen }: { cell: Cell; onOpen: () => void }) {
  if (cell.state === "none") return null;
  const label =
    cell.state === "absent" ? "결근" : cell.state === "planned" ? hours(cell.shifts.reduce((a, s) => a + shiftWorkMinutes(s), 0)) : hours(cell.minutes);
  return (
    <button type="button" onClick={onOpen} className={cx("block h-7 w-full rounded-md text-[13px]", CELL_STYLE[cell.state])}>
      {label}
    </button>
  );
}

function Legend() {
  const item = (state: CellState, text: string, sample: string) => (
    <span className="flex items-center gap-1">
      <span className={cx("inline-flex h-5 min-w-8 items-center justify-center rounded px-1 text-[11px]", CELL_STYLE[state])}>{sample}</span>
      {text}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 px-1 text-[12px] text-muted">
      {item("auto", "스케줄대로", "4.5")}
      {item("changed", "시간 변동", "5")}
      {item("pending", "확인 필요", "4.5")}
      {item("absent", "결근", "결근")}
      {item("planned", "예정", "4.5")}
      <span>숫자는 근무시간(시간)</span>
    </div>
  );
}

type Mode = { kind: "view" } | { kind: "edit"; record: AttendanceRecord } | { kind: "add"; initial: AttendanceEdit };

/** 칸을 누르면: 그날 스케줄·기록과 승인·수정·삭제·추가 */
function DaySheet({ cell, member, canDecide, onClose }: { cell: Cell; member: MemberLookup; canDecide: boolean; onClose: () => void }) {
  const { store } = useStore();
  const m = member(cell.memberId);
  const [mode, setMode] = useState<Mode>({ kind: "view" });
  const approve = useMutation((r, id: string) => r.approveAttendance(id));
  const edit = useMutation((r, id: string, e: AttendanceEdit, reason: string) => r.approveAttendance(id, { ...e, reason }));
  const add = useMutation((r, e: AttendanceEdit, reason: string) => r.addAttendanceFor(store.id, cell.memberId, { ...e, reason }));
  const remove = useMutation((r, id: string, reason: string) => r.deleteAttendance(id, reason));
  const absent = useMutation((r, shiftId: string, reason: string) => r.reportAbsence(shiftId, reason));
  const shiftEdit = (s: Shift): AttendanceEdit => ({
    businessDate: s.businessDate,
    clockIn: s.startAt.slice(11),
    clockOut: s.endAt.slice(11),
    breakMinutes: s.breakMinutes,
  });

  return (
    <BottomSheet title={`${m.name} · ${dayLabel(cell.date)}`} onClose={onClose}>
      {mode.kind === "edit" ? (
        <AttendanceEditForm
          initial={recordToEdit(mode.record)}
          submitLabel={mode.record.status === "pending" ? "수정해서 승인" : "수정"}
          reasonLabel="수정 사유 (필수)"
          pending={edit.pending}
          error={edit.error}
          onSubmit={async (e, reason) => {
            if (await edit.run(mode.record.id, e, reason)) setMode({ kind: "view" });
          }}
        />
      ) : mode.kind === "add" ? (
        <AttendanceEditForm
          initial={mode.initial}
          submitLabel="수정 (바로 확정)"
          reasonLabel="수정 사유 (필수)"
          pending={add.pending}
          error={add.error}
          onSubmit={async (e, reason) => {
            if (await add.run(e, reason)) setMode({ kind: "view" });
          }}
        />
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-muted">
            스케줄:{" "}
            {cell.shifts.length
              ? cell.shifts.map((s) => `${timeLabel(shiftSpan(s).start)}–${timeLabel(shiftSpan(s).end)} (휴게 ${s.breakMinutes}분)`).join(", ")
              : "없음"}
          </p>

          {cell.records.map((r) => (
            <Card key={r.id} className="p-3">
              <div className="flex items-center gap-2">
                {r.absent ? <span className="font-semibold text-danger">결근</span> : <StatusBadge record={r} />}
                {!r.absent && <span className="text-[15px] font-semibold tabular-nums">{recordTimes(r)}</span>}
              </div>
              <p className="mt-1 text-sm text-muted">
                {r.absent ? "이날 근무시간 0 · 삭제하면 스케줄대로 확정돼요" : formatMinutes(recordMinutes(r))}
                {!r.absent && r.breakMinutes > 0 && ` · 휴게 ${r.breakMinutes}분`}
                {r.flags.length > 0 && ` · ${r.flags.map((f) => FLAG_LABEL[f]).join(", ")}`}
              </p>
              {canDecide ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {r.status === "pending" && (
                    <Button size="sm" onClick={() => approve.run(r.id)} disabled={approve.pending}>
                      이대로 승인
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" onClick={() => setMode({ kind: "edit", record: r })}>
                    {r.status === "pending" ? "수정해서 승인" : "수정"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const reason = prompt("이 기록을 삭제하는 사유를 입력해 주세요 (중복 입력 등)");
                      if (reason?.trim()) void remove.run(r.id, reason);
                    }}
                  >
                    삭제
                  </Button>
                </div>
              ) : (
                r.status === "pending" && <p className="mt-2 text-xs text-muted">본인 기록은 사장님이 승인해요.</p>
              )}
            </Card>
          ))}

          {cell.autoShifts.map((sh) => (
            <Card key={sh.id} className="p-3">
              <p className="text-sm">
                <b className="text-ok">스케줄대로 확정</b> · {timeLabel(shiftSpan(sh).start)}–{timeLabel(shiftSpan(sh).end)} · {formatMinutes(shiftWorkMinutes(sh))}
              </p>
              <p className="mt-0.5 text-[12px] text-muted">직원이 따로 고친 내용이 없어요.</p>
              {canDecide && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" onClick={() => setMode({ kind: "add", initial: shiftEdit(sh) })}>
                    시간 수정
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={absent.pending}
                    onClick={() => {
                      const reason = prompt("결근 처리 사유", "연락 없이 안 나옴");
                      if (reason?.trim()) void absent.run(sh.id, reason);
                    }}
                  >
                    결근 처리
                  </Button>
                </div>
              )}
            </Card>
          ))}
          {cell.state === "planned" && cell.records.length === 0 && <p className="text-sm text-muted">아직 끝나지 않은 근무예요.</p>}
          <ErrorText>{approve.error ?? remove.error ?? add.error ?? absent.error}</ErrorText>
        </div>
      )}
    </BottomSheet>
  );
}
