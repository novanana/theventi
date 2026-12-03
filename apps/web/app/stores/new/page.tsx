"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation } from "@/lib/hooks";
import { RequireAuth } from "@/components/require-auth";
import { StoreForm } from "@/components/store-form";
import { Card } from "@/components/ui";

function NewStore() {
  const router = useRouter();
  const create = useMutation((repo, input: Parameters<typeof repo.createStore>[0]) => repo.createStore(input));

  return (
    <main className="mx-auto max-w-md px-4 pb-16 pt-6">
      <Link href="/stores" className="text-sm text-muted hover:text-text">
        ← 매장 목록
      </Link>
      <h1 className="mb-1 mt-4 text-xl font-bold">매장 만들기</h1>
      <p className="mb-5 text-sm text-muted">나중에 설정에서 언제든 바꿀 수 있어요.</p>
      <Card>
        <StoreForm
          submitLabel="매장 만들기"
          pending={create.pending}
          error={create.error}
          onSubmit={async (input) => {
            const store = await create.run(input);
            if (store) router.replace(`/store/${store.id}/settings/members`);
          }}
        />
      </Card>
    </main>
  );
}

export default function NewStorePage() {
  return (
    <RequireAuth>
      <NewStore />
    </RequireAuth>
  );
}
