import { beforeEach, describe, expect, it } from "vitest";
import {
  PermissionError,
  ValidationError,
  createLocalBackend,
  createMemoryStorage,
  isoToLocal,
  localToIso,
  type ShiftInput,
} from "../src";

/** 2026-12-07(월) 주, 매장 시간대 Asia/Seoul, 5인 이상, 주 시작 월요일 */
const MON = "2026-12-07";
const TZ = "Asia/Seoul";
const kst = (local: string) => Date.parse(`${local}:00+09:00`);

describe("시간대 변환", () => {
  it("서버 시각 ↔ 현지 시각, 분 미만은 출근 내림·퇴근 올림", () => {
    expect(isoToLocal("2026-12-07T00:00:00.000Z", TZ)).toBe("2026-12-07T09:00");
    expect(isoToLocal("2026-12-07T00:00:40.000Z", TZ, "floor")).toBe("2026-12-07T09:00");
    expect(isoToLocal("2026-12-07T00:00:40.000Z", TZ, "ceil")).toBe("2026-12-07T09:01");
    expect(localToIso("2026-12-07T09:00", TZ)).toBe("2026-12-07T00:00:00.000Z");
    expect(localToIso("2026-12-08T01:30", TZ)).toBe("2026-12-07T16:30:00.000Z");
  });
});

