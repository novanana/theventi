import { ComingSoon } from "@/components/coming-soon";

export default function RequestsPage() {
  return (
    <ComingSoon
      title="요청함"
      phase={4}
      prdRef="#sec-feature-transparency-requests"
      items={["교대 요청 (상대 수락 → 관리자 승인)", "휴무 요청", "근무 기록 정정 요청"]}
    />
  );
}
