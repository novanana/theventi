"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ROLE_LABEL } from "@theventi/shared";
import { getBackend } from "@/lib/backend";
import { useQuery } from "@/lib/hooks";
import { RequireAuth } from "@/components/require-auth";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge, Button, buttonClass, Card, EmptyState, ErrorText, Input, SectionTitle, Spinner } from "@/components/ui";

function StoreList() {
  const router = useRouter();
  const me = useQuery((r) => r.getMe(), []);
  const stores = useQuery((r) => r.listMyStores(), []);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);

  const goInvite = (e: FormEvent) => {
    e.preventDefault();
    const c = code.trim().toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(c)) {
      setCodeError("8자리 초대 코드를 입력해 주세요");
      return;
    }
    router.push(`/invite/${c}`);
  };

  const signOut = async () => {
    await getBackend().auth.signOut();
    router.replace("/login");
  };

  return (
    <main className="mx-auto max-w-md px-4 pb-16 pt-6">
      <header className="flex items-center justify-between">
        <div>
          <p className="text-sm text-muted">안녕하세요</p>
          <h1 className="text-xl font-bold">{me.data?.name ?? " "}님</h1>
        </div>
        <div className="flex items-center gap-1">
          <ThemeToggle />
          <Button variant="ghost" size="sm" onClick={signOut}>
            로그아웃
          </Button>
        </div>
      </header>

      <SectionTitle>내 매장</SectionTitle>
      {stores.loading ? (
        <Spinner />
      ) : stores.data && stores.data.length > 0 ? (
        <div className="space-y-2">
          {stores.data.map(({ store, membership }) => (
            <Link key={store.id} href={`/store/${store.id}/calendar`} className="block">
              <Card className="flex items-center justify-between transition-colors hover:border-accent">
                <span className="font-semibold">{store.name}</span>
                <Badge tone={membership.role === "owner" ? "accent" : "neutral"}>{ROLE_LABEL[membership.role]}</Badge>
              </Card>
            </Link>
          ))}
        </div>
      ) : (
        <EmptyState title="아직 소속된 매장이 없어요">사장님이라면 매장을 만들고, 직원이라면 초대 코드를 입력하세요.</EmptyState>
      )}

      <SectionTitle>새로 시작하기</SectionTitle>
      <div className="space-y-3">
        <Link href="/stores/new" className={buttonClass("primary", "lg")}>
          + 매장 만들기 (사장님)
        </Link>
        <Card>
          <form onSubmit={goInvite} className="space-y-2">
            <p className="text-sm font-medium">초대 코드로 참여 (직원)</p>
            <div className="flex gap-2">
              <Input
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  setCodeError(null);
                }}
                placeholder="예: K7M2Q9XA"
                maxLength={8}
                className="font-mono uppercase tracking-widest"
                aria-label="초대 코드"
              />
              <Button type="submit" variant="secondary">
                참여
              </Button>
            </div>
            <ErrorText>{codeError}</ErrorText>
          </form>
        </Card>
      </div>
    </main>
  );
}

export default function StoresPage() {
  return (
    <RequireAuth>
      <StoreList />
    </RequireAuth>
  );
}
