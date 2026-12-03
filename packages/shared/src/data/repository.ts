import type { Role } from "../constants";
import type {
  AuditLog,
  CreateStoreInput,
  Invite,
  SetWageInput,
  SignInInput,
  Store,
  StoreMember,
  UpdateMemberInput,
  UpdateStoreInput,
  User,
  WageRate,
} from "../schemas";

/**
 * 데이터 접근 계층의 계약(Contract).
 *
 * 지금은 LocalRepository(브라우저 localStorage)가 구현하고,
 * 마지막 단계에서 SupabaseRepository가 같은 인터페이스를 구현해 교체한다.
 * - 모든 메서드는 async (네트워크 구현과 동일한 형태)
 * - 호출자는 actor를 넘기지 않는다: 세션에서 꺼낸다 (Supabase auth.uid()와 같은 방식)
 * - 권한 위반은 PermissionError, 입력 오류는 ValidationError
 */

export interface Session {
  userId: string;
}

export interface AuthService {
  getSession(): Session | null;
  signIn(input: SignInInput): Promise<User>;
  signOut(): Promise<void>;
  /** 개발용: 이 기기에 저장된 계정 목록 (Supabase 연결 시 제거) */
  listDevAccounts(): Promise<User[]>;
}

export interface StoreSummary {
  store: Store;
  membership: StoreMember;
}

export interface MemberView {
  member: StoreMember;
  user: Pick<User, "id" | "name"> & { phone: string | null };
  /** 열람 권한이 없으면 undefined, 권한은 있으나 미설정이면 null */
  currentWage: number | null | undefined;
}

export interface InvitePreview {
  storeName: string;
  role: Invite["role"];
  status: "valid" | "expired" | "revoked";
  alreadyMember: boolean;
}

export interface Repository {
  getMe(): Promise<User>;

  listMyStores(): Promise<StoreSummary[]>;
  getStore(storeId: string): Promise<StoreSummary>;
  createStore(input: CreateStoreInput): Promise<Store>;
  updateStore(storeId: string, input: UpdateStoreInput): Promise<Store>;

  listMembers(storeId: string): Promise<MemberView[]>;
  updateMember(memberId: string, input: UpdateMemberInput): Promise<StoreMember>;
  deactivateMember(memberId: string): Promise<void>;

  createInvite(storeId: string, role: Exclude<Role, "owner">): Promise<Invite>;
  listInvites(storeId: string): Promise<Invite[]>;
  revokeInvite(inviteId: string): Promise<void>;
  previewInvite(code: string): Promise<InvitePreview | null>;
  acceptInvite(code: string): Promise<StoreMember>;

  setWage(input: SetWageInput): Promise<WageRate>;
  listWageHistory(memberId: string): Promise<WageRate[]>;

  listAuditLogs(storeId: string): Promise<AuditLog[]>;
}

export interface Backend {
  auth: AuthService;
  repo: Repository;
  /** 데이터가 바뀌면 호출 (Supabase에서는 Realtime 구독으로 대체) */
  subscribe(listener: () => void): () => void;
  getVersion(): number;
}