describe("출퇴근 · 요청 (로컬 백엔드)", () => {
  let now = kst("2026-12-02T12:00");
  let b: ReturnType<typeof createLocalBackend>;
  let storeId: string;
  let staffId: string;
  let staff2Id: string;
  const OWNER = "010-1111-1111";
  const STAFF = "010-3000-0000";
  const STAFF2 = "010-3000-0001";
  const MANAGER = "010-2000-0000";

  const at = (local: string) => {
    now = kst(local);
  };
  const as = async (phone: string) => {
    await b.auth.signOut();
    await b.auth.signIn({ name: "x", phone });
  };
  const shift = (memberId: string, date: string, start: string, end: string, breakMinutes = 30): ShiftInput => ({
    memberId,
    businessDate: date,
    start,
    end,
    breakMinutes,
  });

  beforeEach(async () => {
    now = kst("2026-12-02T12:00");
    b = createLocalBackend(createMemoryStorage(), { now: () => new Date(now) });
    await b.auth.signIn({ name: "사장", phone: OWNER });
    storeId = (
      await b.repo.createStore({
        name: "테스트점",
        businessHours: { open: "08:00", close: "22:00" },
        employeeScale: "5plus",
        payCycle: "monthly",
        weekStart: 1,
      })
    ).id;
    const inv = await b.repo.createInvite(storeId, "staff");
    const minv = await b.repo.createInvite(storeId, "manager");
    for (const [phone, code, key] of [
      [STAFF, inv.code, "s1"],
      [STAFF2, inv.code, "s2"],
      [MANAGER, minv.code, "m"],
    ] as const) {
      await as(phone);
      const id = (await b.repo.acceptInvite(code)).id;
      if (key === "s1") staffId = id;
      if (key === "s2") staff2Id = id;
      void key;
    }
    await as(OWNER);
    await b.repo.setWage({ memberId: staffId, hourlyWage: 10320, effectiveFrom: "2026-01-01" });
    await b.repo.setWage({ memberId: staff2Id, hourlyWage: 12000, effectiveFrom: "2026-01-01" });
    // 월–금 09:00–13:00 (휴게 30분) 게시
    for (let d = 7; d <= 11; d++) await b.repo.createShift(storeId, shift(staffId, `2026-12-${d < 10 ? `0${d}` : d}`, "09:00", "13:00"));
    await b.repo.publishWeek(storeId, MON);
  });

  it("스케줄 ±10분 이내면 자동 확정, 휴게는 근무 기준", async () => {
    await as(STAFF);
    at(`${MON}T08:55`);
    const rec = await b.repo.clockIn(storeId);
    expect(rec).toMatchObject({ status: "working", businessDate: MON });
    expect(rec.shiftId).not.toBeNull();
    at(`${MON}T13:04`);
    const out = await b.repo.clockOut(storeId);
    expect(out).toMatchObject({ status: "approved", breakMinutes: 30, flags: [] });

    const pay = await b.repo.getActualPayroll(storeId, MON, MON);
    // 08:55–13:04 = 249분 − 휴게 30 = 219분 × 10,320 / 60
    expect(pay.members[0].totals.workMinutes).toBe(219);
    expect(pay.members[0].totals.basePay).toBe(37668);
    expect(pay.cutoff).toBe(MON);
  });

  it("지각은 확인 필요 → 승인 전에는 확정 인건비에서 빠진다", async () => {
    await as(STAFF);
    at(`${MON}T09:25`);
    await b.repo.clockIn(storeId);
    at(`${MON}T13:00`);
    const rec = await b.repo.clockOut(storeId);
    expect(rec).toMatchObject({ status: "pending", flags: ["late_in"] });
    let pay = await b.repo.getActualPayroll(storeId, MON, MON);
    expect(pay.members[0]?.totals.workMinutes ?? 0).toBe(0);
    expect(pay.pendingCount).toBe(1);

    await expect(b.repo.approveAttendance(rec.id)).rejects.toBeInstanceOf(PermissionError);
    await as(OWNER);
    await b.repo.approveAttendance(rec.id);
    pay = await b.repo.getActualPayroll(storeId, MON, MON);
    expect(pay.storeTotals?.workMinutes).toBe(215 - 30);
    expect(pay.pendingCount).toBe(0);
  });

  it("스케줄 없는 출근은 확인 필요, 중복 출근·출근 없는 퇴근은 막는다", async () => {
    await as(STAFF2);
    at(`${MON}T15:00`);
    await expect(b.repo.clockOut(storeId)).rejects.toThrow("출근 기록이 없어요");
    await b.repo.clockIn(storeId);
    await expect(b.repo.clockIn(storeId)).rejects.toThrow("이미 출근 중");
    at(`${MON}T18:00`);
    const rec = await b.repo.clockOut(storeId);
    expect(rec).toMatchObject({ shiftId: null, status: "pending", flags: ["no_shift"], breakMinutes: 0 });
  });

  it("고쳐서 승인: 사유 필수, 현지 시각으로 저장, 이력에 남음. 매니저는 본인 기록 승인 불가", async () => {
    await as(STAFF);
    at(`${MON}T09:00`);
    const rec = await b.repo.clockIn(storeId);
    at(`${MON}T15:00`); // 퇴근을 늦게 누름
    await b.repo.clockOut(storeId);

    await as(MANAGER);
    const edit = { businessDate: MON, clockIn: "09:00", clockOut: "13:00", breakMinutes: 30 };
    await expect(b.repo.approveAttendance(rec.id, { ...edit, reason: " " })).rejects.toBeInstanceOf(ValidationError);
    const fixed = await b.repo.approveAttendance(rec.id, { ...edit, reason: "퇴근 버튼 늦게 누름" });
    expect(fixed).toMatchObject({ status: "approved", clockOutAt: "2026-12-07T04:00:00.000Z" });
    expect(fixed.flags).toContain("edited");
    const log = (await b.repo.listAuditLogs(storeId)).find((l) => l.entityId === rec.id && l.reason === "퇴근 버튼 늦게 누름");
    expect(log).toBeDefined();

    at(`${MON}T16:00`);
    const mine = await b.repo.clockIn(storeId);
    at(`${MON}T17:00`);
    await b.repo.clockOut(storeId);
    await expect(b.repo.approveAttendance(mine.id)).rejects.toThrow("사장님이 승인");
  });

  it("직원은 본인 기록만 본다", async () => {
    await as(STAFF);
    at(`${MON}T09:00`);
    await b.repo.clockIn(storeId);
    await as(STAFF2);
    await b.repo.clockIn(storeId);
    expect(await b.repo.listAttendance(storeId, MON, MON)).toHaveLength(1);
    await as(OWNER);
    expect(await b.repo.listAttendance(storeId, MON, MON)).toHaveLength(2);
  });

  it("기록 정정 요청 → 승인 시 기록 갱신, 누락 기록은 새로 추가", async () => {
    await as(STAFF);
    at(`${MON}T09:00`);
    const rec = await b.repo.clockIn(storeId);
    at(`${MON}T12:00`);
    await b.repo.clockOut(storeId); // 조퇴로 확인 필요
    const correction = { businessDate: MON, clockIn: "09:00", clockOut: "13:00", breakMinutes: 30 };
    await expect(
      b.repo.createRequest(storeId, { type: "correction", attendanceId: rec.id, correction, reason: "" }),
    ).rejects.toThrow("사유");
    const req = await b.repo.createRequest(storeId, { type: "correction", attendanceId: rec.id, correction, reason: "퇴근 먼저 눌렀어요" });
    await expect(
      b.repo.createRequest(storeId, { type: "correction", attendanceId: rec.id, correction, reason: "또" }),
    ).rejects.toThrow("진행 중");
    // 화요일 기록 누락
    at("2026-12-08T20:00");
    const missing = await b.repo.createRequest(storeId, {
      type: "correction",
      attendanceId: null,
      correction: { businessDate: "2026-12-08", clockIn: "09:00", clockOut: "13:00", breakMinutes: 30 },
      reason: "출근 버튼을 못 눌렀어요",
    });
    await expect(b.repo.decideRequest(req.id, true)).rejects.toBeInstanceOf(PermissionError);

    await as(OWNER);
    await b.repo.decideRequest(req.id, true);
    await b.repo.decideRequest(missing.id, true, "확인했어요");
    const records = await b.repo.listAttendance(storeId, MON, "2026-12-08");
    expect(records.map((r) => [r.businessDate, r.status, r.clockInAt])).toEqual([
      ["2026-12-08", "approved", "2026-12-08T00:00:00.000Z"],
      [MON, "approved", "2026-12-07T00:00:00.000Z"],
    ]);
    expect(records[0].shiftId).not.toBeNull(); // 그날 근무와 연결
    const pay = await b.repo.getActualPayroll(storeId, MON, "2026-12-08");
    expect(pay.storeTotals?.workMinutes).toBe(420);
  });

  it("확정 주휴: 스케줄된 날 결근하면 없음, 개근하면 발생", async () => {
    await as(STAFF);
    for (const d of ["07", "08", "09", "10"]) {
      at(`2026-12-${d}T09:00`);
      await b.repo.clockIn(storeId);
      at(`2026-12-${d}T13:00`);
      await b.repo.clockOut(storeId);
    }
    at("2026-12-14T10:00");
    await as(OWNER);
    let pay = await b.repo.getActualPayroll(storeId, MON, "2026-12-13");
    expect(pay.members.find((m) => m.memberId === staffId)!.weeklyHoliday[0]).toMatchObject({
      eligible: false,
      reason: "absent",
      absentDates: ["2026-12-11"],
    });

    await as(STAFF);
    at("2026-12-14T11:00");
    const r = await b.repo.createRequest(storeId, {
      type: "correction",
      attendanceId: null,
      correction: { businessDate: "2026-12-11", clockIn: "09:00", clockOut: "13:00", breakMinutes: 30 },
      reason: "금요일 기록 누락",
    });
    await as(OWNER);
    await b.repo.decideRequest(r.id, true);
    pay = await b.repo.getActualPayroll(storeId, MON, "2026-12-13");
    // 소정 17.5h → 주휴 3.5h분
    expect(pay.storeTotals?.weeklyHolidayPay).toBe(36120);
  });

  it("휴무 요청 승인 → 그날 근무 삭제, 이후 그날 배정하면 경고", async () => {
    await as(STAFF);
    await expect(b.repo.createRequest(storeId, { type: "leave", date: "2026-12-01", reason: "병원" })).rejects.toThrow("지난 날짜");
    const req = await b.repo.createRequest(storeId, { type: "leave", date: "2026-12-09", reason: "병원" });
    await as(OWNER);
    await b.repo.decideRequest(req.id, true);
    expect((await b.repo.listShifts(storeId, "2026-12-09", "2026-12-09")).length).toBe(0);
    await b.repo.createShift(storeId, shift(staffId, "2026-12-09", "14:00", "16:00", 0));
    const planned = await b.repo.getPlannedPayroll(storeId, MON, "2026-12-13");
    expect(planned.warnings.some((w) => w.code === "on_leave" && w.date === "2026-12-09")).toBe(true);
  });

  it("교대: 상대 수락 → 관리자 승인 → 근무 담당자 변경", async () => {
    const [mon] = await b.repo.listShifts(storeId, MON, MON);
    await as(STAFF);
    const req = await b.repo.createRequest(storeId, { type: "swap", shiftId: mon.id, targetMemberId: staff2Id, reason: "학교 일정" });

    await as(OWNER);
    await expect(b.repo.decideRequest(req.id, true)).rejects.toThrow("수락하지 않았어요");

    await as(STAFF);
    await expect(b.repo.respondSwap(req.id, true)).rejects.toBeInstanceOf(PermissionError);
    await as(STAFF2);
    expect((await b.repo.listRequests(storeId)).map((r) => r.id)).toEqual([req.id]);
    await b.repo.respondSwap(req.id, true);

    await as(OWNER);
    const done = await b.repo.decideRequest(req.id, true);
    expect(done.status).toBe("approved");
    const [after] = await b.repo.listShifts(storeId, MON, MON);
    expect(after.memberId).toBe(staff2Id);
  });

  it("요청 취소·반려, 사장님은 휴무·교대 요청 불가", async () => {
    await expect(b.repo.createRequest(storeId, { type: "leave", date: "2026-12-09", reason: "x" })).rejects.toBeInstanceOf(
      PermissionError,
    );
    await as(STAFF);
    const a = await b.repo.createRequest(storeId, { type: "leave", date: "2026-12-09", reason: "x" });
    await b.repo.cancelRequest(a.id);
    await expect(b.repo.cancelRequest(a.id)).rejects.toThrow("이미 처리");
    const c = await b.repo.createRequest(storeId, { type: "leave", date: "2026-12-10", reason: "y" });
    await as(MANAGER);
    const rejected = await b.repo.decideRequest(c.id, false, "그날 인원 부족");
    expect(rejected).toMatchObject({ status: "rejected", decisionNote: "그날 인원 부족" });
    expect((await b.repo.listShifts(storeId, "2026-12-10", "2026-12-10")).length).toBe(1);
  });
});
