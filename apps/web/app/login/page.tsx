"use client";

import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { User } from "@theventi/shared";
import { getBackend } from "@/lib/backend";
import { useSession } from "@/lib/hooks";
import { Avatar, Button, Card, ErrorText, Field, Input } from "@/components/ui";
import { ThemeToggle } from "@/components/theme-toggle";

function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/stores";
}

function LoginForm() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const session = useSession();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [devAccounts, setDevAccounts] = useState<User[]>([]);

  useEffect(() => {
    if (session.status === "authenticated") router.replace(next);
  }, [session.status, next, router]);

  useEffect(() => {
    getBackend().auth.listDevAccounts().then(setDevAccounts);
  }, []);

  async function signIn(input: { name: string; phone: string }) {
    setPending(true);
    setError(null);
    try {
      await getBackend().auth.signIn(input);
      router.replace(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "로그인에 실패했습니다");
    } finally {
      setPending(false);
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    signIn({ name, phone });
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-4 py-6">
      <div className="flex justify-end">
        <ThemeToggle />
      </div>
      <div className="mb-8 mt-10">
        <p className="text-sm font-bold tracking-wide text-accent">더벤티 스케줄</p>
        <h1 className="mt-1 text-2xl font-bold leading-snug">
          함께 보는 근무표,
          <br />
          투명한 인건비
        </h1>
      </div>

      <Card>
        <form onSubmit={onSubmit} className="space-y-4">
          <Field label="이름">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="홍길동" autoComplete="name" />
          </Field>
          <Field label="휴대폰 번호" hint="같은 번호로 다시 들어오면 같은 계정으로 로그인됩니다.">
            <Input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="010-1234-5678"
              inputMode="tel"
              autoComplete="tel"
            />
          </Field>
          <ErrorText>{error}</ErrorText>
          <Button type="submit" size="lg" disabled={pending}>
            {pending ? "확인 중…" : "시작하기"}
          </Button>
        </form>
      </Card>

      <p className="mt-3 px-1 text-xs text-muted">
        개발용 임시 로그인입니다. 실제 인증(카카오/휴대폰 인증)은 Supabase 연결 단계에서 적용됩니다.
      </p>

      {devAccounts.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-2 px-1 text-sm font-semibold text-muted">이 기기의 계정으로 전환 (테스트용)</h2>
          <Card className="divide-y divide-border p-0">
            {devAccounts.map((u) => (
              <button
                key={u.id}
                onClick={() => signIn({ name: u.name, phone: u.phone })}
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2"
              >
                <Avatar name={u.name} color="#8a8399" size={32} />
                <span className="flex-1">
                  <span className="block font-medium">{u.name}</span>
                  <span className="block text-xs text-muted">{u.phone.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3")}</span>
                </span>
              </button>
            ))}
          </Card>
        </section>
      )}
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
