"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { PermissionError, ROLE_LABEL } from "@theventi/shared";
import { useQuery } from "@/lib/hooks";
import { RequireAuth } from "@/components/require-auth";
import { StoreProvider } from "@/components/store-context";
import { BottomTabs } from "@/components/bottom-tabs";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge, buttonClass, EmptyState, Select, Spinner } from "@/components/ui";

function StoreShell({ children }: { children: ReactNode }) {
  const { storeId } = useParams<{ storeId: string }>();
  const router = useRouter();
  const current = useQuery((r) => r.getStore(storeId), [storeId]);
  const myStores = useQuery((r) => r.listMyStores(), []);

  if (current.loading) return <Spinner />;

  if (current.error || !current.data) {
    const denied = current.error instanceof PermissionError;
    return (
      <main className="mx-auto max-w-md px-4 pt-16">
        <EmptyState title={denied ? "이 매장에 접근할 권한이 없어요" : "매장을 찾을 수 없어요"}>
          <Link href="/stores" className={buttonClass("secondary", "md", "mt-4")}>
            매장 목록으로
          </Link>
        </EmptyState>
      </main>
    );
  }

  const { store, membership } = current.data;

  return (
    <StoreProvider store={store} me={membership}>
      <header className="sticky top-0 z-10 border-b border-border bg-bg/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-4">
          {myStores.data && myStores.data.length > 1 ? (
            <Select
              aria-label="매장 선택"
              value={store.id}
              onChange={(e) => router.push(`/store/${e.target.value}/calendar`)}
              className="h-9 w-auto max-w-[55%] border-transparent bg-transparent px-1 text-base font-bold"
            >
              {myStores.data.map(({ store: s }) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          ) : (
            <Link href="/stores" className="truncate text-base font-bold">
              {store.name}
            </Link>
          )}
          <Badge tone={membership.role === "owner" ? "accent" : "neutral"}>{ROLE_LABEL[membership.role]}</Badge>
          <div className="ml-auto">
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 pb-28 pt-4">{children}</main>
      <BottomTabs storeId={store.id} />
    </StoreProvider>
  );
}

export default function StoreLayout({ children }: { children: ReactNode }) {
  return (
    <RequireAuth>
      <StoreShell>{children}</StoreShell>
    </RequireAuth>
  );
}
