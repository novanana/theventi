import { beforeEach, describe, expect, it } from "vitest";
import {
  PermissionError,
  ValidationError,
  can,
  canViewWage,
  createLocalBackend,
  createMemoryStorage,
  type CreateStoreInput,
} from "../src";

const STORE_INPUT: CreateStoreInput = {
  name: "더벤티 테스트점",
  businessHours: { open: "08:00", close: "22:00" },
  employeeScale: "under5",
  payCycle: "monthly",
  weekStart: 1,
};

function setup() {
  const storage = createMemoryStorage();
  let t = new Date("2026-12-02T03:00:00Z").getTime();
  const backend = createLocalBackend(storage, { now: () => new Date((t += 1000)) });
  return backend;
}

describe("permissions matrix", () => {
  it("owner can everything, staff nothing", () => {
    expect(can("owner", "wage.set")).toBe(true);
    expect(can("manager", "wage.set")).toBe(false);
    expect(can("manager", "member.invite.staff")).toBe(true);
    expect(can("manager", "member.invite.manager")).toBe(false);
    expect(can("staff", "schedule.edit")).toBe(false);
  });

  it("wage visibility: only self and owner", () => {
    expect(canViewWage({ userId: "a", role: "staff" }, "a")).toBe(true);
    expect(canViewWage({ userId: "a", role: "parttime" }, "a")).toBe(true);
    expect(canViewWage({ userId: "a", role: "staff" }, "b")).toBe(false);
    expect(canViewWage({ userId: "a", role: "parttime" }, "b")).toBe(false);
    expect(canViewWage({ userId: "m", role: "manager" }, "b")).toBe(false);
    expect(canViewWage({ userId: "o", role: "owner" }, "b")).toBe(true);
  });

  it("parttime has the same permissions as staff", () => {
    for (const action of ["request.create", "schedule.edit", "member.update", "attendance.approve", "request.decide"] as const) {
      expect(can("parttime", action)).toBe(can("staff", action));
    }
  });
});

