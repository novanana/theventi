"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { UpdateStoreInput } from "@theventi/shared";
import { getBackend } from "@/lib/backend";
import { useMutation } from "@/lib/hooks";
import { useStore } from "@/components/store-context";
import { StoreForm } from "@/components/store-form";
import { Button, Card, ErrorText, SectionTitle } from "@/components/ui";

function Toggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-3 py-3">
      <span className="flex-1">
        <span className="block text-[15px] font-medium">{label}</span>
        <span className="block text-xs text-muted">{description}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        className="mt-1 h-5 w-5 accent-[var(--accent)]"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

function NavRow({ href, label, sub }: { href: string; label: string; sub: string }) {
  return (
    <Link href={href} className="flex items-center justify-between px-4 py-3.5 hover:bg-surface-2">
      <span>
        <span className="block font-medium">{label}</span>
        <span className="block text-xs text-muted">{sub}</span>
      </span>
      <span className="text-muted" aria-hidden>
        ›
      </span>
    </Link>
  );
}

export default function SettingsPage() {
  const { store, can } = useStore();
  const router = useRouter();
  const update = useMutation((r, input: UpdateStoreInput) => r.updateStore(store.id, input));
  const [saved, setSaved] = useState(false);
  const isOwner = can("store.update");

  return (
    <div>
      <h1 className="text-xl font-bold">설정</h1>

      <SectionTitle>관리</SectionTitle>
      <Card className="divide-y divide-border overflow-hidden p-0">
        <NavRow href={`/store/${store.id}/settings/members`} label="직원 관리" sub="초대 · 역할 · 시급" />
        <NavRow href={`/store/${store.id}/history`} label="변경 이력" sub="누가 언제 무엇을 바꿨는지" />
      </Card>

      <SectionTitle>매장 정보 {!isOwner && <span className="font-normal">(사장님만 수정 가능)</span>}</SectionTitle>
      <Card>
        <StoreForm
          key={JSON.stringify(store)}
          initial={{
            name: store.name,
            businessHours: store.businessHours,
            employeeScale: store.employeeScale,
            payCycle: store.payCycle,
            weekStart: store.weekStart,
          }}
          readOnly={!isOwner}
          submitLabel={saved ? "저장됨 ✓" : "저장"}
          pending={update.pending}
          error={update.error}
          onSubmit={async (input) => {
            if (await update.run(input)) {
              setSaved(true);
              setTimeout(() => setSaved(false), 1500);
            }
          }}
        />
      </Card>

      <SectionTitle>공개 범위</SectionTitle>
      <Card className="divide-y divide-border py-1">
        <Toggle
          label="매니저에게 직원 시급·급여 공개"
          description="끄면 사장님과 본인만 볼 수 있어요."
          checked={store.visibility.managerCanViewWages}
          disabled={!isOwner || update.pending}
          onChange={(v) => update.run({ visibility: { managerCanViewWages: v } })}
        />
        <Toggle
          label="직원에게 매장 총 인건비 공개"
          description="개인별 시급은 공개되지 않아요. (인건비 화면은 4단계)"
          checked={store.visibility.staffCanViewStoreTotal}
          disabled={!isOwner || update.pending}
          onChange={(v) => update.run({ visibility: { staffCanViewStoreTotal: v } })}
        />
      </Card>
      <ErrorText>{update.error}</ErrorText>

      <SectionTitle>계정</SectionTitle>
      <div className="flex gap-2">
        <Button variant="secondary" onClick={() => router.push("/stores")}>
          매장 목록
        </Button>
        <Button
          variant="ghost"
          onClick={async () => {
            await getBackend().auth.signOut();
            router.replace("/login");
          }}
        >
          로그아웃
        </Button>
      </div>
    </div>
  );
}
