export function formatPhone(phone: string): string {
  return phone.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3");
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat("ko-KR", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Seoul",
  }).format(new Date(iso));
}

export function formatDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${y}.${m}.${d}`;
}

/** 서버 시각(ISO) → 매장 현지 HH:MM */
export function formatClock(iso: string, timeZone = "Asia/Seoul"): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(iso));
}
