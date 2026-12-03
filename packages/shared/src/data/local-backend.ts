import { INVITE_TTL_DAYS, MEMBER_COLORS, DEFAULT_TIMEZONE } from "../constants";
import { addDays } from "../dates";
import {
  AuthRequiredError,
  NotFoundError,
  PermissionError,
  ValidationError,
  can,
  canViewPhone,
  canViewWage,
  type Action,
} from "../permissions";
import {
  createStoreInputSchema,
  setWageInputSchema,
  signInInputSchema,
  updateMemberInputSchema,
  updateStoreInputSchema,
  type AuditEntity,
  type AuditLog,
  type Invite,
  type Store,
  type StoreMember,
  type User,
  type WageRate,
} from "../schemas";
import type { AuthService, Backend, MemberView, Repository, Session } from "./repository";
import type { z } from "zod";

/**
 * 로컬 백엔드: localStorage(또는 테스트용 메모리 저장소)에 전체 DB를 JSON으로 저장.
 * Supabase 연결 전까지 사용. 권한 검사·감사 로그를 여기서 수행하며,
 * 이후 같은 규칙이 RLS 정책과 DB 트리거로 옮겨간다.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface DbState {
  version: 1;
  users: User[];
  stores: Store[];
  members: StoreMember[];
  wageRates: WageRate[];
  invites: Invite[];
  auditLogs: AuditLog[];
}

const DB_KEY = "theventi:db:v1";
const SESSION_KEY = "theventi:session";

const emptyDb = (): DbState => ({
  version: 1,
  users: [],
  stores: [],
  members: [],
  wageRates: [],
  invites: [],
  auditLogs: [],
});

export interface LocalBackendOptions {
  now?: () => Date;
  id?: () => string;
}

export function createMemoryStorage(): StorageLike {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues[0]?.message ?? "입력값을 확인해 주세요");
  return r.data;
}

function randomCode(len = 8): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 헷갈리는 문자(0,O,1,I) 제외
  let s = "";
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export function createLocalBackend(storage: StorageLike, opts: LocalBackendOptions = {}): Backend & {
  /** 다른 탭에서 바뀐 경우 등 외부 변경 알림 */
  notifyExternalChange(): void;
} {
  const now = opts.now ?? (() => new Date());
  const newId = opts.id ?? (() => crypto.randomUUID());
  const listeners = new Set<() => void>();
  let version = 0;

  const emit = () => {
    version++;
    listeners.forEach((l) => l());
  };

  const load = (): DbState => {
    const raw = storage.getItem(DB_KEY);
    if (!raw) return emptyDb();
    try {
      const db = JSON.parse(raw) as DbState;
      return db.version === 1 ? db : emptyDb();
    } catch {
      return emptyDb();
    }
  };
  const save = (db: DbState) => {
    storage.setItem(DB_KEY, JSON.stringify(db));
    emit();
  };

  /** 하나의 트랜잭션 단위로 읽고 쓰기 */
  const tx = <T>(fn: (db: DbState) => T): T => {
    const db = load();
    const result = fn(db);
    save(db);
    return result;
  };

  const iso = () => now().toISOString();

  const getSession = (): Session | null => {
    const raw = storage.getItem(SESSION_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Session;
    } catch {
      return null;
    }
  };

  const requireUserId = (): string => {
    const s = getSession();
    if (!s) throw new AuthRequiredError();
    return s.userId;
  };

  const audit = (
    db: DbState,
    entry: {
      storeId: string;
      entity: AuditEntity;
      entityId: string;
      action: AuditLog["action"];
      subjectUserId?: string | null;
      before?: unknown;
      after?: unknown;
      reason?: string | null;
    },
  ) => {
    db.auditLogs.push({
      id: newId(),
      actorId: requireUserId(),
      subjectUserId: entry.subjectUserId ?? null,
      before: entry.before ?? null,
      after: entry.after ?? null,
      reason: entry.reason ?? null,
      createdAt: iso(),
      storeId: entry.storeId,
      entity: entry.entity,
      entityId: entry.entityId,
      action: entry.action,
    });
  };

  /** 현재 사용자의 해당 매장 활성 멤버십 (없으면 PermissionError) */
  const membershipOf = (db: DbState, storeId: string): StoreMember => {
    const userId = requireUserId();
    const m = db.members.find((x) => x.storeId === storeId && x.userId === userId && x.status === "active");
    if (!m) throw new PermissionError("이 매장의 멤버가 아닙니다");
    return m;
  };

  const assertCan = (m: StoreMember, action: Action) => {
    if (!can(m.role, action)) throw new PermissionError();
  };

  const storeById = (db: DbState, storeId: string): Store => {
    const s = db.stores.find((x) => x.id === storeId);
    if (!s) throw new NotFoundError("매장을 찾을 수 없습니다");
    return s;
  };

  const memberById = (db: DbState, memberId: string): StoreMember => {
    const m = db.members.find((x) => x.id === memberId);
    if (!m) throw new NotFoundError("직원을 찾을 수 없습니다");
    return m;
  };

  const currentWageOf = (db: DbState, memberId: string, date: string): number | null => {
    const rates = db.wageRates
      .filter((r) => r.memberId === memberId && r.effectiveFrom <= date && (r.effectiveTo === null || r.effectiveTo >= date))
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    return rates[0]?.hourlyWage ?? null;
  };

  const today = (store: Store) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: store.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now());

  const nextColor = (db: DbState, storeId: string) => {
    const used = db.members.filter((m) => m.storeId === storeId).length;
    return MEMBER_COLORS[used % MEMBER_COLORS.length];
  };

  /* ------------------------------ Auth ------------------------------ */

  const auth: AuthService = {
    getSession,
    async signIn(input) {
      const { name, phone } = parse(signInInputSchema, input);
      const db = load();
      let user = db.users.find((u) => u.phone === phone);
      if (!user) {
        user = { id: newId(), name, phone, createdAt: iso() };
        db.users.push(user);
        storage.setItem(DB_KEY, JSON.stringify(db));
      }
      storage.setItem(SESSION_KEY, JSON.stringify({ userId: user.id } satisfies Session));
      emit();
      return user;
    },
    async signOut() {
      storage.removeItem(SESSION_KEY);
      emit();
    },
    async listDevAccounts() {
      return load().users;
    },
  };

  /* --------------------------- Repository --------------------------- */

  const repo: Repository = {
    async getMe() {
      const userId = requireUserId();
      const user = load().users.find((u) => u.id === userId);
      if (!user) throw new AuthRequiredError();
      return user;
    },

    async listMyStores() {
      const userId = requireUserId();
      const db = load();
      return db.members
        .filter((m) => m.userId === userId && m.status === "active")
        .map((membership) => ({ store: storeById(db, membership.storeId), membership }))
        .sort((a, b) => a.store.name.localeCompare(b.store.name, "ko"));
    },

    async getStore(storeId) {
      const db = load();
      const store = storeById(db, storeId);
      return { store, membership: membershipOf(db, storeId) };
    },

    async createStore(input) {
      const data = parse(createStoreInputSchema, input);
      const userId = requireUserId();
      return tx((db) => {
        const store: Store = {
          id: newId(),
          ownerId: userId,
          timezone: DEFAULT_TIMEZONE,
          visibility: { managerCanViewWages: false, staffCanViewStoreTotal: false },
          createdAt: iso(),
          ...data,
        };
        db.stores.push(store);
        const owner: StoreMember = {
          id: newId(),
          storeId: store.id,
          userId,
          role: "owner",
          color: nextColor(db, store.id),
          position: null,
          deductionType: "none",
          status: "active",
          joinedAt: iso(),
        };
        db.members.push(owner);
        audit(db, { storeId: store.id, entity: "store", entityId: store.id, action: "create", after: store });
        return store;
      });
    },

    async updateStore(storeId, input) {
      const data = parse(updateStoreInputSchema, input);
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, "store.update");
        const store = storeById(db, storeId);
        const before = structuredClone(store);
        const { visibility, ...rest } = data;
        Object.assign(store, rest);
        if (visibility) store.visibility = { ...store.visibility, ...visibility };
        audit(db, { storeId, entity: "store", entityId: storeId, action: "update", before, after: store });
        return store;
      });
    },

    async listMembers(storeId) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const viewer = { userId: me.userId, role: me.role };
      const date = today(store);
      const roleOrder = { owner: 0, manager: 1, staff: 2 } as const;
      return db.members
        .filter((m) => m.storeId === storeId && m.status === "active")
        .map((member): MemberView => {
          const user = db.users.find((u) => u.id === member.userId)!;
          return {
            member,
            user: {
              id: user.id,
              name: user.name,
              phone: canViewPhone(viewer, user.id) ? user.phone : null,
            },
            currentWage: canViewWage(viewer, user.id, store) ? currentWageOf(db, member.id, date) : undefined,
          };
        })
        .sort((a, b) => roleOrder[a.member.role] - roleOrder[b.member.role] || a.member.joinedAt.localeCompare(b.member.joinedAt));
    },

    async updateMember(memberId, input) {
      const data = parse(updateMemberInputSchema, input);
      return tx((db) => {
        const target = memberById(db, memberId);
        const me = membershipOf(db, target.storeId);
        assertCan(me, "member.update");
        if (target.role === "owner" && data.role) throw new ValidationError("사장님의 역할은 변경할 수 없습니다");
        const before = structuredClone(target);
        Object.assign(target, data);
        audit(db, {
          storeId: target.storeId,
          entity: "member",
          entityId: target.id,
          action: "update",
          subjectUserId: target.userId,
          before,
          after: target,
        });
        return target;
      });
    },

    async deactivateMember(memberId) {
      tx((db) => {
        const target = memberById(db, memberId);
        const me = membershipOf(db, target.storeId);
        assertCan(me, "member.deactivate");
        if (target.role === "owner") throw new ValidationError("사장님 계정은 내보낼 수 없습니다");
        const before = structuredClone(target);
        target.status = "inactive";
        audit(db, {
          storeId: target.storeId,
          entity: "member",
          entityId: target.id,
          action: "update",
          subjectUserId: target.userId,
          before,
          after: target,
          reason: "퇴사/내보내기",
        });
      });
    },

    async createInvite(storeId, role) {
      return tx((db) => {
        const me = membershipOf(db, storeId);
        assertCan(me, role === "manager" ? "member.invite.manager" : "member.invite.staff");
        let code = randomCode();
        while (db.invites.some((i) => i.code === code)) code = randomCode();
        const createdAt = now();
        const invite: Invite = {
          id: newId(),
          storeId,
          code,
          role,
          createdBy: me.userId,
          createdAt: createdAt.toISOString(),
          expiresAt: new Date(createdAt.getTime() + INVITE_TTL_DAYS * 86_400_000).toISOString(),
          revokedAt: null,
        };
        db.invites.push(invite);
        audit(db, { storeId, entity: "invite", entityId: invite.id, action: "create", after: { code, role } });
        return invite;
      });
    },

    async listInvites(storeId) {
      const db = load();
      const me = membershipOf(db, storeId);
      assertCan(me, "member.invite.staff");
      const t = iso();
      return db.invites
        .filter((i) => i.storeId === storeId && !i.revokedAt && i.expiresAt > t)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async revokeInvite(inviteId) {
      tx((db) => {
        const invite = db.invites.find((i) => i.id === inviteId);
        if (!invite) throw new NotFoundError("초대를 찾을 수 없습니다");
        const me = membershipOf(db, invite.storeId);
        assertCan(me, invite.role === "manager" ? "member.invite.manager" : "member.invite.staff");
        invite.revokedAt = iso();
        audit(db, { storeId: invite.storeId, entity: "invite", entityId: invite.id, action: "delete", before: { code: invite.code } });
      });
    },

    async previewInvite(code) {
      const db = load();
      const invite = db.invites.find((i) => i.code === code.toUpperCase());
      if (!invite) return null;
      const store = db.stores.find((s) => s.id === invite.storeId);
      if (!store) return null;
      const userId = getSession()?.userId;
      return {
        storeName: store.name,
        role: invite.role,
        status: invite.revokedAt ? "revoked" : invite.expiresAt <= iso() ? "expired" : "valid",
        alreadyMember: !!userId && db.members.some((m) => m.storeId === store.id && m.userId === userId && m.status === "active"),
      };
    },

    async acceptInvite(code) {
      const userId = requireUserId();
      return tx((db) => {
        const invite = db.invites.find((i) => i.code === code.toUpperCase());
        if (!invite || invite.revokedAt) throw new NotFoundError("유효하지 않은 초대 코드입니다");
        if (invite.expiresAt <= iso()) throw new ValidationError("만료된 초대 코드입니다");
        const existing = db.members.find((m) => m.storeId === invite.storeId && m.userId === userId);
        if (existing?.status === "active") return existing;

        let member: StoreMember;
        if (existing) {
          existing.status = "active";
          existing.role = invite.role;
          member = existing;
        } else {
          member = {
            id: newId(),
            storeId: invite.storeId,
            userId,
            role: invite.role,
            color: nextColor(db, invite.storeId),
            position: null,
            deductionType: "none",
            status: "active",
            joinedAt: iso(),
          };
          db.members.push(member);
        }
        audit(db, {
          storeId: invite.storeId,
          entity: "member",
          entityId: member.id,
          action: existing ? "update" : "create",
          subjectUserId: userId,
          after: member,
          reason: `초대 코드 ${invite.code}로 가입`,
        });
        return member;
      });
    },

    async setWage(input) {
      const data = parse(setWageInputSchema, input);
      return tx((db) => {
        const target = memberById(db, data.memberId);
        const me = membershipOf(db, target.storeId);
        assertCan(me, "wage.set");

        const history = db.wageRates
          .filter((r) => r.memberId === target.id)
          .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
        const latest = history[0];
        if (latest && data.effectiveFrom <= latest.effectiveFrom) {
          throw new ValidationError(`적용 시작일은 기존 시급 적용일(${latest.effectiveFrom}) 이후여야 합니다`);
        }
        const before = latest ? structuredClone(latest) : null;
        if (latest) latest.effectiveTo = addDays(data.effectiveFrom, -1);

        const rate: WageRate = {
          id: newId(),
          storeId: target.storeId,
          memberId: target.id,
          hourlyWage: data.hourlyWage,
          effectiveFrom: data.effectiveFrom,
          effectiveTo: null,
          createdAt: iso(),
          createdBy: me.userId,
        };
        db.wageRates.push(rate);
        audit(db, {
          storeId: target.storeId,
          entity: "wage_rate",
          entityId: rate.id,
          action: "create",
          subjectUserId: target.userId,
          before,
          after: rate,
          reason: data.reason || null,
        });
        return rate;
      });
    },

    async listWageHistory(memberId) {
      const db = load();
      const target = memberById(db, memberId);
      const me = membershipOf(db, target.storeId);
      const store = storeById(db, target.storeId);
      if (!canViewWage({ userId: me.userId, role: me.role }, target.userId, store)) throw new PermissionError();
      return db.wageRates
        .filter((r) => r.memberId === memberId)
        .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    },

    async listAuditLogs(storeId) {
      const db = load();
      const me = membershipOf(db, storeId);
      const store = storeById(db, storeId);
      const viewer = { userId: me.userId, role: me.role };
      const all = can(me.role, "audit.viewAll");
      return db.auditLogs
        .filter((l) => l.storeId === storeId)
        .filter((l) => all || l.subjectUserId === me.userId || l.actorId === me.userId)
        .map((l) => {
          // 시급 열람 권한이 없는 사람에게는 금액을 가린다
          if (l.entity === "wage_rate" && l.subjectUserId && !canViewWage(viewer, l.subjectUserId, store)) {
            return { ...l, before: null, after: null, reason: "(시급 정보 비공개)" };
          }
          return l;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
  };

  return {
    auth,
    repo,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
    notifyExternalChange: emit,
  };
}
