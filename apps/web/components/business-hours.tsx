"use client";

import { useState } from "react";
import {
  WEEKDAY_LABEL,
  businessHoursPlanSchema,
  hoursPlanOn,
  todayInTz,
  type BusinessHoursPlan,
  type DayHours,
  type Store,
} from "@theventi/shared";
import { useMutation } from "@/lib/hooks";
import { TIME_OPTIONS } from "@/lib/calendar";
import { useStore } from "@/components/store-context";
import { Badge, Button, Card, ErrorText, Field, Input, Select, cx } from "@/components/ui";

const dots = (d: string) => d.replaceAll("-", ".");

/** 그날 적용되는 요일별 영업시간 (요일별 설정이 없으면 기본 영업시간을 모든 요일에) */
function daysOn(store: Store, date: string): Array<DayHours | null> {
  return hoursPlanOn(store, date)?.days ?? Array.from({ length: 7 }, () => store.businessHours);
}

/** "08:00–22:00" 또는 "휴무" */
function label(h: DayHours | null) {
  return h ? `${h.open}–${h.close}` : "휴무";
}

/** 같은 시간끼리 묶어 한 줄로: "월–금 08:00–22:00 · 토 10:00–20:00 · 일 휴무" */
export function hoursSummary(days: Array<DayHours | null>, weekStart: number): string {
  const order = Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7);
  const groups: Array<{ days: number[]; text: string }> = [];
  for (const d of order) {
    const text = label(days[d]);
    const g = groups.find((x) => x.text === text);
    if (g) g.days.push(d);
    else groups.push({ days: [d], text });
  }
  return groups.map((g) => `${g.days.map((d) => WEEKDAY_LABEL[d]).join("·")} ${g.text}`).join(" · ");
}

function WeekTable({ days, weekStart }: { days: Array<DayHours | null>; weekStart: number }) {
  const order = Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7);
  return (
    <ul className="grid grid-cols-[2rem_1fr] gap-y-1 text-[14px] tabular-nums">
      {order.map((d) => (
        <li key={d} className="contents">
          <span className={cx("font-medium", d === 0 ? "text-danger" : d === 6 ? "text-accent" : "")}>{WEEKDAY_LABEL[d]}</span>
          <span className={days[d] ? "" : "text-muted"}>{label(days[d])}</span>
        </li>
      ))}
    </ul>
  );
}

type Row = { open: boolean; from: string; to: string };

