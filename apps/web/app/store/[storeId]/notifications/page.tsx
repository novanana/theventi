"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Notification, NotificationKind } from "@theventi/shared";
import { useMutation, useQuery } from "@/lib/hooks";
import { formatDateTime } from "@/lib/format";
import { useStore } from "@/components/store-context";
import { Button, Card, EmptyState, Spinner, cx } from "@/components/ui";

const KIND_ICON: Record<NotificationKind, string> = {
  schedule_published: "📅",
  shift_changed: "🔁",
  request: "💬",
  attendance: "🕒",
  payslip: "🧾",
  payslip_response: "📝",
};

/**
 * 알림 (앱 안). 웹 푸시·카카오 알림톡은 서버(Supabase) 연결 단계에서 같은 알림을 밖으로 보낸다.
 */
export default function NotificationsPage() {
  const { store } = useStore();
  const router = useRouter();
  const list = useQuery((r) => r.listNotifications(store.id), [store.id]);
  const read = useMutation((r, ids?: string[]) => r.markNotificationsRead(store.id, ids));
  const items = list.data ?? [];
  const unread = items.filter((n) => !n.readAt).length;

  const open = async (n: Notification) => {
    if (!n.readAt) await read.run([n.id]);
    if (n.link) router.push(`/store/${store.id}/${n.link}`);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">알림</h1>
        {unread > 0 && (
          <Button size="sm" variant="ghost" onClick={() => read.run()} disabled={read.pending}>
            모두 읽음
          </Button>
        )}
      </div>
      {list.loading ? (
        <Spinner />
      ) : items.length === 0 ? (
        <EmptyState title="알림이 없어요">스케줄 게시, 요청 처리, 명세서 도착 같은 소식이 여기에 모여요.</EmptyState>
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-border">
            {items.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => open(n)}
                  className={cx("flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-surface-2", !n.readAt && "bg-accent-soft/40")}
                >
                  <span className="mt-0.5 text-lg" aria-hidden>
                    {KIND_ICON[n.kind]}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cx("block text-[15px]", !n.readAt && "font-semibold")}>{n.title}</span>
                    {n.body && <span className="block text-sm text-muted">{n.body}</span>}
                    <span className="block text-[12px] text-muted">{formatDateTime(n.createdAt)}</span>
                  </span>
                  {!n.readAt && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="안 읽음" />}
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <p className="px-1 text-[12px] text-muted">
        지금은 앱 안에서만 알려 드려요. 휴대폰 푸시·카카오 알림톡은 서버 연결 후 켤 수 있어요.{" "}
        <Link href={`/store/${store.id}/history`} className="underline">
          변경 이력 보기
        </Link>
      </p>
    </div>
  );
}
