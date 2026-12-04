import { beforeEach, describe, expect, it } from "vitest";
import {
  PermissionError,
  ValidationError,
  businessHoursOn,
  businessSpan,
  createLocalBackend,
  createMemoryStorage,
  headcountBySlot,
  shiftSpan,
  shiftTimes,
  type CreateStoreInput,
  type ShiftInput,
} from "../src";

/** 2026-12-07(월) 주. 매장 주 시작 = 월요일, 5인 이상 */
const MON = "2026-12-07";
const NEXT_MON = "2026-12-14";
const STORE_INPUT: CreateStoreInput = {
  name: "테스트점",
  businessHours: { open: "08:00", close: "22:00" },
  employeeScale: "5plus",
  payCycle: "monthly",
  weekStart: 1,
};

function setup() {
  let t = new Date("2026-12-02T03:00:00Z").getTime();
  return createLocalBackend(createMemoryStorage(), { now: () => new Date((t += 1000)) });
}

describe("스케줄 헬퍼", () => {
  it("자정 넘김 근무는 다음 날 종료", () => {
    expect(shiftTimes({ businessDate: MON, start: "18:00", end: "02:00" })).toEqual({
      startAt: `${MON}T18:00`,
      endAt: "2026-12-08T02:00",
    });
    expect(shiftSpan({ businessDate: MON, startAt: `${MON}T18:00`, endAt: "2026-12-08T02:00" })).toEqual({
      start: 1080,
      end: 1560,
    });
  });

  it("시간대별 인원: 전날 야간조가 오늘 새벽에 잡힌다", () => {
    const shifts = [
      { businessDate: MON, startAt: `${MON}T09:00`, endAt: `${MON}T12:00` },
      { businessDate: MON, startAt: `${MON}T11:00`, endAt: `${MON}T14:00` },
      { businessDate: "2026-12-06", startAt: "2026-12-06T22:00", endAt: `${MON}T02:00` },
    ];
    // 00:00–02:00, 09:00–15:00 을 60분 단위로
    expect(headcountBySlot(shifts, MON, 0, 120, 60)).toEqual([1, 1]);
    expect(headcountBySlot(shifts, MON, 540, 900, 60)).toEqual([1, 1, 2, 1, 1, 0]);
  });
});

