"use client";

import { Suspense, useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "@/lib/hooks";
import { Spinner } from "./ui";

function Guard({ children }: { children: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (session.status === "anonymous") {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [session.status, router, pathname]);

  if (session.status !== "authenticated") return <Spinner />;
  return <>{children}</>;
}

/**
 * 로그인하지 않았으면 /login 으로 보낸다. (Supabase 연결 시 proxy에서 처리)
 * URL 기반 훅(usePathname/useParams)은 런타임 값이므로 Suspense 안에서 렌더링한다.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<Spinner />}>
      <Guard>{children}</Guard>
    </Suspense>
  );
}
