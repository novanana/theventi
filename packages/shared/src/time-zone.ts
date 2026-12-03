/**
 * 서버 시각(ISO, UTC) ↔ 매장 현지 시각 변환.
 * 계산 엔진은 현지 벽시계 시각만 다루므로, 출퇴근 기록은 여기서 변환해 넘긴다.
 */

function parts(t: number, timeZone: string) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/**
 * ISO 시각 → 현지 "YYYY-MM-DDTHH:mm".
 * 분 미만은 근로자에게 불리하지 않게: 출근은 내림(floor), 퇴근은 올림(ceil).
 */
export function isoToLocal(iso: string, timeZone: string, mode: "floor" | "ceil" = "floor"): string {
  const t = Date.parse(iso);
  const m = mode === "floor" ? Math.floor(t / 60000) : Math.ceil(t / 60000);
  return parts(m * 60000, timeZone);
}

/** 현지 "YYYY-MM-DDTHH:mm" → ISO (UTC) */
export function localToIso(local: string, timeZone: string): string {
  const asUtc = Date.parse(`${local}:00Z`);
  // 같은 순간을 현지로 표시했을 때의 차이 = 타임존 오프셋
  const offset = (t: number) => Date.parse(`${parts(t, timeZone)}:00Z`) - t;
  let t = asUtc - offset(asUtc);
  t = asUtc - offset(t); // 서머타임 경계 보정
  return new Date(t).toISOString();
}

/** 현지 시각 문자열 → 분 (비교용) */
export function localMinutes(local: string): number {
  return Date.parse(`${local}:00Z`) / 60000;
}
