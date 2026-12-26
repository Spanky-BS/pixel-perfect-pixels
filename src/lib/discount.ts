import { discountAmount, round2 } from "@/lib/money";

export function discountPercent(value: number | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
}

export function discountedAmount(amount: number, discount: number | null | undefined): number {
  const gross = round2(amount);
  return round2(gross - discountAmount(gross, discountPercent(discount)));
}
