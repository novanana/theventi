"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ROLE_LABEL } from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import { RequireAuth } from "@/components/require-auth";
import { Button, buttonClass, Card, ErrorText, Spinner } from "@/components/ui";

function InviteAccept() {
  const { code } = useParams<{ code: string }>();
  const router = useRouter();
  const preview = useQuery((r) => r.previewInvite(code), [code]);
  const accept = useMutation((r) => r.acceptInvite(code));

  if (preview.loading) return <Spinner />;

  const p = preview.data;
  const problem = !p
    ? "존재하지 않는 초대 코드입니다."
    : p.status === "expired"
      ? "만료된 초대 코드입니다. 사장님께 새 코드를 요청해 주세요."
      : p.status === "revoked"
        ? "취소된 초대 코드입니다."
        : null;

  return (
    <main className="mx-auto max-w-md px-4 pt-16">
      <Card className="space-y-4 p-6 text-center">
        {problem || !p ? (
          <>
            <p className="font-semibold">{problem}</p>
            <Link href="/stores" className={buttonClass("secondary")}>
              매장 목록으로
            </Link>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">초대받은 매장</p>
            <h1 className="text-2xl font-bold">{p.storeName}</h1>
            <p className="text-sm">
              <b>{ROLE_LABEL[p.role]}</b>(으)로 참여합니다.
            </p>
            {p.alreadyMember ? (
              <Button size="lg" onClick={() => router.replace("/stores")}>
                이미 참여한 매장이에요 · 이동
              </Button>
            ) : (
              <Button
                size="lg"
                disabled={accept.pending}
                onClick={async () => {
                  const m = await accept.run();
                  if (m) router.replace(`/store/${m.storeId}/calendar`);
                }}
              >
                참여하기
              </Button>
            )}
            <ErrorText>{accept.error}</ErrorText>
          </>
        )}
      </Card>
    </main>
  );
}

export default function InvitePage() {
  return (
    <RequireAuth>
      <InviteAccept />
    </RequireAuth>
  );
}
