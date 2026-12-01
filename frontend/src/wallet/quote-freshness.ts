/** Times are whole Unix seconds; the final valid second is inclusive. */
export function quoteFreshness(observedAt: number | undefined, validUntil: number | undefined, now: number): "fresh" | "expiring" | "expired" | "invalid" {
  if (!Number.isSafeInteger(observedAt) || !Number.isSafeInteger(validUntil) || !Number.isSafeInteger(now) || validUntil! < observedAt! || validUntil! - observedAt! > 5 || now < observedAt!) return "invalid";
  if (now > validUntil!) return "expired";
  return validUntil! - now <= 2 ? "expiring" : "fresh";
}