describe("local backend", () => {
  let b: ReturnType<typeof setup>;
  beforeEach(() => {
    b = setup();
  });

  async function ownerWithStore() {
    const owner = await b.auth.signIn({ name: "사장", phone: "010-1111-1111" });
    const store = await b.repo.createStore(STORE_INPUT);
    return { owner, store };
  }

  async function joinAs(name: string, phone: string, code: string) {
    await b.auth.signOut();
    const user = await b.auth.signIn({ name, phone });
    const member = await b.repo.acceptInvite(code);
    return { user, member };
  }

  it("rejects calls without session", async () => {
    await expect(b.repo.listMyStores()).rejects.toThrow("로그인");
  });

  it("validates sign-in input", async () => {
    await expect(b.auth.signIn({ name: "", phone: "01012345678" })).rejects.toBeInstanceOf(ValidationError);
    await expect(b.auth.signIn({ name: "a", phone: "123" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("same phone signs into the same account", async () => {
    const a = await b.auth.signIn({ name: "가", phone: "010-2222-3333" });
    await b.auth.signOut();
    const c = await b.auth.signIn({ name: "가", phone: "01022223333" });
    expect(c.id).toBe(a.id);
  });

  it("creates store with owner membership and audit log", async () => {
    const { store } = await ownerWithStore();
    const stores = await b.repo.listMyStores();
    expect(stores).toHaveLength(1);
    expect(stores[0].membership.role).toBe("owner");
    const logs = await b.repo.listAuditLogs(store.id);
    expect(logs[0]).toMatchObject({ entity: "store", action: "create" });
  });

  it("invite flow: staff joins, manager can only invite staff", async () => {
    const { store } = await ownerWithStore();
    const mInvite = await b.repo.createInvite(store.id, "manager");
    const { member: manager } = await joinAs("매니저", "010-2000-0000", mInvite.code);
    expect(manager.role).toBe("manager");

    await expect(b.repo.createInvite(store.id, "manager")).rejects.toBeInstanceOf(PermissionError);
    const sInvite = await b.repo.createInvite(store.id, "staff");
    const { member: staff } = await joinAs("직원", "010-3000-0000", sInvite.code.toLowerCase());
    expect(staff.role).toBe("staff");
    await expect(b.repo.createInvite(store.id, "staff")).rejects.toBeInstanceOf(PermissionError);

    // 재수락은 중복 멤버를 만들지 않는다
    await b.repo.acceptInvite(sInvite.code);
    expect((await b.repo.listMembers(store.id)).length).toBe(3);
  });

  it("expired and revoked invites are rejected", async () => {
    const storage = createMemoryStorage();
    let t = new Date("2026-12-02T00:00:00Z").getTime();
    const bb = createLocalBackend(storage, { now: () => new Date(t) });
    await bb.auth.signIn({ name: "사장", phone: "01011111111" });
    const store = await bb.repo.createStore(STORE_INPUT);
    const inv = await bb.repo.createInvite(store.id, "staff");
    const inv2 = await bb.repo.createInvite(store.id, "staff");
    await bb.repo.revokeInvite(inv2.id);
    t += 8 * 86_400_000;
    await bb.auth.signOut();
    await bb.auth.signIn({ name: "직원", phone: "01022222222" });
    expect((await bb.repo.previewInvite(inv.code))?.status).toBe("expired");
    await expect(bb.repo.acceptInvite(inv.code)).rejects.toThrow("만료");
    await expect(bb.repo.acceptInvite(inv2.code)).rejects.toThrow("유효하지 않은");
  });

  it("non-members cannot read store data", async () => {
    const { store } = await ownerWithStore();
    await b.auth.signOut();
    await b.auth.signIn({ name: "외부인", phone: "010-9999-9999" });
    await expect(b.repo.getStore(store.id)).rejects.toBeInstanceOf(PermissionError);
    await expect(b.repo.listMembers(store.id)).rejects.toBeInstanceOf(PermissionError);
    await expect(b.repo.listAuditLogs(store.id)).rejects.toBeInstanceOf(PermissionError);
  });

  it("wage history: only owner sets, previous rate is closed, visibility enforced", async () => {
    const { store, owner } = await ownerWithStore();
    const sInvite = await b.repo.createInvite(store.id, "staff");
    const { member: staff } = await joinAs("직원A", "010-3000-0000", sInvite.code);
    await expect(b.repo.setWage({ memberId: staff.id, hourlyWage: 12000, effectiveFrom: "2026-12-01" })).rejects.toBeInstanceOf(PermissionError);

    await b.auth.signOut();
    await b.auth.signIn({ name: owner.name, phone: owner.phone });
    await b.repo.setWage({ memberId: staff.id, hourlyWage: 10320, effectiveFrom: "2026-11-01" });
    await expect(b.repo.setWage({ memberId: staff.id, hourlyWage: 11000, effectiveFrom: "2026-10-01" })).rejects.toBeInstanceOf(ValidationError);
    await b.repo.setWage({ memberId: staff.id, hourlyWage: 11000, effectiveFrom: "2026-12-01", reason: "인상" });

    const history = await b.repo.listWageHistory(staff.id);
    expect(history.map((h) => [h.hourlyWage, h.effectiveTo])).toEqual([
      [11000, null],
      [10320, "2026-11-30"],
    ]);
    const members = await b.repo.listMembers(store.id);
    expect(members.find((m) => m.member.id === staff.id)?.currentWage).toBe(11000);

    // 다른 직원은 직원A 시급·연락처를 볼 수 없다
    const inv2 = await b.repo.createInvite(store.id, "staff");
    const { member: staffB } = await joinAs("직원B", "010-4000-0000", inv2.code);
    const viewB = await b.repo.listMembers(store.id);
    const aFromB = viewB.find((m) => m.member.id === staff.id)!;
    expect(aFromB.currentWage).toBeUndefined();
    expect(aFromB.user.phone).toBeNull();
    expect(viewB.find((m) => m.member.id === staffB.id)?.currentWage).toBeNull();
    await expect(b.repo.listWageHistory(staff.id)).rejects.toBeInstanceOf(PermissionError);

    // 직원B의 이력에는 직원A 시급 변경이 보이지 않는다
    const logsB = await b.repo.listAuditLogs(store.id);
    expect(logsB.every((l) => l.subjectUserId === staffB.userId || l.actorId === staffB.userId)).toBe(true);
  });

  it("manager sees wage audit logs redacted unless allowed", async () => {
    const { store, owner } = await ownerWithStore();
    const sInv = await b.repo.createInvite(store.id, "staff");
    const { member: staff } = await joinAs("직원", "010-3000-0000", sInv.code);
    await b.auth.signOut();
    await b.auth.signIn({ name: owner.name, phone: owner.phone });
    await b.repo.setWage({ memberId: staff.id, hourlyWage: 10500, effectiveFrom: "2026-12-01" });
    const mInv = await b.repo.createInvite(store.id, "manager");
    await joinAs("매니저", "010-2000-0000", mInv.code);

    const wageLog = (await b.repo.listAuditLogs(store.id)).find((l) => l.entity === "wage_rate")!;
    expect(wageLog.after).toBeNull();
    expect((await b.repo.listMembers(store.id)).find((m) => m.member.id === staff.id)?.currentWage).toBeUndefined();
  });

  it("only owner updates store and members; owner role is immutable", async () => {
    const { store } = await ownerWithStore();
    const me = (await b.repo.getStore(store.id)).membership;
    await expect(b.repo.updateMember(me.id, { role: "staff" })).rejects.toBeInstanceOf(ValidationError);
    await expect(b.repo.deactivateMember(me.id)).rejects.toBeInstanceOf(ValidationError);
    const updated = await b.repo.updateStore(store.id, { name: "새 이름" });
    expect(updated.name).toBe("새 이름");

    const inv = await b.repo.createInvite(store.id, "staff");
    const { member } = await joinAs("직원", "010-3000-0000", inv.code);
    await expect(b.repo.updateStore(store.id, { name: "x" })).rejects.toBeInstanceOf(PermissionError);
    await expect(b.repo.deactivateMember(member.id)).rejects.toBeInstanceOf(PermissionError);
  });

  it("notifies subscribers on change", async () => {
    let calls = 0;
    b.subscribe(() => calls++);
    await ownerWithStore();
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("owner renames a member per store; empty resets to signup name", async () => {
    const { store } = await ownerWithStore();
    const inv = await b.repo.createInvite(store.id, "parttime");
    const { member } = await joinAs("홍길동", "010-5000-0000", inv.code);
    await expect(b.repo.updateMember(member.id, { displayName: "길동" })).rejects.toBeInstanceOf(PermissionError);
    await b.auth.signOut();
    await b.auth.signIn({ name: "사장", phone: "010-1111-1111" });
    const updated = await b.repo.updateMember(member.id, { displayName: "  길동이 " });
    expect(updated.displayName).toBe("길동이");
    expect((await b.repo.listMembers(store.id)).find((m) => m.member.id === member.id)?.user.name).toBe("길동이");
    await b.repo.updateMember(member.id, { displayName: "" });
    expect((await b.repo.listMembers(store.id)).find((m) => m.member.id === member.id)?.user.name).toBe("홍길동");
    await expect(b.repo.updateMember(member.id, { displayName: "가".repeat(21) })).rejects.toBeInstanceOf(ValidationError);
  });
});
