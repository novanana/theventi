import { ComingSoon } from "@/components/coming-soon";

export default function CalendarPage() {
  return (
    <ComingSoon
      title="달력"
      phase={3}
      prdRef="#sec-feature-schedule"
      items={[
        "일간 타임라인 · 주간 그리드 · 월간 달력",
        "근무 블록 생성·편집·복사, 초안 → 게시",
        "시간대별 인원 히트맵, 충돌 검사",
        "편집 중 예정 인건비 실시간 미리보기",
      ]}
    />
  );
}
