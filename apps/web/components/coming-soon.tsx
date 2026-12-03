import { Card } from "./ui";

/** 이후 단계에서 구현될 화면의 자리 표시 */
export function ComingSoon({ title, phase, items, prdRef }: { title: string; phase: number; items: string[]; prdRef: string }) {
  return (
    <div>
      <h1 className="mb-4 text-xl font-bold">{title}</h1>
      <Card className="border-dashed">
        <p className="text-sm font-semibold text-accent">{phase}단계에서 구현 예정</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
          {items.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
        <p className="mt-3 font-mono text-xs text-muted">PRD {prdRef}</p>
      </Card>
    </div>
  );
}
