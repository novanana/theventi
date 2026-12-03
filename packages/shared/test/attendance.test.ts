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

  const work = (date: string, clockIn: string, clockOut: string, breakMinutes = 30) => ({ businessDate: date, clockIn, clockOut, breakMinutes });

  it("직원이 근무시간 입력 → 스케줄 ±10분 이내면 자동 확정", async () => {
    await as(STAFF);
    at(`${MON}T20:00`);
    const rec = await b.repo.submitAttendance(storeId, work(MON, "08:55", "13:05"));
    expect(rec).toMatchObject({ status: "approved", startAt: `${MON}T08:55`, endAt: `${MON}T13:05`, flags: [], approvedBy: null });
    expect(rec.shiftId).not.toBeNull();

    const pay = await b.repo.getActualPayroll(storeId, MON, MON);
    // 08:55–13:05 = 250분 − 휴게 30 = 220분 × 10,320 / 60
    expect(pay.members[0].totals.workMinutes).toBe(220);
    expect(pay.members[0].totals.basePay).toBe(37840);
    expect(pay.cutoff).toBe(MON);
  });

  it("스케줄과 다르면 확인 필요 → 승인 전에는 확정 인건비에서 빠진다", async () => {
    await as(STAFF);
    at(`${MON}T20:00`);
    const rec = await b.repo.submitAttendance(storeId, work(MON, "09:25", "13:00"));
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

  it("스케줄 없는 날, 미래 시각, 겹치는 기록", async () => {
    await as(STAFF2);
    at(`${MON}T17:00`);
    await expect(b.repo.submitAttendance(storeId, work(MON, "15:00", "18:00", 0))).rejects.toThrow("아직 끝나지 않은");
    await expect(b.repo.submitAttendance(storeId, work("2026-12-08", "09:00", "10:00", 0))).rejects.toThrow("아직 끝나지 않은");
    const rec = await b.repo.submitAttendance(storeId, work(MON, "13:00", "16:30", 0));
    expect(rec).toMatchObject({ shiftId: null, status: "pending", flags: ["no_shift"] });
    await expect(b.repo.submitAttendance(storeId, work(MON, "16:00", "17:00", 0))).rejects.toThrow("이미 기록");
    await expect(b.repo.submitAttendance(storeId, work(MON, "16:00", "16:00", 0))).rejects.toBeInstanceOf(ValidationError);
  });

  it("자정 넘김 근무는 다음 날 종료", async () => {
    await as(STAFF2);
    at("2026-12-08T03:00");
    const rec = await b.repo.submitAttendance(storeId, work(MON, "20:00", "02:00", 30));
    expect(rec).toMatchObject({ startAt: `${MON}T20:00`, endAt: "2026-12-08T02:00" });
  });

  it("확인 전 기록은 본인이 고치거나 지우고, 확정 후에는 못 고친다", async () => {
    await as(STAFF);
    at(`${MON}T20:00`);
    const rec = await b.repo.submitAttendance(storeId, work(MON, "09:30", "13:00"));
    expect(rec.status).toBe("pending");
    const fixed = await b.repo.updateAttendance(rec.id, work(MON, "09:00", "13:00"));
    expect(fixed).toMatchObject({ status: "approved", flags: [] }); // 고쳤더니 스케줄과 일치
    await expect(b.repo.updateAttendance(rec.id, work(MON, "09:00", "14:00"))).rejects.toThrow("정정 요청");
    await expect(b.repo.deleteAttendance(rec.id)).rejects.toBeInstanceOf(PermissionError);

    const other = await b.repo.submitAttendance(storeId, work("2026-12-06", "10:00", "12:00", 0));
    await b.repo.deleteAttendance(other.id);
    await as(STAFF2);
    await expect(b.repo.updateAttendance(rec.id, work(MON, "09:00", "13:00"))).rejects.toBeInstanceOf(PermissionError);
  });

  it("고쳐서 승인: 사유 필수, 이력에 남음. 매니저는 본인 기록 승인 불가", async () => {
    await as(STAFF);
    at(`${MON}T20:00`);
    const rec = await b.repo.submitAttendance(storeId, work(MON, "09:00", "15:00"));
    await as(MANAGER);
    const edit = work(MON, "09:00", "13:00");
    await expect(b.repo.approveAttendance(rec.id, { ...edit, reason: " " })).rejects.toBeInstanceOf(ValidationError);
    const fixed = await b.repo.approveAttendance(rec.id, { ...edit, reason: "13시 퇴근 확인" });
    expect(fixed).toMatchObject({ status: "approved", endAt: `${MON}T13:00` });
    expect(fixed.flags).toContain("edited");
    const log = (await b.repo.listAuditLogs(storeId)).find((l) => l.entityId === rec.id && l.reason === "13시 퇴근 확인");
    expect(log).toBeDefined();

    const mine = await b.repo.submitAttendance(storeId, work(MON, "16:00", "17:00", 0));
    await expect(b.repo.approveAttendance(mine.id)).rejects.toThrow("사장님이 승인");
    await expect(b.repo.deleteAttendance(rec.id)).rejects.toThrow("사유");
    await b.repo.deleteAttendance(rec.id, "중복 입력");
  });

  it("사장님은 누락된 기록을 대신 추가 (사유 필수, 바로 확정)", async () => {
    at(`${MON}T20:00`);
    await as(STAFF);
    await expect(b.repo.addAttendanceFor(storeId, staffId, { ...work(MON, "09:00", "13:00"), reason: "x" })).rejects.toBeInstanceOf(PermissionError);
    await as(OWNER);
    await expect(b.repo.addAttendanceFor(storeId, staffId, { ...work(MON, "09:00", "13:00"), reason: " " })).rejects.toThrow("사유");
    const rec = await b.repo.addAttendanceFor(storeId, staffId, { ...work(MON, "09:00", "13:00"), reason: "기록 누락 확인" });
    expect(rec).toMatchObject({ status: "approved", memberId: staffId, flags: ["edited"] });
    expect(rec.shiftId).not.toBeNull();
    await expect(b.repo.addAttendanceFor(storeId, staffId, { ...work(MON, "12:00", "14:00"), reason: "x" })).rejects.toThrow("이미 기록");
    const pay = await b.repo.getActualPayroll(storeId, MON, MON);
    expect(pay.storeTotals?.workMinutes).toBe(210);
  });

  it("직원은 본인 기록만 본다", async () => {
    at(`${MON}T20:00`);
    await as(STAFF);
    await b.repo.submitAttendance(storeId, work(MON, "09:00", "13:00"));
    await as(STAFF2);
    await b.repo.submitAttendance(storeId, work(MON, "14:00", "16:00", 0));
    expect(await b.repo.listAttendance(storeId, MON, MON)).toHaveLength(1);
    await as(OWNER);
    expect(await b.repo.listAttendance(storeId, MON, MON)).toHaveLength(2);
  });

  it("확정된 기록 정정 요청 → 승인 시 기록 갱신", async () => {
    await as(STAFF);
    at(`${MON}T20:00`);
    const rec = await b.repo.submitAttendance(storeId, work(MON, "09:00", "13:00"));
    const correction = work(MON, "09:00", "13:30");
    await expect(
      b.repo.createRequest(storeId, { type: "correction", attendanceId: rec.id, correction, reason: "" }),
    ).rejects.toThrow("사유");
    const req = await b.repo.createRequest(storeId, { type: "correction", attendanceId: rec.id, correction, reason: "마감 정리로 30분 더 일했어요" });
    await expect(
      b.repo.createRequest(storeId, { type: "correction", attendanceId: rec.id, correction, reason: "또" }),
    ).rejects.toThrow("진행 중");
    await expect(b.repo.decideRequest(req.id, true)).rejects.toBeInstanceOf(PermissionError);

    await as(OWNER);
    await b.repo.decideRequest(req.id, true, "확인했어요");
    const [after] = await b.repo.listAttendance(storeId, MON, MON);
    expect(after).toMatchObject({ endAt: `${MON}T13:30`, status: "approved" });
    expect(after.flags).toContain("edited");
  });

  it("기록이 없으면 스케줄대로 일한 것으로 확정 (끝난 근무만)", async () => {
    await as(OWNER);
    at(`2026-12-09T11:00`);
    let pay = await b.repo.getActualPayroll(storeId, MON, "2026-12-13");
    // 월·화 끝남, 수(진행 중)는 아직 → 2 × 210분
    expect(pay.storeTotals?.workMinutes).toBe(420);
    at("2026-12-14T10:00");
    pay = await b.repo.getActualPayroll(storeId, MON, "2026-12-13");
    expect(pay.storeTotals?.workMinutes).toBe(5 * 210);
    // 소정 17.5h → 주휴 3.5h분
    expect(pay.storeTotals?.weeklyHolidayPay).toBe(36120);
  });

  it("결근 기록 → 그날 0시간, 주휴 개근 아님. 지우면 원래대로", async () => {
    at("2026-12-14T10:00");
    await as(STAFF);
    const shifts = await b.repo.listShifts(storeId, "2026-12-11", "2026-12-11");
    const rec = await b.repo.reportAbsence(shifts[0].id);
    expect(rec).toMatchObject({ absent: true, status: "approved" });
    await expect(b.repo.reportAbsence(shifts[0].id)).rejects.toThrow("이미 기록");
    await as(OWNER);
    let pay = await b.repo.getActualPayroll(storeId, MON, "2026-12-13");
    expect(pay.storeTotals?.workMinutes).toBe(4 * 210);
    expect(pay.members.find((m) => m.memberId === staffId)!.weeklyHoliday[0]).toMatchObject({ eligible: false, reason: "absent", absentDates: ["2026-12-11"] });
    await as(STAFF);
    await b.repo.deleteAttendance(rec.id);
    await as(OWNER);
    pay = await b.repo.getActualPayroll(storeId, MON, "2026-12-13");
    expect(pay.storeTotals?.workMinutes).toBe(5 * 210);
  });

  it("앞으로의 근무는 결근 대신 휴무 요청, 남의 근무 결근 처리는 관리자만(사유 필수)", async () => {
    at(`${MON}T08:00`);
    const [tue] = await b.repo.listShifts(storeId, "2026-12-08", "2026-12-08");
    const [mon] = await b.repo.listShifts(storeId, MON, MON);
    await as(STAFF);
    await expect(b.repo.reportAbsence(tue.id)).rejects.toThrow("휴무 요청");
    await as(STAFF2);
    await expect(b.repo.reportAbsence(mon.id)).rejects.toBeInstanceOf(PermissionError);
    await as(OWNER);
    await expect(b.repo.reportAbsence(mon.id)).rejects.toThrow("사유");
    expect(await b.repo.reportAbsence(mon.id, "연락 없이 안 나옴")).toMatchObject({ absent: true, flags: ["edited"] });
  });

  it("변동 입력은 그 근무에 연결되고, 이미 기록 있는 근무는 건너뛴다", async () => {
    at(`${MON}T20:00`);
    await as(STAFF);
    const a = await b.repo.submitAttendance(storeId, work(MON, "09:00", "12:00"));
    expect(a.shiftId).not.toBeNull();
    const extra = await b.repo.submitAttendance(storeId, work(MON, "15:00", "17:00", 0));
    expect(extra).toMatchObject({ shiftId: null, flags: ["no_shift"], status: "pending" });
  });

  it("예전 출퇴근 버튼 방식 기록은 현지 시각으로 변환 (퇴근 전 기록은 제외)", async () => {
    const storage = createMemoryStorage();
    const bb = createLocalBackend(storage, { now: () => new Date(kst("2026-12-07T20:00")) });
    await bb.auth.signIn({ name: "사장", phone: OWNER });
    const sid = (await bb.repo.createStore({ name: "a", businessHours: { open: "08:00", close: "22:00" }, employeeScale: "5plus", payCycle: "monthly", weekStart: 1 })).id;
    const [owner] = await bb.repo.listMembers(sid);
    const db = JSON.parse(storage.getItem("theventi:db:v1")!);
    const base = { storeId: sid, memberId: owner.member.id, shiftId: null, businessDate: MON, breakMinutes: 0, flags: [], approvedBy: null, approvedAt: null, createdAt: "", updatedAt: "" };
    db.attendance = [
      { ...base, id: "old1", clockInAt: "2026-12-07T00:00:30.000Z", clockOutAt: "2026-12-07T04:00:30.000Z", status: "approved" },
      { ...base, id: "old2", clockInAt: "2026-12-07T05:00:00.000Z", clockOutAt: null, status: "working" },
    ];
    storage.setItem("theventi:db:v1", JSON.stringify(db));
    const list = await bb.repo.listAttendance(sid, MON, MON);
    expect(list.map((r) => [r.id, r.startAt, r.endAt, r.status])).toEqual([["old1", `${MON}T09:00`, `${MON}T13:01`, "approved"]]);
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
