import type { RoundingRule } from "./types";

/**
 * 정확한 금액(유리수). 분 × 시급 × 배율 ÷ 60 은 원 단위로 나누어떨어지지 않으므로
 * 중간 계산은 분수로 들고 있다가 마지막에 한 번만 반올림한다. (부동소수점 금지)
 */
export interface Exact {
  n: bigint;
  d: bigint;
}

export const ZERO: Exact = { n: 0n, d: 1n };

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}

export function exact(n: number | bigint, d: number | bigint = 1): Exact {
  let nn = BigInt(n);
  let dd = BigInt(d);
  if (dd < 0n) {
    nn = -nn;
    dd = -dd;
  }
  const g = gcd(nn, dd);
  return { n: nn / g, d: dd / g };
}

export function add(a: Exact, b: Exact): Exact {
  return exact(a.n * b.d + b.n * a.d, a.d * b.d);
}

export function sum(xs: Exact[]): Exact {
  return xs.reduce(add, ZERO);
}

/** 분 × 시급 × (pct/100) ÷ 60 */
export function minuteAmount(minutes: number, hourlyWage: number, ratePct: number): Exact {
  return exact(BigInt(minutes) * BigInt(hourlyWage) * BigInt(ratePct), 6000);
}

function divRound(n: bigint, d: bigint, mode: RoundingRule["mode"]): bigint {
  // d > 0
  const q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  const neg = n < 0n;
  if (mode === "floor") return neg ? q - 1n : q;
  if (mode === "ceil") return neg ? q : q + 1n;
  // round half up (0.5 → 1, -0.5 → -1: 절댓값 기준)
  const twice = (r < 0n ? -r : r) * 2n;
  if (twice >= d) return neg ? q - 1n : q + 1n;
  return q;
}

export function roundExact(x: Exact, rule: RoundingRule): number {
  const unit = BigInt(rule.unit);
  return Number(divRound(x.n, x.d * unit, rule.mode) * unit);
}

export const ROUND_WON: RoundingRule = { unit: 1, mode: "round" };
