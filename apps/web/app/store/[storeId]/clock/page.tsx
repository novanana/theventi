import { ComingSoon } from "@/components/coming-soon";

export default function ClockPage() {
  return (
    <ComingSoon
      title="출퇴근"
      phase={4}
      prdRef="#sec-feature-transparency-attendance"
      items={["출근/퇴근 버튼 (서버 시각 기록)", "스케줄과 차이 시 '확인 필요' 표시", "기록 정정 요청"]}
    />
  );
}
