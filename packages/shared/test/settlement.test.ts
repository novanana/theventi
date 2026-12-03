import { beforeEach, describe, expect, it } from "vitest";
import { createLocalBackend, createMemoryStorage, PermissionError, ValidationError } from "../src";

const kst = (local: string) => Date.parse(`${local}:00+09:00`);

describe("정산 마감 · 명세서 · 알림", () => {
  let b: ReturnType<typeof createLocalBackend>;
  let now: number;
  let storeId: string;
  let staffId: string;
  let managerId: string;
  const OWNER = "010-1000-0000";
  const STAFF = "010-2000-0001";
  const MANAGER = "010-2000-0009";
  const as = async (phone: string) => {
    await b.auth.signOut();
    await b.auth.signIn({ name: phone === STAFF ? "김직원" : phone === MANAGER ? "박매니저" : "사장", phone });
  };

  beforeEach(async () => {
    now = kst("2026-11-02T12:00");
    b = createLocalBackend(createMemoryStorage(), { now: () => new Date(now) });
    await b.auth.signIn({ name: "사장", phone: OWNER });
    storeId = (await b.repo.createStore({ name: "테스트점", businessHours: { open: "08:00", close: "22:00" }, employeeScale: "5plus", payCycle: "monthly", weekStart: 1 })).id;
    const inv = await b.repo.createInvite(storeId, "staff");
    const minv = await b.repo.createInvite(storeId, "manager");
    await as(STAFF);
    staffId = (await b.repo.acceptInvite(inv.code)).id;
    await as(MANAGER);
    managerId = (await b.repo.acceptInvite(minv.code)).id;
    await as(OWNER);
    await b.repo.setWage({ memberId: staffId, hourlyWage: 10320, effectiveFrom: "2026-01-01" });
    await b.repo.setWage({ memberId: managerId, hourlyWage: 12000, effectiveFrom: "2026-01-01" });
    await b.repo.updateMember(staffId, { deductionType: "withholding33" });
    // 11/2(월) 하루 09–13 근무 (휴게 30분), 게시
    await b.repo.createShift(storeId, { memberId: staffId, businessDate: "2026-11-02", start: "09:00", end: "13:00", breakMinutes: 30 });
    await b.repo.publishWeek(storeId, "2026-11-02");
  });

  it("달이 끝나기 전, 확인 필요가 있으면 마감할 수 없다", async () => {
    let st = await b.repo.getSettlement(storeId, "2026-11");
    expect(st.blockers[0]).toContain("달이 끝난");
    await expect(b.repo.lockMonth(storeId, "2026-11")).rejects.toBeInstanceOf(ValidationError);

    now = kst("2026-11-20T20:00");
    await as(STAFF);
    await b.repo.submitAttendance(storeId, { businessDate: "2026-11-20", clockIn: "10:00", clockOut: "12:00", breakMinutes: 0 });
    now = kst("2026-12-01T09:00");
    await as(OWNER);
    st = await b.repo.getSettlement(storeId, "2026-11");
    expect(st.blockers).toEqual(["확인 필요한 근무 기록 1건을 먼저 처리해 주세요"]);
    await as(STAFF);
    await expect(b.repo.lockMonth(storeId, "2026-11")).rejects.toBeInstanceOf(PermissionError);
  });

  it("마감 → 명세서 스냅샷·알림, 이후 그 달은 바꿀 수 없다", async () => {
    now = kst("2026-12-01T09:00");
    await b.repo.createAdjustment(storeId, { memberId: staffId, month: "2026-11", amount: 5000, reason: "교통비" });
    await b.repo.lockMonth(storeId, "2026-11");
    await expect(b.repo.lockMonth(storeId, "2026-11")).rejects.toThrow("이미 마감");

    const slips = await b.repo.listPayslips(storeId, "2026-11");
    expect(slips).toHaveLength(1);
    const slip = slips[0];
    // 210분 × 10,320 / 60 = 36,120 + 교통비 5,000
    expect(slip.gross).toBe(41120);
    expect(slip.deductions.reduce((a, d) => a + d.amount, 0)).toBe(1230 + 120);
    expect(slip.net).toBe(41120 - 1350);
    expect(slip.snapshot).toMatchObject({ memberName: "김직원", storeName: "테스트점", hourlyWages: [{ hourlyWage: 10320, from: "2026-01-01" }] });

    // 잠금: 근무·기록·시급
    const [shift] = await b.repo.listShifts(storeId, "2026-11-02", "2026-11-02");
    await expect(b.repo.deleteShift(shift.id)).rejects.toThrow("마감");
    await expect(b.repo.createShift(storeId, { memberId: staffId, businessDate: "2026-11-10", start: "09:00", end: "10:00", breakMinutes: 0 })).rejects.toThrow("마감");
    await expect(b.repo.reportAbsence(shift.id, "x")).rejects.toThrow("마감");
    await expect(b.repo.setWage({ memberId: staffId, hourlyWage: 11000, effectiveFrom: "2026-11-15" })).rejects.toThrow("마감");
    await expect(b.repo.createAdjustment(storeId, { memberId: staffId, month: "2026-11", amount: 1000, reason: "x" })).rejects.toThrow("마감된 달");

    // 마감 뒤 시급이 바뀌어도 명세서는 그대로
    await b.repo.setWage({ memberId: staffId, hourlyWage: 11000, effectiveFrom: "2026-12-01" });
    expect((await b.repo.getPayslip(slip.id)).gross).toBe(41120);

    await as(STAFF);
    const notes = await b.repo.listNotifications(storeId);
    expect(notes.map((n) => n.title)).toContain("11월 급여명세서가 도착했어요");
    await expect(b.repo.submitAttendance(storeId, { businessDate: "2026-11-02", clockIn: "09:00", clockOut: "14:00", breakMinutes: 30 })).rejects.toThrow("마감");
  });

  it("직원 확인·이의 제기 → 사장님 알림, 본인 것만", async () => {
    now = kst("2026-12-01T09:00");
    await b.repo.lockMonth(storeId, "2026-11");
    const [slip] = await b.repo.listPayslips(storeId, "2026-11");

    await as(MANAGER);
    expect(await b.repo.listPayslips(storeId)).toHaveLength(0); // 급여 열람 권한 없는 매니저
    await expect(b.repo.getPayslip(slip.id)).rejects.toBeInstanceOf(PermissionError);

    await as(STAFF);
    await expect(b.repo.disputePayslip(slip.id, " ")).rejects.toBeInstanceOf(ValidationError);
    const d = await b.repo.disputePayslip(slip.id, "11/2에 30분 더 일했어요");
    expect(d.disputeNote).toBe("11/2에 30분 더 일했어요");
    const a = await b.repo.acknowledgePayslip(slip.id);
    expect(a.acknowledgedAt).not.toBeNull();
    await expect(b.repo.disputePayslip(slip.id, "또")).rejects.toThrow("이미 확인");

    await as(OWNER);
    const titles = (await b.repo.listNotifications(storeId)).map((n) => n.title);
    expect(titles).toContain("김직원님이 11월 명세서에 이의를 제기했어요");
    expect(titles).toContain("김직원님이 11월 명세서를 확인했어요");
    await expect(b.repo.acknowledgePayslip(slip.id)).rejects.toBeInstanceOf(PermissionError);
  });

  it("정정 항목은 다음 달 명세서에 반영", async () => {
    now = kst("2026-12-01T09:00");
    await b.repo.lockMonth(storeId, "2026-11");
    const adj = await b.repo.createAdjustment(storeId, { memberId: staffId, month: "2026-12", amount: 5160, reason: "11/2 30분 누락분" });
    const st = await b.repo.getSettlement(storeId, "2026-12");
    expect(st.adjustments).toHaveLength(1);
    now = kst("2027-01-02T09:00");
    await b.repo.lockMonth(storeId, "2026-12");
    const [dec] = await b.repo.listPayslips(storeId, "2026-12");
    expect(dec).toMatchObject({ gross: 5160, adjustments: [{ id: adj.id, amount: 5160 }] });
    await expect(b.repo.deleteAdjustment(adj.id)).rejects.toThrow("반영된");
  });

  it("알림: 게시·요청·결정, 읽음 처리", async () => {
    now = kst("2026-11-03T09:00");
    await b.repo.createShift(storeId, { memberId: staffId, businessDate: "2026-11-09", start: "09:00", end: "13:00", breakMinutes: 30 });
    await b.repo.publishWeek(storeId, "2026-11-09");
    await as(STAFF);
    let notes = await b.repo.listNotifications(storeId);
    expect(notes[0]).toMatchObject({ title: "11/9 주 스케줄이 게시됐어요", body: "내 근무를 확인해 주세요.", readAt: null });
    await b.repo.createRequest(storeId, { type: "leave", date: "2026-11-09", reason: "병원" });
    await b.repo.markNotificationsRead(storeId);
    notes = await b.repo.listNotifications(storeId);
    expect(notes.every((n) => n.readAt)).toBe(true);

    await as(MANAGER);
    const [req] = await b.repo.listRequests(storeId);
    expect((await b.repo.listNotifications(storeId)).map((n) => n.title)).toContain("김직원님의 휴무 요청");
    await b.repo.decideRequest(req.id, true);
    await as(STAFF);
    expect((await b.repo.listNotifications(storeId))[0].title).toBe("11/9 휴무 요청이 승인됐어요");
    // 본인 행동은 본인에게 알리지 않는다
    expect((await b.repo.listNotifications(storeId)).some((n) => n.title.includes("김직원님의"))).toBe(false);
  });
});
