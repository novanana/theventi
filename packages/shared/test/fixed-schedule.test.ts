import { beforeEach, describe, expect, it } from "vitest";
import { createLocalBackend, createMemoryStorage, PermissionError, ValidationError } from "../src";

const kst = (local: string) => Date.parse(`${local}:00+09:00`);

describe("고정 스케줄", () => {
  let b: ReturnType<typeof createLocalBackend>;
  let storage: ReturnType<typeof createMemoryStorage>;
  let now: number;
  let storeId: string;
  let staffId: string;
  const OWNER = "010-1000-0000";
  const STAFF = "010-2000-0001";
  const as = async (phone: string) => {
    await b.auth.signOut();
    await b.auth.signIn({ name: "x", phone });
  };
  // 월·수·금 09:00–13:00
  const MWF = [1, 3, 5].map((weekday) => ({ weekday, start: "09:00", end: "13:00", breakMinutes: 30 }));

  beforeEach(async () => {
    now = kst("2026-12-02T12:00"); // 수요일
    storage = createMemoryStorage();
    b = createLocalBackend(storage, { now: () => new Date(now) });
    await b.auth.signIn({ name: "사장", phone: OWNER });
    storeId = (await b.repo.createStore({ name: "a", businessHours: { open: "08:00", close: "22:00" }, employeeScale: "5plus", payCycle: "monthly", weekStart: 1 })).id;
    const inv = await b.repo.createInvite(storeId, "staff");
    await as(STAFF);
    staffId = (await b.repo.acceptInvite(inv.code)).id;
    await as(OWNER);
    await b.repo.setWage({ memberId: staffId, hourlyWage: 10320, effectiveFrom: "2026-01-01" });
  });

  it("시작일부터 2주 뒤까지 매주 근무가 채워지고 게시된다", async () => {
    await b.repo.setFixedSchedule(staffId, { from: "2026-12-02", slots: MWF });
    const shifts = await b.repo.listShifts(storeId, "2026-11-30", "2026-12-31");
    expect(shifts.map((s) => s.businessDate)).toEqual([
      "2026-12-02", "2026-12-04",
      "2026-12-07", "2026-12-09", "2026-12-11",
      "2026-12-14", "2026-12-16", "2026-12-18",
    ]);
    expect(shifts.every((s) => s.source === "fixed")).toBe(true);
    await as(STAFF);
    expect(await b.repo.listShifts(storeId, "2026-11-30", "2026-12-31")).toHaveLength(8); // 직원에게 보임 = 게시됨

    // 한 주가 지나면 그다음 주가 자동으로 생긴다
    now = kst("2026-12-08T09:00");
    expect((await b.repo.listShifts(storeId, "2026-12-21", "2026-12-27")).length).toBe(3);
  });

  it("주별로 지운 근무는 다시 생기지 않는다", async () => {
    await b.repo.setFixedSchedule(staffId, { from: "2026-12-02", slots: MWF });
    const [fri] = await b.repo.listShifts(storeId, "2026-12-04", "2026-12-04");
    await b.repo.deleteShift(fri.id);
    expect(await b.repo.listShifts(storeId, "2026-12-04", "2026-12-04")).toHaveLength(0);
  });

  it("바꾸면 시작 전 자동 근무만 새로 채우고, 직접 고친 근무·지난 근무는 그대로", async () => {
    await b.repo.setFixedSchedule(staffId, { from: "2026-12-01", slots: MWF });
    const [fri] = await b.repo.listShifts(storeId, "2026-12-04", "2026-12-04");
    await b.repo.updateShift(fri.id, { memberId: staffId, businessDate: "2026-12-04", start: "10:00", end: "14:00", breakMinutes: 30 });
    now = kst("2026-12-02T15:00");
    // 화·목 14:00–18:00 으로 변경
    await b.repo.setFixedSchedule(staffId, {
      from: "2026-12-01",
      slots: [2, 4].map((weekday) => ({ weekday, start: "14:00", end: "18:00", breakMinutes: 0 })),
    });
    const list = await b.repo.listShifts(storeId, "2026-11-30", "2026-12-13");
    expect(list.map((s) => `${s.businessDate} ${s.startAt.slice(11)}`)).toEqual([
      "2026-12-02 09:00", // 지난 근무 그대로
      "2026-12-03 14:00",
      "2026-12-04 10:00", // 직접 고친 근무 그대로
      "2026-12-08 14:00",
      "2026-12-10 14:00",
    ]);
    // 지난 화요일(12/1)은 새로 생기지 않는다
  });

  it("해제하면 앞으로의 자동 근무가 사라진다", async () => {
    await b.repo.setFixedSchedule(staffId, { from: "2026-12-02", slots: MWF });
    await b.repo.setFixedSchedule(staffId, null);
    const list = await b.repo.listShifts(storeId, "2026-11-30", "2026-12-31");
    expect(list.map((s) => s.businessDate)).toEqual(["2026-12-02"]); // 이미 시작한 오늘 근무는 남김
  });

  it("권한·검증", async () => {
    await expect(b.repo.setFixedSchedule(staffId, { from: "2026-12-02", slots: [MWF[0], MWF[0]] })).rejects.toBeInstanceOf(ValidationError);
    await expect(b.repo.setFixedSchedule(staffId, { from: "2026-08-01", slots: MWF })).rejects.toThrow("두 달");
    await as(STAFF);
    await expect(b.repo.setFixedSchedule(staffId, { from: "2026-12-02", slots: MWF })).rejects.toBeInstanceOf(PermissionError);
  });

  it("확정 인건비: 스케줄대로 자동 확정", async () => {
    await b.repo.setFixedSchedule(staffId, { from: "2026-12-07", slots: MWF });
    now = kst("2026-12-12T10:00");
    const pay = await b.repo.getActualPayroll(storeId, "2026-12-07", "2026-12-13");
    expect(pay.storeTotals?.workMinutes).toBe(3 * 210);
    // 주 10.5h → 15h 미만이라 주휴 없음
    expect(pay.storeTotals?.weeklyHolidayPay).toBe(0);
  });

  it("내보내면 그 시점 이후 근무는 달력에서 빠지고, 지난 근무·진행 중 근무는 남는다", async () => {
    await b.repo.setFixedSchedule(staffId, { from: "2026-11-30", slots: MWF });
    // 수요일 12:00 — 수요일 09:00 근무는 진행 중
    const leave = await b.repo.listShifts(storeId, "2026-12-11", "2026-12-11");
    await as(STAFF);
    await b.repo.createRequest(storeId, { type: "leave", date: leave[0].businessDate, reason: "개인 사정" });
    await as(OWNER);
    await b.repo.deactivateMember(staffId);
    const left = await b.repo.listShifts(storeId, "2026-11-30", "2026-12-31");
    expect(left.map((s) => s.businessDate)).toEqual(["2026-11-30", "2026-12-02"]);
    // 다음 주가 돼도 다시 생기지 않는다
    now = kst("2026-12-15T09:00");
    expect(await b.repo.listShifts(storeId, "2026-12-14", "2026-12-31")).toHaveLength(0);
    const reqs = await b.repo.listRequests(storeId);
    expect(reqs[0]).toMatchObject({ status: "cancelled", decisionNote: "퇴사로 취소" });
    // 기본 목록엔 없고, includeInactive면 이름·색과 함께 나온다
    expect((await b.repo.listMembers(storeId)).some((m) => m.member.id === staffId)).toBe(false);
    const all = await b.repo.listMembers(storeId, { includeInactive: true });
    expect(all.at(-1)).toMatchObject({ member: { id: staffId, status: "inactive" } });
  });

  it("예전에 내보낸 멤버(정리 전 데이터)도 내보낸 시각 이후 근무가 달력에서 빠진다", async () => {
    await b.repo.setFixedSchedule(staffId, { from: "2026-11-30", slots: MWF });
    // 예전 방식: 상태만 inactive로 바꾸고 근무는 남아 있던 데이터
    const key = "theventi:db:v1";
    const db = JSON.parse(storage.getItem(key)!);
    const m = db.members.find((x: { id: string }) => x.id === staffId);
    m.status = "inactive";
    db.auditLogs.push({ id: "old", actorId: null, subjectUserId: m.userId, before: null, after: null, reason: "퇴사/내보내기", createdAt: new Date(now).toISOString(), storeId, entity: "member", entityId: staffId, action: "update" });
    storage.setItem(key, JSON.stringify(db));
    const left = await b.repo.listShifts(storeId, "2026-11-30", "2026-12-31");
    expect(left.map((s) => s.businessDate)).toEqual(["2026-11-30", "2026-12-02"]);
  });
});
