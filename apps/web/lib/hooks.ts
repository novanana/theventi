"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Repository, Session } from "@theventi/shared";
import { getBackend } from "./backend";

const subscribe = (cb: () => void) => getBackend().subscribe(cb);

/** 백엔드 데이터 버전. 변경될 때마다 증가 → 쿼리 재실행 트리거 */
export function useBackendVersion(): number {
  return useSyncExternalStore(
    subscribe,
    () => getBackend().getVersion(),
    () => -1,
  );
}

let lastSessionRaw: string | null | undefined;
let lastSession: Session | null = null;
function getSessionSnapshot(): Session | null {
  const s = getBackend().auth.getSession();
  const raw = s ? s.userId : null;
  if (raw !== lastSessionRaw) {
    lastSessionRaw = raw;
    lastSession = s;
  }
  return lastSession;
}

export type SessionState = { status: "loading" } | { status: "anonymous" } | { status: "authenticated"; userId: string };

export function useSession(): SessionState {
  const session = useSyncExternalStore<Session | null | undefined>(subscribe, getSessionSnapshot, () => undefined);
  if (session === undefined) return { status: "loading" };
  if (session === null) return { status: "anonymous" };
  return { status: "authenticated", userId: session.userId };
}

export interface QueryState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
}

/**
 * 간단한 데이터 조회 훅. 백엔드가 바뀌면 자동으로 다시 불러온다.
 * (Supabase 연결 시 TanStack Query로 교체 예정 — PRD #sec-tech-architecture-stack)
 */
export function useQuery<T>(fn: (repo: Repository) => Promise<T>, deps: unknown[]): QueryState<T> {
  const version = useBackendVersion();
  const [state, setState] = useState<{ key: string; data?: T; error?: Error }>({ key: "" });
  const key = JSON.stringify([version, ...deps]);

  useEffect(() => {
    if (version < 0) return;
    let cancelled = false;
    fn(getBackend().repo).then(
      (data) => !cancelled && setState({ key, data }),
      (error: Error) => !cancelled && setState({ key, error }),
    );
    return () => {
      cancelled = true;
    };
    // fn은 매 렌더 새로 만들어지므로 deps(key)로만 재실행
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { data: state.data, error: state.error, loading: state.key !== key && state.data === undefined && !state.error };
}

/** 변경 작업 실행 + 진행/오류 상태 */
export function useMutation<A extends unknown[], R>(fn: (repo: Repository, ...args: A) => Promise<R>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (...args: A): Promise<R | undefined> => {
      setPending(true);
      setError(null);
      try {
        return await fn(getBackend().repo, ...args);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return undefined;
      } finally {
        setPending(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  return { run, pending, error, clearError: () => setError(null) };
}
