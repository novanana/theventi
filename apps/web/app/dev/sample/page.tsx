"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ROLE_LABEL, addDays, todayInTz } from "@theventi/shared";
import { getBackend } from "@/lib/backend";
import { Button, Card, ErrorText } from "@/components/ui";

const PEOPLE: Array<{ name: string; role: "manager" | "staff" | "parttime"; phone: string; position: string; wage: number; days: number[]; start: string; end: string; br: number }> = [
  { name: "김민지", role: "manager", phone: "010-0000-0101", position: "홀", wage: 10320, days: [1, 2, 3, 4, 5], start: "08:00", end: "14:00", br: 30 },
  { name: "이준호", role: "staff", phone: "010-0000-0102", position: "주방", wage: 11000, days: [1, 2, 4, 6], start: "12:00", end: "17:00", br: 30 },
  { name: "박서연", role: "parttime", phone: "010-0000-0103", position: "바", wage: 10500, days: [2, 3, 5, 6, 0], start: "14:00", end: "22:00", br: 60 },
  { name: "최유나", role: "parttime", phone: "010-0000-0104", position: "홀", wage: 10320, days: [1, 3, 5, 6], start: "17:00", end: "22:00", br: 30 },
];
const OWNER = { name: "사장님(샘플)", phone: "010-0000-0100" };

/**
 * 개발용: 화면 확인을 위한 샘플 매장 만들기 (배포 빌드에서는 쓰지 않는다).
 * 지난달부터 고정 스케줄 → 변동 몇 건 → 지난달 정산 마감 → 명세서 확인/이의 → 이번 달 확인 필요 1건.
 */
export default function SamplePage() {
  const router = useRouter();
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (process.env.NODE_ENV === "production") return <p className="p-6">개발 환경에서만 쓸 수 있어요.</p>;

  const run = async () => {
    setBusy(true);
    setError(null);
    const say = (m: string) => setLog((l) => [...l, m]);
    try {
      const { auth, repo } = getBackend();
      const as = async (p: { name: string; phone: string }) => {
        await auth.signOut();
        await auth.signIn(p);
      };
      const today = todayInTz(new Date(), "Asia/Seoul");
      const thisMonth = today.slice(0, 7);
      const prevFirst = addDays(`${thisMonth}-01`, -1).slice(0, 8) + "01";
      const prevMonth = prevFirst.slice(0, 7);
      const prevLast = addDays(`${thisMonth}-01`, -1);

      await as(OWNER);
      const store = await repo.createStore({ name: "더벤티 샘플점", businessHours: { open: "08:00", close: "22:00" }, employeeScale: "5plus", payCycle: "monthly", weekStart: 1 });
      say(`매장 만들기: ${store.name}`);
      const invites = {
        manager: await repo.createInvite(store.id, "manager"),
        staff: await repo.createInvite(store.id, "staff"),
        parttime: await repo.createInvite(store.id, "parttime"),
      };
      const ids: string[] = [];
      for (const p of PEOPLE) {
        await as(p);
        ids.push((await repo.acceptInvite(invites[p.role].code)).id);
      }
      say("매니저 1 · 직원 1 · 알바 2명 참여");
      await as(OWNER);
      for (let i = 0; i < PEOPLE.length; i++) {
        const p = PEOPLE[i];
        await repo.setWage({ memberId: ids[i], hourlyWage: p.wage, effectiveFrom: "2026-01-01" });
        // 알바는 초대할 때 3.3% 공제가 기본으로 들어가요
        await repo.updateMember(ids[i], { position: p.position });
        await repo.setFixedSchedule(ids[i], { from: prevFirst, slots: p.days.map((weekday) => ({ weekday, start: p.start, end: p.end, breakMinutes: p.br })) });
      }
      say(`고정 스케줄 입력 (${prevFirst}부터)`);

      const prevShifts = await repo.listShifts(store.id, prevFirst, prevLast);
      const nth = (i: number, k: number) => prevShifts.filter((s) => s.memberId === ids[i])[k];
      // 변동: 김민지 1시간 연장(확정), 최유나 결근 1회
      await as(PEOPLE[0]);
      const s0 = nth(0, 10);
      const r1 = await repo.submitAttendance(store.id, { businessDate: s0.businessDate, clockIn: "08:00", clockOut: "15:00", breakMinutes: 30 });
      await as(PEOPLE[3]);
      await repo.reportAbsence(nth(3, 8).id);
      await as(OWNER);
      await repo.approveAttendance(r1.id);
      await repo.createAdjustment(store.id, { memberId: ids[2], month: prevMonth, amount: 30000, reason: "교통비" });
      say("지난달 변동: 연장 1건, 결근 1건, 교통비");

      await repo.lockMonth(store.id, prevMonth);
      const slips = await repo.listPayslips(store.id, prevMonth);
      const slipOf = (i: number) => slips.find((s) => s.memberId === ids[i])!;
      say(`지난달 정산 마감 · 명세서 ${slips.length}장`);
      await as(PEOPLE[0]);
      await repo.acknowledgePayslip(slipOf(0).id);
      await as(PEOPLE[2]);
      await repo.acknowledgePayslip(slipOf(2).id);
      await as(PEOPLE[1]);
      await repo.disputePayslip(slipOf(1).id, `${nth(1, 6).businessDate.slice(5).replace("-", "/")}에 1시간 더 일했는데 빠졌어요`);
      say("명세서 확인 2, 이의 1, 미확인 1");

      // 이번 달: 끝난 근무가 있으면 늦게 시작한 기록 1건(확인 필요)
      const nowShift = (await repo.listShifts(store.id, `${thisMonth}-01`, today)).find((s) => s.memberId === ids[1] && s.endAt.slice(0, 10) < today);
      if (nowShift) {
        await repo.submitAttendance(store.id, { businessDate: nowShift.businessDate, clockIn: "12:30", clockOut: "17:00", breakMinutes: 30 });
        say("이번 달 확인 필요 기록 1건");
      }
      await as(OWNER);
      await repo.createAdjustment(store.id, { memberId: ids[1], month: thisMonth, amount: 11000, reason: "지난달 1시간 누락분" });
      say("완료! 사장님(샘플)으로 로그인했어요");
      router.push(`/store/${store.id}/clock`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-md space-y-4 px-4 pt-10">
      <h1 className="text-xl font-bold">샘플 매장 만들기 (개발용)</h1>
      <Card className="space-y-2 text-sm">
        <p>화면 확인용 매장 &lsquo;더벤티 샘플점&rsquo;을 이 브라우저에 만들어요. 기존 데이터는 그대로 두고 매장이 하나 더 생겨요.</p>
        <p className="text-muted">
          사장님(샘플)과 직원 4명, 지난달부터 고정 스케줄, 지난달 정산 마감·명세서, 이번 달 확인 필요 기록이 들어가요. 직원 화면은 로그아웃 후 아래 전화번호로 로그인해 보세요.
        </p>
        <ul className="text-[13px] tabular-nums text-muted">
          <li>
            {OWNER.name} {OWNER.phone}
          </li>
          {PEOPLE.map((p) => (
            <li key={p.phone}>
              {p.name} ({ROLE_LABEL[p.role]}) {p.phone}
            </li>
          ))}
        </ul>
      </Card>
      <Button className="w-full" onClick={run} disabled={busy}>
        {busy ? "만드는 중…" : "샘플 매장 만들기"}
      </Button>
      <ErrorText>{error}</ErrorText>
      <ul className="space-y-1 text-sm">
        {log.map((l, i) => (
          <li key={i}>✓ {l}</li>
        ))}
      </ul>
    </main>
  );
}