describe("스케줄 (로컬 백엔드)", () => {
  let b: ReturnType<typeof setup>;
  let storeId: string;
  let staffMemberId: string;
  let staff2MemberId: string;

  const signInAs = async (phone: string) => {
    await b.auth.signOut();
    await b.auth.signIn({ name: "x", phone });
  };
  const OWNER = "010-1111-1111";
  const STAFF = "010-3000-0000";
  const STAFF2 = "010-3000-0001";

  const shift = (memberId: string, date: string, start: string, end: string, extra: Partial<ShiftInput> = {}): ShiftInput => ({
    memberId,
    businessDate: date,
    start,
    end,
    breakMinutes: 0,
    ...extra,
  });

  beforeEach(async () => {
    b = setup();
    await b.auth.signIn({ name: "사장", phone: OWNER });
    const store = await b.repo.createStore(STORE_INPUT);
    storeId = store.id;
    const inv = await b.repo.createInvite(storeId, "staff");
    await b.auth.signOut();
    await b.auth.signIn({ name: "직원", phone: STAFF });
    staffMemberId = (await b.repo.acceptInvite(inv.code)).id;
    await b.auth.signOut();
    await b.auth.signIn({ name: "직원2", phone: STAFF2 });
    staff2MemberId = (await b.repo.acceptInvite(inv.code)).id;
    await signInAs(OWNER);
    await b.repo.setWage({ memberId: staffMemberId, hourlyWage: 10320, effectiveFrom: "2026-01-01" });
    await b.repo.setWage({ memberId: staff2MemberId, hourlyWage: 12000, effectiveFrom: "2026-01-01" });
  });

  it("근무 생성 → 초안 주가 생기고 감사 로그 기록", async () => {
    const s = await b.repo.createShift(storeId, shift(staffMemberId, MON, "09:00", "13:00", { breakMinutes: 30, position: "홀" }));
    expect(s).toMatchObject({ startAt: `${MON}T09:00`, endAt: `${MON}T13:00`, position: "홀", isHolidayWork: false });
    const [week] = await b.repo.listWeekStatuses(storeId, MON, MON);
    expect(week).toMatchObject({ weekStartDate: MON, status: "draft", shiftCount: 1 });
    const logs = await b.repo.listAuditLogs(storeId);
    expect(logs[0]).toMatchObject({ entity: "shift", action: "create", entityId: s.id });
  });

  it("입력 검증: 15분 단위, 휴게 < 근무, 재직 직원", async () => {
    await expect(b.repo.createShift(storeId, shift(staffMemberId, MON, "09:10", "13:00"))).rejects.toThrow("15분");
    await expect(
      b.repo.createShift(storeId, shift(staffMemberId, MON, "09:00", "10:00", { breakMinutes: 60 })),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(b.repo.createShift(storeId, shift("nope", MON, "09:00", "10:00"))).rejects.toThrow("재직");
  });

  it("직원은 근무를 만들 수 없고, 초안 주는 볼 수 없다 → 게시 후 보인다", async () => {
    await b.repo.createShift(storeId, shift(staffMemberId, MON, "09:00", "13:00", { breakMinutes: 30 }));
    await signInAs(STAFF);
    await expect(b.repo.createShift(storeId, shift(staffMemberId, MON, "14:00", "15:00"))).rejects.toBeInstanceOf(
      PermissionError,
    );
    expect(await b.repo.listShifts(storeId, MON, "2026-12-13")).toHaveLength(0);
    expect((await b.repo.listWeekStatuses(storeId, MON, MON))[0].status).toBe("empty");
    await expect(b.repo.publishWeek(storeId, MON)).rejects.toBeInstanceOf(PermissionError);

    await signInAs(OWNER);
    await b.repo.publishWeek(storeId, MON);
    await signInAs(STAFF);
    expect(await b.repo.listShifts(storeId, MON, "2026-12-13")).toHaveLength(1);
    expect((await b.repo.listWeekStatuses(storeId, MON, MON))[0].status).toBe("published");
  });

  it("빈 주는 게시할 수 없다", async () => {
    await expect(b.repo.publishWeek(storeId, MON)).rejects.toThrow("게시할 근무");
    await expect(b.repo.publishWeek(storeId, "2026-12-08")).rejects.toThrow("주 시작일");
  });

  it("수정·삭제는 이력에 전후 값이 남는다", async () => {
    const s = await b.repo.createShift(storeId, shift(staffMemberId, MON, "09:00", "13:00", { breakMinutes: 30 }));
    await b.repo.updateShift(s.id, shift(staffMemberId, MON, "10:00", "14:00", { breakMinutes: 30 }));
    await b.repo.deleteShift(s.id);
    const logs = (await b.repo.listAuditLogs(storeId)).filter((l) => l.entityId === s.id);
    expect(logs.map((l) => l.action)).toEqual(["delete", "update", "create"]);
    expect((logs[1].before as { startAt: string }).startAt).toBe(`${MON}T09:00`);
    expect((logs[1].after as { startAt: string }).startAt).toBe(`${MON}T10:00`);
    expect(await b.repo.listShifts(storeId, MON, MON)).toHaveLength(0);
  });

  it("주간 복사: 날짜를 옮기고, 대상 주에 근무가 있으면 replace 필요", async () => {
    await b.repo.createShift(storeId, shift(staffMemberId, MON, "18:00", "02:00", { breakMinutes: 60 }));
    await b.repo.createShift(storeId, shift(staff2MemberId, "2026-12-09", "09:00", "13:00", { breakMinutes: 30 }));
    expect(await b.repo.copyWeek(storeId, MON, NEXT_MON)).toBe(2);
    const copied = await b.repo.listShifts(storeId, NEXT_MON, "2026-12-20");
    expect(copied.map((s) => [s.businessDate, s.startAt, s.endAt])).toEqual([
      [NEXT_MON, `${NEXT_MON}T18:00`, "2026-12-15T02:00"],
      ["2026-12-16", "2026-12-16T09:00", "2026-12-16T13:00"],
    ]);
    await expect(b.repo.copyWeek(storeId, MON, NEXT_MON)).rejects.toThrow("이미 근무");
    expect(await b.repo.copyWeek(storeId, MON, NEXT_MON, { replace: true })).toBe(2);
    expect(await b.repo.listShifts(storeId, NEXT_MON, "2026-12-20")).toHaveLength(2);
    await expect(b.repo.copyWeek(storeId, "2026-11-30", NEXT_MON)).rejects.toThrow("복사할 근무");
  });

  it("예정 인건비: 사장님은 전체, 직원은 본인만 (매장 합계 비공개)", async () => {
    await b.repo.createShift(storeId, shift(staffMemberId, MON, "09:00", "13:00", { breakMinutes: 30 }));
    await b.repo.createShift(storeId, shift(staff2MemberId, MON, "13:00", "17:00", { breakMinutes: 30 }));
    const owner = await b.repo.getPlannedPayroll(storeId, MON, MON);
    expect(owner.fullAccess).toBe(true);
    expect(owner.storeTotals?.basePay).toBe(36120 + 42000);
    expect(owner.daily?.[MON]).toEqual({ workMinutes: 420, amount: 78120 });
    expect(owner.members).toHaveLength(2);

    await b.repo.publishWeek(storeId, MON);
    await signInAs(STAFF);
    const mine = await b.repo.getPlannedPayroll(storeId, MON, MON);
    expect(mine.fullAccess).toBe(false);
    expect(mine.storeTotals).toBeNull();
    expect(mine.daily).toBeNull();
    expect(mine.members.map((m) => m.memberId)).toEqual([staffMemberId]);
    expect(mine.members[0].totals.basePay).toBe(36120);
  });

  it("매니저·알바도 다른 사람 급여와 매장 합계는 못 본다", async () => {
    const mInv = await b.repo.createInvite(storeId, "manager");
    const pInv = await b.repo.createInvite(storeId, "parttime");
    await signInAs("010-2000-0000");
    const manager = await b.repo.acceptInvite(mInv.code);
    await signInAs("010-4000-0000");
    const pt = await b.repo.acceptInvite(pInv.code);
    expect(pt).toMatchObject({ role: "parttime", deductionType: "withholding33" });
    await signInAs(OWNER);
    await b.repo.setWage({ memberId: manager.id, hourlyWage: 13000, effectiveFrom: "2026-01-01" });
    await b.repo.createShift(storeId, shift(staffMemberId, MON, "09:00", "13:00", { breakMinutes: 30 }));
    await b.repo.createShift(storeId, shift(manager.id, MON, "13:00", "17:00"));
    await b.repo.publishWeek(storeId, MON);

    await signInAs("010-2000-0000");
    const m = await b.repo.getPlannedPayroll(storeId, MON, MON);
    expect(m.fullAccess).toBe(false);
    expect(m.storeTotals).toBeNull();
    expect(m.members.map((x) => x.memberId)).toEqual([manager.id]);
    const list = await b.repo.listMembers(storeId);
    expect(list.find((x) => x.member.id === staffMemberId)?.currentWage).toBeUndefined();
    expect(list.find((x) => x.member.id === staffMemberId)?.user.phone).not.toBeNull();

    await signInAs("010-4000-0000");
    const p = await b.repo.getPlannedPayroll(storeId, MON, MON);
    expect(p.storeTotals).toBeNull();
    expect(p.members).toHaveLength(0);
    const list2 = await b.repo.listMembers(storeId);
    expect(list2.find((x) => x.member.id === staffMemberId)?.user.phone).toBeNull();
  });

  it("주 단위 계산은 기간 밖 같은 주 근무도 반영 (주휴)", async () => {
    for (const d of ["07", "08", "09", "10", "11"]) {
      await b.repo.createShift(storeId, shift(staffMemberId, `2026-12-${d}`, "10:00", "14:00", { breakMinutes: 30 }));
    }
    // 일요일 하루만 조회해도 그 주 주휴수당(소정 17.5h → 3.5h분)이 일요일에 잡힌다
    const r = await b.repo.getPlannedPayroll(storeId, "2026-12-13", "2026-12-13");
    expect(r.storeTotals?.weeklyHolidayPay).toBe(10320 * 3.5);
    expect(r.storeTotals?.basePay).toBe(0);
  });

  it("충돌 경고: 중복 배정·휴게 미부여", async () => {
    await b.repo.createShift(storeId, shift(staffMemberId, MON, "09:00", "13:00"));
    await b.repo.createShift(storeId, shift(staffMemberId, MON, "12:00", "14:00"));
    const r = await b.repo.getPlannedPayroll(storeId, MON, MON);
    expect(r.warnings.map((w) => w.code).sort()).toEqual(["insufficient_break", "overlapping_entries"]);
    expect(r.warnings.every((w) => w.memberId === staffMemberId)).toBe(true);
  });

  it("편집 미리보기: 저장 없이 주 예정 인건비 전/후", async () => {
    const s = await b.repo.createShift(storeId, shift(staffMemberId, MON, "09:00", "13:00", { breakMinutes: 30 }));
    const p = await b.repo.previewShiftChange(storeId, {
      kind: "update",
      shiftId: s.id,
      input: shift(staffMemberId, MON, "09:00", "14:00", { breakMinutes: 30 }),
    });
    expect(p.weekStartDate).toBe(MON);
    expect(p.after!.basePay - p.before!.basePay).toBe(10320);
    // 저장되지 않음
    expect((await b.repo.listShifts(storeId, MON, MON))[0].endAt).toBe(`${MON}T13:00`);

    const add = await b.repo.previewShiftChange(storeId, {
      kind: "create",
      input: shift(staffMemberId, MON, "12:00", "15:00"),
    });
    expect(add.warnings.some((w) => w.code === "overlapping_entries")).toBe(true);

    const del = await b.repo.previewShiftChange(storeId, { kind: "delete", shiftId: s.id });
    expect(del.after!.gross).toBe(0);
  });

  it("매니저: 시급 열람 설정이 꺼져 있으면 미리보기 금액은 숨김", async () => {
    const inv = await b.repo.createInvite(storeId, "manager");
    await b.auth.signOut();
    await b.auth.signIn({ name: "매니저", phone: "010-2000-0000" });
    await b.repo.acceptInvite(inv.code);
    const s = await b.repo.createShift(storeId, shift(staffMemberId, MON, "09:00", "13:00", { breakMinutes: 30 }));
    const p = await b.repo.previewShiftChange(storeId, { kind: "delete", shiftId: s.id });
    expect(p.before).toBeNull();
    const r = await b.repo.getPlannedPayroll(storeId, MON, MON);
    expect(r.storeTotals).toBeNull();
    expect(r.members.every((m) => m.memberId !== staffMemberId)).toBe(true);
  });
});

describe("요일별 영업시간", () => {
  it("적용일 기준으로 그날의 요일 영업시간을 고르고, 예정 변경은 취소할 수 있다", async () => {
    const t = new Date("2026-12-02T03:00:00Z").getTime();
    const b = createLocalBackend(createMemoryStorage(), { now: () => new Date(t) });
    await b.auth.signIn({ name: "사장", phone: "010-1111-1111" });
    const store = await b.repo.createStore(STORE_INPUT);
    // 요일별 설정 전엔 기본 영업시간
    expect(businessHoursOn(store, "2026-12-06")).toEqual({ open: "08:00", close: "22:00" });

    const weekday = { open: "07:00", close: "21:00" };
    const days = [null, weekday, weekday, weekday, weekday, weekday, { open: "10:00", close: "20:00" }];
    await b.repo.setBusinessHours(store.id, { from: "2026-12-01", days });
    // 내년부터 토요일 단축
    const later = await b.repo.setBusinessHours(store.id, { from: "2027-01-01", days: days.map((d, i) => (i === 6 ? { open: "10:00", close: "16:00" } : d)) });

    expect(businessHoursOn(later, "2026-11-30")).toEqual({ open: "08:00", close: "22:00" }); // 적용 전
    expect(businessHoursOn(later, "2026-12-06")).toBeNull(); // 일요일 휴무
    expect(businessHoursOn(later, "2026-12-07")).toEqual(weekday);
    expect(businessHoursOn(later, "2026-12-12")).toEqual({ open: "10:00", close: "20:00" });
    expect(businessHoursOn(later, "2027-01-02")).toEqual({ open: "10:00", close: "16:00" });
    expect(businessSpan(later, "2026-12-06")).toBeNull();

    await expect(b.repo.deleteBusinessHoursPlan(store.id, "2026-12-01")).rejects.toThrow("이미 적용된");
    const cancelled = await b.repo.deleteBusinessHoursPlan(store.id, "2027-01-01");
    expect(businessHoursOn(cancelled, "2027-01-02")).toEqual({ open: "10:00", close: "20:00" });

    await expect(b.repo.setBusinessHours(store.id, { from: "2027-02-01", days: days.slice(0, 6) })).rejects.toThrow();
  });
});
