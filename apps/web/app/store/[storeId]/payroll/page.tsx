import { ComingSoon } from "@/components/coming-soon";

export default function PayrollPage() {
  return (
    <ComingSoon
      title="인건비"
      phase={4}
      prdRef="#sec-feature-payroll"
      items={["예정 vs 확정 인건비 (매장 전체 · 직원별)", "계산 근거 펼쳐보기", "정산 마감 · 명세서 (5단계)"]}
    />
  );
}