/** 설정 > 영업시간: 요일별로, 적용일을 정해서 바꾼다. 지난 날짜는 그때 영업시간 그대로 남는다 */
export function BusinessHoursPanel() {
  const { store, can } = useStore();
  const isOwner = can("store.update");
  const today = todayInTz(new Date(), store.timezone);
  const currentDays = daysOn(store, today);
  const upcoming = (store.hoursPlans ?? []).filter((p) => p.from > today);
  const order = Array.from({ length: 7 }, (_, i) => (store.weekStart + i) % 7);

  const [editing, setEditing] = useState(false);
  const [from, setFrom] = useState(today);
  const toRows = (days: Array<DayHours | null>): Record<number, Row> =>
    Object.fromEntries(
      order.map((d) => {
        const h = days[d];
        return [d, h ? { open: true, from: h.open, to: h.close } : { open: false, from: store.businessHours.open, to: store.businessHours.close }];
      }),
    );
  const [rows, setRows] = useState<Record<number, Row>>(() => toRows(currentDays));
  const save = useMutation((r, plan: BusinessHoursPlan) => r.setBusinessHours(store.id, plan));
  const cancelPlan = useMutation((r, d: string) => r.deleteBusinessHoursPlan(store.id, d));

  const plan: BusinessHoursPlan = {
    from,
    days: Array.from({ length: 7 }, (_, d) => (rows[d].open ? { open: rows[d].from, close: rows[d].to } : null)),
  };
  const parsed = businessHoursPlanSchema.safeParse(plan);
  const set = (d: number, patch: Partial<Row>) => setRows({ ...rows, [d]: { ...rows[d], ...patch } });
  const firstOpen = order.find((d) => rows[d].open);

  return (
    <Card className="space-y-3">
      {!editing ? (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-sm font-semibold">지금 영업시간</p>
            {hoursPlanOn(store, today) && <span className="text-xs text-muted">{dots(hoursPlanOn(store, today)!.from)}부터 적용 중</span>}
          </div>
          <WeekTable days={currentDays} weekStart={store.weekStart} />

          {upcoming.map((p) => (
            <div key={p.from} className="space-y-2 rounded-xl bg-surface-2 p-3">
              <div className="flex items-center gap-2">
                <Badge tone="accent">예정</Badge>
                <span className="text-sm font-semibold tabular-nums">{dots(p.from)}부터</span>
                {isOwner && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto"
                    disabled={cancelPlan.pending}
                    onClick={() => confirm(`${dots(p.from)}부터 바뀌는 영업시간을 취소할까요?`) && cancelPlan.run(p.from)}
                  >
                    취소
                  </Button>
                )}
              </div>
              <p className="text-[13px] text-muted">{hoursSummary(p.days, store.weekStart)}</p>
            </div>
          ))}
          <ErrorText>{cancelPlan.error}</ErrorText>

          {isOwner && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setFrom(today);
                setRows(toRows(currentDays));
                setEditing(true);
              }}
            >
              영업시간 바꾸기
            </Button>
          )}
          <p className="text-xs text-muted">달력의 시간 범위와 &lsquo;영업시간 중 근무자가 없는 시간&rsquo; 알림에 쓰여요.</p>
        </>
      ) : (
        <>
          <Field
            label="적용 시작일"
            hint="이날부터 아래 영업시간이 적용돼요. 그 전 날짜는 예전 영업시간 그대로예요. 앞날짜로 정하면 미리 예약돼요."
          >
            <Input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
          </Field>

          <p className="grid grid-cols-[2.5rem_1fr_1fr] gap-1.5 text-[12px] text-muted">
            <span />
            <span>오픈</span>
            <span>마감</span>
          </p>
          <ul className="space-y-1.5">
            {order.map((d) => {
              const r = rows[d];
              return (
                <li key={d} className="grid grid-cols-[2.5rem_1fr_1fr] items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => set(d, { open: !r.open })}
                    aria-pressed={r.open}
                    aria-label={`${WEEKDAY_LABEL[d]}요일 ${r.open ? "영업" : "휴무"}`}
                    className={cx(
                      "h-8 w-8 rounded-full text-sm font-semibold",
                      r.open ? "bg-accent text-accent-fg" : "border border-border bg-surface text-muted",
                    )}
                  >
                    {WEEKDAY_LABEL[d]}
                  </button>
                  {r.open ? (
                    <>
                      <Select className="min-w-0 appearance-none px-1 text-center text-[15px] tabular-nums" value={r.from} onChange={(e) => set(d, { from: e.target.value })} aria-label={`${WEEKDAY_LABEL[d]} 오픈`}>
                        {TIME_OPTIONS.map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </Select>
                      <Select className="min-w-0 appearance-none px-1 text-center text-[15px] tabular-nums" value={r.to} onChange={(e) => set(d, { to: e.target.value })} aria-label={`${WEEKDAY_LABEL[d]} 마감`}>
                        {TIME_OPTIONS.map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </Select>
                    </>
                  ) : (
                    <span className="col-span-2 text-sm text-muted">휴무</span>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-[12px] text-muted">요일 동그라미를 누르면 영업 ↔ 휴무가 바뀌어요. 마감이 오픈보다 이르면 다음 날 마감으로 봐요.</p>
          {firstOpen !== undefined && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const f = rows[firstOpen];
                setRows(Object.fromEntries(order.map((d) => [d, rows[d].open ? { ...f } : rows[d]])));
              }}
            >
              영업하는 요일 모두 {WEEKDAY_LABEL[firstOpen]}요일과 같은 시간으로
            </Button>
          )}
          <p className="text-sm text-muted">
            {dots(from)}부터 · {hoursSummary(plan.days, store.weekStart)}
          </p>
          <ErrorText>{(!parsed.success && parsed.error.issues[0]?.message) || save.error}</ErrorText>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={save.pending || !parsed.success}
              onClick={async () => {
                if (await save.run(plan)) setEditing(false);
              }}
            >
              저장
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              취소
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}
